// SPDX-License-Identifier: MIT

#pragma once

#include "engine/momentum.h"
#include "engine/rules.h"
#include "engine/world.h"

#include <cstdint>
#include <vector>

namespace parallel {

    constexpr int kMaxChains = 256;
    constexpr int kMaxChainMembers = 1024;

    /** 传送带落点的进入方式 */
    enum class ConveyorEntry : uint8_t { None,
                                         Blocked,
                                         Passive,
                                         Insert };

    /** 落到 `cell` 朝 `direction` 时的传送带规则 */
    ConveyorEntry conveyorEntry(const RuleSet &rules, const World &world,
                                const Cell &cell, Direction direction);

    struct ChainMember {
        int16_t entity = -1;
        uint8_t direction = 0;
        uint8_t type = 0;
    };

    struct Chain {
        int begin = 0;
        int end = 0;
    };

    /** 动量链与波前的工作区；复用容量，避免每轮分配 */
    struct ChainScratch {
        Chain chains[kMaxChains];
        ChainMember members[kMaxChainMembers];
        int chainCount = 0;
        int memberCount = 0;

        uint16_t incoming[kMaxEntities][kMaxChains] = {};
        uint16_t incomingCount[kMaxEntities] = {};
        int16_t incomingLast[kMaxEntities] = {};
        uint16_t incomingOrder[kMaxEntities] = {};
        uint16_t incomingOrderCount = 0;

        uint64_t deliveredFlag[kMaxChains] = {};
        struct Delivery {
            uint16_t chain;
            uint16_t member;
            int16_t next;
        };
        Delivery deliveries[kMaxChainMembers];
        int16_t deliveryHead[kMaxEntities] = {};
        int deliveryCount = 0;

        struct Token {
            uint16_t chain;
            uint8_t direction;
            int16_t next;
        };
        Token tokens[kMaxChainMembers];
        int16_t tokenHead[kMaxEntities] = {};
        int tokenCount = 0;

        uint16_t frontier[kMaxChains] = {};
        uint16_t activeEnd[kMaxChains] = {};
        bool stopped[kMaxChains] = {};
        bool finished[kMaxChains] = {};
        bool settled[kMaxEntities] = {};
        Momentum on[kMaxEntities];
        std::vector<int> queue;
    };

    /** 为本轮输入建立动量表：玩家拿到按朝向变换后的主动量 */
    void seedMomentums(const RuleSet &rules, const World &world, Direction input,
                       Momentum *momentums);

    /** 清空所有动量，准备下一轮循环 */
    void resetMomentums(const RuleSet &rules, const World &world,
                        Momentum *momentums);

    bool hasMomentum(const RuleSet &rules, const Momentum *momentums);

    /**
     * 用动量链重算本轮的动量分布
     * @description 逐函数移植 core 的 buildChains / runWavefront / 幻影链重跑；
     * 会重写每个实体的 `on`，保留 `given`。
     */
    void resolveMomentumChains(const RuleSet &rules, const World &world,
                               Momentum *momentums, ChainScratch &scratch);

} // namespace parallel
