#pragma once

#include "rules.h"
#include "turn.h"
#include "world.h"

#include <cstdint>
#include <string>
#include <vector>

namespace parallel {

    struct SearchOptions {
        /** A* 加速模式；启发式不可采纳，可能返回非最短解 */
        bool astar = false;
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
        /** 开放寻址表：存节点下标 + 1，0 表示空 */
        std::vector<uint32_t> table_;
        size_t tableCount_ = 0;
        size_t mask_ = 0;
        int wordCount_ = 1;

        TurnScratch scratch_;

        uint32_t lookup(const Key &key) const;
        void insertKey(const Key &key, uint32_t nodeIndex);
        void rehash(size_t capacity);
        int heuristic(const World &world) const;
        std::string reconstruct(uint32_t nodeIndex) const;
    };

    /** 方向 → 解路径字符（N/S/E/W） */
    char moveLetter(Direction direction);

} // namespace parallel
