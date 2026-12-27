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

        /** 按 5×20 透明加权公式计算综合参考分，并生成告警与亮点标签 */
        void computeScoresAndTags(LevelAnalysis &out) {
            // 1. 信息密度（0..20）：步数/地板格 + 步数/动态体 + 空间覆盖率
            const double densityScore =
                clamp01(out.stepsPerFloor / 0.80) * 10.0 +
                clamp01(out.stepsPerEntity / 6.0) * 6.0 +
                clamp01(out.spatialCoverage / 0.75) * 4.0;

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

            // 5. 操作干净度（0..20）
            double clean = 20.0;
            if (out.tediumRatio > 0.15)
                clean -= clamp01((out.tediumRatio - 0.15) / 0.35) * 8.0;
            if (out.maxStraightRun >= 4) {
                clean -=
                    clamp01(static_cast<double>(out.maxStraightRun - 3) / 5.0) *
                    4.0;
            }
            if (out.spatialCoverage < 0.45)
                clean -= clamp01((0.45 - out.spatialCoverage) / 0.35) * 4.0;
            if (out.ablationRan && out.redundantRatio > 0.15)
                clean -= clamp01((out.redundantRatio - 0.15) / 0.35) * 4.0;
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
            } else if (out.spatialCoverage < 0.40 && out.floorCells >= 16) {
                out.warnings.push_back(AnalyzeTag{
                    "DEAD_SPACE",
                    "地板利用率偏低（" +
                        std::to_string(
                            static_cast<int>(out.spatialCoverage * 100.0)) +
                        "%）",
                    "low floor coverage (" +
                        std::to_string(
                            static_cast<int>(out.spatialCoverage * 100.0)) +
                        "%)"});
            }
            if (out.totalMechanisms > out.usedMechanisms) {
                const int unused = out.totalMechanisms - out.usedMechanisms;
                out.warnings.push_back(AnalyzeTag{
                    "UNUSED_MECHANISM",
                    "存在未触发机关（" + std::to_string(unused) + " 个）",
                    "unused mechanisms (" + std::to_string(unused) + ")"});
            }
            if (out.tediumRatio >= 0.30 || out.maxStraightRun >= 5) {
                out.warnings.push_back(AnalyzeTag{
                    "HIGH_TEDIUM",
                    "连续赶路偏多（最长直走 " +
                        std::to_string(out.maxStraightRun) + " 步）",
                    "high hallway tedium (max run " +
                        std::to_string(out.maxStraightRun) + ")"});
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
            if (out.floorCells >= 30 && out.stepsPerFloor < 0.35) {
                out.warnings.push_back(AnalyzeTag{
                    "LOW_DENSITY", "地图偏大而步数偏短（信息密度低）",
                    "large board with low step density"});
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

        /** 全可达状态图与反向最短距结果（供 P2 体检与误导分析 O(1) 查表共用） */
        struct FullStateGraph {
            struct Node {
                Key key;
                uint32_t out[4] = {kGraphNoEdge, kGraphNoEdge, kGraphNoEdge,
                                   kGraphNoEdge};
                uint16_t distFromStart = 0;
                bool isWin = false;
            };

            bool complete = false;
            std::vector<Node> nodes;
            std::unordered_map<Key, uint32_t, KeyHash, KeyEq> keyToId;
            std::vector<int> distToWin;
        };

        /**
         * 构建全可达状态图并执行反向最短距、延迟死锁深度与活态 SCC 缩点分析
         * @description
         * 不启用 boxSymmetry 与 DeadlockPruner，完整收录所有活态与死态；
         * 超出 maxStateGraphStates 时立即中止并标记 truncated，由调用方回退有界探测。
         */
        FullStateGraph buildStateGraphAnalysis(const RuleSet &rules,
                                               const ReplayTrace &trace,
                                               const AnalyzeOptions &options,
                                               LevelAnalysis &out) {
            const int words = rules.layout.wordCount;
            FullStateGraph fg;
            fg.keyToId = std::unordered_map<Key, uint32_t, KeyHash, KeyEq>(
                64, KeyHash{words}, KeyEq{words});

            StateGraphAnalysis &sg = out.stateGraph;
            if (!options.analyzeStateGraph || options.maxStateGraphStates == 0)
                return fg;
            sg.attempted = true;

            constexpr Direction kDirs[4] = {Direction::North, Direction::East,
                                            Direction::South, Direction::West};
            TurnScratch scratch;
            scratch.trackLoopWin = rules.hasLoopCondition;

            const size_t cap = options.maxStateGraphStates;
            fg.nodes.reserve(std::min<size_t>(cap, 4096));

            const World root = World::initial(rules);
            const Key rootKey = packKey(rules, root);
            const bool rootWin = isSolved(rules, root, rules.initialLooped);
            fg.nodes.push_back(FullStateGraph::Node{
                rootKey,
                {kGraphNoEdge, kGraphNoEdge, kGraphNoEdge, kGraphNoEdge},
                0,
                rootWin});
            fg.keyToId.emplace(rootKey, 0);

            World cur = World::initial(rules);
            World next = World::initial(rules);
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
                    const TurnResult tr =
                        runTurn(rules, next, kDirs[d], scratch);
                    if (tr.frames == 0)
                        continue;
                    const bool looped = hasRealCycle(tr);
                    if (looped) {
                        if (tr.loopSolved) {
                            fg.nodes[u].out[d] = kGraphWinTerminal;
                            ++winLoopTransitions;
                        } else {
                            fg.nodes[u].out[d] = kGraphDeadLoopTerminal;
                        }
                        continue;
                    }

                    const Key nk = packKey(rules, next);
                    if (keyEquals(nk, fg.nodes[u].key, words))
                        continue;

                    const auto it = fg.keyToId.find(nk);
                    if (it != fg.keyToId.end()) {
                        fg.nodes[u].out[d] = it->second;
                        continue;
                    }
                    if (fg.nodes.size() >= cap) {
                        truncated = true;
                        break;
                    }
                    const uint32_t vid = static_cast<uint32_t>(fg.nodes.size());
                    const bool win = isSolved(rules, next, false);
                    fg.nodes.push_back(FullStateGraph::Node{
                        nk,
                        {kGraphNoEdge, kGraphNoEdge, kGraphNoEdge,
                         kGraphNoEdge},
                        nextDist,
                        win});
                    fg.keyToId.emplace(nk, vid);
                    fg.nodes[u].out[d] = vid;
                }
                if (truncated)
                    break;
            }

            if (truncated) {
                sg.truncated = true;
                sg.complete = false;
                sg.totalStates = fg.nodes.size();
                fg.nodes.clear();
                fg.keyToId.clear();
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
                    const auto it = fg.keyToId.find(tk);
                    if (it == fg.keyToId.end())
                        continue;
                    const int c = sccOf[it->second];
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
            }

            return fg;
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

            for (size_t pi = 0; pi < probeLimit; ++pi) {
                const OffPathBranch &c = candidates[pi];
                bool provenDead = false;
                bool isTrap = false;

                if (c.nonWinLoop || c.deadHeur) {
                    provenDead = true;
                } else if (fullGraph != nullptr && fullGraph->complete) {
                    const auto it = fullGraph->keyToId.find(c.key);
                    if (it != fullGraph->keyToId.end()) {
                        const int dist = fullGraph->distToWin[it->second];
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
                    Solver probe(rules);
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
                        Solver probe(rules);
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

        // 第一步：获取解路径（优先精确 BFS，超限时回退给定 witness）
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

        // 第二步：枚举最优解骨架 DAG（仅 BFS 已解且状态量可控时）
        std::vector<std::unordered_set<Key, KeyHash, KeyEq>> dagLayers;
        if (out.optimalKnown && out.bfsVisited <= options.maxDagVisited) {
            Solver dagSolver(rules);
            SearchOptions dagOpt;
            dagOpt.maxDepth = out.length;
            dagOpt.maxStates =
                std::max<size_t>(out.bfsVisited * 2 + 10000, 100000);
            dagOpt.threads = options.threads;
            dagOpt.collectMode = CollectMode::Shortest;
            dagOpt.maxSolutions = options.maxDagSolutions;
            dagOpt.timeoutSeconds =
                options.timeoutSeconds > 0.0
                    ? std::min(options.timeoutSeconds, 5.0)
                    : 5.0;

            const AllSolutionsResult all = dagSolver.solveAll(dagOpt);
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
        std::vector<uint8_t> usedPortalPair(level.portalPairs.size(), 0);
        std::vector<uint8_t> usedContainer(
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
                            // 兼容出容器直穿传送门（落点位于某传送门出口工作格）
                            for (size_t pi = 0; pi < level.portalPairs.size();
                                 ++pi) {
                                const PortalPairData &pair =
                                    level.portalPairs[pi];
                                const auto hitsExit = [&](const PortalEnd &e) {
                                    const auto it =
                                        rules.mapIndexById.find(e.mapId);
                                    if (it == rules.mapIndexById.end())
                                        return false;
                                    const Cell w{
                                        static_cast<int16_t>(it->second),
                                        static_cast<int16_t>(e.x),
                                        static_cast<int16_t>(e.y)};
                                    return stepCell(w, e.direction) == cAfter;
                                };
                                if (hitsExit(pair.a) || hitsExit(pair.b)) {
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
                        }
                        prevLamps = curLamps;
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

            // 连续同向空走统计
            const bool pureWalk = !anyNonPlayerMoved && !anyMechanismEvent;
            if (pureWalk && t > 0 && out.moves[t] == out.moves[t - 1]) {
                ++out.straightRunSteps;
                ++curStraightRun;
                out.maxStraightRun =
                    std::max(out.maxStraightRun, curStraightRun);
            } else {
                curStraightRun = pureWalk ? 1 : 0;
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
            out.tediumRatio = static_cast<double>(out.straightRunSteps) /
                              static_cast<double>(out.length);
        }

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

        // 第五步：全状态图反向标距与活态 SCC 缩点、可选废格消融体检、独立误导体检
        const FullStateGraph fullGraph =
            buildStateGraphAnalysis(rules, trace, options, out);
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
