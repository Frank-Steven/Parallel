// SPDX-License-Identifier: MIT

#pragma once

#include "engine/rules.h"
#include "engine/world.h"

#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <list>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>

namespace parallel::tui {

    /**
     * 后台提示服务
     * @description
     * 单 worker 线程跑 fast A*；未命中时排队，超时或新请求会中断在跑的搜索。
     * 终态快照（Solved / Unsolvable / Limited）按「状态 hash + 循环标记」缓存，
     * 容量 64、LRU 淘汰；Thinking 不缓存。UI 只轮询 `snapshot()`，永远不阻塞。
     */
    class HintService {
    public:
        enum class State {
            Idle,
            Thinking,
            Solved,
            Unsolvable,
            Limited,
        };

        struct Snapshot {
            State state = State::Idle;
            int length = 0;
            std::string moves;
            std::string hash;
        };

        /**
         * @param rules 关卡规则
         * @param maxDepth 搜索深度上限
         * @param maxStates 搜索状态上限
         * @param timeoutSeconds 单次搜索墙钟超时（秒，<= 0 表示不限制）
         */
        HintService(const RuleSet &rules, int maxDepth, std::size_t maxStates,
                    double timeoutSeconds = 0.0);
        ~HintService();
        HintService(const HintService &) = delete;
        HintService &operator=(const HintService &) = delete;

        /**
         * 提交一次求解请求
         * @description
         * 命中缓存时立即返回缓存结果，不唤醒 worker；否则排队并取消在跑的旧请求。
         * 旧请求未完成的结果会被丢弃。
         * @param world 起始世界状态
         * @param hash 状态哈希；与 `looped` 一起作为缓存键
         * @param looped 起始状态是否由真循环产生
         */
        void request(const World &world, std::string hash, bool looped = false);
        /** 读取最近一次结果；`hash` 用于判断是否对应当前状态 */
        Snapshot snapshot() const;
        /** 中断在跑的搜索并等待 worker 退出；析构时自动调用 */
        void stop();

    private:
        struct CacheEntry {
            Snapshot snapshot;
            std::list<std::string>::iterator order;
        };

        /** 缓存容量上限；超出后按 LRU 淘汰 */
        static constexpr std::size_t kCacheCapacity = 64;

        void run();
        /** 需持有 `mutex_`；命中时刷新 LRU 并写入 `out` */
        bool cacheLookup(const std::string &key, Snapshot &out);
        /** 需持有 `mutex_`；写入并刷新 LRU，超出容量时淘汰最久未用项 */
        void cacheStore(const std::string &key, const Snapshot &snapshot);

        const RuleSet &rules_;
        int maxDepth_ = 40;
        std::size_t maxStates_ = 200000;
        double timeoutSeconds_ = 0.0;

        std::atomic<bool> cancel_{false};

        mutable std::mutex mutex_;
        std::condition_variable condition_;
        bool stopping_ = false;
        bool hasRequest_ = false;
        uint64_t requestId_ = 0;
        World requestWorld_;
        std::string requestHash_;
        bool requestLooped_ = false;
        std::unordered_map<std::string, CacheEntry> cache_;
        /** 缓存键的 LRU 顺序；前端为最近使用 */
        std::list<std::string> cacheOrder_;
        Snapshot result_;

        /** 最后声明：worker 启动时上述状态均已初始化 */
        std::thread worker_;
    };

} // namespace parallel::tui
