// SPDX-License-Identifier: MIT

#include "search/search.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <limits>
#include <mutex>
#include <queue>
#include <thread>
#include <utility>

#if defined(__x86_64__) || defined(_M_X64)
#include <immintrin.h>
#endif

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

        constexpr size_t kTablePreallocCap = 1u << 12;
        constexpr size_t kNodeReserveCap = 1u << 12;
        constexpr size_t kTableJumpNodes = 1u << 16;
        constexpr size_t kTableJumpCap = 1u << 24;

        /**
         * 墙钟超时与外部取消的检查点
         * @description
         * 首次调用（tick == 0）立即检查（保证极小 timeout 在根节点前触发）；
         * 之后每 4096 次检查一次墙钟，消除每节点 steady_clock::now() 开销。
         */
        struct AbortGuard {
            const std::atomic<bool> *cancel = nullptr;
            std::chrono::steady_clock::time_point started{};
            double timeoutSeconds = 0.0;
            bool hasDeadline = false;
            bool timedOut = false;
            bool cancelled = false;
            uint64_t tick = 0;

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

            bool checkNow() {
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

            bool check() {
                if (cancel != nullptr &&
                    cancel->load(std::memory_order_relaxed)) {
                    cancelled = true;
                    return true;
                }
                if (hasDeadline) {
                    if ((tick++ & 4095u) == 0) {
                        const double elapsed =
                            std::chrono::duration<double>(
                                std::chrono::steady_clock::now() - started)
                                .count();
                        if (elapsed >= timeoutSeconds) {
                            timedOut = true;
                            return true;
                        }
                    }
                }
                return false;
            }
        };

        inline void cpuRelax() {
#if defined(__x86_64__) || defined(_M_X64)
            _mm_pause();
#elif defined(__aarch64__)
            asm volatile("yield" ::: "memory");
#endif
        }

        /**
         * 轻量级可复用线程池（调用线程兼任 worker 0）
         * @description
         * 混合短自旋 + 条件变量：消除 Windows libwinpthread 层间唤醒抖动，
         * 仅当 BFS 前沿首次跨越并行阈值时懒创建，小关卡零线程开销。
         */
        class LevelPool {
        public:
            explicit LevelPool(int threadCount)
                : count_(std::max(1, threadCount)) {
                workers_.reserve(static_cast<size_t>(count_ - 1));
                for (int id = 1; id < count_; ++id) {
                    workers_.emplace_back([this, id] { workerLoop(id); });
                }
            }

            ~LevelPool() {
                {
                    std::lock_guard<std::mutex> lock(mutex_);
                    stop_.store(true, std::memory_order_release);
                    generation_.fetch_add(1, std::memory_order_release);
                }
                cvWork_.notify_all();
                for (std::thread &worker : workers_)
                    worker.join();
            }

            LevelPool(const LevelPool &) = delete;
            LevelPool &operator=(const LevelPool &) = delete;

            int threadCount() const { return count_; }

            template <typename Fn>
            void run(Fn &&fn) {
                if (count_ <= 1) {
                    fn(0);
                    return;
                }
                std::function<void(int)> task(std::forward<Fn>(fn));
                task_ = &task;
                remaining_.store(count_ - 1, std::memory_order_release);
                generation_.fetch_add(1, std::memory_order_seq_cst);
                if (sleeping_.load(std::memory_order_seq_cst) > 0) {
                    std::lock_guard<std::mutex> lock(mutex_);
                    cvWork_.notify_all();
                }
                task(0);
                // 短自旋等其余核心收尾，避开系统调用延迟
                while (remaining_.load(std::memory_order_acquire) > 0) {
                    cpuRelax();
                }
                task_ = nullptr;
            }

        private:
            void workerLoop(int id) {
                size_t seenGeneration = 0;
                while (true) {
                    size_t gen = generation_.load(std::memory_order_acquire);
                    if (gen == seenGeneration) {
                        for (int spin = 0; spin < 4000; ++spin) {
                            cpuRelax();
                            gen = generation_.load(std::memory_order_acquire);
                            if (gen != seenGeneration)
                                break;
                        }
                    }
                    if (gen == seenGeneration) {
                        sleeping_.fetch_add(1, std::memory_order_seq_cst);
                        {
                            std::unique_lock<std::mutex> lock(mutex_);
                            cvWork_.wait(lock, [this, seenGeneration] {
                                return stop_.load(std::memory_order_acquire) ||
                                       generation_.load(
                                           std::memory_order_seq_cst) !=
                                           seenGeneration;
                            });
                        }
                        sleeping_.fetch_sub(1, std::memory_order_seq_cst);
                        gen = generation_.load(std::memory_order_acquire);
                    }
                    if (stop_.load(std::memory_order_acquire))
                        return;
                    seenGeneration = gen;
                    (*task_)(id);
                    remaining_.fetch_sub(1, std::memory_order_release);
                }
            }

            int count_ = 1;
            std::vector<std::thread> workers_;
            std::mutex mutex_;
            std::condition_variable cvWork_;
            const std::function<void(int)> *task_ = nullptr;
            alignas(64) std::atomic<size_t> generation_{0};
            alignas(64) std::atomic<int> remaining_{0};
            alignas(64) std::atomic<int> sleeping_{0};
            std::atomic<bool> stop_{false};
        };

        /** 按关卡位宽特化的紧凑 Key（1 字 8B / 2 字 16B / 5 字 40B） */
        template <int Words>
        struct CompactKey {
            uint64_t w[Words] = {};

            bool isZero() const {
                if constexpr (Words == 1) {
                    return w[0] == 0;
                } else if constexpr (Words == 2) {
                    return (w[0] | w[1]) == 0;
                } else if constexpr (Words == 3) {
                    return (w[0] | w[1] | w[2]) == 0;
                } else {
                    uint64_t acc = 0;
                    for (int i = 0; i < Words; ++i)
                        acc |= w[i];
                    return acc == 0;
                }
            }

            bool operator==(const CompactKey &other) const {
                if constexpr (Words == 1) {
                    return w[0] == other.w[0];
                } else if constexpr (Words == 2) {
                    return w[0] == other.w[0] && w[1] == other.w[1];
                } else if constexpr (Words == 3) {
                    return w[0] == other.w[0] && w[1] == other.w[1] &&
                           w[2] == other.w[2];
                } else {
                    for (int i = 0; i < Words; ++i) {
                        if (w[i] != other.w[i])
                            return false;
                    }
                    return true;
                }
            }
        };

        template <int Words>
        inline CompactKey<Words> toCompactKey(const Key &full) {
            CompactKey<Words> out;
            for (int i = 0; i < Words; ++i)
                out.w[i] = full.words[i];
            return out;
        }

        template <int Words>
        inline uint64_t hashCompactKey(const CompactKey<Words> &k,
                                       int wordCount) {
            if constexpr (Words == 1) {
                (void)wordCount;
                return mix64(k.w[0]);
            } else if constexpr (Words == 2) {
                (void)wordCount;
                return mix64(mix64(k.w[0]) ^
                             (k.w[1] + 0x9e3779b97f4a7c15ull));
            } else if constexpr (Words == 3) {
                (void)wordCount;
                uint64_t h = mix64(k.w[0]);
                h = mix64(h ^ (k.w[1] + 0x9e3779b97f4a7c15ull));
                return mix64(h ^ (k.w[2] + 0x9e3779b97f4a7c15ull));
            } else {
                uint64_t h = mix64(k.w[0]);
                for (int i = 1; i < wordCount; ++i) {
                    h = mix64(h ^ (k.w[i] + 0x9e3779b97f4a7c15ull));
                }
                return h;
            }
        }

        /** BFS 紧凑节点：1 字 16B（3× 缩容）/ 2 字 24B（2× 缩容） */
        template <int Words>
        struct CompactNode {
            CompactKey<Words> key;
            uint32_t parent = 0;
            uint16_t depth = 0;
            int8_t move = -1;
        };

        /**
         * 单分片内联开放寻址集合（直接存储 CompactKey，零指针追踪到 nodes_）
         * @description 按 64 字节缓存行对齐，消除多线程 Phase 2 的伪共享。
         */
        template <int Words>
        struct alignas(64) InlineShard {
            static constexpr size_t kInitialCap = 64;

            std::vector<CompactKey<Words>> slots;
            size_t mask = 0;
            size_t count = 0;
            bool hasZero = false;

            InlineShard() : slots(kInitialCap), mask(kInitialCap - 1) {}

            bool contains(const CompactKey<Words> &key, uint64_t hash) const {
                if (key.isZero())
                    return hasZero;
                size_t idx = static_cast<size_t>(hash) & mask;
                while (true) {
                    const CompactKey<Words> &entry = slots[idx];
                    if (entry.isZero())
                        return false;
                    if (entry == key)
                        return true;
                    idx = (idx + 1) & mask;
                }
            }

            bool insertIfAbsent(const CompactKey<Words> &key, uint64_t hash,
                                int wordCount) {
                if (key.isZero()) {
                    if (hasZero)
                        return false;
                    hasZero = true;
                    ++count;
                    return true;
                }
                if ((count + 1) * 10 >= slots.size() * 7) {
                    rehash(slots.size() * 2, wordCount);
                }
                size_t idx = static_cast<size_t>(hash) & mask;
                while (true) {
                    CompactKey<Words> &entry = slots[idx];
                    if (entry.isZero()) {
                        entry = key;
                        ++count;
                        return true;
                    }
                    if (entry == key)
                        return false;
                    idx = (idx + 1) & mask;
                }
            }

            void prefetch(uint64_t hash) const {
#if defined(__GNUC__) || defined(__clang__)
                __builtin_prefetch(&slots[static_cast<size_t>(hash) & mask], 0,
                                   1);
#else
                (void)hash;
#endif
            }

            void rehash(size_t newCap, int wordCount) {
                std::vector<CompactKey<Words>> next(newCap);
                const size_t nextMask = newCap - 1;
                for (const CompactKey<Words> &entry : slots) {
                    if (entry.isZero())
                        continue;
                    const uint64_t h = hashCompactKey(entry, wordCount);
                    size_t idx = static_cast<size_t>(h) & nextMask;
                    while (!next[idx].isZero())
                        idx = (idx + 1) & nextMask;
                    next[idx] = entry;
                }
                slots.swap(next);
                mask = nextMask;
            }
        };

        /**
         * 按模板位宽特化的确定性分层并行 BFS（64 分片无锁去重）
         * @description
         * - 小前沿（< 2048）或单线程：纯调用线程零同步开销执行；
         * - 大前沿（>= 2048）且多线程：
         *   Phase 1 动态窃取 32 块并行展开 + 只读无锁预过滤（拦截 ~80% 旧状态）；
         *   Phase 2 按 64 分片无锁并行去重，严格按块序 0..31 提交保证 100% 确定性；
         *   Phase 3 前缀和并行拷贝进连续 nodes 数组。
         */
        template <int Words>
        SearchResult runCompactBfs(
            const RuleSet &rules, const World &root,
            const SearchOptions &options, int wordCount, int loopWord,
            uint64_t loopBit, bool symmetry, TurnScratch &mainScratch,
            std::chrono::steady_clock::time_point started) {
            constexpr size_t kNumShards = 64;
            constexpr size_t kNumBlocks = 32;
            constexpr size_t kParallelThreshold = 2048;
            constexpr Direction kOrder[4] = {Direction::North, Direction::South,
                                             Direction::East, Direction::West};

            SearchResult result;
            AbortGuard abort(options, started);

            const auto packCompact = [&](const World &w,
                                         bool looped) -> CompactKey<Words> {
                Key full = packKey(rules, w);
                if (looped && loopBit != 0) {
                    full.words[static_cast<size_t>(loopWord)] |= loopBit;
                }
                return toCompactKey<Words>(full);
            };

            const auto unpackCompact = [&](const CompactKey<Words> &ck,
                                           World &w) {
                Key full{};
                for (int i = 0; i < Words; ++i)
                    full.words[i] = ck.w[i];
                unpackKeyInto(rules, full, w);
            };

            const auto reconstruct = [&](const std::vector<CompactNode<Words>>
                                             &nodes,
                                         uint32_t nodeIndex) {
                std::string path;
                uint32_t idx = nodeIndex;
                while (nodes[idx].move >= 0) {
                    path.push_back(
                        moveLetter(static_cast<Direction>(nodes[idx].move)));
                    idx = nodes[idx].parent;
                }
                std::reverse(path.begin(), path.end());
                return path;
            };

            int effectiveThreads = options.threads;
            if (effectiveThreads <= 0) {
                const unsigned int hw = std::thread::hardware_concurrency();
                effectiveThreads =
                    hw == 0 ? 1 : static_cast<int>(std::min(hw, 16u));
            }

            std::vector<InlineShard<Words>> shards(kNumShards);
            std::vector<CompactNode<Words>> nodes;
            nodes.reserve(std::min(std::max<size_t>(options.maxStates, 1),
                                   kNodeReserveCap));

            const CompactKey<Words> rootKey =
                packCompact(root, options.looped);
            const uint64_t rootHash = hashCompactKey(rootKey, wordCount);
            nodes.push_back(CompactNode<Words>{rootKey, 0, 0, -1});
            shards[static_cast<size_t>(rootHash >> 58)].insertIfAbsent(
                rootKey, rootHash, wordCount);

            World baseWorld = World::initial(rules);
            World nextWorld = World::initial(rules);

            struct PendingChild {
                CompactKey<Words> key;
                uint64_t hash;
                uint32_t parent;
                int8_t move;
            };

            struct WorkerState {
                TurnScratch scratch;
                World base;
                World next;
                /** 单流顺序写入临时缓冲：消除 64 路散写与 Windows HeapAlloc 锁争用 */
                std::vector<PendingChild> flatBuf;
                uint32_t bestWinParent = std::numeric_limits<uint32_t>::max();
                int8_t bestWinMove = -1;
                CompactKey<Words> bestWinKey{};
            };

            struct BlockPartition {
                std::vector<PendingChild> data;
                uint32_t shardOff[kNumShards + 1] = {};
            };

            std::unique_ptr<LevelPool> pool;
            std::vector<WorkerState> workerStates;
            std::vector<BlockPartition> blockParts;
            std::vector<std::vector<CompactNode<Words>>> shardNewNodes;

            size_t levelBegin = 0;
            size_t levelEnd = 1;
            uint16_t currentDepth = 0;
            bool limited = false;
            bool solved = false;

            while (levelBegin < levelEnd) {
                if (abort.checkNow())
                    break;
                if (nodes.size() >= options.maxStates) {
                    limited = true;
                    break;
                }
                if (currentDepth >= options.maxDepth) {
                    limited = true;
                    break;
                }

                const size_t frontierSize = levelEnd - levelBegin;
                const bool useParallel =
                    effectiveThreads > 1 &&
                    frontierSize >= kParallelThreshold &&
                    (options.maxStates - nodes.size()) >= 4096;

                if (!useParallel) {
                    for (size_t index = levelBegin; index < levelEnd; ++index) {
                        if (abort.check())
                            break;
                        if (nodes.size() >= options.maxStates) {
                            limited = true;
                            break;
                        }
                        unpackCompact(nodes[index].key, baseWorld);
                        ++result.expanded;

                        for (Direction direction : kOrder) {
                            if (nodes.size() >= options.maxStates) {
                                limited = true;
                                break;
                            }
                            copyWorld(rules, nextWorld, baseWorld);
                            const TurnResult turn = runTurn(
                                rules, nextWorld, direction, mainScratch);
                            if (turn.frames == 0)
                                continue;
                            if (symmetry &&
                                boxGroupChanged(rules, baseWorld, nextWorld)) {
                                canonicalizeBoxSymmetry(rules, nextWorld);
                            }
                            const bool looped = hasRealCycle(turn);
                            if (looped && !turn.loopSolved)
                                continue;
                            const bool childSolved =
                                looped ? turn.loopSolved
                                       : isSolved(rules, nextWorld, false);
                            const CompactKey<Words> key =
                                packCompact(nextWorld, looped);
                            if (childSolved) {
                                const uint32_t child =
                                    static_cast<uint32_t>(nodes.size());
                                nodes.push_back(CompactNode<Words>{
                                    key, static_cast<uint32_t>(index),
                                    static_cast<uint16_t>(currentDepth + 1),
                                    static_cast<int8_t>(direction)});
                                result.solved = true;
                                result.moves = reconstruct(nodes, child);
                                result.length =
                                    static_cast<int>(result.moves.size());
                                solved = true;
                                break;
                            }
                            const uint64_t h = hashCompactKey(key, wordCount);
                            InlineShard<Words> &shard =
                                shards[static_cast<size_t>(h >> 58)];
                            if (!shard.insertIfAbsent(key, h, wordCount))
                                continue;
                            nodes.push_back(CompactNode<Words>{
                                key, static_cast<uint32_t>(index),
                                static_cast<uint16_t>(currentDepth + 1),
                                static_cast<int8_t>(direction)});
                        }
                        if (solved || limited)
                            break;
                    }
                    if (solved || limited || abort.timedOut || abort.cancelled)
                        break;
                    levelBegin = levelEnd;
                    levelEnd = nodes.size();
                    ++currentDepth;
                    continue;
                }

                // 懒创建并行池与工作缓冲区
                if (!pool) {
                    pool = std::make_unique<LevelPool>(effectiveThreads);
                    workerStates.resize(static_cast<size_t>(effectiveThreads));
                    for (WorkerState &ws : workerStates) {
                        ws.scratch.trackLoopWin = true;
                        ws.base = World::initial(rules);
                        ws.next = World::initial(rules);
                        ws.flatBuf.reserve(8192);
                    }
                    blockParts.resize(kNumBlocks);
                    shardNewNodes.resize(kNumShards);
                }

                size_t blockBegin[kNumBlocks];
                size_t blockEnd[kNumBlocks];
                for (size_t b = 0; b < kNumBlocks; ++b) {
                    blockBegin[b] = levelBegin + (frontierSize * b) / kNumBlocks;
                    blockEnd[b] =
                        levelBegin + (frontierSize * (b + 1)) / kNumBlocks;
                    std::memset(blockParts[b].shardOff, 0,
                                sizeof(blockParts[b].shardOff));
                }

                std::atomic<size_t> nextBlock{0};
                std::atomic<uint32_t> minWinParent{
                    std::numeric_limits<uint32_t>::max()};
                std::atomic<bool> stopWorkers{false};
                std::atomic<bool> workerTimedOut{false};
                std::atomic<bool> workerCancelled{false};

                for (WorkerState &ws : workerStates) {
                    ws.bestWinParent = std::numeric_limits<uint32_t>::max();
                    ws.bestWinMove = -1;
                }

                // Phase 1：动态块窃取并行展开 + 冻结旧表只读预过滤 + 块末单次 L2 计数散射
                pool->run([&](int tid) {
                    WorkerState &ws = workerStates[static_cast<size_t>(tid)];
                    uint32_t localTicks = 0;
                    while (true) {
                        if (stopWorkers.load(std::memory_order_relaxed))
                            break;
                        const size_t b =
                            nextBlock.fetch_add(1, std::memory_order_relaxed);
                        if (b >= kNumBlocks)
                            break;
                        const size_t begin = blockBegin[b];
                        const size_t end = blockEnd[b];
                        if (begin > minWinParent.load(std::memory_order_relaxed))
                            break;

                        ws.flatBuf.clear();
                        uint32_t counts[kNumShards] = {};

                        for (size_t idx = begin; idx < end; ++idx) {
                            if ((++localTicks & 511u) == 0) {
                                if (idx > minWinParent.load(
                                              std::memory_order_relaxed) ||
                                    stopWorkers.load(
                                        std::memory_order_relaxed)) {
                                    break;
                                }
                                if (abort.cancel != nullptr &&
                                    abort.cancel->load(
                                        std::memory_order_relaxed)) {
                                    workerCancelled.store(
                                        true, std::memory_order_relaxed);
                                    stopWorkers.store(
                                        true, std::memory_order_relaxed);
                                    break;
                                }
                                if (abort.hasDeadline && tid == 0) {
                                    const double elapsed =
                                        std::chrono::duration<double>(
                                            std::chrono::steady_clock::now() -
                                            abort.started)
                                            .count();
                                    if (elapsed >= abort.timeoutSeconds) {
                                        workerTimedOut.store(
                                            true, std::memory_order_relaxed);
                                        stopWorkers.store(
                                            true, std::memory_order_relaxed);
                                        break;
                                    }
                                }
                            }

                            unpackCompact(nodes[idx].key, ws.base);
                            for (Direction direction : kOrder) {
                                copyWorld(rules, ws.next, ws.base);
                                const TurnResult turn = runTurn(
                                    rules, ws.next, direction, ws.scratch);
                                if (turn.frames == 0)
                                    continue;
                                if (symmetry &&
                                    boxGroupChanged(rules, ws.base, ws.next)) {
                                    canonicalizeBoxSymmetry(rules, ws.next);
                                }
                                const bool looped = hasRealCycle(turn);
                                if (looped && !turn.loopSolved)
                                    continue;
                                const bool childSolved =
                                    looped ? turn.loopSolved
                                           : isSolved(rules, ws.next, false);
                                const CompactKey<Words> key =
                                    packCompact(ws.next, looped);
                                if (childSolved) {
                                    const uint32_t parentIdx =
                                        static_cast<uint32_t>(idx);
                                    if (parentIdx < ws.bestWinParent) {
                                        ws.bestWinParent = parentIdx;
                                        ws.bestWinMove =
                                            static_cast<int8_t>(direction);
                                        ws.bestWinKey = key;
                                    }
                                    uint32_t cur = minWinParent.load(
                                        std::memory_order_relaxed);
                                    while (parentIdx < cur &&
                                           !minWinParent.compare_exchange_weak(
                                               cur, parentIdx,
                                               std::memory_order_relaxed)) {
                                    }
                                    break;
                                }

                                const uint64_t h =
                                    hashCompactKey(key, wordCount);
                                const size_t s = static_cast<size_t>(h >> 58);
                                if (shards[s].contains(key, h))
                                    continue;
                                ++counts[s];
                                ws.flatBuf.push_back(PendingChild{
                                    key, h, static_cast<uint32_t>(idx),
                                    static_cast<int8_t>(direction)});
                            }
                        }

                        // 块末按 64 分片紧凑重排至单块连续缓冲（零碎片、单次扩容）
                        BlockPartition &part = blockParts[b];
                        uint32_t cursor[kNumShards];
                        uint32_t acc = 0;
                        for (size_t s = 0; s < kNumShards; ++s) {
                            part.shardOff[s] = acc;
                            cursor[s] = acc;
                            acc += counts[s];
                        }
                        part.shardOff[kNumShards] = acc;
                        if (acc > 0) {
                            part.data.resize(acc);
                            for (const PendingChild &item : ws.flatBuf) {
                                const size_t s =
                                    static_cast<size_t>(item.hash >> 58);
                                part.data[cursor[s]++] = item;
                            }
                        }
                    }
                });

                if (workerCancelled.load(std::memory_order_relaxed)) {
                    abort.cancelled = true;
                    break;
                }
                if (workerTimedOut.load(std::memory_order_relaxed)) {
                    abort.timedOut = true;
                    break;
                }
                if (abort.checkNow()) {
                    break;
                }

                const uint32_t winParent =
                    minWinParent.load(std::memory_order_relaxed);
                if (winParent != std::numeric_limits<uint32_t>::max()) {
                    const WorkerState *winner = nullptr;
                    for (const WorkerState &ws : workerStates) {
                        if (ws.bestWinParent == winParent) {
                            winner = &ws;
                            break;
                        }
                    }
                    const uint32_t child =
                        static_cast<uint32_t>(nodes.size());
                    nodes.push_back(CompactNode<Words>{
                        winner->bestWinKey, winParent,
                        static_cast<uint16_t>(currentDepth + 1),
                        winner->bestWinMove});
                    result.expanded = static_cast<size_t>(winParent) + 1;
                    result.solved = true;
                    result.moves = reconstruct(nodes, child);
                    result.length = static_cast<int>(result.moves.size());
                    solved = true;
                    break;
                }

                // Phase 2：按 64 分片无锁并行去重，严格按块序 0..31 写入保证 100% 确定性
                std::atomic<size_t> nextShard{0};
                const uint16_t nextDepth =
                    static_cast<uint16_t>(currentDepth + 1);
                pool->run([&](int) {
                    while (true) {
                        const size_t s =
                            nextShard.fetch_add(1, std::memory_order_relaxed);
                        if (s >= kNumShards)
                            break;
                        InlineShard<Words> &shard = shards[s];
                        std::vector<CompactNode<Words>> &out = shardNewNodes[s];
                        out.clear();
                        for (size_t b = 0; b < kNumBlocks; ++b) {
                            const BlockPartition &part = blockParts[b];
                            const uint32_t lo = part.shardOff[s];
                            const uint32_t hi = part.shardOff[s + 1];
                            if (lo == hi)
                                continue;
                            const PendingChild *ptr = part.data.data();
                            for (uint32_t i = lo; i < hi; ++i) {
                                if (i + 8 < hi)
                                    shard.prefetch(ptr[i + 8].hash);
                                const PendingChild &cand = ptr[i];
                                if (shard.insertIfAbsent(cand.key, cand.hash,
                                                         wordCount)) {
                                    out.push_back(CompactNode<Words>{
                                        cand.key, cand.parent, nextDepth,
                                        cand.move});
                                }
                            }
                        }
                    }
                });

                result.expanded += frontierSize;

                // Phase 3：前缀和 + 拷贝至连续 nodes 数组（按 maxStates 精确截断）
                size_t shardOffsets[kNumShards];
                size_t shardTake[kNumShards];
                const size_t budget = options.maxStates - nodes.size();
                size_t totalTake = 0;
                for (size_t s = 0; s < kNumShards; ++s) {
                    shardOffsets[s] = totalTake;
                    const size_t avail = shardNewNodes[s].size();
                    const size_t take = std::min(avail, budget - totalTake);
                    shardTake[s] = take;
                    totalTake += take;
                    if (avail > take)
                        limited = true;
                }

                const size_t baseOffset = nodes.size();
                nodes.resize(baseOffset + totalTake);
                if (totalTake >= 16384) {
                    std::atomic<size_t> copyShard{0};
                    pool->run([&](int) {
                        while (true) {
                            const size_t s = copyShard.fetch_add(
                                1, std::memory_order_relaxed);
                            if (s >= kNumShards)
                                break;
                            const size_t take = shardTake[s];
                            if (take > 0) {
                                std::memcpy(nodes.data() + baseOffset +
                                                shardOffsets[s],
                                            shardNewNodes[s].data(),
                                            take * sizeof(CompactNode<Words>));
                            }
                        }
                    });
                } else {
                    for (size_t s = 0; s < kNumShards; ++s) {
                        const size_t take = shardTake[s];
                        if (take > 0) {
                            std::memcpy(nodes.data() + baseOffset +
                                            shardOffsets[s],
                                        shardNewNodes[s].data(),
                                        take * sizeof(CompactNode<Words>));
                        }
                    }
                }

                if (limited)
                    break;
                levelBegin = levelEnd;
                levelEnd = nodes.size();
                ++currentDepth;
            }

            result.timedOut = abort.timedOut;
            result.cancelled = abort.cancelled;
            result.limited = limited && !solved;
            result.visited = nodes.size();
            result.seconds =
                std::chrono::duration<double>(std::chrono::steady_clock::now() -
                                              started)
                    .count();
            return result;
        }

        /** solveAll 专用紧凑开放寻址表（替代 std::unordered_map，零节点堆分配） */
        class FlatIndexTable {
        public:
            explicit FlatIndexTable(size_t initialCap = 1024) {
                size_t cap = 16;
                while (cap < initialCap)
                    cap <<= 1;
                table_.assign(cap, 0);
                mask_ = cap - 1;
            }

            template <typename KeyEquals>
            uint32_t find(uint64_t hash, KeyEquals &&equals) const {
                const uint32_t tag = static_cast<uint32_t>(hash >> 32);
                size_t idx = static_cast<size_t>(hash) & mask_;
                while (true) {
                    const uint64_t entry = table_[idx];
                    if (entry == 0)
                        return std::numeric_limits<uint32_t>::max();
                    if (static_cast<uint32_t>(entry >> 32) == tag) {
                        const uint32_t nodeIdx =
                            static_cast<uint32_t>(entry) - 1;
                        if (equals(nodeIdx))
                            return nodeIdx;
                    }
                    idx = (idx + 1) & mask_;
                }
            }

            template <typename HashAt>
            void insert(uint64_t hash, uint32_t nodeIndex,
                        HashAt &&hashAtNode) {
                if ((count_ + 1) * 10 >= table_.size() * 7)
                    rehash(table_.size() * 2, hashAtNode);
                const uint64_t tagBits =
                    static_cast<uint64_t>(static_cast<uint32_t>(hash >> 32))
                    << 32;
                const uint64_t entry =
                    tagBits | (static_cast<uint64_t>(nodeIndex) + 1);
                size_t idx = static_cast<size_t>(hash) & mask_;
                while (table_[idx] != 0)
                    idx = (idx + 1) & mask_;
                table_[idx] = entry;
                ++count_;
            }

        private:
            template <typename HashAt>
            void rehash(size_t newCap, HashAt &&hashAtNode) {
                std::vector<uint64_t> next(newCap, 0);
                const size_t nextMask = newCap - 1;
                for (uint64_t entry : table_) {
                    if (entry == 0)
                        continue;
                    const uint32_t nodeIdx = static_cast<uint32_t>(entry) - 1;
                    const uint64_t h = hashAtNode(nodeIdx);
                    size_t idx = static_cast<size_t>(h) & nextMask;
                    while (next[idx] != 0)
                        idx = (idx + 1) & nextMask;
                    next[idx] = entry;
                }
                table_.swap(next);
                mask_ = nextMask;
            }

            std::vector<uint64_t> table_;
            size_t mask_ = 0;
            size_t count_ = 0;
        };

    } // namespace

    Solver::Solver(const RuleSet &rules) : rules_(rules) {
        if (rules.hasLoopCondition) {
            loopWord_ = rules.layout.totalBits >> 6;
            loopBit_ = uint64_t{1}
                       << static_cast<uint64_t>(rules.layout.totalBits & 63);
            wordCount_ = (rules.layout.totalBits + 1 + 63) / 64;
        } else {
            loopWord_ = 0;
            loopBit_ = 0;
            wordCount_ = rules.layout.wordCount;
        }
        table_.assign(tableCapacityFor(0), 0);
        mask_ = table_.size() - 1;
        scratch_.trackLoopWin = true;
    }

    Key Solver::keyOf(const World &world, bool looped) const {
        Key key = packKey(rules_, world);
        if (looped && loopBit_ != 0) {
            key.words[static_cast<size_t>(loopWord_)] |= loopBit_;
        }
        return key;
    }

    uint32_t Solver::lookup(const Key &key, uint64_t hash) const {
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

    void Solver::insertKey(const Key &key, uint64_t hash, uint32_t nodeIndex) {
        (void)key;
        if (table_.size() < tableTarget_ &&
            nodes_.size() >= kTableJumpNodes) {
            rehash(tableTarget_);
        }
        if ((tableCount_ + 1) * 10 >= table_.size() * 7) {
            rehash(table_.size() * 2);
        }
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
            const uint64_t h = hashOf(nodes_[index].key);
            insertKey(nodes_[index].key, h, index);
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

        // BFS 走按位宽特化的紧凑分片引擎（支持确定性多线程并行）
        if (!options.astar) {
            if (wordCount_ == 1) {
                return runCompactBfs<1>(rules_, root, options, 1, loopWord_,
                                        loopBit_, symmetry, scratch_, started);
            }
            if (wordCount_ == 2) {
                return runCompactBfs<2>(rules_, root, options, 2, loopWord_,
                                        loopBit_, symmetry, scratch_, started);
            }
            if (wordCount_ == 3) {
                return runCompactBfs<3>(rules_, root, options, 3, loopWord_,
                                        loopBit_, symmetry, scratch_, started);
            }
            return runCompactBfs<5>(rules_, root, options, wordCount_,
                                    loopWord_, loopBit_, symmetry, scratch_,
                                    started);
        }

        AbortGuard abort(options, started);

        nodes_.clear();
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

        World base = World::initial(rules_);
        World next = World::initial(rules_);

        if (options.safeHeuristic || options.reopen) {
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

                unpackKeyInto(rules_, nodes_[index].key, base);
                ++result.expanded;

                const bool nodeLooped =
                    loopBit_ != 0 &&
                    (nodes_[index].key.words[static_cast<size_t>(loopWord_)] &
                     loopBit_) != 0;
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
                    copyWorld(rules_, next, base);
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
                    const uint64_t h = hashOf(key);
                    const uint32_t existing = lookup(key, h);
                    if (existing == std::numeric_limits<uint32_t>::max()) {
                        const uint32_t child =
                            static_cast<uint32_t>(nodes_.size());
                        nodes_.push_back(Node{key, index,
                                              static_cast<int8_t>(direction),
                                              newG});
                        closed_.push_back(0);
                        insertKey(key, h, child);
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

                unpackKeyInto(rules_, nodes_[index].key, base);
                ++result.expanded;

                for (Direction direction : kOrder) {
                    if (nodes_.size() >= options.maxStates) {
                        limited = true;
                        break;
                    }
                    copyWorld(rules_, next, base);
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
                    const uint64_t h = hashOf(key);
                    if (lookup(key, h) !=
                        std::numeric_limits<uint32_t>::max()) {
                        continue;
                    }
                    const uint32_t child = static_cast<uint32_t>(nodes_.size());
                    nodes_.push_back(Node{key, index,
                                          static_cast<int8_t>(direction),
                                          static_cast<uint16_t>(depth + 1)});
                    insertKey(key, h, child);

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
        nodes.reserve(std::min(std::max<size_t>(options.maxStates, 1),
                               kNodeReserveCap));
        const bool depthDedup = mode != CollectMode::Shortest;
        FlatIndexTable indexTable(1024);

        const auto hashEntry = [&](const Key &key, uint16_t depth) -> uint64_t {
            const uint64_t h = hashOf(key);
            return depthDedup ? mix64(h ^ (static_cast<uint64_t>(depth) *
                                           0x9e3779b97f4a7c15ull))
                              : h;
        };
        const auto hashAtNode = [&](uint32_t nodeIdx) -> uint64_t {
            return hashEntry(nodes[nodeIdx].key, nodes[nodeIdx].depth);
        };

        nodes.push_back(
            AllNode{keyOf(startWorld, options.looped), 0, false, {}});
        indexTable.insert(hashAtNode(0), 0, hashAtNode);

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
        World base = World::initial(rules_);
        World next = World::initial(rules_);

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
            unpackKeyInto(rules_, nodes[head].key, base);
            const Key parentKey = nodes[head].key;
            ++result.expanded;
            for (Direction direction : kOrder) {
                copyWorld(rules_, next, base);
                const TurnResult turn =
                    runTurn(rules_, next, direction, scratch_);
                if (turn.frames == 0)
                    continue;
                const bool looped = hasRealCycle(turn);
                const Key key = keyOf(next, looped);
                if (!looped && keyEquals(key, parentKey, wordCount_))
                    continue;
                if (looped && !turn.loopSolved)
                    continue;
                const bool childSolved =
                    looped ? turn.loopSolved
                           : isSolved(rules_, next, false);
                const uint16_t childDepth = static_cast<uint16_t>(depth + 1);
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
                const uint64_t h = hashEntry(key, childDepth);
                uint32_t child = indexTable.find(h, [&](uint32_t nodeIdx) {
                    if (depthDedup && nodes[nodeIdx].depth != childDepth)
                        return false;
                    return keyEquals(nodes[nodeIdx].key, key, wordCount_);
                });
                if (child == std::numeric_limits<uint32_t>::max()) {
                    if (nodes.size() >= options.maxStates) {
                        limited = true;
                        break;
                    }
                    child = static_cast<uint32_t>(nodes.size());
                    nodes.push_back(AllNode{key, childDepth, false, {}});
                    indexTable.insert(h, child, hashAtNode);
                } else if (!depthDedup && nodes[child].depth != childDepth) {
                    continue;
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
