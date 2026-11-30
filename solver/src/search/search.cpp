// SPDX-License-Identifier: MIT

#include "search/search.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <functional>
#include <limits>
#include <queue>
#include <unordered_map>
#include <utility>

namespace parallel {

    char moveLetter(Direction direction) {
        switch (direction) {
        case Direction::North:
            return 'N';
        case Direction::South:
            return 'S';
        case Direction::East:
            return 'E';
        case Direction::West:
            return 'W';
        }
        return '?';
    }

    namespace {
        struct AllKeyHash {
            int words = 1;
            size_t operator()(const Key &key) const {
                return static_cast<size_t>(hashKey(key, words));
            }
        };

        /** 精确步数/小于步数模式需要区分同一状态的不同到达深度 */
        struct DepthKey {
            Key key;
            uint16_t depth = 0;
        };

        struct DepthKeyHash {
            int words = 1;
            size_t operator()(const DepthKey &value) const {
                return static_cast<size_t>(hashKey(value.key, words)) ^
                       (static_cast<size_t>(value.depth) *
                        0x9e3779b97f4a7c15ull);
            }
        };

        struct DepthKeyEqual {
            bool operator()(const DepthKey &a, const DepthKey &b) const {
                return a.depth == b.depth && a.key == b.key;
            }
        };

        /** 对称组内是否有箱子换了格子或存活位；没变时无需重新规范化 */
        bool boxGroupChanged(const RuleSet &rules, const World &before,
                             const World &after) {
            for (int slot : rules.boxSymmetrySlots) {
                if (!(before.cell[slot] == after.cell[slot]))
                    return true;
                const uint64_t bit =
                    uint64_t{1} << static_cast<uint64_t>(slot);
                if (((before.alive ^ after.alive) & bit) != 0)
                    return true;
            }
            return false;
        }

        /** 预分配表容量：2 的幂，保证 maxStates 个条目下装载率不超过 0.7 */
        size_t tableCapacityFor(size_t maxStates) {
            constexpr size_t kMax = std::numeric_limits<size_t>::max();
            const size_t states = std::max<size_t>(maxStates, 1);
            // ceil(states * 10 / 7)，先判断乘法是否溢出
            const size_t needed =
                states > kMax / 10 ? kMax : (states * 10 + 6) / 7;
            size_t capacity = 2;
            while (capacity < needed) {
                if (capacity > kMax / 2)
                    return capacity;
                capacity <<= 1;
            }
            return capacity;
        }

        /**
         * 起始预分配上限
         * @description 小关卡不为 maxStates 的整表清零买单；超出后按需翻倍
         */
        constexpr size_t kTablePreallocCap = 1u << 12;
        constexpr size_t kNodeReserveCap = 1u << 12;
        /** 节点数超过该阈值才一次性扩到按 maxStates 估算的容量 */
        constexpr size_t kTableJumpNodes = 1u << 16;
        /** 一次性扩容的容量上限，避免超大 maxStates 直接申请整表 */
        constexpr size_t kTableJumpCap = 1u << 24;

        /**
         * 墙钟超时与外部取消的检查点
         * @description
         * 搜索主循环每展开一个节点调用一次 check()；未设置超时且 cancel 为空时
         * 只多一次分支判断，行为与未加超时时一致。
         */
        struct AbortGuard {
            /** 外部取消标志；为空表示不检查 */
            const std::atomic<bool> *cancel = nullptr;
            /** 搜索起点；hasDeadline 为 false 时无效 */
            std::chrono::steady_clock::time_point started{};
            /** 超时秒数；只保存 double，避免超大值转换成整数时长时溢出 */
            double timeoutSeconds = 0.0;
            /** 是否设置了有限的墙钟超时；非有限值按不限制处理 */
            bool hasDeadline = false;
            bool timedOut = false;
            bool cancelled = false;

            AbortGuard(const SearchOptions &options,
                       std::chrono::steady_clock::time_point start)
                : started(start) {
                cancel = options.cancel;
                if (options.timeoutSeconds > 0.0 &&
                    std::isfinite(options.timeoutSeconds)) {
                    hasDeadline = true;
                    timeoutSeconds = options.timeoutSeconds;
                }
            }

            /**
             * 检查一次超时与取消
             * @returns 需要中断搜索时为 true，并置位 timedOut / cancelled
             */
            bool check() {
                if (cancel != nullptr &&
                    cancel->load(std::memory_order_relaxed)) {
                    cancelled = true;
                    return true;
                }
                if (hasDeadline) {
                    const double elapsed =
                        std::chrono::duration<double>(
                            std::chrono::steady_clock::now() - started)
                            .count();
                    if (elapsed >= timeoutSeconds) {
                        timedOut = true;
                        return true;
                    }
                }
                return false;
            }
        };
    } // namespace

    Solver::Solver(const RuleSet &rules)
        : rules_(rules),
          wordCount_(rules.layout.wordCount +
                     (rules.hasLoopCondition ? 1 : 0)) {
        table_.assign(tableCapacityFor(0), 0);
        mask_ = table_.size() - 1;
        scratch_.trackLoopWin = true;
    }

    Key Solver::keyOf(const World &world, bool looped) const {
        Key key = packKey(rules_, world);
        if (rules_.hasLoopCondition) {
            key.words[static_cast<size_t>(rules_.layout.wordCount)] =
                looped ? 1 : 0;
        }
        return key;
    }

    uint32_t Solver::lookup(const Key &key) const {
        const uint64_t hash = hashOf(key);
        const uint32_t tag = static_cast<uint32_t>(hash >> 32);
        size_t index = static_cast<size_t>(hash) & mask_;
        while (true) {
            const uint64_t entry = table_[index];
            if (entry == 0)
                return std::numeric_limits<uint32_t>::max();
            if (static_cast<uint32_t>(entry >> 32) == tag) {
                const uint32_t nodeIndex =
                    static_cast<uint32_t>(entry) - 1;
                const Node &node = nodes_[nodeIndex];
                const bool equal =
                    wordCount_ == 1 ? node.key.words[0] == key.words[0]
                                    : keyEquals(node.key, key, wordCount_);
                if (equal)
                    return nodeIndex;
            }
            index = (index + 1) & mask_;
        }
    }

    void Solver::insertKey(const Key &key, uint32_t nodeIndex) {
        if (table_.size() < tableTarget_ &&
            nodes_.size() >= kTableJumpNodes) {
            rehash(tableTarget_);
        }
        if ((tableCount_ + 1) * 10 >= table_.size() * 7) {
            rehash(table_.size() * 2);
        }
        const uint64_t hash = hashOf(key);
        const uint64_t tagBits =
            static_cast<uint64_t>(static_cast<uint32_t>(hash >> 32)) << 32;
        const uint64_t entry =
            tagBits | (static_cast<uint64_t>(nodeIndex) + 1);
        size_t index = static_cast<size_t>(hash) & mask_;
        while (table_[index] != 0)
            index = (index + 1) & mask_;
        table_[index] = entry;
        ++tableCount_;
    }

    void Solver::rehash(size_t capacity) {
        table_.assign(capacity, 0);
        mask_ = table_.size() - 1;
        tableCount_ = 0;
        for (uint32_t index = 0; index < nodes_.size(); ++index) {
            insertKey(nodes_[index].key, index);
        }
    }

    const Heuristic &Solver::heuristic(bool safe) {
        if (!heuristic_ || heuristicSafe_ != safe) {
            heuristic_ = std::make_unique<Heuristic>(
                rules_, safe ? Heuristic::Mode::Safe : Heuristic::Mode::Fast);
            heuristicSafe_ = safe;
        }
        return *heuristic_;
    }

    std::string Solver::reconstruct(uint32_t nodeIndex) const {
        std::string path;
        uint32_t index = nodeIndex;
        while (nodes_[index].move >= 0) {
            path.push_back(
                moveLetter(static_cast<Direction>(nodes_[index].move)));
            index = nodes_[index].parent;
        }
        std::reverse(path.begin(), path.end());
        return path;
    }

    SearchResult Solver::solve(const SearchOptions &options) {
        SearchOptions effective = options;
        effective.looped = rules_.initialLooped;
        return solveFrom(World::initial(rules_), effective);
    }

    SearchResult Solver::solveFrom(const World &startWorld,
                                   const SearchOptions &options) {
        const auto started = std::chrono::steady_clock::now();
        SearchResult result;
        AbortGuard abort(options, started);

        const bool symmetry =
            options.boxSymmetry && rules_.boxSymmetrySlots.size() >= 2;
        World root = startWorld;
        if (symmetry)
            canonicalizeBoxSymmetry(rules_, root);

        if (isSolved(rules_, root, options.looped)) {
            result.solved = true;
            result.seconds =
                std::chrono::duration<double>(std::chrono::steady_clock::now() -
                                              started)
                    .count();
            return result;
        }
        // 真循环是终态：未在进入循环的那一回合判胜，就不能再走
        if (options.looped) {
            result.seconds =
                std::chrono::duration<double>(std::chrono::steady_clock::now() -
                                              started)
                    .count();
            return result;
        }

        nodes_.clear();
        // 只做小规模预分配，超出后按需增长；避免小关卡为整表清零买单
        nodes_.reserve(
            std::min(std::max<size_t>(options.maxStates, 1), kNodeReserveCap));
        const size_t desiredCapacity = tableCapacityFor(options.maxStates);
        const size_t tableCapacity =
            std::min(desiredCapacity, kTablePreallocCap);
        if (table_.size() < tableCapacity) {
            table_.assign(tableCapacity, 0);
        } else {
            std::fill(table_.begin(), table_.end(), 0);
        }
        mask_ = table_.size() - 1;
        tableTarget_ = std::min(desiredCapacity, kTableJumpCap);
        if (tableTarget_ < table_.size())
            tableTarget_ = table_.size();
        tableCount_ = 0;

        nodes_.push_back(Node{keyOf(root, options.looped), 0, -1, 0});
        insertKey(nodes_[0].key, 0);

        bool limited = false;
        bool solved = false;
        constexpr Direction kOrder[4] = {Direction::North, Direction::South,
                                         Direction::East, Direction::West};

        const bool useAstar = options.astar;
        if (!useAstar) {
            for (uint32_t index = 0; index < nodes_.size(); ++index) {
                if (abort.check())
                    break;
                if (nodes_.size() >= options.maxStates) {
                    limited = true;
                    break;
                }
                const uint16_t depth = nodes_[index].depth;
                if (depth >= options.maxDepth) {
                    limited = true;
                    continue;
                }

                World base;
                unpackKey(rules_, nodes_[index].key, base);
                ++result.expanded;

                for (Direction direction : kOrder) {
                    if (nodes_.size() >= options.maxStates) {
                        limited = true;
                        break;
                    }
                    World next = base;
                    const TurnResult turn =
                        runTurn(rules_, next, direction, scratch_);
                    if (turn.frames == 0)
                        continue;
                    if (symmetry && boxGroupChanged(rules_, base, next))
                        canonicalizeBoxSymmetry(rules_, next);
                    const bool looped = hasRealCycle(turn);
                    if (looped && !turn.loopSolved)
                        continue;
                    const bool childSolved =
                        looped ? turn.loopSolved
                               : isSolved(rules_, next, false);
                    const Key key = keyOf(next, looped);
                    if (childSolved) {
                        const uint32_t child =
                            static_cast<uint32_t>(nodes_.size());
                        nodes_.push_back(Node{key, index,
                                              static_cast<int8_t>(direction),
                                              static_cast<uint16_t>(depth +
                                                                    1)});
                        result.solved = true;
                        result.moves = reconstruct(child);
                        result.length = static_cast<int>(result.moves.size());
                        solved = true;
                        break;
                    }
                    if (lookup(key) != std::numeric_limits<uint32_t>::max()) {
                        continue;
                    }
                    const uint32_t child = static_cast<uint32_t>(nodes_.size());
                    nodes_.push_back(Node{key, index,
                                          static_cast<int8_t>(direction),
                                          static_cast<uint16_t>(depth + 1)});
                    insertKey(key, child);
                }
                if (solved || limited)
                    break;
            }
        } else if (options.safeHeuristic || options.reopen) {
            const Heuristic &hfun = heuristic(options.safeHeuristic);
            const double weight = options.safeHeuristic
                                      ? 1.0
                                      : std::max(1.0, options.weight);
            if (hfun.dead(root)) {
                result.seconds =
                    std::chrono::duration<double>(
                        std::chrono::steady_clock::now() - started)
                        .count();
                return result;
            }

            closed_.assign(nodes_.size(), 0);

            struct QueueEntry {
                double f;
                int h;
                uint32_t index;
                uint16_t g;
            };
            struct QueueCompare {
                bool operator()(const QueueEntry &a,
                                const QueueEntry &b) const {
                    if (a.f != b.f)
                        return a.f > b.f;
                    if (a.h != b.h)
                        return a.h > b.h;
                    return a.index > b.index;
                }
            };
            std::priority_queue<QueueEntry, std::vector<QueueEntry>,
                                QueueCompare>
                queue;
            const int rootH = hfun.estimate(root);
            queue.push(QueueEntry{static_cast<double>(rootH) * weight, rootH,
                                  0, 0});

            while (!queue.empty()) {
                if (abort.check())
                    break;
                if (nodes_.size() >= options.maxStates) {
                    limited = true;
                    break;
                }
                const QueueEntry entry = queue.top();
                queue.pop();
                const uint32_t index = entry.index;
                if (entry.g != nodes_[index].depth)
                    continue;
                if (closed_[index] != 0)
                    continue;
                closed_[index] = 1;

                World base;
                unpackKey(rules_, nodes_[index].key, base);
                ++result.expanded;

                const bool nodeLooped =
                    rules_.hasLoopCondition &&
                    nodes_[index]
                            .key.words[static_cast<size_t>(
                                rules_.layout.wordCount)] != 0;
                if (!nodeLooped && isSolved(rules_, base, false)) {
                    result.solved = true;
                    result.moves = reconstruct(index);
                    result.length = static_cast<int>(result.moves.size());
                    solved = true;
                    break;
                }

                const uint16_t depth = nodes_[index].depth;
                if (depth >= options.maxDepth) {
                    limited = true;
                    continue;
                }

                for (Direction direction : kOrder) {
                    if (nodes_.size() >= options.maxStates) {
                        limited = true;
                        break;
                    }
                    World next = base;
                    const TurnResult turn =
                        runTurn(rules_, next, direction, scratch_);
                    if (turn.frames == 0)
                        continue;
                    if (symmetry && boxGroupChanged(rules_, base, next))
                        canonicalizeBoxSymmetry(rules_, next);
                    const bool looped = hasRealCycle(turn);
                    if (looped && !turn.loopSolved)
                        continue;
                    const bool childSolved =
                        looped ? turn.loopSolved
                               : isSolved(rules_, next, false);
                    const Key key = keyOf(next, looped);
                    const uint16_t newG = static_cast<uint16_t>(depth + 1);
                    if (childSolved) {
                        const uint32_t child =
                            static_cast<uint32_t>(nodes_.size());
                        nodes_.push_back(Node{key, index,
                                              static_cast<int8_t>(direction),
                                              newG});
                        result.solved = true;
                        result.moves = reconstruct(child);
                        result.length = static_cast<int>(result.moves.size());
                        solved = true;
                        break;
                    }
                    if (hfun.dead(next))
                        continue;
                    const uint32_t existing =
                        lookup(key);
                    if (existing == std::numeric_limits<uint32_t>::max()) {
                        const uint32_t child =
                            static_cast<uint32_t>(nodes_.size());
                        nodes_.push_back(Node{key, index,
                                              static_cast<int8_t>(direction),
                                              newG});
                        closed_.push_back(0);
                        insertKey(key, child);
                        const int childH = hfun.estimate(next);
                        queue.push(QueueEntry{
                            static_cast<double>(newG) +
                                weight * static_cast<double>(childH),
                            childH, child, newG});
                    } else if (newG < nodes_[existing].depth) {
                        nodes_[existing].parent = index;
                        nodes_[existing].move =
                            static_cast<int8_t>(direction);
                        nodes_[existing].depth = newG;
                        if (closed_[existing] != 0)
                            closed_[existing] = 0;
                        const int childH = hfun.estimate(next);
                        queue.push(QueueEntry{
                            static_cast<double>(newG) +
                                weight * static_cast<double>(childH),
                            childH, existing, newG});
                    }
                }
                if (solved || limited)
                    break;
            }
        } else {
            const Heuristic &hfun = heuristic(options.safeHeuristic);
            const double weight = options.safeHeuristic
                                      ? 1.0
                                      : std::max(1.0, options.weight);
            if (hfun.dead(root)) {
                result.seconds =
                    std::chrono::duration<double>(
                        std::chrono::steady_clock::now() - started)
                        .count();
                return result;
            }

            struct QueueEntry {
                double f;
                int h;
                uint32_t index;
            };
            struct QueueCompare {
                bool operator()(const QueueEntry &a,
                                const QueueEntry &b) const {
                    if (a.f != b.f)
                        return a.f > b.f;
                    if (a.h != b.h)
                        return a.h > b.h;
                    return a.index > b.index;
                }
            };
            std::priority_queue<QueueEntry, std::vector<QueueEntry>,
                                QueueCompare>
                queue;
            const int rootH = hfun.estimate(root);
            queue.push(QueueEntry{static_cast<double>(rootH) * weight, rootH,
                                  0});

            while (!queue.empty()) {
                if (abort.check())
                    break;
                if (nodes_.size() >= options.maxStates) {
                    limited = true;
                    break;
                }
                const uint32_t index = queue.top().index;
                queue.pop();
                const uint16_t depth = nodes_[index].depth;
                if (depth >= options.maxDepth) {
                    limited = true;
                    continue;
                }

                World base;
                unpackKey(rules_, nodes_[index].key, base);
                ++result.expanded;

                for (Direction direction : kOrder) {
                    if (nodes_.size() >= options.maxStates) {
                        limited = true;
                        break;
                    }
                    World next = base;
                    const TurnResult turn =
                        runTurn(rules_, next, direction, scratch_);
                    if (turn.frames == 0)
                        continue;
                    if (symmetry && boxGroupChanged(rules_, base, next))
                        canonicalizeBoxSymmetry(rules_, next);
                    const bool looped = hasRealCycle(turn);
                    if (looped && !turn.loopSolved)
                        continue;
                    const Key key = keyOf(next, looped);
                    const bool childSolved =
                        looped ? turn.loopSolved
                               : isSolved(rules_, next, false);
                    if (childSolved) {
                        const uint32_t child =
                            static_cast<uint32_t>(nodes_.size());
                        nodes_.push_back(Node{key, index,
                                              static_cast<int8_t>(direction),
                                              static_cast<uint16_t>(depth +
                                                                    1)});
                        result.solved = true;
                        result.moves = reconstruct(child);
                        result.length = static_cast<int>(result.moves.size());
                        solved = true;
                        break;
                    }
                    if (hfun.dead(next))
                        continue;
                    if (lookup(key) != std::numeric_limits<uint32_t>::max()) {
                        continue;
                    }
                    const uint32_t child = static_cast<uint32_t>(nodes_.size());
                    nodes_.push_back(Node{key, index,
                                          static_cast<int8_t>(direction),
                                          static_cast<uint16_t>(depth + 1)});
                    insertKey(key, child);

                    const int childH = hfun.estimate(next);
                    const double f = static_cast<double>(depth) + 1.0 +
                                     weight * static_cast<double>(childH);
                    queue.push(QueueEntry{f, childH, child});
                }
                if (solved || limited)
                    break;
            }
        }

        result.timedOut = abort.timedOut;
        result.cancelled = abort.cancelled;
        result.limited = limited && !solved;
        result.visited = nodes_.size();
        result.seconds =
            std::chrono::duration<double>(std::chrono::steady_clock::now() -
                                          started)
                .count();
        return result;
    }

    AllSolutionsResult Solver::solveAll(const SearchOptions &options) {
        SearchOptions effective = options;
        effective.looped = rules_.initialLooped;
        return solveAllFrom(World::initial(rules_), effective);
    }

    AllSolutionsResult Solver::solveAllFrom(const World &startWorld,
                                            const SearchOptions &options) {
        const auto started = std::chrono::steady_clock::now();
        AllSolutionsResult result;
        AbortGuard abort(options, started);
        // 箱子对称规范化会合并等价状态，改变精确解计数；
        // solveAll 始终按原始 key 枚举，SearchOptions::boxSymmetry 在此无效
        const CollectMode mode = options.collectMode;
        const int collectDepth = options.collectDepth;

        if (isSolved(rules_, startWorld, options.looped)) {
            const bool emptySolution =
                mode == CollectMode::Shortest ||
                (mode == CollectMode::Exact && collectDepth == 0) ||
                (mode == CollectMode::Under && collectDepth > 0);
            if (emptySolution) {
                result.solved = true;
                result.length = 0;
                result.solutions.push_back("");
            }
            result.seconds =
                std::chrono::duration<double>(std::chrono::steady_clock::now() -
                                              started)
                    .count();
            return result;
        }
        // 真循环是终态：未在进入循环的那一回合判胜，就不能再走
        if (options.looped) {
            result.seconds =
                std::chrono::duration<double>(std::chrono::steady_clock::now() -
                                              started)
                    .count();
            return result;
        }

        int expandLimit = options.maxDepth;
        if (mode == CollectMode::Exact) {
            expandLimit = collectDepth;
        } else if (mode == CollectMode::Under) {
            expandLimit = collectDepth - 1;
        }
        if (expandLimit < 0) {
            result.seconds =
                std::chrono::duration<double>(std::chrono::steady_clock::now() -
                                              started)
                    .count();
            return result;
        }

        struct AllNode {
            Key key;
            uint16_t depth = 0;
            bool goal = false;
            std::vector<std::pair<uint32_t, int8_t>> parents;
        };
        std::vector<AllNode> nodes;
        const bool depthDedup = mode != CollectMode::Shortest;
        std::unordered_map<Key, uint32_t, AllKeyHash> shortestIndex(
            1024, AllKeyHash{wordCount_});
        std::unordered_map<DepthKey, uint32_t, DepthKeyHash, DepthKeyEqual>
            depthIndex(1024, DepthKeyHash{wordCount_});
        nodes.push_back(AllNode{keyOf(startWorld, options.looped), 0, false, {}});
        if (depthDedup) {
            depthIndex.emplace(DepthKey{nodes[0].key, 0}, 0);
        } else {
            shortestIndex.emplace(nodes[0].key, 0);
        }

        uint32_t head = 0;
        int goalDepth = -1;
        std::vector<uint32_t> goals;
        const auto addGoal = [&](uint32_t node) {
            if (std::find(goals.begin(), goals.end(), node) == goals.end())
                goals.push_back(node);
        };
        bool limited = false;
        constexpr Direction kOrder[4] = {Direction::North, Direction::South,
                                         Direction::East, Direction::West};
        World base;
        for (; head < nodes.size(); ++head) {
            if (abort.check())
                break;
            const uint16_t depth = nodes[head].depth;
            if (mode == CollectMode::Shortest) {
                if (goalDepth >= 0 && depth >= goalDepth)
                    break;
                if (depth >= options.maxDepth) {
                    limited = true;
                    continue;
                }
            } else if (depth >= expandLimit) {
                break;
            }
            if (nodes[head].goal)
                continue;
            if (nodes.size() >= options.maxStates) {
                limited = true;
                break;
            }
            unpackKey(rules_, nodes[head].key, base);
            const Key parentRaw = packKey(rules_, base);
            ++result.expanded;
            for (Direction direction : kOrder) {
                World next = base;
                const TurnResult turn =
                    runTurn(rules_, next, direction, scratch_);
                if (turn.frames == 0)
                    continue;
                const bool looped = hasRealCycle(turn);
                if (!looped && packKey(rules_, next) == parentRaw)
                    continue;
                if (looped && !turn.loopSolved)
                    continue;
                const bool childSolved =
                    looped ? turn.loopSolved
                           : isSolved(rules_, next, false);
                const Key key = keyOf(next, looped);
                const uint16_t childDepth =
                    static_cast<uint16_t>(depth + 1);
                if (childSolved) {
                    if (nodes.size() >= options.maxStates) {
                        limited = true;
                        break;
                    }
                    const uint32_t child =
                        static_cast<uint32_t>(nodes.size());
                    nodes.push_back(AllNode{key, childDepth, true, {}});
                    nodes[child].parents.emplace_back(
                        head, static_cast<int8_t>(direction));
                    if (mode == CollectMode::Shortest) {
                        if (goalDepth < 0)
                            goalDepth = childDepth;
                        if (childDepth == goalDepth)
                            addGoal(child);
                    } else if (mode == CollectMode::Exact) {
                        if (childDepth == collectDepth)
                            addGoal(child);
                    } else if (childDepth < collectDepth) {
                        addGoal(child);
                    }
                    continue;
                }
                uint32_t child = 0;
                if (depthDedup) {
                    const DepthKey childKey{key, childDepth};
                    auto it = depthIndex.find(childKey);
                    if (it == depthIndex.end()) {
                        if (nodes.size() >= options.maxStates) {
                            limited = true;
                            break;
                        }
                        child = static_cast<uint32_t>(nodes.size());
                        nodes.push_back(AllNode{key, childDepth, false, {}});
                        depthIndex.emplace(childKey, child);
                    } else {
                        child = it->second;
                    }
                } else {
                    auto it = shortestIndex.find(key);
                    if (it == shortestIndex.end()) {
                        if (nodes.size() >= options.maxStates) {
                            limited = true;
                            break;
                        }
                        child = static_cast<uint32_t>(nodes.size());
                        nodes.push_back(AllNode{key, childDepth, false, {}});
                        shortestIndex.emplace(key, child);
                    } else {
                        child = it->second;
                        if (nodes[child].depth != childDepth)
                            continue;
                    }
                }
                nodes[child].parents.emplace_back(
                    head, static_cast<int8_t>(direction));
            }
            if (limited)
                break;
        }

        result.limited = limited;
        result.visited = nodes.size();
        result.timedOut = abort.timedOut;
        result.cancelled = abort.cancelled;
        if (abort.timedOut || abort.cancelled) {
            // 枚举被中断，已收集的 goals 不完整，不作为解输出
            result.seconds =
                std::chrono::duration<double>(std::chrono::steady_clock::now() -
                                              started)
                    .count();
            return result;
        }
        if (goals.empty()) {
            result.seconds =
                std::chrono::duration<double>(std::chrono::steady_clock::now() -
                                              started)
                    .count();
            return result;
        }

        result.solved = true;
        if (mode == CollectMode::Shortest) {
            result.length = goalDepth;
        } else if (mode == CollectMode::Exact) {
            result.length = collectDepth;
        } else {
            result.length = -1;
        }

        const size_t cap =
            options.maxSolutions == 0
                ? std::numeric_limits<size_t>::max()
                : options.maxSolutions;
        std::vector<int8_t> path;
        std::function<void(uint32_t)> emit = [&](uint32_t node) {
            if (result.solutions.size() >= cap) {
                result.truncated = true;
                return;
            }
            if (node == 0) {
                std::string moves;
                moves.reserve(path.size());
                for (auto it = path.rbegin(); it != path.rend(); ++it) {
                    moves += moveLetter(static_cast<Direction>(*it));
                }
                result.solutions.push_back(std::move(moves));
                return;
            }
            for (const auto &[parent, move] : nodes[node].parents) {
                path.push_back(move);
                emit(parent);
                path.pop_back();
                if (result.truncated)
                    return;
            }
        };
        for (uint32_t goal : goals) {
            emit(goal);
            if (result.truncated)
                break;
        }

        std::sort(result.solutions.begin(), result.solutions.end(),
                  [](const std::string &a, const std::string &b) {
                      if (a.size() != b.size())
                          return a.size() < b.size();
                      return a < b;
                  });

        result.seconds =
            std::chrono::duration<double>(std::chrono::steady_clock::now() -
                                          started)
                .count();
        return result;
    }

    Key Solver::initialKey() const {
        const World world = World::initial(rules_);
        return packKey(rules_, world);
    }

    std::string Solver::initialStateHash() const {
        const World world = World::initial(rules_);
        return debugStateHash(rules_, world);
    }

} // namespace parallel
