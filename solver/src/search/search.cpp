#include "search/search.h"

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
        : rules_(rules),
          wordCount_(rules.layout.wordCount +
                     (rules.hasLoopCondition ? 1 : 0)) {
        table_.assign(1u << 16, 0);
        mask_ = table_.size() - 1;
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
        size_t index = static_cast<size_t>(hashOf(key)) & mask_;
        while (true) {
            const uint32_t entry = table_[index];
            if (entry == 0)
                return std::numeric_limits<uint32_t>::max();
            const Node &node = nodes_[entry - 1];
            const bool equal =
                wordCount_ == 1 ? node.key.words[0] == key.words[0]
                                : keyEquals(node.key, key, wordCount_);
            if (equal)
                return entry - 1;
            index = (index + 1) & mask_;
        }
    }

    void Solver::insertKey(const Key &key, uint32_t nodeIndex) {
        if ((tableCount_ + 1) * 10 >= table_.size() * 7) {
            rehash(table_.size() * 2);
        }
        size_t index = static_cast<size_t>(hashOf(key)) & mask_;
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
        return solveFrom(World::initial(rules_), options);
    }

    SearchResult Solver::solveFrom(const World &startWorld,
                                   const SearchOptions &options) {
        const auto started = std::chrono::steady_clock::now();
        SearchResult result;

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

        nodes_.push_back(Node{keyOf(startWorld, false), 0, -1, 0});
        insertKey(nodes_[0].key, 0);

        bool limited = false;
        bool solved = false;
        constexpr Direction kOrder[4] = {Direction::North, Direction::South,
                                         Direction::East, Direction::West};

        const bool useAstar = options.astar;
        if (!useAstar) {
            for (uint32_t index = 0; index < nodes_.size(); ++index) {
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
                    const bool looped = hasRealCycle(turn);
                    const Key key = keyOf(next, looped);
                    if (lookup(key) != std::numeric_limits<uint32_t>::max()) {
                        continue;
                    }
                    const uint32_t child = static_cast<uint32_t>(nodes_.size());
                    nodes_.push_back(Node{key, index,
                                          static_cast<int8_t>(direction),
                                          static_cast<uint16_t>(depth + 1)});
                    insertKey(key, child);

                    if (isSolved(rules_, next, looped)) {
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
        } else if (options.safeHeuristic) {
            const Heuristic &hfun = heuristic(true);
            if (hfun.dead(startWorld)) {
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
            const int rootH = hfun.estimate(startWorld);
            queue.push(QueueEntry{static_cast<double>(rootH), rootH, 0, 0});

            while (!queue.empty()) {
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
                if (isSolved(rules_, base, nodeLooped)) {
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
                    if (hfun.dead(next))
                        continue;
                    const Key key = keyOf(next, hasRealCycle(turn));
                    const uint16_t newG = static_cast<uint16_t>(depth + 1);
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
                                static_cast<double>(childH),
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
                                static_cast<double>(childH),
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
            if (hfun.dead(startWorld)) {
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
            const int rootH = hfun.estimate(startWorld);
            queue.push(QueueEntry{static_cast<double>(rootH) * weight, rootH,
                                  0});

            while (!queue.empty()) {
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
                    if (hfun.dead(next))
                        continue;
                    const bool looped = hasRealCycle(turn);
                    const Key key = keyOf(next, looped);
                    if (lookup(key) != std::numeric_limits<uint32_t>::max()) {
                        continue;
                    }
                    const uint32_t child = static_cast<uint32_t>(nodes_.size());
                    nodes_.push_back(Node{key, index,
                                          static_cast<int8_t>(direction),
                                          static_cast<uint16_t>(depth + 1)});
                    insertKey(key, child);

                    if (isSolved(rules_, next, looped)) {
                        result.solved = true;
                        result.moves = reconstruct(child);
                        result.length = static_cast<int>(result.moves.size());
                        solved = true;
                        break;
                    }
                    const int childH = hfun.estimate(next);
                    const double f = static_cast<double>(depth) + 1.0 +
                                     weight * static_cast<double>(childH);
                    queue.push(QueueEntry{f, childH, child});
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
