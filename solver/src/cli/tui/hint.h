#pragma once

#include "engine/rules.h"
#include "engine/world.h"

#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <mutex>
#include <string>
#include <thread>

namespace parallel::tui {

    /**
     * 后台提示服务
     * @description 单 worker 线程跑 safe A*；请求按状态哈希缓存，过期结果丢弃。
     *              UI 只轮询 `snapshot()`，永远不阻塞。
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

        HintService(const RuleSet &rules, int maxDepth,
                    std::size_t maxStates);
        ~HintService();
        HintService(const HintService &) = delete;
        HintService &operator=(const HintService &) = delete;

        /** 提交一次求解请求；未完成的旧请求会被新请求取代 */
        void request(const World &world, std::string hash,
                     bool looped = false);
        /** 读取最近一次结果；`hash` 用于判断是否对应当前状态 */
        Snapshot snapshot() const;
        /** 等待 worker 退出；析构时自动调用 */
        void stop();

    private:
        void run();

        const RuleSet &rules_;
        int maxDepth_ = 40;
        std::size_t maxStates_ = 200000;

        mutable std::mutex mutex_;
        std::condition_variable condition_;
        std::thread worker_;
        bool stopping_ = false;
        bool hasRequest_ = false;
        uint64_t requestId_ = 0;
        World requestWorld_;
        std::string requestHash_;
        bool requestLooped_ = false;
        Snapshot result_;
    };

} // namespace parallel::tui
