// SPDX-License-Identifier: MIT

#pragma once

#include "engine/rules.h"
#include "engine/turn.h"
#include "engine/world.h"
#include "search/deadlock.h"
#include "search/heuristic.h"

#include <atomic>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace parallel {

    /** --all-solution / --solution-at / --solution-under 的收集方式 */
    enum class CollectMode {
        /** 全部最短解 */
        Shortest,
        /** 恰好 collectDepth 步的全部解 */
        Exact,
        /** 小于 collectDepth 步的全部解 */
        Under,
    };

    struct SearchOptions {
        /** A* 加速模式；Fast 启发式可能返回非最短解 */
        bool astar = false;
        /** 保守启发式：可采纳下界；跨容器距离按当前父箱位置动态计算 */
        bool safeHeuristic = false;
        /** Fast 启发式也使用带重开的闭集（weighted A*，不保证最短） */
        bool reopen = false;
        /** f = g + weight * h；Fast/reopen 模式生效 */
        double weight = 1.0;
        /** 起始状态是否由真循环产生；用于 loop 条件的根节点判定 */
        bool looped = false;
        /**
         * 可互换箱子按 (存活, 格 id) 规范化后去重
         * @description solveAll 忽略此选项，保持精确解计数
         */
        bool boxSymmetry = true;
        int maxDepth = 40;
        size_t maxStates = 2000000;
        /** BFS 并行线程数；0 表示自动（按硬件核心数），1 表示单线程 */
        int threads = 0;
        /** 是否启用基于 v2 精确反图的轻量双向 BFS（仅在完备终局集可控时生效，严格保最短） */
        bool bidirectional = false;
        /** 双向 BFS 反向预展开最大层数 */
        int bidirReverseDepth = 5;
        /** 双向 BFS 完备合法终局态枚举上限；超过则自动回退标准正向 BFS */
        size_t bidirMaxGoalSeeds = 64;
        /** 双向 BFS 反向表最大状态数 */
        size_t bidirMaxReverseStates = 4096;
        /** 收集方式；solve() 忽略 */
        CollectMode collectMode = CollectMode::Shortest;
        /** Exact / Under 的步数；Shortest 忽略 */
        int collectDepth = -1;
        /** 最多输出多少条解；0 表示不限制 */
        size_t maxSolutions = 1000;
        /** 墙钟超时（秒，<= 0 表示不限制） */
        double timeoutSeconds = 0.0;
        /** 外部取消标志；非空时搜索定期检查并尽快返回 */
        const std::atomic<bool> *cancel = nullptr;
    };

    struct SearchResult {
        bool solved = false;
        /** 达到 maxDepth 或 maxStates 仍未找到解 */
        bool limited = false;
        /** 墙钟超时导致中断；不写入 limited */
        bool timedOut = false;
        /** 外部 cancel 标志导致中断；不写入 limited */
        bool cancelled = false;
        std::string moves;
        int length = 0;
        size_t expanded = 0;
        size_t visited = 0;
        double seconds = 0;
        /** 本次求解是否实际启用了反向预展开撞集 */
        bool usedBidirectional = false;
        /** 双向 BFS 完整反向展开的层数 */
        int bidirReverseDepthReached = 0;
    };

    /** 枚举所有最短解的结果 */
    struct AllSolutionsResult {
        bool solved = false;
        /** 达到 maxDepth 或 maxStates 仍未找到解 */
        bool limited = false;
        /** 墙钟超时导致中断；此时不输出已收集到的解 */
        bool timedOut = false;
        /** 外部 cancel 标志导致中断；此时不输出已收集到的解 */
        bool cancelled = false;
        /** 输出达到 maxSolutions，可能还有更多 */
        bool truncated = false;
        /** Shortest / Exact 的步数；Under 为 -1（各解长度见 solutions） */
        int length = 0;
        std::vector<std::string> solutions;
        size_t expanded = 0;
        size_t visited = 0;
        double seconds = 0;
        /** 本次求解是否实际启用了反向预展开撞集 */
        bool usedBidirectional = false;
        /** 双向 BFS 完整反向展开的层数 */
        int bidirReverseDepthReached = 0;
    };

    /** 单线程 BFS / A* 求解器；节点按打包 key 去重 */
    class Solver {
    public:
        explicit Solver(const RuleSet &rules);

        SearchResult solve(const SearchOptions &options = {});

        /** 从给定世界状态求解；`solve` 等价于从 `World::initial` 开始 */
        SearchResult solveFrom(const World &startWorld,
                               const SearchOptions &options = {});

        /** 枚举全部最短解；只使用 BFS，不接受 A* 选项 */
        AllSolutionsResult solveAll(const SearchOptions &options = {});
        AllSolutionsResult solveAllFrom(const World &startWorld,
                                        const SearchOptions &options = {});

        /** 初始状态的打包 key 与调试哈希 */
        Key initialKey() const;
        std::string initialStateHash() const;

    private:
        struct Node {
            Key key;
            uint32_t parent = 0;
            int8_t move = -1;
            uint16_t depth = 0;
        };

        const RuleSet &rules_;
        std::vector<Node> nodes_;
        /** 保守 A* 的 closed 标记（按节点下标） */
        std::vector<uint8_t> closed_;
        /** 开放寻址表：高 32 位为 hash 高位 tag，低 32 位为节点下标 + 1；0 表示空 */
        std::vector<uint64_t> table_;
        /** 大搜索一次性扩容的目标容量；0 表示不再扩容 */
        size_t tableTarget_ = 0;
        size_t tableCount_ = 0;
        size_t mask_ = 0;
        int wordCount_ = 1;
        /** loop 位在 Key 中的字下标与位掩码（打包进 totalBits，不额外占整字） */
        int loopWord_ = 0;
        uint64_t loopBit_ = 0;

        TurnScratch scratch_;
        std::unique_ptr<Heuristic> heuristic_;
        bool heuristicSafe_ = false;
        std::unique_ptr<DeadlockPruner> pruner_;

        const Heuristic &heuristic(bool safe);
        const DeadlockPruner &pruner();
        /** 打包世界状态；存在 loop 条件时把上一回合的循环位写入额外字 */
        Key keyOf(const World &world, bool looped) const;
        /** 1 字 key 的 SplitMix64 快路径；多字回退到 hashKey */
        uint64_t hashOf(const Key &key) const {
            if (wordCount_ == 1)
                return mix64(key.words[0]);
            return hashKey(key, wordCount_);
        }
        uint32_t lookup(const Key &key, uint64_t hash) const;
        uint32_t lookup(const Key &key) const {
            return lookup(key, hashOf(key));
        }
        void insertKey(const Key &key, uint64_t hash, uint32_t nodeIndex);
        void insertKey(const Key &key, uint32_t nodeIndex) {
            insertKey(key, hashOf(key), nodeIndex);
        }
        void rehash(size_t capacity);
        std::string reconstruct(uint32_t nodeIndex) const;
    };

    /** 方向 → 解路径字符（N/S/E/W） */
    char moveLetter(Direction direction);

} // namespace parallel
