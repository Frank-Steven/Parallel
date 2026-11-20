#include "search.h"

#include <algorithm>
#include <chrono>
#include <cstdlib>
#include <functional>
#include <limits>
#include <queue>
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

    Solver::Solver(const RuleSet &rules)
        : rules_(rules), wordCount_(rules.layout.wordCount) {
        table_.assign(1u << 16, 0);
        mask_ = table_.size() - 1;
    }

    uint32_t Solver::lookup(const Key &key) const {
        size_t index = static_cast<size_t>(hashKey(key, wordCount_)) & mask_;
        while (true) {
            const uint32_t entry = table_[index];
            if (entry == 0)
                return std::numeric_limits<uint32_t>::max();
            const Node &node = nodes_[entry - 1];
            if (node.key == key)
                return entry - 1;
            index = (index + 1) & mask_;
        }
    }

    void Solver::insertKey(const Key &key, uint32_t nodeIndex) {
        if ((tableCount_ + 1) * 10 >= table_.size() * 7) {
            rehash(table_.size() * 2);
        }
        size_t index = static_cast<size_t>(hashKey(key, wordCount_)) & mask_;
        while (table_[index] != 0)
            index = (index + 1) & mask_;
        table_[index] = nodeIndex + 1;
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

    int Solver::heuristic(const World &world) const {
        int total = 0;
        for (const RuleSet::Condition &condition : rules_.conditions) {
            if (!world.visible(rules_, condition.subjectSlot))
                continue;
            if (!world.visible(rules_, condition.flagSlot))
                continue;
            const Cell &subject = world.cell[condition.subjectSlot];
            const Cell &flag = world.cell[condition.flagSlot];
            if (subject.map != flag.map)
                continue;
            total += std::abs(static_cast<int>(subject.x) -
                              static_cast<int>(flag.x));
            total += std::abs(static_cast<int>(subject.y) -
                              static_cast<int>(flag.y));
        }
        return total;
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
        const auto started = std::chrono::steady_clock::now();
        SearchResult result;

        World startWorld = World::initial(rules_);
        if (isSolved(rules_, startWorld)) {
            result.solved = true;
            result.seconds =
                std::chrono::duration<double>(std::chrono::steady_clock::now() -
                                              started)
                    .count();
            return result;
        }

        nodes_.clear();
        std::fill(table_.begin(), table_.end(), 0);
        tableCount_ = 0;

        nodes_.push_back(Node{packKey(rules_, startWorld), 0, -1, 0});
        insertKey(nodes_[0].key, 0);

        bool limited = false;
        bool solved = false;
        constexpr Direction kOrder[4] = {Direction::North, Direction::South,
                                         Direction::East, Direction::West};

        if (!options.astar) {
            for (uint32_t index = 0; index < nodes_.size(); ++index) {
                if (nodes_.size() >= options.maxStates) {
                    limited = true;
                    break;
                }
                const uint16_t depth = nodes_[index].depth;
                if (depth >= options.maxDepth)
                    continue;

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
                    const Key key = packKey(rules_, next);
                    if (lookup(key) != std::numeric_limits<uint32_t>::max()) {
                        continue;
                    }
                    const uint32_t child = static_cast<uint32_t>(nodes_.size());
                    nodes_.push_back(Node{key, index,
                                          static_cast<int8_t>(direction),
                                          static_cast<uint16_t>(depth + 1)});
                    insertKey(key, child);

                    if (isSolved(rules_, next)) {
                        result.solved = true;
                        result.moves = reconstruct(child);
                        result.length = static_cast<int>(result.moves.size());
                        solved = true;
                        break;
                    }
                }
                if (solved || limited)
                    break;
            }
        } else {
            using QueueEntry = std::pair<int, uint32_t>;
            std::priority_queue<QueueEntry, std::vector<QueueEntry>,
                                std::greater<QueueEntry>>
                queue;
            queue.push(QueueEntry{heuristic(startWorld), 0});

            while (!queue.empty()) {
                if (nodes_.size() >= options.maxStates) {
                    limited = true;
                    break;
                }
                const uint32_t index = queue.top().second;
                queue.pop();
                const uint16_t depth = nodes_[index].depth;
                if (depth >= options.maxDepth)
                    continue;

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
                    const Key key = packKey(rules_, next);
                    if (lookup(key) != std::numeric_limits<uint32_t>::max()) {
                        continue;
                    }
                    const uint32_t child = static_cast<uint32_t>(nodes_.size());
                    nodes_.push_back(Node{key, index,
                                          static_cast<int8_t>(direction),
                                          static_cast<uint16_t>(depth + 1)});
                    insertKey(key, child);

                    if (isSolved(rules_, next)) {
                        result.solved = true;
                        result.moves = reconstruct(child);
                        result.length = static_cast<int>(result.moves.size());
                        solved = true;
                        break;
                    }
                    const int f = static_cast<int>(depth) + 1 + heuristic(next);
                    queue.push(QueueEntry{f, child});
                }
                if (solved || limited)
                    break;
            }
        }

        result.limited = limited && !solved;
        result.visited = nodes_.size();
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
