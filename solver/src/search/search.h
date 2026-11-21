#pragma once

#include "engine/rules.h"
#include "engine/turn.h"
#include "engine/world.h"
#include "search/heuristic.h"

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace parallel {

    struct SearchOptions {
        /** A* 加速模式；Fast 启发式可能返回非最短解 */
        bool astar = false;
        /** 保守启发式：可采纳下界；容器/神谕用 0/1 代价边建模 */
        bool safeHeuristic = false;
        /** f = g + weight * h；仅 Fast 模式生效 */
        double weight = 1.0;
        int maxDepth = 40;
        size_t maxStates = 2000000;
    };

    struct SearchResult {
        bool solved = false;
        /** 达到 maxDepth 或 maxStates 仍未找到解 */
        bool limited = false;
        std::string moves;
        int length = 0;
        size_t expanded = 0;
        size_t visited = 0;
        double seconds = 0;
    };

    /** 单线程 BFS / A* 求解器；节点按打包 key 去重 */
    class Solver {
    public:
        explicit Solver(const RuleSet &rules);

        SearchResult solve(const SearchOptions &options = {});

        /** 从给定世界状态求解；`solve` 等价于从 `World::initial` 开始 */
        SearchResult solveFrom(const World &startWorld,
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
        /** 开放寻址表：存节点下标 + 1，0 表示空 */
        std::vector<uint32_t> table_;
        size_t tableCount_ = 0;
        size_t mask_ = 0;
        int wordCount_ = 1;

        TurnScratch scratch_;
        std::unique_ptr<Heuristic> heuristic_;
        bool heuristicSafe_ = false;

        const Heuristic &heuristic(bool safe);
        /** 打包世界状态；存在 loop 条件时把上一回合的循环位写入额外字 */
        Key keyOf(const World &world, bool looped) const;
        /** 1 字 key 的 FNV-1a 快路径；多字回退到 hashKey */
        uint64_t hashOf(const Key &key) const {
            if (wordCount_ == 1) {
                return (14695981039346656037ull ^ key.words[0]) *
                       1099511628211ull;
            }
            return hashKey(key, wordCount_);
        }
        uint32_t lookup(const Key &key) const;
        void insertKey(const Key &key, uint32_t nodeIndex);
        void rehash(size_t capacity);
        std::string reconstruct(uint32_t nodeIndex) const;
    };

    /** 方向 → 解路径字符（N/S/E/W） */
    char moveLetter(Direction direction);

} // namespace parallel
