// SPDX-License-Identifier: MIT

#include "analysis/graph-export.h"

#include "engine/turn.h"
#include "engine/world.h"
#include "search/heuristic.h"
#include "search/search.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <memory>
#include <cstdint>
#include <cstring>
#include <iomanip>
#include <limits>
#include <queue>
#include <sstream>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>

namespace parallel {

    namespace {

        constexpr Direction kDirs[4] = {Direction::North, Direction::East,
                                        Direction::South, Direction::West};
        constexpr uint32_t kEmptyBucket = std::numeric_limits<uint32_t>::max();
        constexpr int32_t kDistInf = 1000000000;

        struct RawNode {
            Key key;
            int32_t out[4] = {kExportNoEdge, kExportNoEdge, kExportNoEdge,
                              kExportNoEdge};
            int32_t parent = -1;
            int8_t parentMove = -1;
            uint16_t distFromStart = 0;
            int16_t phi = 0;
            bool isWin = false;
        };

        struct OpenIndex {
            int words = 1;
            std::vector<uint32_t> buckets;
            size_t count = 0;

            void init(int wordCount, size_t initialCap = 2048) {
                words = wordCount;
                size_t cap = 64;
                while (cap < initialCap)
                    cap <<= 1;
                buckets.assign(cap, kEmptyBucket);
                count = 0;
            }

            uint32_t find(const std::vector<RawNode> &nodes,
                          const Key &key) const {
                if (buckets.empty())
                    return kEmptyBucket;
                const size_t mask = buckets.size() - 1;
                size_t slot = static_cast<size_t>(hashKey(key, words)) & mask;
                while (true) {
                    const uint32_t id = buckets[slot];
                    if (id == kEmptyBucket)
                        return kEmptyBucket;
                    if (keyEquals(nodes[id].key, key, words))
                        return id;
                    slot = (slot + 1) & mask;
                }
            }

            void insert(const std::vector<RawNode> &nodes, const Key &key,
                        uint32_t id) {
                if ((count + 1) * 10 >= buckets.size() * 7)
                    rehash(nodes, buckets.empty() ? 2048 : buckets.size() * 2);
                const size_t mask = buckets.size() - 1;
                size_t slot = static_cast<size_t>(hashKey(key, words)) & mask;
                while (buckets[slot] != kEmptyBucket)
                    slot = (slot + 1) & mask;
                buckets[slot] = id;
                ++count;
            }

            void clear() {
                buckets.clear();
                buckets.shrink_to_fit();
                count = 0;
            }

        private:
            void rehash(const std::vector<RawNode> &nodes, size_t newCap) {
                std::vector<uint32_t> next(newCap, kEmptyBucket);
                const size_t mask = newCap - 1;
                for (uint32_t id : buckets) {
                    if (id == kEmptyBucket)
                        continue;
                    size_t slot =
                        static_cast<size_t>(hashKey(nodes[id].key, words)) &
                        mask;
                    while (next[slot] != kEmptyBucket)
                        slot = (slot + 1) & mask;
                    next[slot] = id;
                }
                buckets.swap(next);
            }
        };

        /** 对活态子图运行迭代版 Tarjan SCC（避免大深度递归栈溢出） */
        void computeLiveScc(const std::vector<RawNode> &nodes,
                            const std::vector<int32_t> &distToWin,
                            std::vector<int32_t> &sccOf,
                            std::vector<uint32_t> &sccSize) {
            const size_t N = nodes.size();
            sccOf.assign(N, -1);
            sccSize.clear();

            std::vector<int32_t> disc(N, -1);
            std::vector<int32_t> low(N, 0);
            std::vector<uint8_t> onStack(N, 0);
            std::vector<uint32_t> tarjanStack;
            tarjanStack.reserve(std::min<size_t>(N, 4096));

            struct Frame {
                uint32_t u;
                int edgeIdx;
            };
            std::vector<Frame> callStack;
            callStack.reserve(std::min<size_t>(N, 4096));

            int32_t timer = 0;

            for (size_t start = 0; start < N; ++start) {
                if (distToWin[start] < 0 || disc[start] >= 0)
                    continue;
                callStack.push_back(Frame{static_cast<uint32_t>(start), 0});
                while (!callStack.empty()) {
                    Frame &top = callStack.back();
                    const uint32_t u = top.u;
                    if (top.edgeIdx == 0 && disc[u] < 0) {
                        disc[u] = low[u] = timer++;
                        tarjanStack.push_back(u);
                        onStack[u] = 1;
                    }

                    bool descended = false;
                    while (top.edgeIdx < 4) {
                        const int32_t v = nodes[u].out[top.edgeIdx++];
                        if (v < 0 || distToWin[static_cast<size_t>(v)] < 0)
                            continue;
                        if (disc[static_cast<size_t>(v)] < 0) {
                            callStack.push_back(
                                Frame{static_cast<uint32_t>(v), 0});
                            descended = true;
                            break;
                        }
                        if (onStack[static_cast<size_t>(v)]) {
                            low[u] = std::min(low[u],
                                              disc[static_cast<size_t>(v)]);
                        }
                    }
                    if (descended)
                        continue;

                    if (low[u] == disc[u]) {
                        const int32_t cid =
                            static_cast<int32_t>(sccSize.size());
                        uint32_t sz = 0;
                        while (true) {
                            const uint32_t w = tarjanStack.back();
                            tarjanStack.pop_back();
                            onStack[w] = 0;
                            sccOf[w] = cid;
                            ++sz;
                            if (w == u)
                                break;
                        }
                        sccSize.push_back(sz);
                    }

                    const uint32_t finished = u;
                    callStack.pop_back();
                    if (!callStack.empty()) {
                        const uint32_t parentU = callStack.back().u;
                        low[parentU] =
                            std::min(low[parentU], low[finished]);
                    }
                }
            }
        }

    } // namespace

    ExportedStateGraph buildExportedStateGraph(
        const LevelData &level, const RuleSet &rules,
        const GraphExportOptions &options) {
        ExportedStateGraph out;
        out.levelPath = options.levelPath;
        out.levelJson = options.levelJson;
        out.maxStates = std::max<size_t>(1, options.maxStates);

        const int words = rules.layout.wordCount;
        const size_t cap = out.maxStates;

        std::vector<RawNode> raw;
        raw.reserve(std::min<size_t>(cap, 4096));
        OpenIndex index;
        index.init(words, std::min<size_t>(cap * 2, 8192));

        TurnScratch scratch;
        scratch.trackLoopWin = rules.hasLoopCondition;
        const Heuristic heur(rules, Heuristic::Mode::Fast);

        auto clampPhi = [](int v) -> int16_t {
            if (v < 0)
                return 10000;
            return static_cast<int16_t>(std::min(v, 30000));
        };

        const World root = World::initial(rules);
        const Key rootKey = packKey(rules, root);
        const bool rootWin = isSolved(rules, root, rules.initialLooped);
        const int16_t rootPhi =
            rootWin ? int16_t{0} : clampPhi(heur.estimateVisual(root));
        raw.push_back(RawNode{
            rootKey,
            {kExportNoEdge, kExportNoEdge, kExportNoEdge, kExportNoEdge},
            -1,
            -1,
            0,
            rootPhi,
            rootWin});
        index.insert(raw, rootKey, 0);

        World cur = World::initial(rules);
        World next = World::initial(rules);
        bool truncated = false;

        // 1. 有界正向 BFS 展开（获胜态作为终态不再外扩）
        for (size_t u = 0; u < raw.size(); ++u) {
            if (raw[u].isWin)
                continue;
            unpackKeyInto(rules, raw[u].key, cur);
            const uint16_t nextDist =
                raw[u].distFromStart < std::numeric_limits<uint16_t>::max()
                    ? static_cast<uint16_t>(raw[u].distFromStart + 1)
                    : std::numeric_limits<uint16_t>::max();

            for (int d = 0; d < 4; ++d) {
                copyWorld(rules, next, cur);
                const TurnResult tr = runTurn(rules, next, kDirs[d], scratch);
                if (tr.frames == 0)
                    continue;

                if (hasRealCycle(tr)) {
                    raw[u].out[d] =
                        tr.loopSolved ? kExportWinLoop : kExportDeadLoop;
                    continue;
                }

                const Key nk = packKey(rules, next);
                if (keyEquals(nk, raw[u].key, words))
                    continue;

                const uint32_t existing = index.find(raw, nk);
                if (existing != kEmptyBucket) {
                    raw[u].out[d] = static_cast<int32_t>(existing);
                    continue;
                }

                if (raw.size() >= cap) {
                    truncated = true;
                    raw[u].out[d] = kExportOutOfScope;
                    continue;
                }

                const uint32_t vid = static_cast<uint32_t>(raw.size());
                const bool win = isSolved(rules, next, false);
                const int16_t nextPhi =
                    win ? int16_t{0} : clampPhi(heur.estimateVisual(next));
                raw.push_back(RawNode{
                    nk,
                    {kExportNoEdge, kExportNoEdge, kExportNoEdge,
                     kExportNoEdge},
                    static_cast<int32_t>(u),
                    static_cast<int8_t>(d),
                    nextDist,
                    nextPhi,
                    win});
                index.insert(raw, nk, vid);
                raw[u].out[d] = static_cast<int32_t>(vid);
            }
        }
        index.clear();

        out.truncated = truncated;
        const size_t preN = raw.size();

        // 2. 反向 BFS 计算 distToWin、活态 Tarjan SCC 与裁剪前统计
        std::vector<std::vector<uint32_t>> revAdj(preN);
        std::vector<int32_t> distToWin(preN, kDistInf);
        std::vector<uint8_t> winLoopOut(preN, 0);
        std::vector<uint32_t> queue;
        queue.reserve(preN);

        size_t winCount = 0;
        for (size_t u = 0; u < preN; ++u) {
            if (raw[u].isWin) {
                distToWin[u] = 0;
                queue.push_back(static_cast<uint32_t>(u));
                ++winCount;
            }
            for (int d = 0; d < 4; ++d) {
                const int32_t v = raw[u].out[d];
                if (v >= 0) {
                    revAdj[static_cast<size_t>(v)].push_back(
                        static_cast<uint32_t>(u));
                } else if (v == kExportWinLoop) {
                    winLoopOut[u] = 1;
                }
            }
        }
        // 真循环点火态距离终局为 1（走该方向即进入获胜真循环）
        for (size_t u = 0; u < preN; ++u) {
            if (winLoopOut[u] && distToWin[u] > 1) {
                distToWin[u] = 1;
                queue.push_back(static_cast<uint32_t>(u));
            }
        }

        // 双桶/有序扩展：先把 dist=0 的节点排在前面，再按 BFS 顺序扩展
        std::stable_sort(queue.begin(), queue.end(),
                         [&](uint32_t a, uint32_t b) {
                             return distToWin[a] < distToWin[b];
                         });
        // 使用最小距离队列（此处仅有 0 和 1 两种初值，直接用 std::queue 按层松弛）
        std::queue<uint32_t> bfsQ;
        for (uint32_t u : queue)
            bfsQ.push(u);
        while (!bfsQ.empty()) {
            const uint32_t v = bfsQ.front();
            bfsQ.pop();
            const int32_t nd = distToWin[v] + 1;
            for (uint32_t u : revAdj[v]) {
                if (nd < distToWin[u]) {
                    distToWin[u] = nd;
                    bfsQ.push(u);
                }
            }
        }
        revAdj.clear();
        revAdj.shrink_to_fit();

        for (size_t u = 0; u < preN; ++u) {
            if (distToWin[u] >= kDistInf)
                distToWin[u] = -1;
        }

        std::vector<int32_t> sccOf;
        std::vector<uint32_t> sccSize;
        computeLiveScc(raw, distToWin, sccOf, sccSize);

        // 统计裁剪前 StateGraphAnalysis 与悬崖入口
        StateGraphAnalysis &sg = out.stateGraph;
        sg.attempted = true;
        sg.complete = !truncated;
        sg.truncated = truncated;
        sg.totalStates = preN;
        sg.winStates = winCount;
        sg.liveStates = 0;
        sg.deadStates = 0;
        sg.liveEdges = 0;
        sg.cliffEdges = 0;
        sg.cliffEntries = 0;
        sg.liveSccCount = static_cast<int>(sccSize.size());
        sg.maxLiveSccSize = 0;
        for (uint32_t sz : sccSize)
            sg.maxLiveSccSize = std::max<size_t>(sg.maxLiveSccSize, sz);

        std::vector<uint8_t> isCliffEntry(preN, 0);
        for (size_t u = 0; u < preN; ++u) {
            if (distToWin[u] >= 0) {
                ++sg.liveStates;
                for (int d = 0; d < 4; ++d) {
                    const int32_t v = raw[u].out[d];
                    if (v >= 0) {
                        if (distToWin[static_cast<size_t>(v)] >= 0) {
                            ++sg.liveEdges;
                        } else {
                            ++sg.cliffEdges;
                            isCliffEntry[static_cast<size_t>(v)] = 1;
                        }
                    } else if (v == kExportDeadLoop) {
                        ++sg.cliffEdges;
                    } else if (v == kExportWinLoop) {
                        ++sg.liveEdges;
                    }
                }
            } else {
                ++sg.deadStates;
            }
        }
        for (size_t u = 0; u < preN; ++u) {
            if (isCliffEntry[u])
                ++sg.cliffEntries;
        }
        const size_t nonWinTotal =
            sg.totalStates > sg.winStates ? sg.totalStates - sg.winStates : 0;
        const size_t nonWinLive =
            sg.liveStates > sg.winStates ? sg.liveStates - sg.winStates : 0;
        sg.liveRatio = nonWinTotal > 0 ? static_cast<double>(nonWinLive) /
                                             static_cast<double>(nonWinTotal)
                                       : 1.0;
        const size_t totalFromLive = sg.liveEdges + sg.cliffEdges;
        sg.cliffEdgeRatio = totalFromLive > 0
                                ? static_cast<double>(sg.cliffEdges) /
                                      static_cast<double>(totalFromLive)
                                : 0.0;

        // 2.5 确定性直觉玩家探索（基于 visual heuristic 贪心优先展开，直至首次撞到通关态）
        std::vector<uint8_t> intuitionVisited(preN, 0);
        if (preN > 0) {
            struct HeapItem {
                int16_t phi;
                uint16_t dist;
                uint32_t node;
                bool operator>(const HeapItem &o) const {
                    if (phi != o.phi)
                        return phi > o.phi;
                    if (dist != o.dist)
                        return dist > o.dist;
                    return node > o.node;
                }
            };
            std::priority_queue<HeapItem, std::vector<HeapItem>,
                                std::greater<HeapItem>>
                pq;
            std::vector<uint8_t> queued(preN, 0);
            queued[0] = 1;
            pq.push(HeapItem{raw[0].phi, 0, 0});
            const size_t maxIntuitionSteps = std::min<size_t>(preN, 60000);
            size_t expandedIntuition = 0;
            while (!pq.empty() && expandedIntuition < maxIntuitionSteps) {
                const uint32_t u = pq.top().node;
                pq.pop();
                intuitionVisited[u] = 1;
                ++expandedIntuition;
                if (raw[u].isWin)
                    break;
                bool hitWinLoop = false;
                for (int d = 0; d < 4; ++d) {
                    const int32_t v = raw[u].out[d];
                    if (v == kExportWinLoop) {
                        hitWinLoop = true;
                        break;
                    }
                    if (v >= 0 && !queued[static_cast<size_t>(v)]) {
                        queued[static_cast<size_t>(v)] = 1;
                        pq.push(HeapItem{
                            raw[static_cast<size_t>(v)].phi,
                            raw[static_cast<size_t>(v)].distFromStart,
                            static_cast<uint32_t>(v)});
                    }
                }
                if (hitWinLoop)
                    break;
            }
        }

        // 3. 可选死海折叠（liveStates == 0 时自动跳过）
        std::vector<uint8_t> keptMask(preN, 1);
        if (options.deadDepth >= 0 && sg.liveStates > 0) {
            keptMask.assign(preN, 0);
            std::vector<int32_t> distFromLive(preN, -1);
            std::queue<uint32_t> deadQ;
            for (size_t u = 0; u < preN; ++u) {
                if (distToWin[u] >= 0) {
                    keptMask[u] = 1;
                    distFromLive[u] = 0;
                    deadQ.push(static_cast<uint32_t>(u));
                }
            }
            while (!deadQ.empty()) {
                const uint32_t u = deadQ.front();
                deadQ.pop();
                if (distFromLive[u] >= options.deadDepth)
                    continue;
                for (int d = 0; d < 4; ++d) {
                    const int32_t v = raw[u].out[d];
                    if (v < 0)
                        continue;
                    if (distFromLive[static_cast<size_t>(v)] >= 0)
                        continue;
                    distFromLive[static_cast<size_t>(v)] = distFromLive[u] + 1;
                    keptMask[static_cast<size_t>(v)] = 1;
                    deadQ.push(static_cast<uint32_t>(v));
                }
            }
            // 确保节点 0 永远保留
            keptMask[0] = 1;
        }

        // 从节点 0 在保留子图上重跑轻量 BFS，重映射索引并保证 parent 链 100% 不断裂
        std::vector<int32_t> oldToNew(preN, -1);
        std::vector<uint32_t> newToOld;
        newToOld.reserve(preN);
        std::vector<int32_t> newParent;
        std::vector<int8_t> newParentMove;
        std::vector<uint16_t> newDistFromStart;

        oldToNew[0] = 0;
        newToOld.push_back(0);
        newParent.push_back(-1);
        newParentMove.push_back(-1);
        newDistFromStart.push_back(0);

        for (size_t qi = 0; qi < newToOld.size(); ++qi) {
            const uint32_t oldU = newToOld[qi];
            const uint16_t nextD =
                newDistFromStart[qi] < std::numeric_limits<uint16_t>::max()
                    ? static_cast<uint16_t>(newDistFromStart[qi] + 1)
                    : std::numeric_limits<uint16_t>::max();
            for (int d = 0; d < 4; ++d) {
                const int32_t oldV = raw[oldU].out[d];
                if (oldV < 0)
                    continue;
                if (!keptMask[static_cast<size_t>(oldV)])
                    continue;
                if (oldToNew[static_cast<size_t>(oldV)] >= 0)
                    continue;
                const int32_t newId = static_cast<int32_t>(newToOld.size());
                oldToNew[static_cast<size_t>(oldV)] = newId;
                newToOld.push_back(static_cast<uint32_t>(oldV));
                newParent.push_back(static_cast<int32_t>(qi));
                newParentMove.push_back(static_cast<int8_t>(d));
                newDistFromStart.push_back(nextD);
            }
        }

        const size_t N = newToOld.size();
        out.prunedDeadStates = preN - N;

        out.pos.assign(N * 3, 0.0f);
        out.out.assign(N * 4, kExportNoEdge);
        out.parent = std::move(newParent);
        out.parentMove = std::move(newParentMove);
        out.distFromStart = std::move(newDistFromStart);
        out.distToWin.resize(N);
        out.scc.resize(N);
        out.flags.assign(N, 0);

        for (size_t ni = 0; ni < N; ++ni) {
            const uint32_t oi = newToOld[ni];
            out.distToWin[ni] = distToWin[oi];
            out.scc[ni] = sccOf[oi];
            uint8_t fl = 0;
            if (raw[oi].isWin)
                fl |= kNodeFlagWin;
            if (winLoopOut[oi])
                fl |= kNodeFlagWinLoopOut;
            if (isCliffEntry[oi])
                fl |= kNodeFlagCliffEntry;
            if (intuitionVisited[oi])
                fl |= kNodeFlagIntuition;
            out.flags[ni] = fl;

            for (int d = 0; d < 4; ++d) {
                const int32_t oldV = raw[oi].out[d];
                if (oldV >= 0) {
                    const int32_t mapped =
                        oldToNew[static_cast<size_t>(oldV)];
                    out.out[ni * 4 + static_cast<size_t>(d)] =
                        mapped >= 0 ? mapped : kExportOutOfScope;
                } else {
                    out.out[ni * 4 + static_cast<size_t>(d)] = oldV;
                }
            }
        }

        // 4. 提取最优解路径、最优解骨架与必经咽喉点标记
        if (N > 0 && out.distToWin[0] >= 0) {
            const int32_t optLen = out.distToWin[0];
            out.optimalLength = optLen;
            std::vector<uint32_t> optLayerCount(
                static_cast<size_t>(optLen) + 1, 0);
            std::vector<int32_t> optLayerUnique(
                static_cast<size_t>(optLen) + 1, -1);
            for (size_t ni = 0; ni < N; ++ni) {
                if (out.distToWin[ni] >= 0 &&
                    static_cast<int32_t>(out.distFromStart[ni]) +
                            out.distToWin[ni] ==
                        optLen) {
                    out.flags[ni] |= kNodeFlagOptimal;
                    const size_t d = static_cast<size_t>(out.distFromStart[ni]);
                    if (d < optLayerCount.size()) {
                        ++optLayerCount[d];
                        optLayerUnique[d] = static_cast<int32_t>(ni);
                    }
                }
            }
            for (size_t d = 1; d + 1 < optLayerCount.size(); ++d) {
                if (optLayerCount[d] == 1 && optLayerUnique[d] >= 0) {
                    out.flags[static_cast<size_t>(optLayerUnique[d])] |=
                        kNodeFlagChoke;
                }
            }

            // 沿 distToWin 严格递减重建一条最短解
            int32_t walk = 0;
            std::string moves;
            moves.reserve(static_cast<size_t>(optLen));
            for (int32_t step = 0; step < optLen; ++step) {
                const int32_t curD = out.distToWin[static_cast<size_t>(walk)];
                int chosenDir = -1;
                int32_t chosenNext = -1;
                for (int d = 0; d < 4; ++d) {
                    const int32_t v =
                        out.out[static_cast<size_t>(walk) * 4 +
                                static_cast<size_t>(d)];
                    if (curD == 1 && v == kExportWinLoop) {
                        chosenDir = d;
                        chosenNext = kExportWinLoop;
                        break;
                    }
                    if (v >= 0 &&
                        out.distToWin[static_cast<size_t>(v)] == curD - 1) {
                        chosenDir = d;
                        chosenNext = v;
                        break;
                    }
                }
                if (chosenDir < 0)
                    break;
                moves.push_back(moveLetter(kDirs[chosenDir]));
                if (chosenNext == kExportWinLoop)
                    break;
                walk = chosenNext;
            }
            out.optimalMoves = std::move(moves);
        }

        // 5. 构建 SCC 宏观缩点图（Condensation DAG）
        const size_t S = sccSize.size();
        out.sccPos.assign(S * 3, 0.0f);
        out.sccSize = std::move(sccSize);
        out.sccRepNode.assign(S, -1);
        out.sccMinDistToWin.assign(S, kDistInf);
        out.sccMinDistFromStart.assign(S, std::numeric_limits<uint32_t>::max());
        out.sccCliffOutCount.assign(S, 0);
        out.sccFlags.assign(S, 0);

        std::unordered_map<uint64_t, uint32_t> macroEdgeCounts;
        macroEdgeCounts.reserve(S * 2 + 16);

        for (size_t ni = 0; ni < N; ++ni) {
            const int32_t cid = out.scc[ni];
            if (cid < 0)
                continue;
            const size_t c = static_cast<size_t>(cid);
            const uint32_t ds = static_cast<uint32_t>(out.distFromStart[ni]);
            if (ds < out.sccMinDistFromStart[c]) {
                out.sccMinDistFromStart[c] = ds;
                out.sccRepNode[c] = static_cast<int32_t>(ni);
            }
            if (out.distToWin[ni] >= 0 &&
                out.distToWin[ni] < out.sccMinDistToWin[c]) {
                out.sccMinDistToWin[c] = out.distToWin[ni];
            }
            if ((out.flags[ni] & kNodeFlagWin) != 0 ||
                (out.flags[ni] & kNodeFlagWinLoopOut) != 0) {
                out.sccFlags[c] |= kSccFlagHasWin;
            }
            if ((out.flags[ni] & kNodeFlagOptimal) != 0) {
                out.sccFlags[c] |= kSccFlagOnOptimal;
            }

            const uint32_t oi = newToOld[ni];
            for (int d = 0; d < 4; ++d) {
                const int32_t v = out.out[ni * 4 + static_cast<size_t>(d)];
                if (v >= 0) {
                    const int32_t vc = out.scc[static_cast<size_t>(v)];
                    if (vc < 0) {
                        ++out.sccCliffOutCount[c];
                    } else if (vc != cid) {
                        const uint64_t key =
                            (static_cast<uint64_t>(static_cast<uint32_t>(cid))
                             << 32) |
                            static_cast<uint32_t>(vc);
                        ++macroEdgeCounts[key];
                    }
                } else if (v == kExportDeadLoop) {
                    ++out.sccCliffOutCount[c];
                } else if (v == kExportOutOfScope) {
                    // 仅当原边确实指向已裁剪的必死态时才计入悬崖，截断前沿 -4 不计入
                    const int32_t rawV = raw[oi].out[d];
                    if (rawV >= 0 && distToWin[static_cast<size_t>(rawV)] < 0) {
                        ++out.sccCliffOutCount[c];
                    }
                }
            }
        }
        for (size_t c = 0; c < S; ++c) {
            if (out.sccMinDistToWin[c] >= kDistInf)
                out.sccMinDistToWin[c] = -1;
            if (out.sccMinDistFromStart[c] ==
                std::numeric_limits<uint32_t>::max()) {
                out.sccMinDistFromStart[c] = 0;
            }
        }

        out.macroEdges.reserve(macroEdgeCounts.size());
        for (const auto &kv : macroEdgeCounts) {
            out.macroEdges.push_back(MacroEdge{
                static_cast<uint32_t>(kv.first >> 32),
                static_cast<uint32_t>(kv.first & 0xffffffffu),
                kv.second});
        }
        std::sort(out.macroEdges.begin(), out.macroEdges.end(),
                  [](const MacroEdge &a, const MacroEdge &b) {
                      if (a.fromScc != b.fromScc)
                          return a.fromScc < b.fromScc;
                      return a.toScc < b.toScc;
                  });

        // 标记宏观 SCC 必经阶段（移除该 SCC 后起点 SCC 无法到达任何终局 SCC）
        if (N > 0 && S > 0 && out.scc[0] >= 0) {
            const uint32_t startScc = static_cast<uint32_t>(out.scc[0]);
            std::vector<std::vector<uint32_t>> sccAdj(S);
            for (const MacroEdge &me : out.macroEdges)
                sccAdj[me.fromScc].push_back(me.toScc);
            for (size_t ban = 0; ban < S; ++ban) {
                if ((out.sccFlags[ban] & kSccFlagOnOptimal) == 0)
                    continue;
                if (ban == startScc) {
                    out.sccFlags[ban] |= kSccFlagMandatory;
                    continue;
                }
                std::vector<uint8_t> vis(S, 0);
                std::queue<uint32_t> q;
                vis[startScc] = 1;
                q.push(startScc);
                bool reachedWin = false;
                while (!q.empty()) {
                    const uint32_t u = q.front();
                    q.pop();
                    if ((out.sccFlags[u] & kSccFlagHasWin) != 0) {
                        reachedWin = true;
                        break;
                    }
                    for (uint32_t v : sccAdj[u]) {
                        if (v == ban || vis[v])
                            continue;
                        vis[v] = 1;
                        q.push(v);
                    }
                }
                if (!reachedWin)
                    out.sccFlags[ban] |= kSccFlagMandatory;
            }
        }

        // 6. 仅在未截断且图内存在解时，限时附加 analyzeLevel 评分摘要
        if (!out.truncated && out.optimalLength >= 0 &&
            options.analyzeTimeoutSeconds > 0.0) {
            AnalyzeOptions aopt;
            aopt.ablate = false;
            aopt.simulate = false;
            aopt.timeoutSeconds = options.analyzeTimeoutSeconds;
            aopt.maxStateGraphStates = std::min<size_t>(cap, 100000);
            aopt.threads = options.threads;
            if (!out.optimalMoves.empty()) {
                aopt.givenMoves = out.optimalMoves;
            }
            const LevelAnalysis ana = analyzeLevel(level, rules, aopt);
            if (ana.ok) {
                out.hasScoreSummary = true;
                out.score = ana.score;
                out.misdirectionScore = ana.misdirection.analyzed
                                            ? ana.misdirection.score
                                            : 0.0;
                out.chokePoints = ana.chokePoints;
                out.chokeRatio = ana.chokeRatio;
                if (ana.stateGraph.complete) {
                    out.stateGraph.optimalPhaseCount =
                        ana.stateGraph.optimalPhaseCount;
                    out.stateGraph.mandatoryPhases =
                        ana.stateGraph.mandatoryPhases;
                    out.stateGraph.hasPhaseBypass =
                        ana.stateGraph.hasPhaseBypass;
                }
            }
        }

        if (options.computeLayout) {
            computeGraphLayout3D(out, options.threads);
        }

        return out;
    }

    namespace {

        constexpr float kGoldenAngle = 2.39996322972865332f;

        uint32_t splitmix32(uint32_t x) {
            x += 0x9e3779b9u;
            x = (x ^ (x >> 16)) * 0x85ebca6bu;
            x = (x ^ (x >> 13)) * 0xc2b2ae35u;
            return x ^ (x >> 16);
        }

        float hashUnit(uint32_t seed) {
            return static_cast<float>(splitmix32(seed) & 0x00ffffffu) /
                   static_cast<float>(0x01000000u);
        }

        struct OctNode {
            float cx = 0.0f;
            float cy = 0.0f;
            float cz = 0.0f;
            float halfSize = 1.0f;
            float comX = 0.0f;
            float comY = 0.0f;
            float comZ = 0.0f;
            float mass = 0.0f;
            int32_t pointIdx = -1; // >=0 叶子单点；-2 内部节点；-1 空
            int32_t child[8] = {-1, -1, -1, -1, -1, -1, -1, -1};
        };

        class BarnesHut3D {
        public:
            void build(const std::vector<float> &pos, size_t count) {
                nodes_.clear();
                if (count == 0)
                    return;
                float minX = pos[0], maxX = pos[0];
                float minY = pos[1], maxY = pos[1];
                float minZ = pos[2], maxZ = pos[2];
                for (size_t i = 1; i < count; ++i) {
                    const float x = pos[i * 3 + 0];
                    const float y = pos[i * 3 + 1];
                    const float z = pos[i * 3 + 2];
                    minX = std::min(minX, x);
                    maxX = std::max(maxX, x);
                    minY = std::min(minY, y);
                    maxY = std::max(maxY, y);
                    minZ = std::min(minZ, z);
                    maxZ = std::max(maxZ, z);
                }
                const float span = std::max(
                    {maxX - minX, maxY - minY, maxZ - minZ, 1.0f});
                nodes_.reserve(std::min<size_t>(count * 2 + 64, 4000000));
                OctNode root;
                root.cx = 0.5f * (minX + maxX);
                root.cy = 0.5f * (minY + maxY);
                root.cz = 0.5f * (minZ + maxZ);
                root.halfSize = 0.55f * span;
                nodes_.push_back(root);

                for (size_t i = 0; i < count; ++i) {
                    insert(0, static_cast<int32_t>(i), pos[i * 3 + 0],
                           pos[i * 3 + 1], pos[i * 3 + 2], pos, 0);
                }
                for (OctNode &n : nodes_) {
                    if (n.mass > 0.0f) {
                        const float inv = 1.0f / n.mass;
                        n.comX *= inv;
                        n.comY *= inv;
                        n.comZ *= inv;
                    }
                }
            }

            void accumulateRepulsion(int32_t selfIdx, float px, float py,
                                     float pz, float repStrength, float theta2,
                                     float soft2, float &fx, float &fy,
                                     float &fz) const {
                if (nodes_.empty())
                    return;
                int32_t stack[128];
                int sp = 0;
                stack[sp++] = 0;
                while (sp > 0) {
                    const OctNode &n = nodes_[static_cast<size_t>(stack[--sp])];
                    if (n.mass <= 0.0f)
                        continue;
                    if (n.pointIdx == selfIdx)
                        continue;
                    const float dx = px - n.comX;
                    const float dy = py - n.comY;
                    const float dz = pz - n.comZ;
                    const float d2 = dx * dx + dy * dy + dz * dz + soft2;
                    const float size = n.halfSize * 2.0f;
                    if (n.pointIdx != -2 || (size * size) < theta2 * d2) {
                        const float invDist = 1.0f / std::sqrt(d2);
                        const float f =
                            (repStrength * n.mass) / d2 * invDist;
                        fx += dx * f;
                        fy += dy * f;
                        fz += dz * f;
                    } else {
                        for (int c = 0; c < 8; ++c) {
                            if (n.child[c] >= 0 && sp < 128)
                                stack[sp++] = n.child[c];
                        }
                    }
                }
            }

        private:
            static int octantOf(const OctNode &n, float x, float y, float z) {
                return (x >= n.cx ? 1 : 0) | (y >= n.cy ? 2 : 0) |
                       (z >= n.cz ? 4 : 0);
            }

            int32_t ensureChild(int32_t nodeIdx, int oct) {
                int32_t existing =
                    nodes_[static_cast<size_t>(nodeIdx)].child[oct];
                if (existing >= 0)
                    return existing;
                const OctNode parent = nodes_[static_cast<size_t>(nodeIdx)];
                OctNode child;
                const float h = parent.halfSize * 0.5f;
                child.cx = parent.cx + ((oct & 1) ? h : -h);
                child.cy = parent.cy + ((oct & 2) ? h : -h);
                child.cz = parent.cz + ((oct & 4) ? h : -h);
                child.halfSize = h;
                const int32_t cid = static_cast<int32_t>(nodes_.size());
                nodes_.push_back(child);
                nodes_[static_cast<size_t>(nodeIdx)].child[oct] = cid;
                return cid;
            }

            void insert(int32_t nodeIdx, int32_t ptIdx, float x, float y,
                        float z, const std::vector<float> &pos, int depth) {
                OctNode &cur = nodes_[static_cast<size_t>(nodeIdx)];
                cur.comX += x;
                cur.comY += y;
                cur.comZ += z;
                cur.mass += 1.0f;

                if (cur.pointIdx == -1) {
                    cur.pointIdx = ptIdx;
                    return;
                }
                if (depth >= 16) {
                    // 深度上限：留在当前节点聚合质量，避免重合点无限细分
                    return;
                }
                if (cur.pointIdx >= 0) {
                    const int32_t oldPt = cur.pointIdx;
                    cur.pointIdx = -2;
                    const float ox = pos[static_cast<size_t>(oldPt) * 3 + 0];
                    const float oy = pos[static_cast<size_t>(oldPt) * 3 + 1];
                    const float oz = pos[static_cast<size_t>(oldPt) * 3 + 2];
                    const int oldOct =
                        octantOf(nodes_[static_cast<size_t>(nodeIdx)], ox, oy,
                                 oz);
                    const int32_t oldChild = ensureChild(nodeIdx, oldOct);
                    insert(oldChild, oldPt, ox, oy, oz, pos, depth + 1);
                }
                const int newOct =
                    octantOf(nodes_[static_cast<size_t>(nodeIdx)], x, y, z);
                const int32_t newChild = ensureChild(nodeIdx, newOct);
                insert(newChild, ptIdx, x, y, z, pos, depth + 1);
            }

            std::vector<OctNode> nodes_;
        };

        struct LayoutEdge {
            uint32_t u;
            uint32_t v;
            float idealLen;
            float weight;
        };

        // VSEPR 键角弯曲势的目标键角（按中心原子配位数取值，弧度）
        float vseprTargetAngle(int deg) {
            if (deg <= 2)
                return 3.14159265358979f;   // AX2：直线形 180°
            if (deg == 3)
                return 2.09439510239320f;   // AX3：平面三角形 120°
            if (deg == 4)
                return 1.91063323624902f;   // AX4：正四面体 arccos(-1/3)≈109.47°
            return 3.14159265358979f;       // AX5+ 无完美排布，退化为最大角
        }

        void atomicAddFloat(std::vector<std::atomic<float>> &slot, size_t i,
                            float delta) {
            float old = slot[i].load(std::memory_order_relaxed);
            while (!slot[i].compare_exchange_weak(
                old, old + delta, std::memory_order_relaxed,
                std::memory_order_relaxed)) {
            }
        }

        void runForceLayout(std::vector<float> &pos, size_t count,
                            const std::vector<LayoutEdge> &edges,
                            const std::vector<float> &targetY, int iterations,
                            int threads, float stepScale = 1.0f,
                            float angleRepK = 0.6f) {
            if (count == 0)
                return;
            if (count == 1) {
                pos[0] = pos[1] = pos[2] = 0.0f;
                return;
            }

            // 构建双向邻接表供并行安全累加弹簧引力
            struct AdjItem {
                uint32_t to;
                float idealLen;
                float weight;
            };
            std::vector<uint32_t> deg(count, 0);
            for (const auto &e : edges) {
                if (e.u != e.v && e.u < count && e.v < count) {
                    ++deg[e.u];
                    ++deg[e.v];
                }
            }
            std::vector<uint32_t> adjOff(count + 1, 0);
            for (size_t i = 0; i < count; ++i)
                adjOff[i + 1] = adjOff[i] + deg[i];
            std::vector<AdjItem> adj(adjOff[count]);
            std::vector<uint32_t> cursor = adjOff;
            for (const auto &e : edges) {
                if (e.u != e.v && e.u < count && e.v < count) {
                    adj[cursor[e.u]++] = AdjItem{e.v, e.idealLen, e.weight};
                    adj[cursor[e.v]++] = AdjItem{e.u, e.idealLen, e.weight};
                }
            }

            std::vector<float> vel(count * 3, 0.0f);
            // VSEPR 键角斥力跨线程累加器（每节点一份 xyz）
            std::vector<std::atomic<float>> angleFx(count), angleFy(count),
                angleFz(count);
            BarnesHut3D tree;

            const unsigned hw = std::thread::hardware_concurrency();
            int workerCount = threads > 0 ? threads : static_cast<int>(hw > 0 ? hw : 4);
            workerCount = std::max(1, std::min(workerCount, 16));
            if (count < 2048)
                workerCount = 1;

            // 强弹簧 + 适度斥力：保证相连节点紧紧拉在目标长度附近，
            // 可逆 SCC 团块自然收拢成致密岛屿，咽喉桥被拉成清晰细颈；
            // 另加 VSEPR 键角斥力（见下方迭代内 pass）：同一节点连边两两
            // 按目标键角互斥，走廊撑直、团块撑圆
            const float repStrength =
                1.8f / std::pow(static_cast<float>(count), 0.42f);
            const float springK = 1.85f;
            // 极轴导向强度：仅 targetY[i] != 0 的节点（起点/终点）被拽，
            // 中间节点不受 y 向约束，避免把三维结构压扁成平面
            const float yGuideK = targetY.empty() ? 0.0f : 0.6f;
            // 导向力程饱和上限（单位：y 向距离）：终点被持续拢向一端，但
            // 拉力上限 24（13x 弹簧系数）：弹簧近似橡皮筋，仍通过弹簧与图主体保持连接
            const float poleMaxGap = 40.0f;
            // 终点专用导向系数：所有终点（targetY > 0）一律用大系数单独拽，
            // 不管连着多少条弹簧、被拉得多长，一律钉到 +Y 极点上
            const float termGuideK = 2.0f;
            const float gravityK = 0.002f;
            const float theta2 = 0.64f; // theta = 0.8
            const float soft2 = 0.15f;

            for (int iter = 0; iter < iterations; ++iter) {
                const float progress =
                    static_cast<float>(iter) /
                    static_cast<float>(std::max(1, iterations));
                const float cool = 1.0f - progress;
                // stepScale：阶段二低温微调用（<1 抑制步长，防止已收敛结构被冲散）
                const float dt =
                    0.36f * (0.15f + 0.85f * cool) * stepScale;
                const float maxStep =
                    2.8f * (0.06f + 0.94f * cool) * stepScale;

                if (count > 256)
                    tree.build(pos, count);

                auto stepRange = [&](size_t begin, size_t end) {
                    for (size_t i = begin; i < end; ++i) {
                        const float px = pos[i * 3 + 0];
                        const float py = pos[i * 3 + 1];
                        const float pz = pos[i * 3 + 2];
                        float fx = -px * gravityK;
                        float fy = -py * gravityK;
                        float fz = -pz * gravityK;

                        if (count <= 256) {
                            for (size_t j = 0; j < count; ++j) {
                                if (j == i)
                                    continue;
                                const float dx = px - pos[j * 3 + 0];
                                const float dy = py - pos[j * 3 + 1];
                                const float dz = pz - pos[j * 3 + 2];
                                const float d2 =
                                    dx * dx + dy * dy + dz * dz + soft2;
                                const float invDist = 1.0f / std::sqrt(d2);
                                const float f = repStrength / d2 * invDist;
                                fx += dx * f;
                                fy += dy * f;
                                fz += dz * f;
                            }
                        } else {
                            tree.accumulateRepulsion(
                                static_cast<int32_t>(i), px, py, pz,
                                repStrength, theta2, soft2, fx, fy, fz);
                        }

                        const uint32_t aBegin = adjOff[i];
                        const uint32_t aEnd = adjOff[i + 1];
                        for (uint32_t ai = aBegin; ai < aEnd; ++ai) {
                            const AdjItem &item = adj[ai];
                            const size_t j = item.to;
                            const float dx = pos[j * 3 + 0] - px;
                            const float dy = pos[j * 3 + 1] - py;
                            const float dz = pos[j * 3 + 2] - pz;
                            const float d = std::sqrt(
                                dx * dx + dy * dy + dz * dz + 1e-4f);
                            const float stretch = (d - item.idealLen) / d;
                            const float f = springK * item.weight * stretch;
                            fx += dx * f;
                            fy += dy * f;
                            fz += dz * f;
                        }

                        if (!targetY.empty() && targetY[i] != 0.0f) {
                            float gap = targetY[i] - py;
                            gap = std::max(-poleMaxGap,
                                           std::min(poleMaxGap, gap));
                            // 终点专用大系数，起点维持 yGuideK
                            const float k = targetY[i] > 0.0f ? termGuideK
                                                                : yGuideK;
                            fy += gap * k;
                        }

                        float vx = (vel[i * 3 + 0] + fx * dt) * 0.82f;
                        float vy = (vel[i * 3 + 1] + fy * dt) * 0.82f;
                        float vz = (vel[i * 3 + 2] + fz * dt) * 0.82f;
                        const float speed =
                            std::sqrt(vx * vx + vy * vy + vz * vz);
                        if (speed > maxStep) {
                            const float s = maxStep / speed;
                            vx *= s;
                            vy *= s;
                            vz *= s;
                        }
                        vel[i * 3 + 0] = vx;
                        vel[i * 3 + 1] = vy;
                        vel[i * 3 + 2] = vz;
                    }
                };

                if (workerCount == 1) {
                    stepRange(0, count);
                } else {
                    std::vector<std::thread> pool;
                    pool.reserve(static_cast<size_t>(workerCount));
                    const size_t chunk =
                        (count + static_cast<size_t>(workerCount) - 1) /
                        static_cast<size_t>(workerCount);
                    for (int t = 0; t < workerCount; ++t) {
                        const size_t b = static_cast<size_t>(t) * chunk;
                        if (b >= count)
                            break;
                        const size_t e = std::min(count, b + chunk);
                        pool.emplace_back(stepRange, b, e);
                    }
                    for (auto &th : pool)
                        th.join();
                }

                // —— VSEPR 键角弯曲势：同一节点的所有连边弹簧两两相斥 ——
                // 每对连边按中心度数取目标键角（AX2 180° / AX3 120° / AX4
                // 109.47°），力 ∝ (θ₀−θ)/sinθ：偏小撑开、偏大收拢，小角处
                // 自动增强（∝1/sinθ），与分子键角弯曲势同构。
                const float angK = angleRepK * stepScale;
                if (angK > 0.0f) {
                    for (size_t i = 0; i < count; ++i) {
                        angleFx[i].store(0.0f, std::memory_order_relaxed);
                        angleFy[i].store(0.0f, std::memory_order_relaxed);
                        angleFz[i].store(0.0f, std::memory_order_relaxed);
                    }

                    auto angleRange = [&](size_t begin, size_t end) {
                        for (size_t u = begin; u < end; ++u) {
                            const uint32_t b0 = adjOff[u];
                            const uint32_t b1 = adjOff[u + 1];
                            const uint32_t deg = b1 - b0;
                            if (deg < 2)
                                continue;
                            const float t0 =
                                vseprTargetAngle(static_cast<int>(deg));
                            const float ux = pos[u * 3 + 0];
                            const float uy = pos[u * 3 + 1];
                            const float uz = pos[u * 3 + 2];
                            for (uint32_t ii = b0; ii + 1 < b1; ++ii) {
                                const uint32_t vi = adj[ii].to;
                                const float ax = pos[vi * 3 + 0] - ux;
                                const float ay = pos[vi * 3 + 1] - uy;
                                const float az = pos[vi * 3 + 2] - uz;
                                const float ra = std::sqrt(ax * ax + ay * ay +
                                                           az * az + 1e-6f);
                                const float iax = ax / ra;
                                const float iay = ay / ra;
                                const float iaz = az / ra;
                                for (uint32_t jj = ii + 1; jj < b1; ++jj) {
                                    const uint32_t vj = adj[jj].to;
                                    const float bx = pos[vj * 3 + 0] - ux;
                                    const float by = pos[vj * 3 + 1] - uy;
                                    const float bz = pos[vj * 3 + 2] - uz;
                                    const float rb = std::sqrt(bx * bx +
                                                               by * by +
                                                               bz * bz +
                                                               1e-6f);
                                    const float ibx = bx / rb;
                                    const float iby = by / rb;
                                    const float ibz = bz / rb;
                                    float c = iax * ibx + iay * iby +
                                              iaz * ibz;
                                    if (c > 1.0f)
                                        c = 1.0f;
                                    else if (c < -1.0f)
                                        c = -1.0f;
                                    const float s =
                                        std::sqrt(std::max(1.0f - c * c,
                                                           0.04f));
                                    const float theta = std::acos(c);
                                    // 打开方向单位切向：(c·îa−îb)/s 把 vi 推离
                                    // vj 一侧；幅度含 1/s²，小角处力发散
                                    const float mag =
                                        angK * (t0 - theta) / (s * s);
                                    const float f1x = (c * iax - ibx) * mag;
                                    const float f1y = (c * iay - iby) * mag;
                                    const float f1z = (c * iaz - ibz) * mag;
                                    const float f2x = (c * ibx - iax) * mag;
                                    const float f2y = (c * iby - iay) * mag;
                                    const float f2z = (c * ibz - iaz) * mag;
                                    atomicAddFloat(angleFx, vi, f1x);
                                    atomicAddFloat(angleFy, vi, f1y);
                                    atomicAddFloat(angleFz, vi, f1z);
                                    atomicAddFloat(angleFx, vj, f2x);
                                    atomicAddFloat(angleFy, vj, f2y);
                                    atomicAddFloat(angleFz, vj, f2z);
                                    // 反作用到中心，避免中心被弹簧单向拽偏
                                    atomicAddFloat(angleFx, u,
                                                   -(f1x + f2x) * 0.5f);
                                    atomicAddFloat(angleFy, u,
                                                   -(f1y + f2y) * 0.5f);
                                    atomicAddFloat(angleFz, u,
                                                   -(f1z + f2z) * 0.5f);
                                }
                            }
                        }
                    };

                    if (workerCount == 1) {
                        angleRange(0, count);
                    } else {
                        std::vector<std::thread> pool;
                        pool.reserve(static_cast<size_t>(workerCount));
                        const size_t chunk =
                            (count + static_cast<size_t>(workerCount) - 1) /
                            static_cast<size_t>(workerCount);
                        for (int t = 0; t < workerCount; ++t) {
                            const size_t b = static_cast<size_t>(t) * chunk;
                            if (b >= count)
                                break;
                            const size_t e = std::min(count, b + chunk);
                            pool.emplace_back(angleRange, b, e);
                        }
                        for (auto &th : pool)
                            th.join();
                    }

                    // 合并入速度：dt 缩放 + 单独限速，不挤占弹簧速度预算
                    for (size_t i = 0; i < count; ++i) {
                        float dx =
                            angleFx[i].load(std::memory_order_relaxed) * dt;
                        float dy =
                            angleFy[i].load(std::memory_order_relaxed) * dt;
                        float dz =
                            angleFz[i].load(std::memory_order_relaxed) * dt;
                        const float sp =
                            std::sqrt(dx * dx + dy * dy + dz * dz);
                        if (sp > maxStep) {
                            const float sc = maxStep / sp;
                            dx *= sc;
                            dy *= sc;
                            dz *= sc;
                        }
                        vel[i * 3 + 0] += dx;
                        vel[i * 3 + 1] += dy;
                        vel[i * 3 + 2] += dz;
                    }
                }

                for (size_t i = 0; i < count * 3; ++i) {
                    pos[i] += vel[i];
                }
            }

            // 居中归一化中心点到原点
            double meanX = 0.0, meanY = 0.0, meanZ = 0.0;
            for (size_t i = 0; i < count; ++i) {
                meanX += pos[i * 3 + 0];
                meanY += pos[i * 3 + 1];
                meanZ += pos[i * 3 + 2];
            }
            const float invN = 1.0f / static_cast<float>(count);
            const float cx = static_cast<float>(meanX) * invN;
            const float cy = static_cast<float>(meanY) * invN;
            const float cz = static_cast<float>(meanZ) * invN;
            for (size_t i = 0; i < count; ++i) {
                pos[i * 3 + 0] -= cx;
                pos[i * 3 + 1] -= cy;
                pos[i * 3 + 2] -= cz;
            }
        }

        void appendJsonEscaped(std::ostringstream &os, std::string_view text) {
            os << '"';
            for (unsigned char ch : text) {
                switch (ch) {
                case '"':
                    os << "\\\"";
                    break;
                case '\\':
                    os << "\\\\";
                    break;
                case '\b':
                    os << "\\b";
                    break;
                case '\f':
                    os << "\\f";
                    break;
                case '\n':
                    os << "\\n";
                    break;
                case '\r':
                    os << "\\r";
                    break;
                case '\t':
                    os << "\\t";
                    break;
                default:
                    if (ch < 0x20) {
                        os << "\\u00" << std::hex << std::setw(2)
                           << std::setfill('0') << static_cast<int>(ch)
                           << std::dec;
                    } else {
                        os << static_cast<char>(ch);
                    }
                    break;
                }
            }
            os << '"';
        }

        template <typename T>
        void appendRaw(std::vector<uint8_t> &buf, const T &value) {
            const auto *ptr = reinterpret_cast<const uint8_t *>(&value);
            buf.insert(buf.end(), ptr, ptr + sizeof(T));
        }

        template <typename T>
        void appendVector(std::vector<uint8_t> &buf, const std::vector<T> &vec) {
            if (vec.empty())
                return;
            const auto *ptr = reinterpret_cast<const uint8_t *>(vec.data());
            buf.insert(buf.end(), ptr, ptr + vec.size() * sizeof(T));
        }

    } // namespace

    void computeGraphLayout3D(ExportedStateGraph &graph, int threads) {
        const size_t N = graph.parent.size();
        graph.pos.assign(N * 3, 0.0f);
        if (N > 0) {
            // 沿 BFS 父树逐层生长初始化：每条树边初始长度即 ~1.0，零初始缠绕，
            // 力导向只需把分支推开、把环和团块撑圆，收敛速度与清晰度远超随机球面
            graph.pos[0] = 0.0f;
            graph.pos[1] = 0.0f;
            graph.pos[2] = 0.0f;
            for (size_t i = 1; i < N; ++i) {
                const int32_t p = graph.parent[i];
                const float u =
                    hashUnit(static_cast<uint32_t>(i * 3 + 1)) * 2.0f - 1.0f;
                const float phi =
                    hashUnit(static_cast<uint32_t>(i * 3 + 2)) * 6.2831853f;
                const float sinT = std::sqrt(std::max(0.0f, 1.0f - u * u));
                const float dx = sinT * std::cos(phi);
                const float dy = u;
                const float dz = sinT * std::sin(phi);
                if (p >= 0 && static_cast<size_t>(p) < i) {
                    graph.pos[i * 3 + 0] =
                        graph.pos[static_cast<size_t>(p) * 3 + 0] + dx * 1.05f;
                    graph.pos[i * 3 + 1] =
                        graph.pos[static_cast<size_t>(p) * 3 + 1] + dy * 1.05f;
                    graph.pos[i * 3 + 2] =
                        graph.pos[static_cast<size_t>(p) * 3 + 2] + dz * 1.05f;
                } else {
                    graph.pos[i * 3 + 0] = dx * 2.0f;
                    graph.pos[i * 3 + 1] = dy * 2.0f;
                    graph.pos[i * 3 + 2] = dz * 2.0f;
                }
            }

            // 收集所有无向去重边；弹簧长度规则见下方边构建处，
            // 另有 VSEPR 键角斥力作用于同一节点的连边之间（见 runForceLayout）
            std::vector<std::pair<uint32_t, uint32_t>> rawPairs;
            rawPairs.reserve(N * 3);
            for (size_t u = 0; u < N; ++u) {
                for (int d = 0; d < 4; ++d) {
                    const int32_t v = graph.out[u * 4 + static_cast<size_t>(d)];
                    if (v < 0 || static_cast<size_t>(v) == u)
                        continue;
                    const uint32_t a = std::min(static_cast<uint32_t>(u),
                                                static_cast<uint32_t>(v));
                    const uint32_t b = std::max(static_cast<uint32_t>(u),
                                                static_cast<uint32_t>(v));
                    rawPairs.emplace_back(a, b);
                }
            }
            std::sort(rawPairs.begin(), rawPairs.end());
            rawPairs.erase(std::unique(rawPairs.begin(), rawPairs.end()),
                           rawPairs.end());

            std::vector<uint32_t> deg(N, 0);
            for (const auto &pr : rawPairs) {
                ++deg[pr.first];
                ++deg[pr.second];
            }
            std::vector<LayoutEdge> microEdges;
            microEdges.reserve(rawPairs.size());
            for (const auto &pr : rawPairs) {
                const float degSum =
                    static_cast<float>(deg[pr.first] + deg[pr.second]);
                const float len = 1.0f / log(degSum);
                microEdges.push_back(
                    LayoutEdge{pr.first, pr.second, len, 1.0f});
            }

            // 全局极轴导向（力导向内部的 y 导向弹簧实现，不再有独立布局）：
            // 起点拽向 -Y，所有终点（获胜态 / 获胜真循环出口）拽向 +Y；
            // targetY[i] == 0 表示该节点不受导向，保持 VSEPR 键角张开的三维结构
            const float poleDist =
                std::max(10.0f, 3.0f * std::cbrt(static_cast<float>(N)));
            std::vector<float> targetY(N, 0.0f);
            targetY[0] = -poleDist;
            for (size_t i = 0; i < N; ++i) {
                if ((graph.flags[i] & kNodeFlagWin) != 0 ||
                    (graph.flags[i] & kNodeFlagWinLoopOut) != 0) {
                    targetY[i] = poleDist;
                }
            }
            const int iters =
                N <= 8000 ? 200 : (N <= 50000 ? 130 : 60);
            const int refineIters = std::max(24, iters / 3);
            runForceLayout(graph.pos, N, microEdges, targetY, iters, threads);

            // —— 直径驱动三段式（共 3 遍力导向）——
            // SCC 直径只能在收敛后测量（布局前位置是 BFS 树初始缠绕，无意义）；
            // 每次微调后岛缘位置会被桥拉扯改变，故直径量两轮、桥长更新两轮：
            // 自由成岛 → 量直径接桥微调 → 重测直径更新桥长 → 再微调收敛。
            const size_t sccCount = graph.sccSize.size();
            if (sccCount > 0) {
                // 按 SCC 分桶（成员关系不变，只分一次；O(N)）
                std::vector<std::vector<int32_t>> members(sccCount);
                for (size_t i = 0; i < N; ++i) {
                    const int32_t sc = graph.scc[i];
                    if (sc >= 0)
                        members[static_cast<size_t>(sc)].push_back(
                            static_cast<int32_t>(i));
                }
                auto farthestIn = [&](const std::vector<int32_t> &bucket,
                                      int32_t seed, const float *P) {
                    const float sxp = P[static_cast<size_t>(seed) * 3 + 0];
                    const float syp = P[static_cast<size_t>(seed) * 3 + 1];
                    const float szp = P[static_cast<size_t>(seed) * 3 + 2];
                    float bestD2 = -1.0f;
                    int32_t best = seed;
                    for (int32_t idx : bucket) {
                        const size_t o = static_cast<size_t>(idx) * 3;
                        const float dx = P[o] - sxp;
                        const float dy = P[o + 1] - syp;
                        const float dz = P[o + 2] - szp;
                        const float d2 = dx * dx + dy * dy + dz * dz;
                        if (d2 > bestD2) {
                            bestD2 = d2;
                            best = idx;
                        }
                    }
                    return std::make_pair(best, bestD2);
                };
                // 双扫欧氏距离取直径 2-近似；每个 SCC 独立测量，互不干扰
                std::vector<float> sccDiam(sccCount, 0.0f);
                // 终局 SCC（获胜态/获胜循环出口单例）：邻接桥接弹簧不加直径
                // 垫高——终局不与图主体隔开，只由极轴牵引把它们拢到一端
                std::vector<uint8_t> terminalScc(sccCount, 0);
                for (size_t c = 0; c < sccCount; ++c) {
                    if (graph.sccSize[c] == 1 &&
                        (graph.sccFlags[c] & kSccFlagHasWin) != 0) {
                        terminalScc[c] = 1;
                    }
                }
                auto measureDiameters = [&]() {
                    const float *P = graph.pos.data();
                    for (size_t c = 0; c < sccCount; ++c) {
                        if (members[c].empty())
                            continue;
                        const int32_t q =
                            farthestIn(members[c], members[c][0], P).first;
                        sccDiam[c] =
                            std::sqrt(farthestIn(members[c], q, P).second);
                    }
                };
                // 跨 SCC 弹簧 = 2 / 度数和对数 + 两侧 SCC 半径（直径均值）之和
                auto applyBridgeLengths = [&]() {
                    for (auto &e : microEdges) {
                        const int32_t sa = graph.scc[e.u];
                        const int32_t sb = graph.scc[e.v];
                        if (sa >= 0 && sb >= 0 && sa != sb) {
                            const float degSum = static_cast<float>(
                                deg[e.u] + deg[e.v]);
                            float pad =
                                (sccDiam[static_cast<size_t>(sa)] +
                                 sccDiam[static_cast<size_t>(sb)]) *
                                0.5f;
                            // 终局单例：不加直径垫高，保持与邻接的正常弹簧距离
                            if (terminalScc[static_cast<size_t>(sa)] != 0 ||
                                terminalScc[static_cast<size_t>(sb)] != 0) {
                                pad = 0.0f;
                            }
                            e.idealLen = 2.0f / log(degSum) + pad;
                        }
                    }
                };

                // 岛直径硬约束：微调（拉伸）后任何 SCC 直径不得超过自由成岛
                // 基线的 1.2 倍；超限绕质心均匀收缩——等比缩放对成对距离严格
                // 成立，直径精确压回上限，不改变岛的形状
                auto clampIslandDiameters = [&](const std::vector<float> &baseline) {
                    for (size_t c = 0; c < sccCount; ++c) {
                        if (members[c].empty())
                            continue;
                        const float limit = baseline[c] * 1.2f;
                        if (limit <= 0.0f)
                            continue;
                        const float *P = graph.pos.data();
                        const int32_t q =
                            farthestIn(members[c], members[c][0], P).first;
                        const float curDiam =
                            std::sqrt(farthestIn(members[c], q, P).second);
                        if (curDiam <= limit)
                            continue;
                        const float s = limit / curDiam;
                        float mx = 0.0f, my = 0.0f, mz = 0.0f;
                        for (int32_t idx : members[c]) {
                            const size_t o = static_cast<size_t>(idx) * 3;
                            mx += P[o];
                            my += P[o + 1];
                            mz += P[o + 2];
                        }
                        const float inv =
                            1.0f / static_cast<float>(members[c].size());
                        mx *= inv;
                        my *= inv;
                        mz *= inv;
                        for (int32_t idx : members[c]) {
                            const size_t o = static_cast<size_t>(idx) * 3;
                            graph.pos[o] = mx + (graph.pos[o] - mx) * s;
                            graph.pos[o + 1] =
                                my + (graph.pos[o + 1] - my) * s;
                            graph.pos[o + 2] =
                                mz + (graph.pos[o + 2] - mz) * s;
                        }
                    }
                };

                // 第 2 遍：自由成岛后量直径、接桥，低温微调
                measureDiameters();
                const std::vector<float> baseDiam = sccDiam; // 拉伸前直径基线
                applyBridgeLengths();
                runForceLayout(graph.pos, N, microEdges, targetY,
                               refineIters, threads, 0.35f);
                clampIslandDiameters(baseDiam);
                // 第 3 遍：岛缘已被桥拉扯，重测直径、更新桥长，再收敛
                measureDiameters();
                applyBridgeLengths();
                runForceLayout(graph.pos, N, microEdges, targetY,
                               refineIters, threads, 0.35f);
                clampIslandDiameters(baseDiam);
            }
        }

        const size_t S = graph.sccSize.size();
        graph.sccPos.assign(S * 3, 0.0f);
        if (S > 0) {
            // 终局 SCC（单成员获胜态/获胜循环出口）不再单独布局：
            // 不参与下方宏观 VSEPR 迭代，sccPos 直接取成员质心——即力导向
            // （含起点↔终点极轴牵引）结果的派生量，宏观视图不再出现一坨
            // 各自为政的"终局漏斗"
            std::vector<uint8_t> terminalScc(S, 0);
            std::vector<float> cnt(S, 0.0f);
            for (size_t i = 0; i < N; ++i) {
                const int32_t sc = graph.scc[i];
                if (sc < 0)
                    continue;
                const size_t c = static_cast<size_t>(sc);
                graph.sccPos[c * 3 + 0] += graph.pos[i * 3 + 0];
                graph.sccPos[c * 3 + 1] += graph.pos[i * 3 + 1];
                graph.sccPos[c * 3 + 2] += graph.pos[i * 3 + 2];
                cnt[c] += 1.0f;
            }
            for (size_t c = 0; c < S; ++c) {
                if (cnt[c] > 0.0f) {
                    const float inv = 1.0f / cnt[c];
                    graph.sccPos[c * 3 + 0] *= inv;
                    graph.sccPos[c * 3 + 1] *= inv;
                    graph.sccPos[c * 3 + 2] *= inv;
                }
                if (graph.sccSize[c] == 1 &&
                    (graph.sccFlags[c] & kSccFlagHasWin) != 0) {
                    terminalScc[c] = 1;
                }
            }

            // VSEPR 分子排布：强球间斥力 + 恒定键长弹簧，彻底撑开键角、避免团成海胆球
            // （终局 SCC 已按成员质心就位，不在此参与迭代）
            for (size_t c = 0; c < S; ++c) {
                if (terminalScc[c])
                    continue;
                const float u =
                    hashUnit(static_cast<uint32_t>(c * 5 + 1)) * 2.0f - 1.0f;
                const float phi = static_cast<float>(c) * kGoldenAngle;
                const float sinT = std::sqrt(std::max(0.0f, 1.0f - u * u));
                const float rad =
                    3.0f + 1.6f * std::cbrt(static_cast<float>(c + 1));
                graph.sccPos[c * 3 + 0] = rad * sinT * std::cos(phi);
                graph.sccPos[c * 3 + 1] = rad * u;
                graph.sccPos[c * 3 + 2] = rad * sinT * std::sin(phi);
            }
            if (S > 1) {
                // 针对小规模宏观图（通常 S <= 500）使用强斥力 VSEPR 迭代
                std::vector<std::vector<uint32_t>> sccAdj(S);
                for (const MacroEdge &me : graph.macroEdges) {
                    if (me.fromScc != me.toScc && me.fromScc < S &&
                        me.toScc < S) {
                        sccAdj[me.fromScc].push_back(me.toScc);
                        sccAdj[me.toScc].push_back(me.fromScc);
                    }
                }
                std::vector<float> vel(S * 3, 0.0f);
                const float bondLen = 2.4f;
                const float vseprRep = 5.2f;
                const float bondK = 3.8f;
                const int sccIters = S <= 400 ? 240 : 120;
                for (int iter = 0; iter < sccIters; ++iter) {
                    const float progress =
                        static_cast<float>(iter) /
                        static_cast<float>(sccIters);
                    const float cool = 1.0f - progress;
                    const float dt = 0.28f * (0.12f + 0.88f * cool);
                    const float maxStep = 2.4f * (0.06f + 0.94f * cool);

                    for (size_t i = 0; i < S; ++i) {
                        if (terminalScc[i])
                            continue;
                        const float px = graph.sccPos[i * 3 + 0];
                        const float py = graph.sccPos[i * 3 + 1];
                        const float pz = graph.sccPos[i * 3 + 2];
                        float fx = -px * 0.012f;
                        float fy = -py * 0.012f;
                        float fz = -pz * 0.012f;

                        // 全对强排斥（VSEPR 核心：把所有非键合球与共价邻球推到最大键角）
                        for (size_t j = 0; j < S; ++j) {
                            if (j == i || terminalScc[j])
                                continue;
                            const float dx = px - graph.sccPos[j * 3 + 0];
                            const float dy = py - graph.sccPos[j * 3 + 1];
                            const float dz = pz - graph.sccPos[j * 3 + 2];
                            const float d2 =
                                dx * dx + dy * dy + dz * dz + 0.35f;
                            const float invD = 1.0f / std::sqrt(d2);
                            const float f = vseprRep / d2 * invD;
                            fx += dx * f;
                            fy += dy * f;
                            fz += dz * f;
                        }
                        for (uint32_t j : sccAdj[i]) {
                            if (terminalScc[j])
                                continue;
                            const float dx = graph.sccPos[j * 3 + 0] - px;
                            const float dy = graph.sccPos[j * 3 + 1] - py;
                            const float dz = graph.sccPos[j * 3 + 2] - pz;
                            const float d = std::sqrt(
                                dx * dx + dy * dy + dz * dz + 1e-4f);
                            const float f = bondK * (d - bondLen) / d;
                            fx += dx * f;
                            fy += dy * f;
                            fz += dz * f;
                        }
                        float vx = (vel[i * 3 + 0] + fx * dt) * 0.8f;
                        float vy = (vel[i * 3 + 1] + fy * dt) * 0.8f;
                        float vz = (vel[i * 3 + 2] + fz * dt) * 0.8f;
                        const float sp =
                            std::sqrt(vx * vx + vy * vy + vz * vz);
                        if (sp > maxStep) {
                            const float sc = maxStep / sp;
                            vx *= sc;
                            vy *= sc;
                            vz *= sc;
                        }
                        vel[i * 3 + 0] = vx;
                        vel[i * 3 + 1] = vy;
                        vel[i * 3 + 2] = vz;
                    }
                    for (size_t i = 0; i < S * 3; ++i)
                        graph.sccPos[i] += vel[i];
                }
                double mx = 0.0, my = 0.0, mz = 0.0;
                for (size_t i = 0; i < S; ++i) {
                    mx += graph.sccPos[i * 3 + 0];
                    my += graph.sccPos[i * 3 + 1];
                    mz += graph.sccPos[i * 3 + 2];
                }
                const float invS = 1.0f / static_cast<float>(S);
                for (size_t i = 0; i < S; ++i) {
                    graph.sccPos[i * 3 + 0] -= static_cast<float>(mx) * invS;
                    graph.sccPos[i * 3 + 1] -= static_cast<float>(my) * invS;
                    graph.sccPos[i * 3 + 2] -= static_cast<float>(mz) * invS;
                }
            }
        }

        graph.layoutComputed = true;
    }

    std::vector<uint8_t> serializePsgV1(const ExportedStateGraph &graph) {
        const size_t N = graph.parent.size();
        const size_t S = graph.sccSize.size();
        const size_t E = graph.macroEdges.size();

        std::ostringstream js;
        js << std::fixed << std::setprecision(4);
        js << "{";
        js << "\"version\":1,";
        js << "\"levelPath\":";
        appendJsonEscaped(js, graph.levelPath);
        js << ",\"levelJson\":";
        appendJsonEscaped(js, graph.levelJson);
        js << ",\"truncated\":" << (graph.truncated ? "true" : "false");
        js << ",\"layoutComputed\":"
           << (graph.layoutComputed ? "true" : "false");
        js << ",\"maxStates\":" << graph.maxStates;
        js << ",\"nodeCount\":" << N;
        js << ",\"sccCount\":" << S;
        js << ",\"macroEdgeCount\":" << E;
        js << ",\"prunedDeadStates\":" << graph.prunedDeadStates;
        js << ",\"optimalMoves\":";
        appendJsonEscaped(js, graph.optimalMoves);
        js << ",\"optimalLength\":" << graph.optimalLength;

        js << ",\"summary\":{";
        if (graph.hasScoreSummary) {
            js << "\"score\":{"
               << "\"total\":" << graph.score.total
               << ",\"density\":" << graph.score.density
               << ",\"bottleneck\":" << graph.score.bottleneck
               << ",\"endgame\":" << graph.score.endgame
               << ",\"depthReuse\":" << graph.score.depthReuse
               << ",\"cleanliness\":" << graph.score.cleanliness << "},";
            js << "\"misdirectionScore\":" << graph.misdirectionScore << ",";
            js << "\"chokePoints\":" << graph.chokePoints << ",";
            js << "\"chokeRatio\":" << graph.chokeRatio << ",";
        } else {
            js << "\"score\":null,\"misdirectionScore\":null,"
               << "\"chokePoints\":null,\"chokeRatio\":null,";
        }
        const StateGraphAnalysis &sg = graph.stateGraph;
        js << "\"stateGraph\":{"
           << "\"complete\":" << (sg.complete ? "true" : "false")
           << ",\"truncated\":" << (sg.truncated ? "true" : "false")
           << ",\"totalStates\":" << sg.totalStates
           << ",\"liveStates\":" << sg.liveStates
           << ",\"deadStates\":" << sg.deadStates
           << ",\"winStates\":" << sg.winStates
           << ",\"liveRatio\":" << sg.liveRatio
           << ",\"cliffEdges\":" << sg.cliffEdges
           << ",\"cliffEdgeRatio\":" << sg.cliffEdgeRatio
           << ",\"cliffEntries\":" << sg.cliffEntries
           << ",\"liveSccCount\":" << sg.liveSccCount
           << ",\"maxLiveSccSize\":" << sg.maxLiveSccSize
           << ",\"optimalPhaseCount\":" << sg.optimalPhaseCount
           << ",\"mandatoryPhases\":" << sg.mandatoryPhases
           << "}}}";

        const std::string headerStr = js.str();
        const uint32_t headerLen = static_cast<uint32_t>(headerStr.size());
        const size_t pad = (4 - ((8 + headerLen) & 3u)) & 3u;
        const size_t totalBytes =
            8 + headerLen + pad + N * 44 + S * 36 + E * 12;

        std::vector<uint8_t> bin;
        bin.reserve(totalBytes);
        bin.push_back('P');
        bin.push_back('S');
        bin.push_back('G');
        bin.push_back('1');
        appendRaw(bin, headerLen);
        bin.insert(bin.end(), headerStr.begin(), headerStr.end());
        bin.insert(bin.end(), pad, 0u);

        // Micro arrays (N * 44 bytes; always 4-byte aligned)
        if (graph.pos.size() == N * 3) {
            appendVector(bin, graph.pos);
        } else {
            bin.insert(bin.end(), N * 12, 0u);
        }
        appendVector(bin, graph.out);
        appendVector(bin, graph.parent);
        appendVector(bin, graph.distToWin);
        appendVector(bin, graph.scc);
        appendVector(bin, graph.distFromStart);
        appendVector(bin, graph.parentMove);
        appendVector(bin, graph.flags);

        // Macro SCC arrays (S * 36 + E * 12 bytes)
        if (graph.sccPos.size() == S * 3) {
            appendVector(bin, graph.sccPos);
        } else {
            bin.insert(bin.end(), S * 12, 0u);
        }
        appendVector(bin, graph.sccSize);
        appendVector(bin, graph.sccRepNode);
        appendVector(bin, graph.sccMinDistToWin);
        appendVector(bin, graph.sccMinDistFromStart);
        appendVector(bin, graph.sccCliffOutCount);
        appendVector(bin, graph.sccFlags);
        for (const MacroEdge &me : graph.macroEdges) {
            appendRaw(bin, me.fromScc);
            appendRaw(bin, me.toScc);
            appendRaw(bin, me.count);
        }

        return bin;
    }

} // namespace parallel