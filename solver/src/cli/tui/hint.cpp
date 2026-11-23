#include "cli/tui/hint.h"

#include "search/search.h"

#include <utility>

namespace parallel::tui {

    HintService::HintService(const RuleSet &rules, int maxDepth,
                             std::size_t maxStates)
        : rules_(rules), maxDepth_(maxDepth), maxStates_(maxStates),
          worker_(&HintService::run, this) {}

    HintService::~HintService() { stop(); }

    void HintService::request(const World &world, std::string hash,
                              bool looped) {
        {
            std::lock_guard lock(mutex_);
            ++requestId_;
            requestWorld_ = world;
            requestHash_ = std::move(hash);
            requestLooped_ = looped;
            hasRequest_ = true;
            result_ = Snapshot{State::Thinking, 0, {}, requestHash_};
        }
        condition_.notify_one();
    }

    HintService::Snapshot HintService::snapshot() const {
        std::lock_guard lock(mutex_);
        return result_;
    }

    void HintService::stop() {
        {
            std::lock_guard lock(mutex_);
            if (stopping_)
                return;
            stopping_ = true;
        }
        condition_.notify_all();
        if (worker_.joinable())
            worker_.join();
    }

    void HintService::run() {
        Solver solver(rules_);
        while (true) {
            World world;
            std::string hash;
            bool looped = false;
            uint64_t id = 0;
            {
                std::unique_lock lock(mutex_);
                condition_.wait(lock, [this] {
                    return stopping_ || hasRequest_;
                });
                if (stopping_)
                    return;
                world = requestWorld_;
                hash = requestHash_;
                looped = requestLooped_;
                id = requestId_;
                hasRequest_ = false;
            }

            SearchOptions options;
            options.astar = true;
            options.safeHeuristic = true;
            options.maxDepth = maxDepth_;
            options.maxStates = maxStates_;
            options.looped = looped;
            const SearchResult solved = solver.solveFrom(world, options);

            std::lock_guard lock(mutex_);
            if (stopping_ || id != requestId_)
                continue;
            Snapshot snapshot;
            snapshot.hash = hash;
            if (solved.solved) {
                snapshot.state = State::Solved;
                snapshot.length = solved.length;
                snapshot.moves = solved.moves;
            } else if (solved.limited) {
                snapshot.state = State::Limited;
            } else {
                snapshot.state = State::Unsolvable;
            }
            result_ = std::move(snapshot);
        }
    }

} // namespace parallel::tui
