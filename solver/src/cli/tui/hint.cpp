// SPDX-License-Identifier: MIT

#include "cli/tui/hint.h"

#include "search/search.h"

#include <utility>

namespace parallel::tui {

    namespace {
        /** 同一状态哈希在 looped 不同时对应不同终态，缓存键需带上标记 */
        std::string cacheKeyOf(const std::string &hash, bool looped) {
            std::string key = hash;
            key += looped ? "|L" : "|N";
            return key;
        }
    } // namespace

    HintService::HintService(const RuleSet &rules, int maxDepth,
                             std::size_t maxStates, double timeoutSeconds)
        : rules_(rules), maxDepth_(maxDepth), maxStates_(maxStates),
          timeoutSeconds_(timeoutSeconds), worker_(&HintService::run, this) {}

    HintService::~HintService() { stop(); }

    void HintService::request(const World &world, std::string hash,
                              bool looped) {
        {
            std::lock_guard lock(mutex_);
            // 先中断可能在跑的旧搜索；worker 取到新请求后会复位
            cancel_.store(true, std::memory_order_relaxed);
            ++requestId_;
            hasRequest_ = false;

            Snapshot cached;
            if (cacheLookup(cacheKeyOf(hash, looped), cached)) {
                result_ = std::move(cached);
                return;
            }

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
            cancel_.store(true, std::memory_order_relaxed);
        }
        condition_.notify_all();
        if (worker_.joinable())
            worker_.join();
    }

    bool HintService::cacheLookup(const std::string &key, Snapshot &out) {
        const auto it = cache_.find(key);
        if (it == cache_.end())
            return false;
        out = it->second.snapshot;
        cacheOrder_.splice(cacheOrder_.begin(), cacheOrder_, it->second.order);
        return true;
    }

    void HintService::cacheStore(const std::string &key,
                                 const Snapshot &snapshot) {
        auto it = cache_.find(key);
        if (it != cache_.end()) {
            it->second.snapshot = snapshot;
            cacheOrder_.splice(cacheOrder_.begin(), cacheOrder_,
                               it->second.order);
            return;
        }
        cacheOrder_.push_front(key);
        cache_.emplace(key, CacheEntry{snapshot, cacheOrder_.begin()});
        while (cache_.size() > kCacheCapacity) {
            const std::string oldest = cacheOrder_.back();
            cacheOrder_.pop_back();
            cache_.erase(oldest);
        }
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
                // 取到新请求后再允许本次搜索运行
                cancel_.store(false, std::memory_order_relaxed);
            }

            SearchOptions options;
            options.astar = true;
            // hint 只需要一条能走通的解，不要求最短；用 fast A* 换响应速度。
            options.safeHeuristic = false;
            options.maxDepth = maxDepth_;
            options.maxStates = maxStates_;
            options.threads = 1;
            options.looped = looped;
            options.timeoutSeconds = timeoutSeconds_;
            options.cancel = &cancel_;
            const SearchResult solved = solver.solveFrom(world, options);

            {
                std::lock_guard lock(mutex_);
                if (stopping_ || id != requestId_)
                    continue;
                // 取消产生的结果不完整，直接丢弃
                if (solved.cancelled)
                    continue;
                Snapshot snapshot;
                snapshot.hash = hash;
                if (solved.solved) {
                    snapshot.state = State::Solved;
                    snapshot.length = solved.length;
                    snapshot.moves = solved.moves;
                } else if (solved.timedOut || solved.limited) {
                    snapshot.state = State::Limited;
                } else {
                    snapshot.state = State::Unsolvable;
                }
                cacheStore(cacheKeyOf(hash, looped), snapshot);
                result_ = std::move(snapshot);
            }
        }
    }

} // namespace parallel::tui
