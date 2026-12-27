// SPDX-License-Identifier: MIT

#include "analysis/metrics.h"

#include "engine/momentum-chain.h"
#include "engine/reverse.h"
#include "engine/signals.h"
#include "engine/turn.h"
#include "search/search.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <limits>
#include <queue>
#include <sstream>
#include <unordered_map>
#include <unordered_set>

namespace parallel {

    namespace {

        struct KeyHash {
            int words = 1;
            size_t operator()(const Key &k) const {
                return static_cast<size_t>(hashKey(k, words));
            }
        };

        struct KeyEq {
            int words = 1;
            bool operator()(const Key &a, const Key &b) const {
                return keyEquals(a, b, words);
            }
        };

        bool parseMoveChar(char ch, Direction &out) {
            switch (ch) {
            case 'N':
            case 'n':
                out = Direction::North;
                return true;
            case 'S':
            case 's':
                out = Direction::South;
                return true;
            case 'E':
            case 'e':
                out = Direction::East;
                return true;
            case 'W':
            case 'w':
                out = Direction::West;
                return true;
            default:
                return false;
            }
        }

        double clamp01(double v) {
            if (v < 0.0)
                return 0.0;
            if (v > 1.0)
                return 1.0;
            return v;
        }

        double round1(double v) { return std::round(v * 10.0) / 10.0; }

        /** 计算单张声明地图及跨传送门到目标格的静态最短步数（用于统计反直觉回撤） */
        std::vector<int> computeStaticDistancesTo(const RuleSet &rules,
                                                  const Cell &target) {
            std::vector<int> dist(static_cast<size_t>(rules.totalCells), -1);
            const int targetCid = rules.cellId(target);
            if (targetCid < 0)
                return dist;

            constexpr Direction kDirs[4] = {Direction::North, Direction::East,
                                            Direction::South, Direction::West};
            std::vector<int> queue;
            queue.reserve(static_cast<size_t>(rules.totalCells));
            dist[static_cast<size_t>(targetCid)] = 0;
            queue.push_back(targetCid);

            for (size_t head = 0; head < queue.size(); ++head) {
                const int cid = queue[head];
                const int d = dist[static_cast<size_t>(cid)];
                const Cell cell = rules.cellById[static_cast<size_t>(cid)];

                for (Direction dir : kDirs) {
                    const Cell prev = stepCell(cell, opposite(dir));
                    if (!rules.validCell(prev) || rules.blocked(prev))
                        continue;
                    const PortalStep st = stepPortal(rules, prev, dir);
                    if (!st.viaPortal && st.cell == cell) {
                        const int pid = rules.cellId(prev);
                        if (pid >= 0 && dist[static_cast<size_t>(pid)] < 0) {
                            dist[static_cast<size_t>(pid)] = d + 1;
                            queue.push_back(pid);
                        }
                    }
                }

                if (!rules.hasPortals)
                    continue;
                for (const PortalLink &link : rules.portalLinks) {
                    if (link.toMap != cell.map)
                        continue;
                    const Cell exitWall{static_cast<int16_t>(link.toMap),
                                        static_cast<int16_t>(link.toX),
                                        static_cast<int16_t>(link.toY)};
                    if (!(stepCell(exitWall, link.toNormal) == cell))
                        continue;
                    const Cell entryWall{static_cast<int16_t>(link.fromMap),
                                         static_cast<int16_t>(link.fromX),
                                         static_cast<int16_t>(link.fromY)};
                    const Cell entryWork = stepCell(entryWall, link.fromNormal);
                    if (!rules.validCell(entryWork) || rules.blocked(entryWork))
                        continue;
                    const int pid = rules.cellId(entryWork);
                    if (pid >= 0 && dist[static_cast<size_t>(pid)] < 0) {
                        dist[static_cast<size_t>(pid)] = d + 1;
                        queue.push_back(pid);
                    }
                }
            }
            return dist;
        }

        /** 判断格位是否位于任一传送门工作面附近（消融时跳过以避免破坏传送门结构） */
        std::vector<uint8_t> buildPortalProtectedMask(const RuleSet &rules) {
            std::vector<uint8_t> mask(static_cast<size_t>(rules.totalCells), 0);
            for (const PortalLink &link : rules.portalLinks) {
                const Cell fromWall{static_cast<int16_t>(link.fromMap),
                                    static_cast<int16_t>(link.fromX),
                                    static_cast<int16_t>(link.fromY)};
                const Cell fromWork = stepCell(fromWall, link.fromNormal);
                const int fcid = rules.cellId(fromWork);
                if (fcid >= 0)
                    mask[static_cast<size_t>(fcid)] = 1;

                const Cell toWall{static_cast<int16_t>(link.toMap),
                                  static_cast<int16_t>(link.toX),
                                  static_cast<int16_t>(link.toY)};
                const Cell toWork = stepCell(toWall, link.toNormal);
                const int tcid = rules.cellId(toWork);
                if (tcid >= 0)
                    mask[static_cast<size_t>(tcid)] = 1;
            }
            return mask;
        }

        /** 实体跨角色复用位定义 */
        enum EntityRoleBit : uint32_t {
            RoleMoved = 1u << 0,
            RolePushed = 1u << 1,
            RolePlate = 1u << 2,
            RoleSwitch = 1u << 3,
            RolePortal = 1u << 4,
            RoleContainer = 1u << 5,
            RoleConveyor = 1u << 6,
            RoleKeyLatch = 1u << 7,
            RoleCut = 1u << 8,
            RoleFlag = 1u << 9,
            RoleAperture = 1u << 10,
        };

        /** 判断单步位移是否经过传送门（检查四个方向之一通过 portal 直达） */
        bool steppedViaPortal(const RuleSet &rules, const Cell &from,
                              const Cell &to) {
            if (!rules.hasPortals)
                return false;
            constexpr Direction kDirs[4] = {Direction::North, Direction::East,
                                            Direction::South, Direction::West};
            for (Direction d : kDirs) {
                const PortalStep st = stepPortal(rules, from, d);
                if (st.viaPortal && st.cell == to)
                    return true;
            }
            return false;
        }

        /** 回放一条规范移动序列并记录每回合状态、帧列表与是否通关 */
        struct ReplayTrace {
            bool valid = false;
            bool solved = false;
            std::vector<World> states;
            std::vector<TurnResult> turns;
            std::vector<std::vector<World>> framesPerTurn;
        };

        ReplayTrace replayMoves(const RuleSet &rules,
                                const std::string &moves) {
            ReplayTrace trace;
            TurnScratch scratch;
            scratch.trackLoopWin = true;

            World cur = World::initial(rules);
            trace.states.push_back(cur);
            bool lastLooped = false;
            bool lastLoopSolved = false;

            for (char ch : moves) {
                Direction dir = Direction::North;
                if (!parseMoveChar(ch, dir))
                    return trace;

                std::vector<World> frames;
                FrameObserver obs = [&frames](const World &frame) {
                    frames.push_back(frame);
                };
                World next = cur;
                const TurnResult tr = runTurn(rules, next, dir, scratch, &obs);
                if (tr.frames == 0)
                    return trace;

                trace.turns.push_back(tr);
                trace.framesPerTurn.push_back(std::move(frames));
                trace.states.push_back(next);
                cur = next;
                lastLooped = hasRealCycle(tr);
                lastLoopSolved = tr.loopSolved;
            }

            trace.valid = true;
            if (lastLooped) {
                trace.solved = lastLoopSolved;
            } else {
                trace.solved = isSolved(rules, cur, false);
            }
            return trace;
        }

        /**
         * 计算终局反图漏斗（基于 v2 精确反图做深度受限反向 BFS）
         * @description
         * 对真循环终局，多帧传送带闭环本身是一个吸引域，直接从 S_L 反推会把大量相位落后态算成前驱；
         * 因此先从 (S_L, true) 统计原始吸引域前驱数与不同玩家点火位组合数，再从点火前态 S_{L-1}
         * 做单帧玩家决策漏斗（maxConveyorFrames = 0），如实区分「紧致点火」与「宽松套路」。
         */
        void computeReverseFunnel(const RuleSet &rules, const World &goalWorld,
                                  const World *preGoalWorld, bool goalLooped,
                                  bool lastStepMapCut,
                                  const AnalyzeOptions &options,
                                  LevelAnalysis &out) {
            out.reverseDepthRequested = options.reverseDepth;
            if (options.reverseDepth <= 0)
                return;
            if (lastStepMapCut) {
                out.funnelSkippedMapCut = true;
                return;
            }

            const int words = rules.layout.wordCount;
            TurnScratch scratch;
            constexpr Direction kDirs[4] = {Direction::North, Direction::East,
                                            Direction::South, Direction::West};

            World funnelRoot = goalWorld;
            bool funnelRootLooped = goalLooped;
            int funnelMaxConveyor = 32;

            if (goalLooped && preGoalWorld != nullptr) {
                out.funnelFromPreLoop = true;
                ReverseOptions basinOpt;
                basinOpt.maxCandidates = options.reverseMaxCandidates;
                basinOpt.includeEntityCut = true;
                basinOpt.maxCutEntities = 2;
                basinOpt.maxConveyorFrames = 32;

                std::unordered_set<Key, KeyHash, KeyEq> basinSeen(
                    64, KeyHash{words}, KeyEq{words});
                std::unordered_set<uint64_t> playerTuples;
                for (Direction dir : kDirs) {
                    const PredecessorResult res = predecessors(
                        rules, goalWorld, true, dir, scratch, basinOpt);
                    for (const World &pred : res.predecessors) {
                        if (!basinSeen.insert(packKey(rules, pred)).second)
                            continue;
                        uint64_t h = 1469598103934665603ULL;
                        for (int slot : rules.playerSlots) {
                            const int cid = pred.visible(rules, slot)
                                                ? rules.cellId(pred.cell[slot])
                                                : -2;
                            h ^= static_cast<uint64_t>(cid + 3);
                            h *= 1099511628211ULL;
                        }
                        playerTuples.insert(h);
                    }
                }
                out.loopBasinPredecessors1 = basinSeen.size();
                out.loopIgnitionPlayers = playerTuples.size();

                funnelRoot = *preGoalWorld;
                funnelRootLooped = false;
                funnelMaxConveyor = 0;
            }

            const Key rootKey = packKey(rules, funnelRoot);
            std::unordered_set<Key, KeyHash, KeyEq> seen(
                64, KeyHash{words}, KeyEq{words});
            seen.insert(rootKey);

            struct Node {
                World world;
                bool looped = false;
                int depth = 0;
            };
            std::vector<Node> frontier;
            frontier.push_back(Node{funnelRoot, funnelRootLooped, 0});

            ReverseOptions revOpt;
            revOpt.maxCandidates = options.reverseMaxCandidates;
            revOpt.includeEntityCut = true;
            revOpt.maxCutEntities = 2;
            revOpt.maxConveyorFrames = funnelMaxConveyor;

            size_t prevCompleteSum = 0;
            int prevCompleteDepth = 0;

            for (int depth = 1; depth <= options.reverseDepth; ++depth) {
                std::vector<Node> nextFrontier;
                bool layerTruncated = false;

                for (const Node &cur : frontier) {
                    for (Direction dir : kDirs) {
                        const PredecessorResult res = predecessors(
                            rules, cur.world, cur.looped, dir, scratch, revOpt);
                        if (res.truncated)
                            layerTruncated = true;
                        for (const World &pred : res.predecessors) {
                            const Key pk = packKey(rules, pred);
                            if (seen.insert(pk).second) {
                                if (seen.size() - 1 >
                                    options.maxReverseStates) {
                                    layerTruncated = true;
                                    break;
                                }
                                nextFrontier.push_back(Node{pred, false, depth});
                            }
                        }
                        if (seen.size() - 1 >= options.maxReverseStates) {
                            layerTruncated = true;
                            break;
                        }
                    }
                    if (seen.size() - 1 >= options.maxReverseStates)
                        break;
                }

                if (layerTruncated)
                    out.funnelTruncated = true;
                out.reverseLayerCounts.push_back(nextFrontier.size());
                out.reverseDepthReached = depth;
                if (!layerTruncated) {
                    prevCompleteSum = seen.size() - 1;
                    prevCompleteDepth = depth;
                }
                if (nextFrontier.empty())
                    break;
                frontier = std::move(nextFrontier);
                if (out.funnelTruncated &&
                    seen.size() - 1 >= options.maxReverseStates) {
                    break;
                }
            }

            if (!out.reverseLayerCounts.empty())
                out.predecessors1 = out.reverseLayerCounts[0];
            size_t sum = 0;
            for (size_t c : out.reverseLayerCounts)
                sum += c;
            out.reverseTotalStates = sum;

            int forced = 0;
            for (size_t c : out.reverseLayerCounts) {
                if (c == 1)
                    ++forced;
                else
                    break;
            }
            out.forcedTailSteps = forced;

            if (out.reverseDepthReached > 0) {
                const double brAll = std::pow(
                    static_cast<double>(std::max<size_t>(1, sum)),
                    1.0 / static_cast<double>(out.reverseDepthReached));
                double br = brAll;
                // 若末层在中途被状态上限截断，取完整层分支率与全层分支率的较大值，避免人为压低发散度
                if (out.funnelTruncated && prevCompleteDepth > 0 &&
                    prevCompleteDepth < out.reverseDepthReached) {
                    const double brComplete = std::pow(
                        static_cast<double>(
                            std::max<size_t>(1, prevCompleteSum)),
                        1.0 / static_cast<double>(prevCompleteDepth));
                    br = std::max(br, brComplete);
                }
                out.reverseBranching = br;
            }
        }

        /** 执行可选未踏足地板格逐格封墙消融体检 */
        void runTileAblation(const LevelData &level, const RuleSet &rules,
                             const std::vector<uint8_t> &visitedCellMask,
                             const AnalyzeOptions &options,
                             LevelAnalysis &out) {
            out.ablationRan = true;
            const bool useExactBfs =
                out.optimalKnown &&
                out.bfsVisited <= options.maxExactAblationVisited;
            out.ablationMode = useExactBfs ? "exact-bfs" : "replay";

            std::vector<uint8_t> staticProtected =
                buildPortalProtectedMask(rules);
            const World initWorld = World::initial(rules);
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                const int cid = rules.cellId(initWorld.cell[slot]);
                if (cid >= 0)
                    staticProtected[static_cast<size_t>(cid)] = 1;
            }
            for (int slot : rules.staticSlots) {
                const int cid =
                    rules.cellId(rules.entities[static_cast<size_t>(slot)].home);
                if (cid >= 0)
                    staticProtected[static_cast<size_t>(cid)] = 1;
            }

            SearchOptions ablateSearch;
            ablateSearch.maxDepth = out.length;
            ablateSearch.maxStates =
                std::max<size_t>(out.bfsVisited * 2 + 10000, 100000);
            ablateSearch.threads = options.threads;
            ablateSearch.timeoutSeconds =
                options.timeoutSeconds > 0.0
                    ? std::min(options.timeoutSeconds, 2.0)
                    : 2.0;

            for (int m = 0; m < rules.declaredMapCount; ++m) {
                const MapInfo &mi = rules.maps[static_cast<size_t>(m)];
                for (int y = 0; y < mi.height; ++y) {
                    for (int x = 0; x < mi.width; ++x) {
                        const Cell cell{static_cast<int16_t>(m),
                                        static_cast<int16_t>(x),
                                        static_cast<int16_t>(y)};
                        if (rules.blocked(cell))
                            continue;
                        const int cid = rules.cellId(cell);
                        if (cid < 0)
                            continue;
                        if (visitedCellMask[static_cast<size_t>(cid)] != 0)
                            continue;
                        if (staticProtected[static_cast<size_t>(cid)] != 0)
                            continue;

                        ++out.ablationTested;
                        LevelData mod = level;
                        mod.maps[static_cast<size_t>(m)]
                            .tiles[static_cast<size_t>(y)]
                                  [static_cast<size_t>(x)] = 'W';

                        RuleSet modRules;
                        try {
                            modRules = RuleSet::fromLevel(mod);
                        } catch (const std::exception &) {
                            continue;
                        }
                        bool redundant = false;
                        if (useExactBfs) {
                            Solver modSolver(modRules);
                            const SearchResult sr =
                                modSolver.solve(ablateSearch);
                            if (sr.solved && sr.length == out.length)
                                redundant = true;
                        } else {
                            const ReplayTrace rt =
                                replayMoves(modRules, out.moves);
                            if (rt.valid && rt.solved)
                                redundant = true;
                        }

                        if (redundant) {
                            ++out.redundantCount;
                            out.redundantCells.push_back(
                                mi.id + "(" + std::to_string(x) + "," +
                                std::to_string(y) + ")");
                        }
                    }
                }
            }

            if (out.floorCells > 0) {
                out.redundantRatio = static_cast<double>(out.redundantCount) /
                                     static_cast<double>(out.floorCells);
            }
        }

        /**
         * 将声明地图上的未踏足地板划分为健康留白与孤立/纵深废区
         * @description
         * 从已踏足格出发在可走地板上做多源 4 邻域 BFS，再按 4 连通分解未踏足格：
         * 完全不可达、窄口死房（4+ 格且仅 1 格邻接活跃区）或纵深荒地（4+ 格块内距活跃区 >= 3 步）
         * 归为孤立废区；已被使用的静态机关所在格不记为废区；其余记为健康留白，构成留白指数。
         */
        void computeWhitespaceMetrics(
            const RuleSet &rules, const std::vector<uint8_t> &visitedCellMask,
            const std::vector<uint8_t> &usedStaticSlot, LevelAnalysis &out) {
            const int totalCells = rules.totalCells;
            if (totalCells <= 0 || out.floorCells <= 0)
                return;

            constexpr int kDx[4] = {0, 1, 0, -1};
            constexpr int kDy[4] = {-1, 0, 1, 0};

            std::vector<uint8_t> usedStaticCell(static_cast<size_t>(totalCells),
                                                0);
            const auto markUsedSlots = [&](const std::vector<int> &slots) {
                for (int slot : slots) {
                    if (usedStaticSlot[static_cast<size_t>(slot)] == 0)
                        continue;
                    const Cell &home =
                        rules.entities[static_cast<size_t>(slot)].home;
                    if (home.map < 0 || home.map >= rules.declaredMapCount)
                        continue;
                    const int cid = rules.cellId(home);
                    if (cid >= 0)
                        usedStaticCell[static_cast<size_t>(cid)] = 1;
                }
            };
            markUsedSlots(rules.switchSlots);
            markUsedSlots(rules.lampSlots);
            markUsedSlots(rules.plateSlots);
            markUsedSlots(rules.doorSlots);
            markUsedSlots(rules.keyholeSlots);
            markUsedSlots(rules.conveyorSlots);

            // 1. 多源 BFS：计算每个声明地图地板格到最近活跃格的 4 邻域步行距离
            std::vector<int> dist(static_cast<size_t>(totalCells), -1);
            std::vector<int> q;
            q.reserve(static_cast<size_t>(out.floorCells));

            for (int m = 0; m < rules.declaredMapCount; ++m) {
                const MapInfo &mi = rules.maps[static_cast<size_t>(m)];
                for (int y = 0; y < mi.height; ++y) {
                    for (int x = 0; x < mi.width; ++x) {
                        const Cell c{static_cast<int16_t>(m),
                                     static_cast<int16_t>(x),
                                     static_cast<int16_t>(y)};
                        if (rules.blocked(c))
                            continue;
                        const int cid = rules.cellId(c);
                        if (cid >= 0 &&
                            visitedCellMask[static_cast<size_t>(cid)] != 0) {
                            dist[static_cast<size_t>(cid)] = 0;
                            q.push_back(cid);
                        }
                    }
                }
            }

            for (size_t head = 0; head < q.size(); ++head) {
                const int cid = q[head];
                const int d = dist[static_cast<size_t>(cid)];
                const Cell cell = rules.cellById[static_cast<size_t>(cid)];
                for (int dir = 0; dir < 4; ++dir) {
                    const Cell nb{cell.map,
                                  static_cast<int16_t>(cell.x + kDx[dir]),
                                  static_cast<int16_t>(cell.y + kDy[dir])};
                    if (!rules.validCell(nb) || rules.blocked(nb))
                        continue;
                    const int ncid = rules.cellId(nb);
                    if (ncid >= 0 && dist[static_cast<size_t>(ncid)] < 0) {
                        dist[static_cast<size_t>(ncid)] = d + 1;
                        q.push_back(ncid);
                    }
                }
            }

            // 2. 分解未踏足地板的 4 连通块，按开口宽度与纵深划分健康留白与孤立废区
            std::vector<uint8_t> compSeen(static_cast<size_t>(totalCells), 0);
            std::vector<int> comp;

            for (int m = 0; m < rules.declaredMapCount; ++m) {
                const MapInfo &mi = rules.maps[static_cast<size_t>(m)];
                for (int y = 0; y < mi.height; ++y) {
                    for (int x = 0; x < mi.width; ++x) {
                        const Cell start{static_cast<int16_t>(m),
                                         static_cast<int16_t>(x),
                                         static_cast<int16_t>(y)};
                        if (rules.blocked(start))
                            continue;
                        const int startId = rules.cellId(start);
                        if (startId < 0 ||
                            visitedCellMask[static_cast<size_t>(startId)] !=
                                0 ||
                            compSeen[static_cast<size_t>(startId)] != 0) {
                            continue;
                        }

                        comp.clear();
                        compSeen[static_cast<size_t>(startId)] = 1;
                        comp.push_back(startId);
                        int touchCount = 0;

                        for (size_t head = 0; head < comp.size(); ++head) {
                            const int cid = comp[head];
                            if (dist[static_cast<size_t>(cid)] == 1)
                                ++touchCount;
                            const Cell cell =
                                rules.cellById[static_cast<size_t>(cid)];
                            for (int dir = 0; dir < 4; ++dir) {
                                const Cell nb{
                                    cell.map,
                                    static_cast<int16_t>(cell.x + kDx[dir]),
                                    static_cast<int16_t>(cell.y + kDy[dir])};
                                if (!rules.validCell(nb) || rules.blocked(nb))
                                    continue;
                                const int ncid = rules.cellId(nb);
                                if (ncid < 0 ||
                                    visitedCellMask[static_cast<size_t>(ncid)] !=
                                        0 ||
                                    compSeen[static_cast<size_t>(ncid)] != 0) {
                                    continue;
                                }
                                compSeen[static_cast<size_t>(ncid)] = 1;
                                comp.push_back(ncid);
                            }
                        }

                        const int compSize = static_cast<int>(comp.size());
                        const bool disconnected = (touchCount == 0);
                        const bool narrowAlcove =
                            (compSize >= 4 && touchCount == 1);
                        bool hasDeadInComp = false;

                        for (int cid : comp) {
                            const bool deepUnused =
                                (compSize >= 4 &&
                                 dist[static_cast<size_t>(cid)] >= 3);
                            const bool isUsedStatic =
                                usedStaticCell[static_cast<size_t>(cid)] != 0;
                            if (!isUsedStatic &&
                                (disconnected || narrowAlcove || deepUnused)) {
                                ++out.deadPocketCells;
                                hasDeadInComp = true;
                            } else {
                                ++out.breathingCells;
                            }
                        }
                        if (hasDeadInComp)
                            ++out.deadPocketCount;
                    }
                }
            }

            out.whitespaceIndex = static_cast<double>(out.breathingCells) /
                                  static_cast<double>(out.floorCells);
            out.deadPocketRatio = static_cast<double>(out.deadPocketCells) /
                                  static_cast<double>(out.floorCells);
        }

        /** 按 5×20 透明加权公式计算综合参考分，并生成告警与亮点标签 */
        void computeScoresAndTags(LevelAnalysis &out) {
            // 1. 信息密度（0..20）：健康留白按轻权折算，孤立废区全额计入，避免诱导锯齿墙
            const double effectiveFloor =
                static_cast<double>(out.visitedFloorCells +
                                    out.deadPocketCells) +
                0.35 * static_cast<double>(out.breathingCells);
            const double effectiveStepsPerFloor =
                effectiveFloor > 0.0
                    ? static_cast<double>(out.length) / effectiveFloor
                    : 0.0;
            const double nonDeadRatio = 1.0 - out.deadPocketRatio;
            const double densityScore =
                clamp01(effectiveStepsPerFloor / 0.80) * 10.0 +
                clamp01(out.stepsPerEntity / 6.0) * 6.0 +
                clamp01(nonDeadRatio / 0.85) * 4.0;

            // 2. 咽喉与解窄度（0..20）
            double bottleneckScore = 0.0;
            if (out.dagKnown) {
                double narrowPart = 0.0;
                if (out.solutionCount <= 1)
                    narrowPart = 10.0;
                else if (out.solutionCount <= 4)
                    narrowPart = 8.0;
                else if (out.solutionCount <= 16)
                    narrowPart = 5.5;
                else if (out.solutionCount <= 64)
                    narrowPart = 3.0;
                else
                    narrowPart = 1.0;
                const double chokePart = clamp01(out.chokeRatio / 0.40) * 10.0;
                bottleneckScore = narrowPart + chokePart;
            } else {
                // 未完整展开 DAG 时，按终局反向收敛度与解深度保守估算
                const double depthPart =
                    clamp01(static_cast<double>(out.length) / 35.0) * 8.0;
                const double brCap = out.funnelFromPreLoop ? 3.8 : 4.5;
                const double brSpan = out.funnelFromPreLoop ? 2.0 : 2.5;
                const double funnelPart =
                    out.funnelSkippedMapCut
                        ? 6.0
                        : clamp01((brCap - out.reverseBranching) / brSpan) *
                              10.0;
                bottleneckScore = depthPart + funnelPart;
            }

            // 3. 终局收口度（0..20）
            double endgameScore = 0.0;
            if (out.reverseDepthRequested <= 0) {
                endgameScore = 10.0;
            } else if (out.funnelSkippedMapCut) {
                endgameScore = 15.0;
            } else if (out.funnelFromPreLoop) {
                double ignitionPart = 0.5;
                if (out.loopIgnitionPlayers <= 1)
                    ignitionPart = 8.0;
                else if (out.loopIgnitionPlayers == 2)
                    ignitionPart = 7.0;
                else if (out.loopIgnitionPlayers == 3)
                    ignitionPart = 5.5;
                else if (out.loopIgnitionPlayers == 4)
                    ignitionPart = 3.5;
                else if (out.loopIgnitionPlayers == 5)
                    ignitionPart = 2.0;

                const double branchPart =
                    clamp01((3.8 - out.reverseBranching) / 2.0) * 9.0;
                const double tailBonus =
                    clamp01(static_cast<double>(out.forcedTailSteps) / 3.0) *
                    3.0;
                endgameScore = ignitionPart + branchPart + tailBonus;
            } else {
                double entryPart = 0.0;
                if (out.predecessors1 <= 1)
                    entryPart = 8.0;
                else if (out.predecessors1 <= 3)
                    entryPart = 6.5;
                else if (out.predecessors1 <= 6)
                    entryPart = 4.5;
                else if (out.predecessors1 <= 12)
                    entryPart = 2.5;
                else
                    entryPart = 0.5;

                const double branchPart =
                    clamp01((4.2 - out.reverseBranching) / 2.4) * 9.0;
                const double tailBonus =
                    clamp01(static_cast<double>(out.forcedTailSteps) / 3.0) *
                    3.0;
                endgameScore = entryPart + branchPart + tailBonus;
            }

            // 4. 深度与元件复用（0..20，真循环不白送额外加分，全凭实质回撤与复用拿分）
            const double pushPart = clamp01(out.pushRatio / 0.55) * 6.0;
            const double detourSignal =
                static_cast<double>(out.goalDetours) +
                static_cast<double>(out.flagVacates) * 2.0 +
                static_cast<double>(out.containerTransfers) * 0.5 +
                static_cast<double>(out.portalCrossings) * 0.5;
            const double detourPart = clamp01(detourSignal / 6.0) * 6.0;
            const double reusePart =
                clamp01(static_cast<double>(out.extraEntityRoles) /
                        static_cast<double>(std::max(1, out.dynamicEntities) *
                                            2)) *
                4.0;
            const double mechPart = clamp01(out.mechanismUtilization) * 4.0;
            const double depthReuseScore =
                pushPart + detourPart + reusePart + mechPart;

            // 5. 操作干净度（0..20）：仅惩罚无效长赶路与孤立废区，宽容短步与健康留白
            double clean = 20.0;
            if (out.tediumRatio > 0.12)
                clean -= clamp01((out.tediumRatio - 0.12) / 0.33) * 8.0;
            const int runExcess =
                std::max(out.maxUnisonRun - 3, out.maxStraightRun - 5);
            if (runExcess > 0)
                clean -= clamp01(static_cast<double>(runExcess) / 5.0) * 4.0;
            if (out.deadPocketRatio > 0.15)
                clean -= clamp01((out.deadPocketRatio - 0.15) / 0.35) * 4.0;
            if (out.ablationRan && out.redundantRatio > 0.25)
                clean -= clamp01((out.redundantRatio - 0.25) / 0.35) * 4.0;
            if (out.totalMechanisms > out.usedMechanisms) {
                const double unusedFrac =
                    static_cast<double>(out.totalMechanisms -
                                        out.usedMechanisms) /
                    static_cast<double>(out.totalMechanisms);
                clean -= clamp01(unusedFrac) * 4.0;
            }
            const double cleanlinessScore = std::max(0.0, clean);

            out.score.density = round1(densityScore);
            out.score.bottleneck = round1(bottleneckScore);
            out.score.endgame = round1(endgameScore);
            out.score.depthReuse = round1(depthReuseScore);
            out.score.cleanliness = round1(cleanlinessScore);
            out.score.total = round1(densityScore + bottleneckScore +
                                     endgameScore + depthReuseScore +
                                     cleanlinessScore);

            // 告警标签（定位具体结构病灶）
            if (!out.optimalKnown) {
                out.warnings.push_back(
                    AnalyzeTag{"SOLVER_FALLBACK",
                               "未完成全量 BFS，基于给定路径估算",
                               "BFS incomplete; analyzed from witness"});
            }
            if (out.ablationRan && out.redundantRatio >= 0.25 &&
                out.redundantCount >= 3) {
                out.warnings.push_back(AnalyzeTag{
                    "DEAD_SPACE",
                    "存在较多冗余废格（" + std::to_string(out.redundantCount) +
                        " 格）",
                    "redundant floor tiles (" +
                        std::to_string(out.redundantCount) + ")"});
            } else if (out.deadPocketRatio >= 0.25 &&
                       out.deadPocketCells >= 5) {
                out.warnings.push_back(AnalyzeTag{
                    "DEAD_SPACE",
                    "存在孤立/纵深废区（" +
                        std::to_string(out.deadPocketCells) + " 格，" +
                        std::to_string(static_cast<int>(
                            std::round(out.deadPocketRatio * 100.0))) +
                        "%）",
                    "isolated/deep dead zone (" +
                        std::to_string(out.deadPocketCells) + " tiles, " +
                        std::to_string(static_cast<int>(
                            std::round(out.deadPocketRatio * 100.0))) +
                        "%)"});
            }
            if (out.totalMechanisms > out.usedMechanisms) {
                const int unused = out.totalMechanisms - out.usedMechanisms;
                out.warnings.push_back(AnalyzeTag{
                    "UNUSED_MECHANISM",
                    "存在未触发机关（" + std::to_string(unused) + " 个）",
                    "unused mechanisms (" + std::to_string(unused) + ")"});
            }
            if (out.tediumRatio >= 0.25 || out.maxUnisonRun >= 5 ||
                out.maxStraightRun >= 7) {
                out.warnings.push_back(AnalyzeTag{
                    "HIGH_TEDIUM",
                    "无效长赶路偏多（无效赶路 " +
                        std::to_string(static_cast<int>(
                            std::round(out.tediumRatio * 100.0))) +
                        "%，最长齐步 " + std::to_string(out.maxUnisonRun) +
                        " 步）",
                    "high hallway tedium (" +
                        std::to_string(static_cast<int>(
                            std::round(out.tediumRatio * 100.0))) +
                        "%, max unison run " +
                        std::to_string(out.maxUnisonRun) + ")"});
            }
            if (out.reverseDepthReached > 0 && !out.funnelSkippedMapCut) {
                if (out.funnelFromPreLoop) {
                    if (out.loopIgnitionPlayers >= 6 ||
                        out.reverseBranching >= 3.4) {
                        out.warnings.push_back(AnalyzeTag{
                            "LOOSE_ENDGAME",
                            "真循环点火前终局偏松（点火位 " +
                                std::to_string(out.loopIgnitionPlayers) +
                                " 种，分支 " +
                                std::to_string(
                                    static_cast<int>(
                                        std::round(out.reverseBranching *
                                                   10.0)) /
                                    10) +
                                "." +
                                std::to_string(
                                    static_cast<int>(
                                        std::round(out.reverseBranching *
                                                   10.0)) %
                                    10) +
                                "）",
                            "loose pre-loop endgame (" +
                                std::to_string(out.loopIgnitionPlayers) +
                                " ignition spots)"});
                    }
                } else if (out.predecessors1 >= 12 ||
                           out.reverseBranching >= 4.0) {
                    out.warnings.push_back(AnalyzeTag{
                        "LOOSE_ENDGAME",
                        "终局收口偏松（1 步前驱 " +
                            std::to_string(out.predecessors1) + " 个）",
                        "loose endgame (" +
                            std::to_string(out.predecessors1) +
                            " 1-step preds)"});
                }
            }
            if (out.dagKnown && out.solutionCount >= 64 &&
                out.chokeRatio < 0.15) {
                out.warnings.push_back(AnalyzeTag{
                    "WIDE_SOLUTIONS",
                    "最短解路径过宽（" + std::to_string(out.solutionCount) +
                        (out.solutionsTruncated ? "+" : "") + " 条）",
                    "wide solution space (" +
                        std::to_string(out.solutionCount) +
                        (out.solutionsTruncated ? "+" : "") + ")"});
            }
            if (out.floorCells >= 30 && out.stepsPerFloor < 0.35 &&
                out.deadPocketRatio >= 0.20) {
                out.warnings.push_back(AnalyzeTag{
                    "LOW_DENSITY", "地图偏大而步数偏短（信息密度低）",
                    "large board with low step density"});
            }
            if (out.cheeseAudit.analyzed &&
                out.cheeseAudit.lowCostBypassCount > 0) {
                const size_t lowCount = std::min(
                    static_cast<size_t>(out.cheeseAudit.lowCostBypassCount),
                    out.cheeseAudit.bypasses.size());
                std::vector<const BypassItem *> ordered;
                ordered.reserve(lowCount);
                for (size_t i = 0; i < lowCount; ++i) {
                    if (out.cheeseAudit.bypasses[i].kind != "door")
                        ordered.push_back(&out.cheeseAudit.bypasses[i]);
                }
                for (size_t i = 0; i < lowCount; ++i) {
                    if (out.cheeseAudit.bypasses[i].kind == "door")
                        ordered.push_back(&out.cheeseAudit.bypasses[i]);
                }
                std::string zhList;
                std::string enList;
                const size_t show = std::min<size_t>(ordered.size(), 3);
                for (size_t i = 0; i < show; ++i) {
                    if (i > 0) {
                        zhList += ", ";
                        enList += ", ";
                    }
                    zhList += ordered[i]->id + " +" +
                              std::to_string(ordered[i]->delta) + "步";
                    enList += ordered[i]->id + " +" +
                              std::to_string(ordered[i]->delta);
                }
                out.warnings.push_back(AnalyzeTag{
                    "SUBOPTIMAL_CHEESE",
                    "存在低代价次优绕过（" + zhList + "）",
                    "low-cost suboptimal bypass (" + enList + ")"});
            }

            // 亮点标签
            if (out.dagKnown && out.chokePoints >= 3 &&
                out.chokeRatio >= 0.35) {
                out.highlights.push_back(AnalyzeTag{
                    "RAZOR_CHOKE",
                    "强咽喉链（" + std::to_string(out.chokePoints) +
                        " 个必经状态）",
                    "strong choke chain (" + std::to_string(out.chokePoints) +
                        " forced states)"});
            }
            if (out.reverseDepthReached > 0 && !out.funnelSkippedMapCut) {
                const bool tight =
                    out.funnelFromPreLoop
                        ? (out.loopIgnitionPlayers <= 2 &&
                           out.reverseBranching <= 2.3)
                        : (out.predecessors1 <= 2 &&
                           out.reverseBranching <= 2.3);
                if (tight) {
                    out.highlights.push_back(AnalyzeTag{
                        "TIGHT_ENDGAME", "终局严丝合缝",
                        "razor-tight endgame"});
                }
            }
            if (out.stepsPerFloor >= 0.70 && out.length >= 15) {
                out.highlights.push_back(AnalyzeTag{
                    "HIGH_DENSITY", "高信息密度", "high information density"});
            }
            if (out.multiRoleEntities >= 2 &&
                out.mechanismUtilization >= 0.99 && out.totalMechanisms > 0) {
                out.highlights.push_back(AnalyzeTag{
                    "HIGH_REUSE", "高元件复用与零闲置",
                    "high object reuse & zero clutter"});
            }
            if (out.goalDetours >= 3 || out.flagVacates >= 1) {
                out.highlights.push_back(AnalyzeTag{
                    "COUNTER_INTUITIVE", "强反直觉回撤",
                    "strong counter-intuitive detours"});
            }
            if (out.loopTriggered) {
                out.highlights.push_back(AnalyzeTag{
                    "SPECTACLE_LOOP", "真循环收尾演出", "real-loop finale"});
            }
        }

        /** 统计当前世界满足的条件进度（satisfied, total） */
        std::pair<int, int> conditionProgress(const RuleSet &rules,
                                              const World &world) {
            int satisfied = 0;
            int total = 0;
            for (const RuleSet::Condition &cond : rules.conditions) {
                const ConditionStatus st =
                    evaluateCondition(rules, world, cond, false);
                satisfied += st.satisfied;
                total += st.total;
            }
            return {satisfied, total};
        }

        /** 计算模拟直觉玩家的启发代价（越低越具诱惑力） */
        int intuitionCost(const RuleSet &rules, const Heuristic &heur,
                          const World &world) {
            const auto [sat, tot] = conditionProgress(rules, world);
            return 3 * (tot - sat) + heur.estimate(world);
        }

        /** 计算无死锁短路的视觉直觉势能（供全图直觉探索与拟人模拟共用） */
        int visualIntuitionCost(const RuleSet &rules, const Heuristic &heur,
                                const World &world) {
            const auto [sat, tot] = conditionProgress(rules, world);
            return 2 * (tot - sat) + heur.estimateVisual(world);
        }

        /** 次优逃课审计对象定义（单关最多绑定 32 位边事件掩码） */
        struct AuditItem {
            enum class Kind : uint8_t {
                Switch,
                Plate,
                Keyhole,
                Door,
                Portal,
                Container,
                AuxDynamic,
                FlagVacate,
            };

            Kind kind = Kind::Switch;
            std::string id;
            std::string kindName;
            int slot = -1;
            int targetMap = -1;
            Cell workA{};
            Cell workB{};
        };

        /** 判断某压力板在当前帧是否被任意可见动态实体踩住 */
        bool isPlatePressed(const RuleSet &rules, const World &world,
                            int plateSlot) {
            if (!world.visible(rules, plateSlot))
                return false;
            const Cell &pc = world.cell[plateSlot];
            for (int slot : rules.dynamicSlots) {
                if (world.visible(rules, slot) && world.cell[slot] == pc)
                    return true;
            }
            return false;
        }

        /** 判断单帧内门格是否发生物理交互（实体新踏入门格或实体在门格被切割） */
        bool doorPhysicallyUsed(const RuleSet &rules, const World &before,
                                const World &after, int doorSlot) {
            const bool visBefore = before.visible(rules, doorSlot);
            const bool visAfter = after.visible(rules, doorSlot);
            for (int slot : rules.dynamicSlots) {
                const bool aliveBefore = ((before.alive >> slot) & 1) != 0;
                const bool aliveAfter = ((after.alive >> slot) & 1) != 0;
                if (aliveBefore && !aliveAfter && visBefore &&
                    before.cell[doorSlot] == before.cell[slot]) {
                    return true;
                }
                if (visAfter && after.visible(rules, slot) &&
                    after.cell[slot] == after.cell[doorSlot]) {
                    const bool wasOnDoor =
                        visBefore && before.visible(rules, slot) &&
                        before.cell[slot] == before.cell[doorSlot];
                    if (!wasOnDoor)
                        return true;
                }
            }
            return false;
        }

        /** 判断单帧内动态实体是否真正穿越了指定传送门对（含直穿、出容器直穿与穿门进容器） */
        bool entityCrossedPortalPair(const RuleSet &rules, const World &before,
                                     const World &after, int slot,
                                     const Cell &workA, const Cell &workB) {
            if (!rules.hasPortals || !before.visible(rules, slot) ||
                !after.visible(rules, slot)) {
                return false;
            }
            const Cell &cb = before.cell[slot];
            const Cell &ca = after.cell[slot];
            if (cb == ca)
                return false;

            const auto matchesEnds = [&](const Cell &from, const Cell &to) {
                return ((from == workA && to == workB) ||
                        (from == workB && to == workA)) &&
                       steppedViaPortal(rules, from, to);
            };

            // 1. 直接跨传送门移动
            if (matchesEnds(cb, ca))
                return true;

            if (cb.map == ca.map)
                return false;

            // 2. 出容器经外侧传送门直落对端工作格或直入对端容器（支持多层连出）
            {
                int curMap = cb.map;
                uint32_t seenMaps = 0;
                while (curMap >= 0 &&
                       curMap < static_cast<int>(rules.maps.size()) &&
                       ((seenMaps >> static_cast<uint32_t>(curMap)) & 1) == 0) {
                    seenMaps |= uint32_t{1} << static_cast<uint32_t>(curMap);
                    int nextMap = -1;
                    for (int cSlot : rules.dynamicSlots) {
                        const EntityDef &cd =
                            rules.entities[static_cast<size_t>(cSlot)];
                        if ((!cd.isParabox && !cd.isClone) ||
                            cd.targetMap != curMap ||
                            !before.visible(rules, cSlot)) {
                            continue;
                        }
                        const Cell &pCell = before.cell[cSlot];
                        if (matchesEnds(pCell, ca))
                            return true;
                        if (pCell == workA || pCell == workB) {
                            const Cell &otherWork =
                                (pCell == workA) ? workB : workA;
                            if (steppedViaPortal(rules, pCell, otherWork)) {
                                for (int dSlot : rules.dynamicSlots) {
                                    const EntityDef &dd =
                                        rules.entities[static_cast<size_t>(
                                            dSlot)];
                                    if ((dd.isParabox || dd.isClone) &&
                                        dd.targetMap == ca.map &&
                                        after.visible(rules, dSlot) &&
                                        after.cell[dSlot] == otherWork) {
                                        return true;
                                    }
                                }
                            }
                        }
                        if (cd.isParabox && nextMap < 0)
                            nextMap = pCell.map;
                    }
                    curMap = nextMap;
                }
            }

            // 3. 穿传送门直接进入对面工作格上的静止容器
            if (cb == workA || cb == workB) {
                const Cell &otherWork = (cb == workA) ? workB : workA;
                if (steppedViaPortal(rules, cb, otherWork)) {
                    for (int cSlot : rules.dynamicSlots) {
                        const EntityDef &cd =
                            rules.entities[static_cast<size_t>(cSlot)];
                        if ((cd.isParabox || cd.isClone) &&
                            cd.targetMap == ca.map &&
                            after.visible(rules, cSlot) &&
                            after.cell[cSlot] == otherWork) {
                            return true;
                        }
                    }
                }
            }
            return false;
        }

        /** 计算单帧转移触发的逃课审计事件位图 */
        uint32_t computeFrameAuditMask(
            const RuleSet &rules, const std::vector<AuditItem> &items,
            const std::vector<std::pair<int, Cell>> &matchTargets,
            const World &before, const World &after) {
            if (items.empty())
                return 0;
            uint32_t mask = 0;
            const uint64_t latchDiff = before.latch ^ after.latch;

            for (size_t i = 0; i < items.size(); ++i) {
                const AuditItem &it = items[i];
                bool fired = false;
                switch (it.kind) {
                case AuditItem::Kind::Switch:
                    fired = ((latchDiff >> it.slot) & 1) != 0;
                    break;
                case AuditItem::Kind::Plate:
                    fired = isPlatePressed(rules, before, it.slot) !=
                            isPlatePressed(rules, after, it.slot);
                    break;
                case AuditItem::Kind::Keyhole:
                    fired = before.keyholeActive(rules, it.slot) !=
                            after.keyholeActive(rules, it.slot);
                    break;
                case AuditItem::Kind::Door:
                    fired = doorPhysicallyUsed(rules, before, after, it.slot);
                    break;
                case AuditItem::Kind::Portal:
                    for (int slot : rules.dynamicSlots) {
                        if (entityCrossedPortalPair(rules, before, after, slot,
                                                    it.workA, it.workB)) {
                            fired = true;
                            break;
                        }
                    }
                    break;
                case AuditItem::Kind::Container:
                    if (before.visible(rules, it.slot) &&
                        after.visible(rules, it.slot) &&
                        !(before.cell[it.slot] == after.cell[it.slot])) {
                        fired = true;
                    } else if (it.targetMap >= 0) {
                        for (int slot : rules.dynamicSlots) {
                            if (!before.visible(rules, slot) ||
                                !after.visible(rules, slot)) {
                                continue;
                            }
                            const int mb = before.cell[slot].map;
                            const int ma = after.cell[slot].map;
                            if (mb != ma &&
                                (mb == it.targetMap || ma == it.targetMap)) {
                                fired = true;
                                break;
                            }
                        }
                    }
                    break;
                case AuditItem::Kind::AuxDynamic: {
                    const bool aliveB = ((before.alive >> it.slot) & 1) != 0;
                    const bool aliveA = ((after.alive >> it.slot) & 1) != 0;
                    if (aliveB != aliveA) {
                        fired = true;
                    } else if (aliveB && !(before.cell[it.slot] ==
                                           after.cell[it.slot])) {
                        fired = true;
                    }
                    break;
                }
                case AuditItem::Kind::FlagVacate:
                    for (const auto &mt : matchTargets) {
                        const int subSlot = mt.first;
                        const Cell &flagCell = mt.second;
                        if (before.visible(rules, subSlot) &&
                            before.cell[subSlot] == flagCell &&
                            (!after.visible(rules, subSlot) ||
                             !(after.cell[subSlot] == flagCell))) {
                            fired = true;
                            break;
                        }
                    }
                    break;
                }
                if (fired)
                    mask |= (uint32_t{1} << static_cast<unsigned>(i));
            }
            return mask;
        }

        /** 判断单步转移是否产生了非玩家物体移动或机关状态变化 */
        bool hasActiveInteraction(const RuleSet &rules, const World &before,
                                  const World &after) {
            if (before.latch != after.latch || before.alive != after.alive ||
                before.cut != after.cut) {
                return true;
            }
            if (before.openDoors(rules) != after.openDoors(rules))
                return true;
            for (int slot : rules.dynamicSlots) {
                const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
                if (def.isPlayer)
                    continue;
                if (before.visible(rules, slot) && after.visible(rules, slot) &&
                    !(before.cell[slot] == after.cell[slot])) {
                    return true;
                }
            }
            return false;
        }

        constexpr uint32_t kGraphNoEdge = std::numeric_limits<uint32_t>::max();
        constexpr uint32_t kGraphWinTerminal =
            std::numeric_limits<uint32_t>::max() - 1;
        constexpr uint32_t kGraphDeadLoopTerminal =
            std::numeric_limits<uint32_t>::max() - 2;
        constexpr int kGraphDistInf = 1000000000;

        /** 全可达状态图与反向最短距结果（扁平开放寻址索引，零逐节点堆分配） */
        struct FullStateGraph {
            struct Node {
                Key key;
                uint32_t out[4] = {kGraphNoEdge, kGraphNoEdge, kGraphNoEdge,
                                   kGraphNoEdge};
                uint32_t edgeAudit[4] = {0, 0, 0, 0};
                uint16_t distFromStart = 0;
                int16_t phi = 0;
                bool isWin = false;
            };

            bool complete = false;
            int words = 1;
            std::vector<Node> nodes;
            std::vector<uint32_t> buckets;
            size_t bucketCount = 0;
            std::vector<int> distToWin;
            std::vector<int> sccOf;
            std::vector<uint32_t> sccSize;

            void initIndex(int wordCount, size_t initialBuckets = 1024) {
                words = wordCount;
                size_t cap = 64;
                while (cap < initialBuckets)
                    cap <<= 1;
                buckets.assign(cap, kGraphNoEdge);
                bucketCount = 0;
            }

            uint32_t findNode(const Key &key) const {
                if (buckets.empty())
                    return kGraphNoEdge;
                const size_t mask = buckets.size() - 1;
                size_t slot = static_cast<size_t>(hashKey(key, words)) & mask;
                while (true) {
                    const uint32_t id = buckets[slot];
                    if (id == kGraphNoEdge)
                        return kGraphNoEdge;
                    if (keyEquals(nodes[id].key, key, words))
                        return id;
                    slot = (slot + 1) & mask;
                }
            }

            void insertNode(const Key &key, uint32_t id) {
                if ((bucketCount + 1) * 10 >= buckets.size() * 7)
                    rehash(buckets.empty() ? 1024 : buckets.size() * 2);
                const size_t mask = buckets.size() - 1;
                size_t slot = static_cast<size_t>(hashKey(key, words)) & mask;
                while (buckets[slot] != kGraphNoEdge)
                    slot = (slot + 1) & mask;
                buckets[slot] = id;
                ++bucketCount;
            }

            void clearIndex() {
                buckets.clear();
                bucketCount = 0;
            }

        private:
            void rehash(size_t newCap) {
                std::vector<uint32_t> next(newCap, kGraphNoEdge);
                const size_t mask = newCap - 1;
                for (uint32_t id : buckets) {
                    if (id == kGraphNoEdge)
                        continue;
                    size_t slot =
                        static_cast<size_t>(hashKey(nodes[id].key, words)) &
                        mask;
                    while (next[slot] != kGraphNoEdge)
                        slot = (slot + 1) & mask;
                    next[slot] = id;
                }
                buckets = std::move(next);
            }
        };

        int16_t clampPhi16(int v) {
            if (v > 32000)
                return 32000;
            if (v < -32000)
                return -32000;
            return static_cast<int16_t>(v);
        }

        /**
         * 构建全可达状态图并执行反向最短距、延迟死锁深度与活态 SCC 缩点分析
         * @description
         * 不启用 boxSymmetry 与 DeadlockPruner，完整收录所有活态与死态；
         * 建图同时为每个节点计算无作弊视觉势能 phi，并为每条出边记录审计事件掩码；
         * 超出 maxStateGraphStates 时立即中止并标记 truncated，由调用方回退有界探测。
         */
        FullStateGraph buildStateGraphAnalysis(
            const RuleSet &rules, const ReplayTrace &trace,
            const std::vector<AuditItem> &auditItems,
            const std::vector<std::pair<int, Cell>> &matchTargets,
            const Heuristic &heur, const AnalyzeOptions &options,
            LevelAnalysis &out) {
            const int words = rules.layout.wordCount;
            FullStateGraph fg;

            StateGraphAnalysis &sg = out.stateGraph;
            if (!options.analyzeStateGraph || options.maxStateGraphStates == 0)
                return fg;
            sg.attempted = true;

            const size_t cap = options.maxStateGraphStates;
            // 正向 BFS 已开启死锁剪枝与箱子对称合并，其访问态数严格不大于完整状态图规模
            if (out.optimalKnown && out.bfsVisited > cap) {
                sg.truncated = true;
                sg.complete = false;
                sg.totalStates = cap;
                return fg;
            }

            constexpr Direction kDirs[4] = {Direction::North, Direction::East,
                                            Direction::South, Direction::West};
            TurnScratch scratch;
            scratch.trackLoopWin = rules.hasLoopCondition;

            fg.nodes.reserve(std::min<size_t>(cap, 4096));
            fg.initIndex(words, 2048);

            const World root = World::initial(rules);
            const Key rootKey = packKey(rules, root);
            const bool rootWin = isSolved(rules, root, rules.initialLooped);
            const int16_t rootPhi =
                clampPhi16(visualIntuitionCost(rules, heur, root));
            fg.nodes.push_back(FullStateGraph::Node{
                rootKey,
                {kGraphNoEdge, kGraphNoEdge, kGraphNoEdge, kGraphNoEdge},
                {0, 0, 0, 0},
                0,
                rootPhi,
                rootWin});
            fg.insertNode(rootKey, 0);

            World cur = World::initial(rules);
            World next = World::initial(rules);
            World prevFrame = World::initial(rules);
            uint32_t turnAuditMask = 0;
            const bool trackFrames =
                (rules.hasConveyors || rules.hasDoors) && !auditItems.empty();
            FrameObserver frameObs;
            if (trackFrames) {
                frameObs = [&](const World &frame) {
                    turnAuditMask |= computeFrameAuditMask(
                        rules, auditItems, matchTargets, prevFrame, frame);
                    copyWorld(rules, prevFrame, frame);
                };
            }

            bool truncated = false;
            size_t winLoopTransitions = 0;

            // 1. 正向 BFS 展开完整可达图（获胜态作为终态不再外扩）
            for (size_t u = 0; u < fg.nodes.size(); ++u) {
                if (fg.nodes[u].isWin)
                    continue;
                unpackKeyInto(rules, fg.nodes[u].key, cur);
                const uint16_t nextDist =
                    static_cast<uint16_t>(fg.nodes[u].distFromStart + 1);

                for (int d = 0; d < 4; ++d) {
                    copyWorld(rules, next, cur);
                    turnAuditMask = 0;
                    TurnResult tr;
                    if (trackFrames) {
                        copyWorld(rules, prevFrame, cur);
                        tr = runTurn(rules, next, kDirs[d], scratch, &frameObs);
                    } else {
                        tr = runTurn(rules, next, kDirs[d], scratch);
                    }
                    if (tr.frames == 0)
                        continue;
                    if (!trackFrames && !auditItems.empty()) {
                        turnAuditMask = computeFrameAuditMask(
                            rules, auditItems, matchTargets, cur, next);
                    }

                    const bool looped = hasRealCycle(tr);
                    if (looped) {
                        if (tr.loopSolved) {
                            fg.nodes[u].out[d] = kGraphWinTerminal;
                            fg.nodes[u].edgeAudit[d] = turnAuditMask;
                            ++winLoopTransitions;
                        } else {
                            fg.nodes[u].out[d] = kGraphDeadLoopTerminal;
                            fg.nodes[u].edgeAudit[d] = turnAuditMask;
                        }
                        continue;
                    }

                    const Key nk = packKey(rules, next);
                    if (keyEquals(nk, fg.nodes[u].key, words))
                        continue;

                    const uint32_t existing = fg.findNode(nk);
                    if (existing != kGraphNoEdge) {
                        fg.nodes[u].out[d] = existing;
                        fg.nodes[u].edgeAudit[d] = turnAuditMask;
                        continue;
                    }
                    if (fg.nodes.size() >= cap) {
                        truncated = true;
                        break;
                    }
                    const uint32_t vid = static_cast<uint32_t>(fg.nodes.size());
                    const bool win = isSolved(rules, next, false);
                    const int16_t nextPhi =
                        win ? int16_t{0}
                            : clampPhi16(
                                  visualIntuitionCost(rules, heur, next));
                    fg.nodes.push_back(FullStateGraph::Node{
                        nk,
                        {kGraphNoEdge, kGraphNoEdge, kGraphNoEdge,
                         kGraphNoEdge},
                        {0, 0, 0, 0},
                        nextDist,
                        nextPhi,
                        win});
                    fg.insertNode(nk, vid);
                    fg.nodes[u].out[d] = vid;
                    fg.nodes[u].edgeAudit[d] = turnAuditMask;
                }
                if (truncated)
                    break;
            }

            if (truncated) {
                sg.truncated = true;
                sg.complete = false;
                sg.totalStates = fg.nodes.size();
                fg.nodes.clear();
                fg.clearIndex();
                return fg;
            }

            const size_t N = fg.nodes.size();
            sg.complete = true;
            sg.totalStates = N;
            fg.complete = true;

            // 2. 构建 CSR 反向邻接表，从全部获胜态单次反向 BFS 标精确 distToWin
            std::vector<uint32_t> revCount(N + 1, 0);
            for (size_t u = 0; u < N; ++u) {
                for (int d = 0; d < 4; ++d) {
                    const uint32_t v = fg.nodes[u].out[d];
                    if (v < N)
                        ++revCount[v + 1];
                }
            }
            for (size_t i = 1; i <= N; ++i)
                revCount[i] += revCount[i - 1];
            std::vector<uint32_t> revEdges(revCount[N]);
            std::vector<uint32_t> revCursor = revCount;
            for (size_t u = 0; u < N; ++u) {
                for (int d = 0; d < 4; ++d) {
                    const uint32_t v = fg.nodes[u].out[d];
                    if (v < N)
                        revEdges[revCursor[v]++] = static_cast<uint32_t>(u);
                }
            }

            fg.distToWin.assign(N, kGraphDistInf);
            std::vector<uint32_t> bfsQ;
            bfsQ.reserve(N);

            // 距离 0：普通通关终态
            for (size_t u = 0; u < N; ++u) {
                if (fg.nodes[u].isWin) {
                    fg.distToWin[u] = 0;
                    bfsQ.push_back(static_cast<uint32_t>(u));
                }
            }

            // 距离 1 种子：单步触发真循环通关的点火态（在距离 0 展开后再并入保单调性）
            std::vector<uint32_t> winLoopSeeds;
            for (size_t u = 0; u < N; ++u) {
                if (fg.nodes[u].isWin)
                    continue;
                for (int d = 0; d < 4; ++d) {
                    if (fg.nodes[u].out[d] == kGraphWinTerminal) {
                        winLoopSeeds.push_back(static_cast<uint32_t>(u));
                        break;
                    }
                }
            }

            const size_t dist0End = bfsQ.size();
            size_t head = 0;
            // 先展完距离 0 层，再压入真循环距离 1 种子
            while (head < dist0End) {
                const uint32_t v = bfsQ[head++];
                for (uint32_t ei = revCount[v]; ei < revCount[v + 1]; ++ei) {
                    const uint32_t p = revEdges[ei];
                    if (fg.distToWin[p] == kGraphDistInf) {
                        fg.distToWin[p] = 1;
                        bfsQ.push_back(p);
                    }
                }
            }
            for (uint32_t u : winLoopSeeds) {
                if (fg.distToWin[u] == kGraphDistInf) {
                    fg.distToWin[u] = 1;
                    bfsQ.push_back(u);
                }
            }
            while (head < bfsQ.size()) {
                const uint32_t v = bfsQ[head++];
                const int nextD = fg.distToWin[v] + 1;
                for (uint32_t ei = revCount[v]; ei < revCount[v + 1]; ++ei) {
                    const uint32_t p = revEdges[ei];
                    if (fg.distToWin[p] == kGraphDistInf) {
                        fg.distToWin[p] = nextD;
                        bfsQ.push_back(p);
                    }
                }
            }

            // 3. 统计活态/死态/悬崖边与精确延迟死锁深度
            for (size_t u = 0; u < N; ++u) {
                if (fg.nodes[u].isWin)
                    ++sg.winStates;
                else if (fg.distToWin[u] < kGraphDistInf)
                    ++sg.liveStates;
                else
                    ++sg.deadStates;
            }
            if (sg.winStates == 0 && winLoopTransitions > 0)
                sg.winStates = winLoopTransitions;

            const size_t nonWinStates = sg.liveStates + sg.deadStates;
            sg.liveRatio = nonWinStates > 0
                               ? static_cast<double>(sg.liveStates) /
                                     static_cast<double>(nonWinStates)
                               : 1.0;

            std::vector<uint8_t> isCliffEntry(N, 0);
            for (size_t u = 0; u < N; ++u) {
                if (fg.nodes[u].isWin || fg.distToWin[u] == kGraphDistInf)
                    continue;
                for (int d = 0; d < 4; ++d) {
                    const uint32_t v = fg.nodes[u].out[d];
                    if (v == kGraphNoEdge)
                        continue;
                    ++sg.liveEdges;
                    if (v == kGraphDeadLoopTerminal) {
                        ++sg.cliffEdges;
                    } else if (v < N && fg.distToWin[v] == kGraphDistInf) {
                        ++sg.cliffEdges;
                        isCliffEntry[v] = 1;
                    }
                }
            }
            sg.cliffEdgeRatio =
                sg.liveEdges > 0
                    ? static_cast<double>(sg.cliffEdges) /
                          static_cast<double>(sg.liveEdges)
                    : 0.0;

            std::vector<uint32_t> cliffList;
            for (size_t v = 0; v < N; ++v) {
                if (isCliffEntry[v] != 0)
                    cliffList.push_back(static_cast<uint32_t>(v));
            }
            sg.cliffEntries = cliffList.size();

            if (!cliffList.empty()) {
                // 优先采样靠前的悬崖入口，避免极大量死态入口拖慢分析
                std::stable_sort(cliffList.begin(), cliffList.end(),
                                 [&](uint32_t a, uint32_t b) {
                                     return fg.nodes[a].distFromStart <
                                            fg.nodes[b].distFromStart;
                                 });
                const size_t sampleCount =
                    std::min<size_t>(cliffList.size(), 512);
                std::vector<uint32_t> stamp(N, 0);
                uint32_t curStamp = 0;
                std::vector<std::pair<uint32_t, int>> dq;
                dq.reserve(256);

                double depthSum = 0.0;
                for (size_t i = 0; i < sampleCount; ++i) {
                    const uint32_t entry = cliffList[i];
                    ++curStamp;
                    dq.clear();
                    stamp[entry] = curStamp;
                    dq.emplace_back(entry, 0);
                    int farthest = 0;

                    for (size_t qh = 0; qh < dq.size() && dq.size() < 256;
                         ++qh) {
                        const uint32_t x = dq[qh].first;
                        const int dep = dq[qh].second;
                        if (dep > farthest)
                            farthest = dep;
                        if (dep >= 20)
                            continue;
                        for (int d = 0; d < 4; ++d) {
                            const uint32_t y = fg.nodes[x].out[d];
                            if (y >= N || fg.distToWin[y] < kGraphDistInf)
                                continue;
                            if (stamp[y] == curStamp)
                                continue;
                            stamp[y] = curStamp;
                            dq.emplace_back(y, dep + 1);
                            if (dq.size() >= 256)
                                break;
                        }
                    }
                    depthSum += static_cast<double>(farthest);
                    if (farthest > sg.maxDelayedDeadlockDepth)
                        sg.maxDelayedDeadlockDepth = farthest;
                }
                sg.avgDelayedDeadlockDepth =
                    depthSum / static_cast<double>(sampleCount);
            }

            // 4. 在非终态活态子图上跑迭代版 Tarjan SCC 缩点并计算全局必经阶段
            if (sg.liveStates > 0 && fg.distToWin[0] < kGraphDistInf &&
                !fg.nodes[0].isWin) {
                std::vector<int> disc(N, -1);
                std::vector<int> low(N, 0);
                std::vector<uint8_t> onStack(N, 0);
                std::vector<int> sccOf(N, -1);
                std::vector<uint32_t> tarjanStack;
                tarjanStack.reserve(sg.liveStates);

                struct Frame {
                    uint32_t u = 0;
                    int edgeIdx = 0;
                };
                std::vector<Frame> callStack;
                callStack.reserve(1024);

                int timer = 0;
                int sccCount = 0;

                for (size_t rootU = 0; rootU < N; ++rootU) {
                    if (fg.nodes[rootU].isWin ||
                        fg.distToWin[rootU] == kGraphDistInf ||
                        disc[rootU] >= 0) {
                        continue;
                    }
                    disc[rootU] = low[rootU] = timer++;
                    tarjanStack.push_back(static_cast<uint32_t>(rootU));
                    onStack[rootU] = 1;
                    callStack.push_back(
                        Frame{static_cast<uint32_t>(rootU), 0});

                    while (!callStack.empty()) {
                        Frame &fr = callStack.back();
                        const uint32_t u = fr.u;
                        bool pushed = false;
                        while (fr.edgeIdx < 4) {
                            const uint32_t v = fg.nodes[u].out[fr.edgeIdx++];
                            if (v >= N || fg.nodes[v].isWin ||
                                fg.distToWin[v] == kGraphDistInf) {
                                continue;
                            }
                            if (disc[v] < 0) {
                                disc[v] = low[v] = timer++;
                                tarjanStack.push_back(v);
                                onStack[v] = 1;
                                callStack.push_back(Frame{v, 0});
                                pushed = true;
                                break;
                            }
                            if (onStack[v] != 0 && disc[v] < low[u])
                                low[u] = disc[v];
                        }
                        if (pushed)
                            continue;

                        if (low[u] == disc[u]) {
                            while (true) {
                                const uint32_t w = tarjanStack.back();
                                tarjanStack.pop_back();
                                onStack[w] = 0;
                                sccOf[w] = sccCount;
                                if (w == u)
                                    break;
                            }
                            ++sccCount;
                        }
                        callStack.pop_back();
                        if (!callStack.empty()) {
                            const uint32_t parent = callStack.back().u;
                            if (low[u] < low[parent])
                                low[parent] = low[u];
                        }
                    }
                }

                sg.liveSccCount = sccCount;
                fg.sccSize.assign(static_cast<size_t>(sccCount), 0);
                size_t maxScc = 0;
                for (size_t u = 0; u < N; ++u) {
                    const int c = sccOf[u];
                    if (c >= 0) {
                        const uint32_t sz = ++fg.sccSize[static_cast<size_t>(c)];
                        if (sz > maxScc)
                            maxScc = sz;
                    }
                }
                sg.maxLiveSccSize = maxScc;

                // 构造活态 SCC 缩点 DAG 及终局相邻 SCC 标记
                std::vector<std::vector<int>> sccAdj(
                    static_cast<size_t>(sccCount));
                std::vector<uint8_t> sccWins(static_cast<size_t>(sccCount), 0);

                for (size_t u = 0; u < N; ++u) {
                    const int cu = sccOf[u];
                    if (cu < 0)
                        continue;
                    if (fg.distToWin[u] == 1)
                        sccWins[static_cast<size_t>(cu)] = 1;
                    for (int d = 0; d < 4; ++d) {
                        const uint32_t v = fg.nodes[u].out[d];
                        if (v >= N)
                            continue;
                        const int cv = sccOf[v];
                        if (cv >= 0 && cv != cu)
                            sccAdj[static_cast<size_t>(cu)].push_back(cv);
                    }
                }
                for (auto &adj : sccAdj) {
                    std::sort(adj.begin(), adj.end());
                    adj.erase(std::unique(adj.begin(), adj.end()), adj.end());
                }

                // 沿最优解提取所经过的不同活态 SCC 序列
                std::vector<int> optSccs;
                std::vector<uint8_t> inOpt(static_cast<size_t>(sccCount), 0);
                for (size_t t = 0; t + 1 < trace.states.size(); ++t) {
                    const Key tk = packKey(rules, trace.states[t]);
                    const uint32_t id = fg.findNode(tk);
                    if (id == kGraphNoEdge)
                        continue;
                    const int c = sccOf[id];
                    if (c >= 0 && inOpt[static_cast<size_t>(c)] == 0) {
                        inOpt[static_cast<size_t>(c)] = 1;
                        optSccs.push_back(c);
                    }
                }
                sg.optimalPhaseCount = static_cast<int>(optSccs.size());

                // 逐个剔除检验：移除该 SCC 后起点能否仍以任意路线抵达任一终局 SCC
                const int startScc = sccOf[0];
                std::vector<uint8_t> visScc(static_cast<size_t>(sccCount), 0);
                std::vector<int> sq;
                sq.reserve(static_cast<size_t>(sccCount));

                int mandatory = 0;
                for (int banned : optSccs) {
                    if (banned == startScc) {
                        ++mandatory;
                        continue;
                    }
                    std::fill(visScc.begin(), visScc.end(), 0);
                    sq.clear();
                    visScc[static_cast<size_t>(startScc)] = 1;
                    sq.push_back(startScc);
                    bool canReachWin = false;
                    for (size_t qh = 0; qh < sq.size(); ++qh) {
                        const int curC = sq[qh];
                        if (sccWins[static_cast<size_t>(curC)] != 0) {
                            canReachWin = true;
                            break;
                        }
                        for (int nxt : sccAdj[static_cast<size_t>(curC)]) {
                            if (nxt == banned ||
                                visScc[static_cast<size_t>(nxt)] != 0) {
                                continue;
                            }
                            visScc[static_cast<size_t>(nxt)] = 1;
                            sq.push_back(nxt);
                        }
                    }
                    if (!canReachWin)
                        ++mandatory;
                }
                sg.mandatoryPhases = mandatory;
                sg.hasPhaseBypass = sg.optimalPhaseCount > sg.mandatoryPhases;
                fg.sccOf = std::move(sccOf);
            }

            return fg;
        }

        /**
         * 基于全状态图执行确定性直觉最佳优先探索（Module A）
         * @description
         * 严禁读取 distToWin 或死锁剪枝器，仅按视觉势能 phi 与浅步优先顺序展开，
         * 量化无透视玩家在撞到任意通关态前付出的试错成本、死区占比与反直觉爬坡势垒。
         */
        void computePlayerExplore(const FullStateGraph &fg,
                                  const AnalyzeOptions &options,
                                  LevelAnalysis &out) {
            if (!options.analyzePlayerExplore || !fg.complete ||
                fg.nodes.empty()) {
                return;
            }
            const int baseL = fg.distToWin[0];
            if (baseL >= kGraphDistInf)
                return;

            PlayerExploreAnalysis &pe = out.playerExplore;
            pe.analyzed = true;
            if (fg.nodes[0].isWin) {
                pe.intuitivePass = true;
                return;
            }

            const size_t N = fg.nodes.size();
            struct HeapItem {
                int16_t phi = 0;
                uint16_t distFromStart = 0;
                uint32_t node = 0;
                bool operator>(const HeapItem &o) const {
                    if (phi != o.phi)
                        return phi > o.phi;
                    if (distFromStart != o.distFromStart)
                        return distFromStart > o.distFromStart;
                    return node > o.node;
                }
            };

            std::priority_queue<HeapItem, std::vector<HeapItem>,
                                std::greater<HeapItem>>
                pq;
            std::vector<uint8_t> queued(N, 0);
            std::vector<int> gbfsDepth(N, 0);

            queued[0] = 1;
            pq.push(HeapItem{fg.nodes[0].phi, 0, 0});

            int minPoppedPhi = fg.nodes[0].phi;
            int maxBarrier = 0;
            size_t expanded = 0;
            size_t deadExpanded = 0;
            size_t maxVisitedScc = 0;
            bool foundWin = false;

            while (!pq.empty()) {
                const HeapItem cur = pq.top();
                pq.pop();
                const uint32_t u = cur.node;

                ++expanded;
                if (fg.distToWin[u] == kGraphDistInf)
                    ++deadExpanded;
                if (cur.phi < minPoppedPhi) {
                    minPoppedPhi = cur.phi;
                } else {
                    const int climb = static_cast<int>(cur.phi) - minPoppedPhi;
                    if (climb > maxBarrier)
                        maxBarrier = climb;
                }
                if (u < fg.sccOf.size() && fg.sccOf[u] >= 0) {
                    const uint32_t sz =
                        fg.sccSize[static_cast<size_t>(fg.sccOf[u])];
                    if (sz > maxVisitedScc)
                        maxVisitedScc = sz;
                }

                for (int d = 0; d < 4; ++d) {
                    const uint32_t v = fg.nodes[u].out[d];
                    if (v == kGraphWinTerminal) {
                        pe.winLength = gbfsDepth[u] + 1;
                        pe.winShortestDist =
                            static_cast<int>(fg.nodes[u].distFromStart) + 1;
                        foundWin = true;
                        break;
                    }
                    if (v >= N)
                        continue;
                    if (fg.nodes[v].isWin) {
                        pe.winLength = gbfsDepth[u] + 1;
                        pe.winShortestDist =
                            static_cast<int>(fg.nodes[v].distFromStart);
                        foundWin = true;
                        break;
                    }
                    if (queued[v] == 0) {
                        queued[v] = 1;
                        gbfsDepth[v] = gbfsDepth[u] + 1;
                        pq.push(HeapItem{fg.nodes[v].phi,
                                         fg.nodes[v].distFromStart, v});
                    }
                }
                if (foundWin)
                    break;
            }

            pe.expanded = expanded;
            pe.deadExpanded = deadExpanded;
            pe.exploreRatio = static_cast<double>(expanded) /
                              static_cast<double>(std::max(1, baseL));
            pe.deadRatio = expanded > 0
                               ? static_cast<double>(deadExpanded) /
                                     static_cast<double>(expanded)
                               : 0.0;
            pe.intuitionBarrier = maxBarrier;
            pe.maxVisitedSccSize = maxVisitedScc;
            pe.intuitivePass =
                foundWin &&
                expanded <= static_cast<size_t>(baseL + 2) &&
                deadExpanded == 0;
        }

        /**
         * 基于全状态图执行逐项机制禁用逃课审计与精确 +K 步稳健咽喉检查（Module B）
         * @description
         * 基准最短步统一取全图精确最优值 fg.distToWin[0]，避免非最优 verify 产生负差值；
         * 稳健咽喉直接从全图精确最优层抽取必经点，并在 inSlack 诱导子图内按严格深度上限
         * <= baseL + slackMargin 验证是否存在次优绕路。
         */
        void computeCheeseAudit(const FullStateGraph &fg,
                                const std::vector<AuditItem> &auditItems,
                                const AnalyzeOptions &options,
                                LevelAnalysis &out) {
            if (!options.analyzeCheeseAudit || !fg.complete ||
                fg.nodes.empty()) {
                return;
            }
            const int baseL = fg.distToWin[0];
            if (baseL >= kGraphDistInf)
                return;

            CheeseAuditAnalysis &ca = out.cheeseAudit;
            ca.analyzed = true;
            ca.auditedItems = static_cast<int>(auditItems.size());
            ca.slackMargin = std::max(0, options.slackBandMargin);

            const size_t N = fg.nodes.size();
            std::vector<uint32_t> stamp(N, 0);
            uint32_t curStamp = 0;
            std::vector<std::pair<uint32_t, int>> q;
            q.reserve(std::min<size_t>(N, 4096));

            // 1. 逐项禁用审计对象，跑全图线性 BFS 检测绕过最短步数
            for (size_t k = 0; k < auditItems.size(); ++k) {
                const uint32_t bit = uint32_t{1} << static_cast<unsigned>(k);
                ++curStamp;
                q.clear();
                stamp[0] = curStamp;
                q.emplace_back(0, 0);
                int bypassLen = -1;

                if (fg.nodes[0].isWin) {
                    bypassLen = 0;
                } else {
                    for (size_t qh = 0; qh < q.size() && bypassLen < 0; ++qh) {
                        const uint32_t u = q[qh].first;
                        const int dist = q[qh].second;
                        for (int d = 0; d < 4; ++d) {
                            if ((fg.nodes[u].edgeAudit[d] & bit) != 0)
                                continue;
                            const uint32_t v = fg.nodes[u].out[d];
                            if (v == kGraphWinTerminal) {
                                bypassLen = dist + 1;
                                break;
                            }
                            if (v >= N)
                                continue;
                            if (fg.nodes[v].isWin) {
                                bypassLen = dist + 1;
                                break;
                            }
                            if (stamp[v] == curStamp)
                                continue;
                            stamp[v] = curStamp;
                            q.emplace_back(v, dist + 1);
                        }
                    }
                }

                if (bypassLen < 0) {
                    ++ca.hardRequiredItems;
                } else if (auditItems[k].kind == AuditItem::Kind::FlagVacate &&
                           bypassLen <= baseL) {
                    // 存在等长不离旗最优解时，离旗仅属某条并列路径偶然路过，不计逃课审计
                    --ca.auditedItems;
                } else {
                    const int delta = std::max(0, bypassLen - baseL);
                    ca.bypasses.push_back(BypassItem{
                        auditItems[k].id, auditItems[k].kindName, bypassLen,
                        delta});
                }
            }

            std::sort(ca.bypasses.begin(), ca.bypasses.end(),
                      [](const BypassItem &a, const BypassItem &b) {
                          if (a.delta != b.delta)
                              return a.delta < b.delta;
                          return a.id < b.id;
                      });
            for (const BypassItem &bi : ca.bypasses) {
                if (bi.delta <= options.cheeseDeltaThreshold)
                    ++ca.lowCostBypassCount;
            }
            if (!ca.bypasses.empty())
                ca.minBypassDelta = ca.bypasses.front().delta;

            // 2. 精确 <= baseL + slackMargin 次优容忍带与稳健咽喉计算
            const int maxBudget = baseL + ca.slackMargin;
            std::vector<uint8_t> inSlack(N, 0);
            size_t slackStates = 0;
            for (size_t u = 0; u < N; ++u) {
                if (fg.distToWin[u] == kGraphDistInf)
                    continue;
                const int sumDist =
                    static_cast<int>(fg.nodes[u].distFromStart) +
                    fg.distToWin[u];
                if (sumDist <= maxBudget) {
                    inSlack[u] = 1;
                    if (!fg.nodes[u].isWin)
                        ++slackStates;
                }
            }
            ca.slackBandStates = slackStates;

            if (baseL > 1) {
                std::vector<int> layerCount(static_cast<size_t>(baseL), 0);
                std::vector<uint32_t> layerUnique(static_cast<size_t>(baseL),
                                                  kGraphNoEdge);
                for (size_t u = 0; u < N; ++u) {
                    if (fg.nodes[u].isWin || fg.distToWin[u] == kGraphDistInf)
                        continue;
                    const int d0 = static_cast<int>(fg.nodes[u].distFromStart);
                    if (d0 <= 0 || d0 >= baseL)
                        continue;
                    if (d0 + fg.distToWin[u] == baseL) {
                        ++layerCount[static_cast<size_t>(d0)];
                        layerUnique[static_cast<size_t>(d0)] =
                            static_cast<uint32_t>(u);
                    }
                }

                std::vector<uint32_t> chokeNodes;
                for (int d = 1; d < baseL; ++d) {
                    if (layerCount[static_cast<size_t>(d)] == 1)
                        chokeNodes.push_back(layerUnique[static_cast<size_t>(d)]);
                }
                ca.slackBaseChokes = static_cast<int>(chokeNodes.size());

                int robust = 0;
                for (uint32_t banned : chokeNodes) {
                    ++curStamp;
                    q.clear();
                    stamp[0] = curStamp;
                    q.emplace_back(0, 0);
                    bool bypassed = false;
                    for (size_t qh = 0; qh < q.size() && !bypassed; ++qh) {
                        const uint32_t u = q[qh].first;
                        const int dist = q[qh].second;
                        if (dist >= maxBudget)
                            continue;
                        for (int d = 0; d < 4; ++d) {
                            const uint32_t v = fg.nodes[u].out[d];
                            if (v == kGraphWinTerminal) {
                                bypassed = true;
                                break;
                            }
                            if (v >= N || v == banned || inSlack[v] == 0)
                                continue;
                            if (fg.nodes[v].isWin) {
                                bypassed = true;
                                break;
                            }
                            if (stamp[v] == curStamp)
                                continue;
                            // 剩余最短距已超出预算时剪枝，保证深度严格 <= maxBudget
                            if (dist + 1 + fg.distToWin[v] > maxBudget)
                                continue;
                            stamp[v] = curStamp;
                            q.emplace_back(v, dist + 1);
                        }
                    }
                    if (!bypassed)
                        ++robust;
                }
                ca.slackChokePoints = robust;
                ca.slackChokeRetention =
                    ca.slackBaseChokes > 0
                        ? static_cast<double>(robust) /
                              static_cast<double>(ca.slackBaseChokes)
                        : 1.0;
            } else {
                ca.slackBaseChokes = 0;
                ca.slackChokePoints = 0;
                ca.slackChokeRetention = 1.0;
            }
        }

        /**
         * 执行可选拟人试玩模拟（Module C，固定确定性种子）
         * @description
         * 模拟带短时防回头记忆、偏视觉直觉试探、兜圈卡死按 E 重开的新手试玩；
         * 全状态图完整时在图上 O(1) 零分配执行并额外统计死区耗步占比，
         * 全状态图被截断时无缝降级为实时 runTurn 采样，覆盖超 10 万态大关。
         */
        void runPlaySimulation(const RuleSet &rules, const FullStateGraph &fg,
                               const Heuristic &heur,
                               const AnalyzeOptions &options,
                               LevelAnalysis &out) {
            if (!options.simulate || options.simRuns <= 0)
                return;

            SimulationAnalysis &sim = out.simulation;
            sim.ran = true;
            sim.runs = options.simRuns;

            const int baseL =
                (fg.complete && !fg.nodes.empty() &&
                 fg.distToWin[0] < kGraphDistInf)
                    ? fg.distToWin[0]
                    : out.length;
            const int stepCap = std::max(48, std::min(140, baseL * 4));
            constexpr double kSimBeta = 0.55;
            constexpr int kSimVisitPenalty = 8;
            constexpr int kSimBacktrackPenalty = 4;
            constexpr int kSimDiffCap = 20;
            constexpr int kSimNoNewCap = 16;

            uint64_t rng = 0x504152414C4C454CULL;
            const auto nextRand01 = [&]() -> double {
                rng += 0x9e3779b97f4a7c15ULL;
                uint64_t z = rng;
                z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
                z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
                z ^= (z >> 31);
                return static_cast<double>(z >> 11) * (1.0 / 9007199254740992.0);
            };

            std::vector<int> winSteps;
            winSteps.reserve(static_cast<size_t>(sim.runs));

            if (fg.complete && !fg.nodes.empty()) {
                sim.fromFullGraph = true;
                const size_t N = fg.nodes.size();
                std::vector<uint32_t> visitStamp(N, 0);
                std::vector<uint8_t> visitCount(N, 0);
                size_t totalSteps = 0;
                size_t deadSteps = 0;

                for (int ep = 1; ep <= sim.runs; ++ep) {
                    const uint32_t epStamp = static_cast<uint32_t>(ep);
                    if (fg.nodes[0].isWin) {
                        winSteps.push_back(0);
                        continue;
                    }
                    uint32_t cur = 0;
                    uint32_t prev = kGraphNoEdge;
                    visitStamp[0] = epStamp;
                    visitCount[0] = 1;
                    int noNewStreak = 0;

                    for (int step = 0; step < stepCap; ++step) {
                        ++totalSteps;
                        if (fg.distToWin[cur] == kGraphDistInf)
                            ++deadSteps;

                        uint32_t candNode[4] = {};
                        int candEff[4] = {};
                        bool candDeadLoop[4] = {};
                        int candCount = 0;
                        bool immediateWin = false;

                        for (int d = 0; d < 4; ++d) {
                            const uint32_t v = fg.nodes[cur].out[d];
                            if (v == kGraphNoEdge)
                                continue;
                            if (v == kGraphWinTerminal ||
                                (v < N && fg.nodes[v].isWin)) {
                                winSteps.push_back(step + 1);
                                immediateWin = true;
                                break;
                            }
                            if (v == kGraphDeadLoopTerminal) {
                                candNode[candCount] = v;
                                candEff[candCount] =
                                    static_cast<int>(fg.nodes[cur].phi) + 2;
                                candDeadLoop[candCount] = true;
                                ++candCount;
                                continue;
                            }
                            if (v >= N)
                                continue;
                            const int cnt =
                                (visitStamp[v] == epStamp) ? visitCount[v] : 0;
                            const int eff =
                                static_cast<int>(fg.nodes[v].phi) +
                                kSimVisitPenalty * cnt +
                                (v == prev ? kSimBacktrackPenalty : 0);
                            candNode[candCount] = v;
                            candEff[candCount] = eff;
                            candDeadLoop[candCount] = false;
                            ++candCount;
                        }
                        if (immediateWin || candCount == 0)
                            break;

                        int minEff = candEff[0];
                        for (int i = 1; i < candCount; ++i)
                            minEff = std::min(minEff, candEff[i]);
                        double weights[4] = {};
                        double sumW = 0.0;
                        for (int i = 0; i < candCount; ++i) {
                            const int diff =
                                std::min(kSimDiffCap, candEff[i] - minEff);
                            weights[i] =
                                std::exp(-kSimBeta * static_cast<double>(diff));
                            sumW += weights[i];
                        }
                        double pick = nextRand01() * sumW;
                        int chosen = candCount - 1;
                        for (int i = 0; i < candCount; ++i) {
                            pick -= weights[i];
                            if (pick <= 0.0) {
                                chosen = i;
                                break;
                            }
                        }
                        if (candDeadLoop[chosen])
                            break;

                        prev = cur;
                        cur = candNode[chosen];
                        if (visitStamp[cur] != epStamp) {
                            visitStamp[cur] = epStamp;
                            visitCount[cur] = 1;
                            noNewStreak = 0;
                        } else {
                            if (visitCount[cur] < 255)
                                ++visitCount[cur];
                            if (++noNewStreak >= kSimNoNewCap)
                                break;
                        }
                    }
                }
                sim.deadStepRatio =
                    totalSteps > 0 ? static_cast<double>(deadSteps) /
                                         static_cast<double>(totalSteps)
                                   : 0.0;
            } else {
                sim.fromFullGraph = false;
                sim.deadStepRatio = -1.0;

                constexpr Direction kDirs[4] = {Direction::North,
                                                Direction::East,
                                                Direction::South,
                                                Direction::West};
                const int words = rules.layout.wordCount;
                TurnScratch scratch;
                scratch.trackLoopWin = rules.hasLoopCondition;
                const World root = World::initial(rules);
                const Key rootKey = packKey(rules, root);
                const bool rootWin = isSolved(rules, root, rules.initialLooped);
                const int rootPhi = visualIntuitionCost(rules, heur, root);

                World cur = root;
                World candWorlds[4];
                Key candKeys[4];
                std::unordered_map<Key, uint8_t, KeyHash, KeyEq> epVisits(
                    128, KeyHash{words}, KeyEq{words});

                for (int ep = 0; ep < sim.runs; ++ep) {
                    if (rootWin) {
                        winSteps.push_back(0);
                        continue;
                    }
                    copyWorld(rules, cur, root);
                    Key curKey = rootKey;
                    int curPhi = rootPhi;
                    bool hasPrev = false;
                    Key prevKey{};
                    epVisits.clear();
                    epVisits.emplace(rootKey, uint8_t{1});
                    int noNewStreak = 0;

                    for (int step = 0; step < stepCap; ++step) {
                        int candEff[4] = {};
                        int candPhi[4] = {};
                        bool candDeadLoop[4] = {};
                        int candCount = 0;
                        bool immediateWin = false;

                        for (int d = 0; d < 4; ++d) {
                            copyWorld(rules, candWorlds[candCount], cur);
                            const TurnResult tr = runTurn(
                                rules, candWorlds[candCount], kDirs[d],
                                scratch);
                            if (tr.frames == 0)
                                continue;
                            const bool looped = hasRealCycle(tr);
                            if (looped) {
                                if (tr.loopSolved) {
                                    winSteps.push_back(step + 1);
                                    immediateWin = true;
                                    break;
                                }
                                candEff[candCount] = curPhi + 2;
                                candPhi[candCount] = curPhi;
                                candDeadLoop[candCount] = true;
                                ++candCount;
                                continue;
                            }
                            const Key nk = packKey(rules, candWorlds[candCount]);
                            if (keyEquals(nk, curKey, words))
                                continue;
                            if (isSolved(rules, candWorlds[candCount], false)) {
                                winSteps.push_back(step + 1);
                                immediateWin = true;
                                break;
                            }
                            const int nPhi = visualIntuitionCost(
                                rules, heur, candWorlds[candCount]);
                            const auto it = epVisits.find(nk);
                            const int cnt =
                                (it != epVisits.end()) ? it->second : 0;
                            const bool isPrev =
                                hasPrev && keyEquals(nk, prevKey, words);
                            candKeys[candCount] = nk;
                            candPhi[candCount] = nPhi;
                            candEff[candCount] =
                                nPhi + kSimVisitPenalty * cnt +
                                (isPrev ? kSimBacktrackPenalty : 0);
                            candDeadLoop[candCount] = false;
                            ++candCount;
                        }
                        if (immediateWin || candCount == 0)
                            break;

                        int minEff = candEff[0];
                        for (int i = 1; i < candCount; ++i)
                            minEff = std::min(minEff, candEff[i]);
                        double weights[4] = {};
                        double sumW = 0.0;
                        for (int i = 0; i < candCount; ++i) {
                            const int diff =
                                std::min(kSimDiffCap, candEff[i] - minEff);
                            weights[i] =
                                std::exp(-kSimBeta * static_cast<double>(diff));
                            sumW += weights[i];
                        }
                        double pick = nextRand01() * sumW;
                        int chosen = candCount - 1;
                        for (int i = 0; i < candCount; ++i) {
                            pick -= weights[i];
                            if (pick <= 0.0) {
                                chosen = i;
                                break;
                            }
                        }
                        if (candDeadLoop[chosen])
                            break;

                        prevKey = curKey;
                        hasPrev = true;
                        copyWorld(rules, cur, candWorlds[chosen]);
                        curKey = candKeys[chosen];
                        curPhi = candPhi[chosen];

                        auto [it, inserted] =
                            epVisits.emplace(curKey, uint8_t{1});
                        if (inserted) {
                            noNewStreak = 0;
                        } else {
                            if (it->second < 255)
                                ++it->second;
                            if (++noNewStreak >= kSimNoNewCap)
                                break;
                        }
                    }
                }
            }

            sim.solvedRuns = static_cast<int>(winSteps.size());
            sim.solveRate = static_cast<double>(sim.solvedRuns) /
                            static_cast<double>(sim.runs);
            if (sim.solvedRuns > 0) {
                sim.expectedRestarts =
                    (1.0 - sim.solveRate) / sim.solveRate;
                std::sort(winSteps.begin(), winSteps.end());
                sim.medianWinSteps = winSteps[winSteps.size() / 2];
            } else {
                sim.expectedRestarts = -1.0;
                sim.medianWinSteps = 0;
            }
        }

        /**
         * 计算误导度独立体检指标（实验副分 0..20，不影响 5 维总分）
         * @description
         * 从贪心诱饵、沿途旁支延迟悬崖、以及可达图中的近乎成功陷阱三个维度
         * 刻画关卡对直觉玩家的误导强度，并识别单线窄管子与贪心直通关。
         * 当完整全状态图可用时，直接 O(1) 查精确 distToWin 替代逐个 solveFrom 探测。
         */
        void computeMisdirection(
            const RuleSet &rules, const ReplayTrace &trace,
            const std::vector<std::unordered_set<Key, KeyHash, KeyEq>>
                &dagLayers,
            const FullStateGraph *fullGraph, const AnalyzeOptions &options,
            LevelAnalysis &out) {
            if (!options.analyzeMisdirection || out.length <= 0 ||
                trace.states.size() < 2) {
                return;
            }

            MisdirectionAnalysis &m = out.misdirection;
            m.analyzed = true;

            const int words = rules.layout.wordCount;
            const int L = out.length;
            constexpr Direction kDirs[4] = {Direction::North, Direction::East,
                                            Direction::South, Direction::West};
            const Heuristic heur(rules, Heuristic::Mode::Fast);
            TurnScratch scratch;
            scratch.trackLoopWin = rules.hasLoopCondition;

            // 1. 纯贪心直觉玩家从起点出发测试能否无回溯直接通关
            {
                World cur = World::initial(rules);
                std::unordered_set<Key, KeyHash, KeyEq> seen(
                    64, KeyHash{words}, KeyEq{words});
                seen.insert(packKey(rules, cur));
                const int maxGreedy = std::min(L + 8, 40);
                for (int step = 0; step < maxGreedy; ++step) {
                    const Key curKey = packKey(rules, cur);
                    bool found = false;
                    bool bestDead = true;
                    int bestCost = 1000000000;
                    bool bestActive = false;
                    World bestNext;
                    bool bestLooped = false;

                    for (Direction dir : kDirs) {
                        World next = cur;
                        const TurnResult tr =
                            runTurn(rules, next, dir, scratch);
                        if (tr.frames == 0)
                            continue;
                        const bool looped = hasRealCycle(tr);
                        if (isSolved(rules, next, looped)) {
                            m.greedySolved = true;
                            found = false;
                            break;
                        }
                        if (looped)
                            continue;
                        const Key nk = packKey(rules, next);
                        if (keyEquals(nk, curKey, words) || seen.count(nk))
                            continue;
                        const bool dead = heur.dead(next);
                        const int cost = intuitionCost(rules, heur, next);
                        const bool active =
                            hasActiveInteraction(rules, cur, next);
                        const bool better =
                            !found || (dead != bestDead ? !dead
                                       : cost != bestCost
                                           ? cost < bestCost
                                           : (active && !bestActive));
                        if (better) {
                            found = true;
                            bestDead = dead;
                            bestCost = cost;
                            bestActive = active;
                            bestNext = next;
                            bestLooped = looped;
                        }
                    }
                    if (m.greedySolved || !found || bestLooped)
                        break;
                    seen.insert(packKey(rules, bestNext));
                    cur = bestNext;
                }
            }

            // 2. 沿最优轨迹扫描每步有效选择数、诱人错步与旁支候选
            std::vector<Key> pathKeys(trace.states.size());
            for (size_t i = 0; i < trace.states.size(); ++i)
                pathKeys[i] = packKey(rules, trace.states[i]);

            struct OffPathBranch {
                int step = 0;
                int remaining = 0;
                bool tempting = false;
                bool deadHeur = false;
                bool nonWinLoop = false;
                bool prematureCutGain = false;
                int phiBefore = 0;
                int phiOpt = 0;
                int phiSib = 0;
                World world;
                Key key;
            };
            std::vector<OffPathBranch> candidates;
            std::unordered_set<Key, KeyHash, KeyEq> seenCandidate(
                64, KeyHash{words}, KeyEq{words});

            int choicesSum = 0;
            int temptingStepCount = 0;

            for (int t = 0; t < L; ++t) {
                const World &cur = trace.states[static_cast<size_t>(t)];
                const World &optNext =
                    trace.states[static_cast<size_t>(t + 1)];
                const int phiBefore = intuitionCost(rules, heur, cur);
                const int phiOpt = intuitionCost(rules, heur, optNext);
                const int satBefore = conditionProgress(rules, cur).first;

                int choices = 0;
                bool stepHasTempting = false;

                for (Direction dir : kDirs) {
                    World sib = cur;
                    const TurnResult tr = runTurn(rules, sib, dir, scratch);
                    if (tr.frames == 0)
                        continue;
                    const Key sk = packKey(rules, sib);
                    if (keyEquals(sk, pathKeys[static_cast<size_t>(t)], words))
                        continue;
                    if (t > 0 &&
                        keyEquals(sk, pathKeys[static_cast<size_t>(t - 1)],
                                  words)) {
                        continue;
                    }
                    ++choices;

                    if (keyEquals(sk, pathKeys[static_cast<size_t>(t + 1)],
                                  words)) {
                        continue;
                    }
                    if (!dagLayers.empty() &&
                        static_cast<size_t>(t + 1) < dagLayers.size() &&
                        dagLayers[static_cast<size_t>(t + 1)].count(sk) > 0) {
                        continue;
                    }
                    const bool looped = hasRealCycle(tr);
                    if (isSolved(rules, sib, looped))
                        continue;

                    const bool deadHeur = heur.dead(sib);
                    const int phiSib = intuitionCost(rules, heur, sib);
                    const int satSib = conditionProgress(rules, sib).first;
                    const bool cutOccurred =
                        sib.cut != cur.cut || sib.alive != cur.alive;
                    const bool prematureCutGain =
                        !deadHeur && !looped && cutOccurred &&
                        satSib > satBefore;
                    const bool tempting =
                        !deadHeur && !looped &&
                        (phiSib < phiOpt || prematureCutGain);
                    if (tempting && t < L - 1) {
                        ++m.temptingMoves;
                        stepHasTempting = true;
                    }

                    if (t < L - 1 && seenCandidate.insert(sk).second) {
                        candidates.push_back(OffPathBranch{
                            t, L - t - 1, tempting, deadHeur, looped,
                            prematureCutGain, phiBefore, phiOpt, phiSib, sib,
                            sk});
                    }
                }

                choicesSum += std::max(choices, 1);
                if (stepHasTempting) {
                    ++temptingStepCount;
                    if (t == 0)
                        m.counterIntuitiveStart = true;
                    if (t < 3)
                        ++m.earlyTemptingSteps;
                }
            }

            m.avgChoices =
                static_cast<double>(choicesSum) / static_cast<double>(L);
            if (L > 1) {
                m.temptingRatio = static_cast<double>(temptingStepCount) /
                                  static_cast<double>(L - 1);
            }

            // 优先探测诱人且靠前的旁支，防止超大关超时
            std::stable_sort(
                candidates.begin(), candidates.end(),
                [](const OffPathBranch &a, const OffPathBranch &b) {
                    if (a.tempting != b.tempting)
                        return a.tempting;
                    return a.step < b.step;
                });

            const size_t probeLimit =
                std::min(candidates.size(), options.maxMisdirectionProbes);

            // 计算偏离态局部可动空间，排除一步撞墙或一眼推死角
            const auto measurePostMobility = [&](const World &root) {
                std::unordered_set<Key, KeyHash, KeyEq> vis(
                    64, KeyHash{words}, KeyEq{words});
                std::vector<std::pair<World, int>> q;
                q.reserve(40);
                vis.insert(packKey(rules, root));
                q.emplace_back(root, 0);
                for (size_t head = 0; head < q.size() && vis.size() < 40;
                     ++head) {
                    if (q[head].second >= 4)
                        continue;
                    const World cur = q[head].first;
                    const int d = q[head].second;
                    for (Direction dir : kDirs) {
                        World next = cur;
                        const TurnResult tr =
                            runTurn(rules, next, dir, scratch);
                        if (tr.frames == 0 || hasRealCycle(tr))
                            continue;
                        const Key nk = packKey(rules, next);
                        if (vis.insert(nk).second) {
                            q.emplace_back(next, d + 1);
                            if (vis.size() >= 40)
                                break;
                        }
                    }
                }
                return static_cast<int>(vis.size()) - 1;
            };

            // 评估踏入陷阱后的贪心虚假推进步数
            const auto measureGreedyLure = [&](const OffPathBranch &c) {
                int lure = 1;
                World cur = c.world;
                std::unordered_set<Key, KeyHash, KeyEq> vis(
                    32, KeyHash{words}, KeyEq{words});
                vis.insert(pathKeys[static_cast<size_t>(c.step)]);
                vis.insert(c.key);
                for (int k = 0; k < 7; ++k) {
                    const Key ck = packKey(rules, cur);
                    bool found = false;
                    int bestCost = 1000000000;
                    bool bestActive = false;
                    World bestNext;
                    for (Direction dir : kDirs) {
                        World next = cur;
                        const TurnResult tr =
                            runTurn(rules, next, dir, scratch);
                        if (tr.frames == 0)
                            continue;
                        const bool looped = hasRealCycle(tr);
                        if (isSolved(rules, next, looped))
                            return 0;
                        if (looped || heur.dead(next))
                            continue;
                        const Key nk = packKey(rules, next);
                        if (keyEquals(nk, ck, words) || vis.count(nk))
                            continue;
                        const int cost = intuitionCost(rules, heur, next);
                        const bool active =
                            hasActiveInteraction(rules, cur, next);
                        if (!found || cost < bestCost ||
                            (cost == bestCost && active && !bestActive)) {
                            found = true;
                            bestCost = cost;
                            bestActive = active;
                            bestNext = next;
                        }
                    }
                    if (!found)
                        break;
                    if (!bestActive && bestCost > c.phiBefore)
                        break;
                    ++lure;
                    vis.insert(packKey(rules, bestNext));
                    cur = bestNext;
                }
                return lure;
            };

            Solver probe(rules);
            for (size_t pi = 0; pi < probeLimit; ++pi) {
                const OffPathBranch &c = candidates[pi];
                bool provenDead = false;
                bool isTrap = false;

                if (c.nonWinLoop || c.deadHeur) {
                    provenDead = true;
                } else if (fullGraph != nullptr && fullGraph->complete) {
                    const uint32_t id = fullGraph->findNode(c.key);
                    if (id != kGraphNoEdge) {
                        const int dist = fullGraph->distToWin[id];
                        if (dist == kGraphDistInf) {
                            provenDead = true;
                        } else {
                            const int regret = dist - c.remaining;
                            if (regret <= 0)
                                continue;
                            if (regret >= 4) {
                                ++m.highRegretBranches;
                                m.maxBranchRegret =
                                    std::max(m.maxBranchRegret, regret);
                                isTrap = true;
                            }
                        }
                    }
                } else {
                    SearchOptions popt;
                    popt.maxDepth =
                        std::min(options.maxDepth, c.remaining + 8);
                    popt.maxStates = options.maxMisdirectionProbeStates;
                    popt.threads = 1;
                    popt.astar = false;
                    const SearchResult sr = probe.solveFrom(c.world, popt);
                    if (sr.solved) {
                        const int regret = sr.length - c.remaining;
                        if (regret <= 0)
                            continue;
                        if (regret >= 4) {
                            ++m.highRegretBranches;
                            m.maxBranchRegret =
                                std::max(m.maxBranchRegret, regret);
                            isTrap = true;
                        }
                    } else if (!sr.limited && !sr.timedOut) {
                        provenDead = true;
                    } else {
                        ++m.highRegretBranches;
                        isTrap = true;
                    }
                }

                if (provenDead) {
                    ++m.deadCliffs;
                    isTrap = true;
                }

                if (isTrap && !c.nonWinLoop && !c.deadHeur) {
                    const int mobility = measurePostMobility(c.world);
                    const bool delayedByNormal =
                        c.phiSib <= c.phiBefore && mobility >= 8;
                    const bool delayedByPrematureCut =
                        c.prematureCutGain && mobility >= 4;
                    if (delayedByNormal || delayedByPrematureCut)
                        ++m.delayedCliffs;
                    if (c.step <= 5 &&
                        (c.tempting || c.phiSib <= c.phiBefore)) {
                        const int lure = measureGreedyLure(c);
                        m.greedyLureDepth = std::max(m.greedyLureDepth, lure);
                    }
                }
            }

            // 3. 扫描可达图中的近乎成功陷阱态（排除终点前两层最优态）
            {
                const int scanMaxDepth = std::min(L, 24);
                const World init = World::initial(rules);

                const auto isLateOptimal = [&](const Key &k) {
                    if (dagLayers.empty())
                        return false;
                    if (L >= 1 &&
                        dagLayers[static_cast<size_t>(L - 1)].count(k) > 0) {
                        return true;
                    }
                    if (L >= 2 &&
                        dagLayers[static_cast<size_t>(L - 2)].count(k) > 0) {
                        return true;
                    }
                    return false;
                };

                if (fullGraph != nullptr && fullGraph->complete) {
                    // 全状态图已就绪：按 BFS 深度序 O(1) 精确判别近赢死局与假顶峰
                    World tmp = World::initial(rules);
                    int foundNear = 0;
                    const size_t scanLimit = std::min<size_t>(
                        fullGraph->nodes.size(),
                        options.maxMisdirectionBfsStates);
                    for (size_t u = 1; u < scanLimit && foundNear < 24; ++u) {
                        const FullStateGraph::Node &node = fullGraph->nodes[u];
                        if (node.isWin ||
                            static_cast<int>(node.distFromStart) >
                                scanMaxDepth) {
                            continue;
                        }
                        if (isLateOptimal(node.key))
                            continue;
                        unpackKeyInto(rules, node.key, tmp);
                        if (heur.dead(tmp))
                            continue;
                        const auto [sat, tot] = conditionProgress(rules, tmp);
                        const int est = heur.estimate(tmp);
                        const bool cutHappened =
                            tmp.cut != init.cut || tmp.alive != init.alive;
                        const bool nearCond =
                            (tot >= 2 && sat == tot - 1 &&
                             (est <= 3 || cutHappened));
                        const bool nearDist = (tot >= 1 && est <= 1);
                        if (!nearCond && !nearDist)
                            continue;

                        ++foundNear;
                        const int dist = fullGraph->distToWin[u];
                        if (dist <= 5)
                            continue;
                        if (dist == kGraphDistInf) {
                            ++m.nearMissDeadEnds;
                        } else {
                            ++m.nearMissFarCount;
                        }
                        const int depth = static_cast<int>(node.distFromStart);
                        if (m.earliestNearMissDepth < 0 ||
                            depth < m.earliestNearMissDepth) {
                            m.earliestNearMissDepth = depth;
                        }
                    }
                } else {
                    std::unordered_set<Key, KeyHash, KeyEq> vis(
                        256, KeyHash{words}, KeyEq{words});
                    struct ScanNode {
                        World world;
                        int depth = 0;
                    };
                    std::vector<ScanNode> q;
                    q.reserve(std::min<size_t>(options.maxMisdirectionBfsStates,
                                               8192));
                    vis.insert(packKey(rules, init));
                    q.push_back(ScanNode{init, 0});

                    std::vector<ScanNode> nearCandidates;
                    nearCandidates.reserve(24);

                    for (size_t head = 0;
                         head < q.size() &&
                         vis.size() < options.maxMisdirectionBfsStates &&
                         nearCandidates.size() < 24;
                         ++head) {
                        const int d = q[head].depth;
                        if (d >= scanMaxDepth)
                            continue;
                        const World cur = q[head].world;
                        for (Direction dir : kDirs) {
                            World next = cur;
                            const TurnResult tr =
                                runTurn(rules, next, dir, scratch);
                            if (tr.frames == 0)
                                continue;
                            const bool looped = hasRealCycle(tr);
                            if (isSolved(rules, next, looped) || looped)
                                continue;
                            const Key nk = packKey(rules, next);
                            if (!vis.insert(nk).second)
                                continue;
                            if (vis.size() >= options.maxMisdirectionBfsStates)
                                break;
                            q.push_back(ScanNode{next, d + 1});

                            if (heur.dead(next) || isLateOptimal(nk))
                                continue;
                            const auto [sat, tot] =
                                conditionProgress(rules, next);
                            const int est = heur.estimate(next);
                            const bool cutHappened = next.cut != init.cut ||
                                                     next.alive != init.alive;
                            const bool nearCond =
                                (tot >= 2 && sat == tot - 1 &&
                                 (est <= 3 || cutHappened));
                            const bool nearDist = (tot >= 1 && est <= 1);
                            if (nearCond || nearDist) {
                                nearCandidates.push_back(ScanNode{next, d + 1});
                                if (nearCandidates.size() >= 24)
                                    break;
                            }
                        }
                    }

                    for (const ScanNode &nc : nearCandidates) {
                        SearchOptions popt;
                        popt.maxDepth = 5;
                        popt.maxStates = 4000;
                        popt.threads = 1;
                        popt.astar = false;
                        const SearchResult sr = probe.solveFrom(nc.world, popt);
                        if (sr.solved)
                            continue;
                        if (!sr.limited && !sr.timedOut) {
                            ++m.nearMissDeadEnds;
                        } else {
                            ++m.nearMissFarCount;
                        }
                        if (m.earliestNearMissDepth < 0 ||
                            nc.depth < m.earliestNearMissDepth) {
                            m.earliestNearMissDepth = nc.depth;
                        }
                    }
                }
            }

            // 4. 计算独立实验副分（0..20）与诊断标签
            const double choicePts =
                3.0 * clamp01((m.avgChoices - 1.20) / 1.80);
            double lurePts = 0.0;
            if (m.counterIntuitiveStart)
                lurePts += 1.5;
            lurePts += 2.5 * clamp01(m.temptingRatio / 0.55);
            if (!m.greedySolved && m.greedyLureDepth >= 2) {
                lurePts +=
                    2.0 * clamp01(static_cast<double>(m.greedyLureDepth - 1) /
                                  5.0);
            }
            if (m.greedySolved)
                lurePts *= 0.25;
            lurePts = std::min(6.0, lurePts);

            const double cliffPts = std::min(
                6.0,
                3.8 * clamp01(std::log2(1.0 + m.delayedCliffs) / 3.5) +
                    2.2 * clamp01(std::log2(1.0 + m.deadCliffs +
                                            m.highRegretBranches) /
                                  4.0));
            const double nearWeighted =
                2.0 * static_cast<double>(m.nearMissDeadEnds) +
                static_cast<double>(m.nearMissFarCount);
            const double nearPts =
                5.0 * clamp01(std::log2(1.0 + nearWeighted) / 4.2);
            m.score = round1(choicePts + lurePts + cliffPts + nearPts);

            if (!m.greedySolved && m.counterIntuitiveStart &&
                (m.greedyLureDepth >= 2 || m.delayedCliffs >= 1)) {
                m.tags.push_back(AnalyzeTag{
                    "TEMPTING_TRAP", "强第一眼诱饵陷阱",
                    "strong first-glance trap"});
            }
            if (m.delayedCliffs >= 2) {
                m.tags.push_back(AnalyzeTag{
                    "DELAYED_CLIFF", "多处延迟结算悬崖",
                    "multiple delayed cliffs"});
            }
            if (m.nearMissDeadEnds >= 1 || m.nearMissFarCount >= 2) {
                m.tags.push_back(AnalyzeTag{
                    "NEAR_MISS_TRAP", "存在近乎成功陷阱态",
                    "near-miss false summit"});
            }
            if (m.greedySolved) {
                m.tags.push_back(AnalyzeTag{
                    "GREEDY_SOLVABLE", "纯贪心直觉可直接通关",
                    "solvable by pure greedy play"});
            }
            if ((m.avgChoices <= 1.25 ||
                 (m.avgChoices <= 1.75 && m.temptingMoves == 0)) &&
                m.delayedCliffs == 0 && m.deadCliffs == 0 &&
                m.nearMissDeadEnds == 0 && m.nearMissFarCount == 0) {
                m.tags.push_back(AnalyzeTag{
                    "LINEAR_TUBE", "单线窄管子（低误导自由度）",
                    "narrow linear corridor"});
            }
        }

    } // namespace

    LevelAnalysis analyzeLevel(const LevelData &level, const RuleSet &rules,
                               const AnalyzeOptions &options) {
        const auto startClock = std::chrono::steady_clock::now();
        LevelAnalysis out;

        out.declaredMaps = rules.declaredMapCount;
        out.dynamicEntities = static_cast<int>(rules.dynamicSlots.size());
        for (int m = 0; m < rules.declaredMapCount; ++m) {
            const MapInfo &mi = rules.maps[static_cast<size_t>(m)];
            for (int y = 0; y < mi.height; ++y) {
                for (int x = 0; x < mi.width; ++x) {
                    const Cell c{static_cast<int16_t>(m),
                                 static_cast<int16_t>(x),
                                 static_cast<int16_t>(y)};
                    if (!rules.blocked(c))
                        ++out.floorCells;
                }
            }
        }

        // 第一步：获取最优解与骨架（中小关用一次 solveAll 同时求最短解与全解骨架，超限再回退主 BFS / witness）
        AllSolutionsResult dagAll;
        bool hasDagAll = false;
        if (options.forceGivenMoves) {
            if (options.givenMoves.empty()) {
                out.error = "缺少待分析的移动序列";
                return out;
            }
            out.source = "verify";
            out.moves = options.givenMoves;
            out.optimalKnown = false;
        } else {
            Solver solver(rules);
            bool solvedByDag = false;
            bool provenUnsolvable = false;

            if (options.maxDagVisited > 0 && options.maxDagSolutions > 0) {
                SearchOptions dagOpt;
                dagOpt.maxDepth = options.maxDepth;
                dagOpt.maxStates =
                    std::min(options.maxStates, options.maxDagVisited);
                dagOpt.threads = options.threads;
                dagOpt.collectMode = CollectMode::Shortest;
                dagOpt.maxSolutions = options.maxDagSolutions;
                dagOpt.timeoutSeconds =
                    options.timeoutSeconds > 0.0
                        ? std::min(options.timeoutSeconds, 5.0)
                        : 5.0;

                dagAll = solver.solveAll(dagOpt);
                if (dagAll.solved && !dagAll.solutions.empty()) {
                    solvedByDag = true;
                    hasDagAll = true;
                    out.source = "bfs";
                    out.optimalKnown = true;
                    out.moves = dagAll.solutions.front();
                    out.bfsVisited = dagAll.visited;
                    out.bfsExpanded = dagAll.expanded;
                    out.solveSeconds = dagAll.seconds;
                } else if (!dagAll.limited && !dagAll.timedOut &&
                           !dagAll.cancelled) {
                    provenUnsolvable = true;
                    out.bfsVisited = dagAll.visited;
                    out.bfsExpanded = dagAll.expanded;
                    out.solveSeconds = dagAll.seconds;
                }
            }

            if (!solvedByDag && provenUnsolvable) {
                if (!options.givenMoves.empty()) {
                    out.source = "witness";
                    out.optimalKnown = false;
                    out.moves = options.givenMoves;
                } else {
                    out.error = "关卡无解";
                    return out;
                }
            } else if (!solvedByDag) {
                SearchOptions searchOpt;
                searchOpt.maxDepth = options.maxDepth;
                searchOpt.maxStates = options.maxStates;
                searchOpt.threads = options.threads;
                searchOpt.timeoutSeconds = options.timeoutSeconds;

                const SearchResult sr = solver.solve(searchOpt);
                out.bfsVisited = sr.visited;
                out.bfsExpanded = sr.expanded;
                out.solveSeconds = sr.seconds;

                if (sr.solved) {
                    out.source = "bfs";
                    out.optimalKnown = true;
                    out.moves = sr.moves;
                } else if (!options.givenMoves.empty()) {
                    out.source = "witness";
                    out.optimalKnown = false;
                    out.moves = options.givenMoves;
                } else {
                    out.error = sr.timedOut  ? "求解超时且未提供 witness"
                                : sr.limited ? "达到状态/深度上限且未提供 witness"
                                             : "关卡无解";
                    return out;
                }
            }
        }

        const ReplayTrace trace = replayMoves(rules, out.moves);
        if (!trace.valid || !trace.solved) {
            out.error = "解路径回放校验未通关";
            return out;
        }
        out.ok = true;
        out.length = static_cast<int>(out.moves.size());
        if (out.floorCells > 0) {
            out.stepsPerFloor = static_cast<double>(out.length) /
                                static_cast<double>(out.floorCells);
        }
        if (out.dynamicEntities > 0) {
            out.stepsPerEntity = static_cast<double>(out.length) /
                                 static_cast<double>(out.dynamicEntities);
        }

        std::vector<uint8_t> visitedCellMask(
            static_cast<size_t>(rules.totalCells), 0);
        const auto markWorldCells = [&](const World &w) {
            for (int slot : rules.dynamicSlots) {
                if (!w.visible(rules, slot))
                    continue;
                const int cid = rules.cellId(w.cell[slot]);
                if (cid >= 0 && w.cell[slot].map < rules.declaredMapCount)
                    visitedCellMask[static_cast<size_t>(cid)] = 1;
            }
        };
        for (const World &st : trace.states)
            markWorldCells(st);
        for (const auto &frames : trace.framesPerTurn) {
            for (const World &f : frames)
                markWorldCells(f);
        }

        // 第二步：构建最优解骨架 DAG（直接复用第一步的 solveAll 结果，避免二次 BFS）
        std::vector<std::unordered_set<Key, KeyHash, KeyEq>> dagLayers;
        if (hasDagAll) {
            const AllSolutionsResult &all = dagAll;
            if (all.solved && !all.solutions.empty()) {
                out.dagKnown = true;
                out.solutionCount = all.solutions.size();
                out.solutionsTruncated = all.truncated;

                const int words = rules.layout.wordCount;
                dagLayers.reserve(static_cast<size_t>(out.length) + 1);
                for (int t = 0; t <= out.length; ++t) {
                    dagLayers.emplace_back(16, KeyHash{words}, KeyEq{words});
                }

                TurnScratch sc;
                for (const std::string &sol : all.solutions) {
                    World w = World::initial(rules);
                    dagLayers[0].insert(packKey(rules, w));
                    markWorldCells(w);
                    for (size_t step = 0; step < sol.size(); ++step) {
                        Direction d = Direction::North;
                        parseMoveChar(sol[step], d);
                        runTurn(rules, w, d, sc);
                        dagLayers[step + 1].insert(packKey(rules, w));
                        markWorldCells(w);
                    }
                }

                out.dagLayerWidths.resize(dagLayers.size());
                size_t widthSum = 0;
                for (size_t t = 0; t < dagLayers.size(); ++t) {
                    const size_t width = dagLayers[t].size();
                    out.dagLayerWidths[t] = width;
                    if (t >= 1 && t + 1 < dagLayers.size()) {
                        widthSum += width;
                        out.maxDagWidth = std::max(out.maxDagWidth, width);
                        if (width == 1)
                            ++out.chokePoints;
                    }
                }
                if (out.length > 1) {
                    const double interior = static_cast<double>(out.length - 1);
                    out.chokeRatio =
                        static_cast<double>(out.chokePoints) / interior;
                    out.avgDagWidth = static_cast<double>(widthSum) / interior;
                } else {
                    out.chokeRatio = 1.0;
                    out.avgDagWidth = 1.0;
                }
            }
        }

        int visitedFloor = 0;
        for (int cid = 0; cid < rules.totalCells; ++cid) {
            if (visitedCellMask[static_cast<size_t>(cid)] != 0)
                ++visitedFloor;
        }
        out.visitedFloorCells = visitedFloor;
        if (out.floorCells > 0) {
            out.spatialCoverage = static_cast<double>(visitedFloor) /
                                  static_cast<double>(out.floorCells);
        }

        // 第三步：沿主解轨迹统计深度、回撤、机关复用与赶路噪点
        std::vector<std::pair<int, std::vector<int>>> matchDistTables;
        std::vector<std::pair<int, Cell>> matchTargets;
        for (const RuleSet::Condition &cond : rules.conditions) {
            if (cond.kind != WinConditionType::Match)
                continue;
            if (cond.subjectSlot < 0 || cond.flagSlot < 0)
                continue;
            const Cell flagCell =
                rules.entities[static_cast<size_t>(cond.flagSlot)].home;
            matchDistTables.emplace_back(
                cond.subjectSlot, computeStaticDistancesTo(rules, flagCell));
            matchTargets.emplace_back(cond.subjectSlot, flagCell);
        }

        uint32_t entityRoles[kMaxEntities] = {};
        std::vector<uint8_t> usedStaticSlot(
            static_cast<size_t>(rules.entityCount), 0);
        std::vector<uint8_t> usedSwitchToggled(
            static_cast<size_t>(rules.entityCount), 0);
        std::vector<uint8_t> usedPlateChanged(
            static_cast<size_t>(rules.entityCount), 0);
        std::vector<uint8_t> usedKeyholeChanged(
            static_cast<size_t>(rules.entityCount), 0);
        std::vector<uint8_t> usedDoorPhysical(
            static_cast<size_t>(rules.entityCount), 0);
        std::vector<uint8_t> usedPortalPair(level.portalPairs.size(), 0);
        std::vector<uint8_t> usedContainer(
            static_cast<size_t>(rules.entityCount), 0);
        std::vector<uint8_t> usedAuxDynamic(
            static_cast<size_t>(rules.entityCount), 0);

        // 统计静态机关总数（压板、开关、门、钥匙孔、传送带、灯、传送门对与容器）
        int totalMechs = 0;
        for (int slot : rules.plateSlots) {
            (void)slot;
            ++totalMechs;
        }
        for (int slot : rules.switchSlots) {
            (void)slot;
            ++totalMechs;
        }
        for (int slot : rules.doorSlots) {
            (void)slot;
            ++totalMechs;
        }
        for (int slot : rules.keyholeSlots) {
            (void)slot;
            ++totalMechs;
        }
        for (int slot : rules.conveyorSlots) {
            (void)slot;
            ++totalMechs;
        }
        for (int slot : rules.lampSlots) {
            (void)slot;
            ++totalMechs;
        }
        totalMechs += static_cast<int>(level.portalPairs.size());
        for (int slot : rules.dynamicSlots) {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if (def.isParabox || def.isClone)
                ++totalMechs;
        }
        out.totalMechanisms = totalMechs;

        const auto findPortalPairIndex = [&](const Cell &from,
                                             const Cell &to) -> int {
            for (size_t i = 0; i < level.portalPairs.size(); ++i) {
                const PortalPairData &pair = level.portalPairs[i];
                const auto checkEnd = [&](const PortalEnd &entry,
                                          const PortalEnd &exitEnd) {
                    const auto itFrom = rules.mapIndexById.find(entry.mapId);
                    const auto itTo = rules.mapIndexById.find(exitEnd.mapId);
                    if (itFrom == rules.mapIndexById.end() ||
                        itTo == rules.mapIndexById.end()) {
                        return false;
                    }
                    const Cell ew{static_cast<int16_t>(itFrom->second),
                                  static_cast<int16_t>(entry.x),
                                  static_cast<int16_t>(entry.y)};
                    const Cell xw{static_cast<int16_t>(itTo->second),
                                  static_cast<int16_t>(exitEnd.x),
                                  static_cast<int16_t>(exitEnd.y)};
                    return stepCell(ew, entry.direction) == from &&
                           stepCell(xw, exitEnd.direction) == to;
                };
                if (checkEnd(pair.a, pair.b) || checkEnd(pair.b, pair.a))
                    return static_cast<int>(i);
            }
            return -1;
        };

        // 初始态已踩住的压板也记为已使用（例如开局即压着压力板、随后离开关门）
        for (int plateSlot : rules.plateSlots) {
            if (!trace.states[0].visible(rules, plateSlot))
                continue;
            for (int slot : rules.dynamicSlots) {
                if (trace.states[0].visible(rules, slot) &&
                    trace.states[0].cell[slot] ==
                        trace.states[0].cell[plateSlot]) {
                    usedStaticSlot[static_cast<size_t>(plateSlot)] = 1;
                    entityRoles[slot] |= RolePlate;
                }
            }
        }

        const int words = rules.layout.wordCount;
        int curStraightRun = 0;
        int curUnisonRun = 0;
        uint64_t prevDoors = trace.states[0].openDoors(rules);
        uint64_t prevLamps =
            rules.lampSlots.empty() ? 0 : trace.states[0].litLamps(rules);

        for (size_t t = 0; t < out.moves.size(); ++t) {
            const World &before = trace.states[t];
            const World &after = trace.states[t + 1];
            const TurnResult &tr = trace.turns[t];

            if (keyEquals(packKey(rules, before), packKey(rules, after),
                          words) &&
                !hasRealCycle(tr)) {
                ++out.noOpSteps;
            }

            if (hasRealCycle(tr))
                out.loopTriggered = true;

            bool anyNonPlayerMoved = false;
            bool anyMechanismEvent = false;

            const auto &frames = trace.framesPerTurn[t];
            World prevFrame = before;
            for (size_t fi = 0; fi < frames.size(); ++fi) {
                const World &curFrame = frames[fi];
                if (fi > 0 && curFrame.alive == prevFrame.alive &&
                    curFrame.cut == prevFrame.cut) {
                    ++out.conveyorFrames;
                    anyMechanismEvent = true;
                }

                // 逐帧检测跨门、跨容器、传送带、压板、钥匙锁存与切割
                for (int slot : rules.dynamicSlots) {
                    const bool aliveBefore =
                        ((prevFrame.alive >> slot) & 1) != 0;
                    const bool aliveAfter = ((curFrame.alive >> slot) & 1) != 0;
                    if (aliveBefore && !aliveAfter) {
                        ++out.cutEvents;
                        entityRoles[slot] |= RoleCut;
                        anyMechanismEvent = true;
                        for (int doorSlot : rules.doorSlots) {
                            if (prevFrame.visible(rules, doorSlot) &&
                                prevFrame.cell[doorSlot] ==
                                    prevFrame.cell[slot]) {
                                usedStaticSlot[static_cast<size_t>(doorSlot)] =
                                    1;
                            }
                        }
                        continue;
                    }
                    if (!aliveAfter)
                        continue;

                    const EntityDef &def =
                        rules.entities[static_cast<size_t>(slot)];
                    const Cell cBefore = prevFrame.cell[slot];
                    const Cell cAfter = curFrame.cell[slot];
                    const bool moved = !(cBefore == cAfter);

                    if (moved) {
                        entityRoles[slot] |= RoleMoved;
                        if (!def.isPlayer) {
                            anyNonPlayerMoved = true;
                            entityRoles[slot] |= RolePushed;
                        }
                        if (def.isParabox || def.isClone)
                            usedContainer[static_cast<size_t>(slot)] = 1;
                        else if (!def.isPlayer)
                            usedAuxDynamic[static_cast<size_t>(slot)] = 1;

                        const bool viaP =
                            steppedViaPortal(rules, cBefore, cAfter);
                        if (viaP) {
                            ++out.portalCrossings;
                            entityRoles[slot] |= RolePortal;
                            anyMechanismEvent = true;
                            const int pi = findPortalPairIndex(cBefore, cAfter);
                            if (pi >= 0)
                                usedPortalPair[static_cast<size_t>(pi)] = 1;
                        } else if (cBefore.map != cAfter.map) {
                            ++out.containerTransfers;
                            entityRoles[slot] |= RoleContainer;
                            anyMechanismEvent = true;
                            for (int cSlot : rules.dynamicSlots) {
                                const EntityDef &cd =
                                    rules.entities[static_cast<size_t>(cSlot)];
                                if ((cd.isParabox || cd.isClone) &&
                                    (cd.targetMap == cBefore.map ||
                                     cd.targetMap == cAfter.map)) {
                                    usedContainer[static_cast<size_t>(cSlot)] =
                                        1;
                                    entityRoles[cSlot] |= RoleAperture;
                                }
                            }
                            // 使用共享传送门穿越判据（兼容出容器直穿传送门，排除仅落于闲置传送门前）
                            for (size_t pi = 0; pi < level.portalPairs.size();
                                 ++pi) {
                                const PortalPairData &pair =
                                    level.portalPairs[pi];
                                const auto itA =
                                    rules.mapIndexById.find(pair.a.mapId);
                                const auto itB =
                                    rules.mapIndexById.find(pair.b.mapId);
                                if (itA == rules.mapIndexById.end() ||
                                    itB == rules.mapIndexById.end()) {
                                    continue;
                                }
                                const Cell wA{static_cast<int16_t>(itA->second),
                                              static_cast<int16_t>(pair.a.x),
                                              static_cast<int16_t>(pair.a.y)};
                                const Cell wB{static_cast<int16_t>(itB->second),
                                              static_cast<int16_t>(pair.b.x),
                                              static_cast<int16_t>(pair.b.y)};
                                if (entityCrossedPortalPair(
                                        rules, prevFrame, curFrame, slot,
                                        stepCell(wA, pair.a.direction),
                                        stepCell(wB, pair.b.direction))) {
                                    usedPortalPair[pi] = 1;
                                    entityRoles[slot] |= RolePortal;
                                }
                            }
                        }
                    }

                    if (rules.hasConveyors) {
                        const int cvBefore =
                            conveyorAt(rules, prevFrame, cBefore);
                        if (cvBefore >= 0 && moved) {
                            usedStaticSlot[static_cast<size_t>(cvBefore)] = 1;
                            entityRoles[slot] |= RoleConveyor;
                            anyMechanismEvent = true;
                        }
                        const int cvAfter = conveyorAt(rules, curFrame, cAfter);
                        if (cvAfter >= 0) {
                            usedStaticSlot[static_cast<size_t>(cvAfter)] = 1;
                            entityRoles[slot] |= RoleConveyor;
                        }
                    }

                    if (def.isKey && def.keyholeSlot >= 0 &&
                        curFrame.visible(rules, def.keyholeSlot) &&
                        curFrame.cell[def.keyholeSlot] == cAfter) {
                        usedStaticSlot[static_cast<size_t>(def.keyholeSlot)] =
                            1;
                        entityRoles[slot] |= RoleKeyLatch;
                    }

                    for (int plateSlot : rules.plateSlots) {
                        if (curFrame.visible(rules, plateSlot) &&
                            curFrame.cell[plateSlot] == cAfter) {
                            usedStaticSlot[static_cast<size_t>(plateSlot)] = 1;
                            entityRoles[slot] |= RolePlate;
                        }
                    }
                }

                if (curFrame.cut != prevFrame.cut) {
                    ++out.cutEvents;
                    anyMechanismEvent = true;
                }

                const uint64_t swDiff = prevFrame.latch ^ curFrame.latch;
                if (swDiff != 0) {
                    uint64_t m = swDiff;
                    while (m != 0) {
                        const int swSlot = __builtin_ctzll(m);
                        m &= m - 1;
                        ++out.switchToggles;
                        usedStaticSlot[static_cast<size_t>(swSlot)] = 1;
                        usedSwitchToggled[static_cast<size_t>(swSlot)] = 1;
                        anyMechanismEvent = true;
                    }
                    // 标记本帧仍在场的相关推手参与顶开关
                    for (int slot : rules.dynamicSlots) {
                        if (!prevFrame.visible(rules, slot))
                            continue;
                        for (Direction d : {Direction::North, Direction::East,
                                            Direction::South, Direction::West}) {
                            const PortalStep st =
                                stepPortal(rules, prevFrame.cell[slot], d);
                            const int cid = rules.cellId(st.cell);
                            if (cid >= 0) {
                                const int sw =
                                    rules
                                        .switchAtCell[static_cast<size_t>(cid)];
                                if (sw >= 0 && ((swDiff >> sw) & 1) != 0)
                                    entityRoles[slot] |= RoleSwitch;
                            }
                        }
                    }
                }

                const uint64_t curDoors = curFrame.openDoors(rules);
                const uint64_t doorDiff = prevDoors ^ curDoors;
                if (doorDiff != 0) {
                    uint64_t m = doorDiff;
                    while (m != 0) {
                        const int dSlot = __builtin_ctzll(m);
                        m &= m - 1;
                        ++out.doorTransitions;
                        usedStaticSlot[static_cast<size_t>(dSlot)] = 1;
                        anyMechanismEvent = true;
                    }
                    prevDoors = curDoors;
                }

                if (!rules.lampSlots.empty()) {
                    const uint64_t curLamps = curFrame.litLamps(rules);
                    const uint64_t lampDiff = prevLamps ^ curLamps;
                    if (lampDiff != 0) {
                        uint64_t m = lampDiff;
                        while (m != 0) {
                            const int lSlot = __builtin_ctzll(m);
                            m &= m - 1;
                            usedStaticSlot[static_cast<size_t>(lSlot)] = 1;
                            anyMechanismEvent = true;
                        }
                        prevLamps = curLamps;
                    }
                }

                for (int plateSlot : rules.plateSlots) {
                    if (isPlatePressed(rules, prevFrame, plateSlot) !=
                        isPlatePressed(rules, curFrame, plateSlot)) {
                        usedPlateChanged[static_cast<size_t>(plateSlot)] = 1;
                    }
                }
                for (int khSlot : rules.keyholeSlots) {
                    if (prevFrame.keyholeActive(rules, khSlot) !=
                        curFrame.keyholeActive(rules, khSlot)) {
                        usedKeyholeChanged[static_cast<size_t>(khSlot)] = 1;
                    }
                }
                for (int doorSlot : rules.doorSlots) {
                    if (doorPhysicallyUsed(rules, prevFrame, curFrame,
                                           doorSlot)) {
                        usedDoorPhysical[static_cast<size_t>(doorSlot)] = 1;
                    }
                }

                prevFrame = curFrame;
            }

            // 若门在开着时有实体踏入，也计为该门被使用
            for (int doorSlot : rules.doorSlots) {
                if (!after.visible(rules, doorSlot))
                    continue;
                for (int slot : rules.dynamicSlots) {
                    if (after.visible(rules, slot) &&
                        after.cell[slot] == after.cell[doorSlot]) {
                        usedStaticSlot[static_cast<size_t>(doorSlot)] = 1;
                    }
                }
            }

            if (anyNonPlayerMoved)
                ++out.pushSteps;

            // 反直觉回撤与离旗统计
            for (size_t mi = 0; mi < matchDistTables.size(); ++mi) {
                const int subSlot = matchDistTables[mi].first;
                if (!before.visible(rules, subSlot) ||
                    !after.visible(rules, subSlot)) {
                    continue;
                }
                const Cell cBefore = before.cell[subSlot];
                const Cell cAfter = after.cell[subSlot];
                if (cAfter == matchTargets[mi].second)
                    entityRoles[subSlot] |= RoleFlag;
                if (cBefore == matchTargets[mi].second &&
                    !(cAfter == matchTargets[mi].second)) {
                    ++out.flagVacates;
                }
                const int bCid = rules.cellId(cBefore);
                const int aCid = rules.cellId(cAfter);
                if (bCid >= 0 && aCid >= 0) {
                    const int db =
                        matchDistTables[mi].second[static_cast<size_t>(bCid)];
                    const int da =
                        matchDistTables[mi].second[static_cast<size_t>(aCid)];
                    if (db >= 0 && da > db)
                        ++out.goalDetours;
                }
            }

            // 细分纯空走：区分抵墙错位停拍与齐步直走，仅将长齐步直走/超长顶墙/空步计入无效赶路
            const bool pureWalk = !anyNonPlayerMoved && !anyMechanismEvent;
            int playersMoved = 0;
            int playersBlocked = 0;
            for (int pSlot : rules.playerSlots) {
                if (!before.visible(rules, pSlot) ||
                    !after.visible(rules, pSlot)) {
                    continue;
                }
                if (before.cell[pSlot] == after.cell[pSlot])
                    ++playersBlocked;
                else
                    ++playersMoved;
            }
            const bool isPhaseShift =
                pureWalk && playersMoved > 0 && playersBlocked > 0;
            const bool isUnisonWalk =
                pureWalk && playersMoved > 0 && playersBlocked == 0;
            const bool isNoOpStep =
                keyEquals(packKey(rules, before), packKey(rules, after),
                          words) &&
                !hasRealCycle(tr);

            if (isPhaseShift)
                ++out.phaseShiftWalkSteps;

            if (pureWalk && playersMoved > 0 && t > 0 &&
                out.moves[t] == out.moves[t - 1] && curStraightRun > 0) {
                ++out.straightRunSteps;
                ++curStraightRun;
            } else {
                curStraightRun = (pureWalk && playersMoved > 0) ? 1 : 0;
            }
            out.maxStraightRun = std::max(out.maxStraightRun, curStraightRun);

            if (isUnisonWalk && t > 0 && out.moves[t] == out.moves[t - 1] &&
                curUnisonRun > 0) {
                ++curUnisonRun;
            } else {
                curUnisonRun = isUnisonWalk ? 1 : 0;
            }
            out.maxUnisonRun = std::max(out.maxUnisonRun, curUnisonRun);

            if (isNoOpStep || (isUnisonWalk && curUnisonRun >= 3) ||
                (isPhaseShift && curStraightRun >= 5)) {
                ++out.tediousWalkSteps;
            }
        }

        // 通关时点亮的灯或被灯条件引用的灯记为使用
        for (const RuleSet::Condition &cond : rules.conditions) {
            if (cond.kind != WinConditionType::Lamps)
                continue;
            for (const auto &entry : cond.lampStates) {
                if (entry.first >= 0 && entry.first < rules.entityCount)
                    usedStaticSlot[static_cast<size_t>(entry.first)] = 1;
            }
        }

        int usedMechs = 0;
        for (int slot : rules.plateSlots)
            usedMechs += usedStaticSlot[static_cast<size_t>(slot)] ? 1 : 0;
        for (int slot : rules.switchSlots)
            usedMechs += usedStaticSlot[static_cast<size_t>(slot)] ? 1 : 0;
        for (int slot : rules.doorSlots)
            usedMechs += usedStaticSlot[static_cast<size_t>(slot)] ? 1 : 0;
        for (int slot : rules.keyholeSlots)
            usedMechs += usedStaticSlot[static_cast<size_t>(slot)] ? 1 : 0;
        for (int slot : rules.conveyorSlots)
            usedMechs += usedStaticSlot[static_cast<size_t>(slot)] ? 1 : 0;
        for (int slot : rules.lampSlots)
            usedMechs += usedStaticSlot[static_cast<size_t>(slot)] ? 1 : 0;
        for (uint8_t used : usedPortalPair)
            usedMechs += used ? 1 : 0;
        for (int slot : rules.dynamicSlots) {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if (def.isParabox || def.isClone)
                usedMechs += usedContainer[static_cast<size_t>(slot)] ? 1 : 0;
        }
        out.usedMechanisms = usedMechs;
        if (out.totalMechanisms > 0) {
            out.mechanismUtilization =
                static_cast<double>(out.usedMechanisms) /
                static_cast<double>(out.totalMechanisms);
        } else {
            out.mechanismUtilization = 1.0;
        }

        for (int slot : rules.dynamicSlots) {
            // 去掉最基础的 RoleMoved，只计实质机关/互动角色
            const uint32_t interactive = entityRoles[slot] & ~RoleMoved;
            const int roles = __builtin_popcount(interactive);
            if (roles >= 2) {
                ++out.multiRoleEntities;
                out.extraEntityRoles += roles - 1;
            }
        }

        if (out.length > 0) {
            out.pushRatio = static_cast<double>(out.pushSteps) /
                            static_cast<double>(out.length);
            out.tediumRatio = static_cast<double>(out.tediousWalkSteps) /
                              static_cast<double>(out.length);
        }

        // 计算健康留白指数与孤立/纵深废区分布
        computeWhitespaceMetrics(rules, visitedCellMask, usedStaticSlot, out);

        // 第四步：终局反图漏斗
        const World &goalWorld = trace.states.back();
        const World *preGoalWorld =
            trace.states.size() >= 2
                ? &trace.states[trace.states.size() - 2]
                : nullptr;
        const bool goalLooped =
            !trace.turns.empty() && hasRealCycle(trace.turns.back());
        if (goalLooped) {
            const TurnResult &lastTr = trace.turns.back();
            out.loopCycleLength = lastTr.frames - lastTr.loopFrom;
        }
        const bool lastStepMapCut =
            preGoalWorld != nullptr && preGoalWorld->cut != goalWorld.cut;
        computeReverseFunnel(rules, goalWorld, preGoalWorld, goalLooped,
                             lastStepMapCut, options, out);

        // 组装逃课审计清单（按优先级上限 32 项，仅收录最优解中实际触发过的对象）
        std::vector<AuditItem> auditItems;
        const auto addAuditItem = [&](AuditItem item) {
            if (auditItems.size() < 32)
                auditItems.push_back(std::move(item));
        };
        for (int slot : rules.switchSlots) {
            if (usedSwitchToggled[static_cast<size_t>(slot)] != 0) {
                addAuditItem(AuditItem{
                    AuditItem::Kind::Switch,
                    rules.entities[static_cast<size_t>(slot)].id, "switch",
                    slot, -1, Cell{}, Cell{}});
            }
        }
        for (int slot : rules.plateSlots) {
            if (usedPlateChanged[static_cast<size_t>(slot)] != 0) {
                addAuditItem(AuditItem{
                    AuditItem::Kind::Plate,
                    rules.entities[static_cast<size_t>(slot)].id, "plate", slot,
                    -1, Cell{}, Cell{}});
            }
        }
        for (int slot : rules.keyholeSlots) {
            if (usedKeyholeChanged[static_cast<size_t>(slot)] != 0) {
                addAuditItem(AuditItem{
                    AuditItem::Kind::Keyhole,
                    rules.entities[static_cast<size_t>(slot)].id, "keyhole",
                    slot, -1, Cell{}, Cell{}});
            }
        }
        for (int slot : rules.doorSlots) {
            if (usedDoorPhysical[static_cast<size_t>(slot)] != 0) {
                addAuditItem(AuditItem{
                    AuditItem::Kind::Door,
                    rules.entities[static_cast<size_t>(slot)].id, "door", slot,
                    -1, Cell{}, Cell{}});
            }
        }
        for (size_t pi = 0; pi < level.portalPairs.size(); ++pi) {
            if (usedPortalPair[pi] == 0)
                continue;
            const PortalPairData &pair = level.portalPairs[pi];
            const auto itA = rules.mapIndexById.find(pair.a.mapId);
            const auto itB = rules.mapIndexById.find(pair.b.mapId);
            if (itA == rules.mapIndexById.end() ||
                itB == rules.mapIndexById.end()) {
                continue;
            }
            const Cell wA{static_cast<int16_t>(itA->second),
                          static_cast<int16_t>(pair.a.x),
                          static_cast<int16_t>(pair.a.y)};
            const Cell wB{static_cast<int16_t>(itB->second),
                          static_cast<int16_t>(pair.b.x),
                          static_cast<int16_t>(pair.b.y)};
            addAuditItem(AuditItem{
                AuditItem::Kind::Portal, pair.id, "portal", -1, -1,
                stepCell(wA, pair.a.direction),
                stepCell(wB, pair.b.direction)});
        }
        for (int slot : rules.dynamicSlots) {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if ((def.isParabox || def.isClone) &&
                usedContainer[static_cast<size_t>(slot)] != 0) {
                addAuditItem(AuditItem{AuditItem::Kind::Container, def.id,
                                       "container", slot, def.targetMap, Cell{},
                                       Cell{}});
            }
        }
        // 标记初始不在目标旗上的 Match 主体，跳过其辅助箱审计
        std::vector<uint8_t> offFlagMatchSubject(
            static_cast<size_t>(rules.entityCount), 0);
        const World &initWorldRef = trace.states[0];
        for (const auto &mt : matchTargets) {
            const int subSlot = mt.first;
            if (!initWorldRef.visible(rules, subSlot) ||
                !(initWorldRef.cell[subSlot] == mt.second)) {
                offFlagMatchSubject[static_cast<size_t>(subSlot)] = 1;
            }
        }
        for (int slot : rules.dynamicSlots) {
            if (usedAuxDynamic[static_cast<size_t>(slot)] == 0 ||
                offFlagMatchSubject[static_cast<size_t>(slot)] != 0) {
                continue;
            }
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            addAuditItem(AuditItem{AuditItem::Kind::AuxDynamic, def.id,
                                   def.isKey ? "key" : "box", slot, -1, Cell{},
                                   Cell{}});
        }
        if (out.flagVacates > 0) {
            addAuditItem(AuditItem{AuditItem::Kind::FlagVacate, "flag-vacate",
                                   "flag-vacate", -1, -1, Cell{}, Cell{}});
        }

        // 第五步：全状态图反向标距与活态 SCC 缩点、玩家直觉探索、次优逃课审计、消融与误导体检
        const Heuristic fastHeur(rules, Heuristic::Mode::Fast);
        const FullStateGraph fullGraph = buildStateGraphAnalysis(
            rules, trace, auditItems, matchTargets, fastHeur, options, out);
        computePlayerExplore(fullGraph, options, out);
        computeCheeseAudit(fullGraph, auditItems, options, out);
        if (options.simulate)
            runPlaySimulation(rules, fullGraph, fastHeur, options, out);
        if (options.ablate)
            runTileAblation(level, rules, visitedCellMask, options, out);
        computeMisdirection(rules, trace, dagLayers,
                            fullGraph.complete ? &fullGraph : nullptr, options,
                            out);

        // 第六步：计算透明 0..100 分项分与告警/亮点标签
        computeScoresAndTags(out);

        const auto endClock = std::chrono::steady_clock::now();
        out.totalSeconds =
            std::chrono::duration<double>(endClock - startClock).count();
        return out;
    }

} // namespace parallel
