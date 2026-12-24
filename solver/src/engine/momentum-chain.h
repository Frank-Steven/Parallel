// SPDX-License-Identifier: MIT

#pragma once

#include "engine/momentum.h"
#include "engine/rules.h"
#include "engine/world.h"

#include <cstdint>

namespace parallel {

    constexpr int kMaxChains = 256;
    constexpr int kMaxChainMembers = 4096;

    /** 传送带落点的进入方式 */
    enum class ConveyorEntry : uint8_t { None,
                                         Blocked,
                                         Passive,
                                         Insert };

    /** 落到 `cell` 朝 `direction` 时的传送带规则 */
    ConveyorEntry conveyorEntry(const RuleSet &rules, const World &world,
                                const Cell &cell, Direction direction);

    /** 经传送门折叠（或普通相邻）迈出一步的结果 */
    struct PortalStep {
        Cell cell;
        Direction direction = Direction::North;
        bool viaPortal = false;
    };

    /** 从 `from` 朝 `direction` 迈出一步，若命中传送门表面则折到出口工作格 */
    PortalStep stepPortal(const RuleSet &rules, const Cell &from,
                          Direction direction);

    /** 从一格朝某方向迈出一步的统一结果（含传送门折叠、传送带入口与地形阻挡） */
    struct EdgeStep {
        Cell cell;
        Direction direction = Direction::North;
        bool viaPortal = false;
        ConveyorEntry conveyor = ConveyorEntry::None;
        bool blocked = false;
    };

    /** 从 `from` 朝 `direction` 迈出一步的统一空间原语 */
    EdgeStep stepEdge(const RuleSet &rules, const World &world,
                      const Cell &from, Direction direction);

    struct ChainMember {
        int16_t entity = -1;
        uint8_t direction = 0;
        uint8_t type = 0;
    };

    struct Chain {
        int begin = 0;
        int end = 0;
    };

    /** 动量链与同步波前的工作区；复用容量，避免每轮分配 */
    struct ChainScratch {
        Chain chains[kMaxChains];
        ChainMember members[kMaxChainMembers];
        int chainCount = 0;
        int memberCount = 0;

        struct Token {
            uint16_t chain;
            uint16_t memberOffset;
            uint8_t direction;
            uint8_t type;
            int16_t next;
        };
        Token tokens[kMaxChainMembers];
        int16_t tokenHead[kMaxEntities] = {};
        int tokenCount = 0;

        struct SentEdge {
            uint16_t chain;
            uint16_t memberOffset;
        };
        SentEdge sentEdges[kMaxChainMembers];
        int sentEdgeCount = 0;

        uint16_t nextIndex[kMaxChains] = {};
        bool disabled[kMaxChainMembers] = {};
        Momentum on[kMaxEntities];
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
     * @description 与 core 同步：按跳数同步推进波前 + 非对向抵消单调禁用出边；
     * 会重写每个实体的 `on`，保留 `given`。
     */
    void resolveMomentumChains(const RuleSet &rules, const World &world,
                               Momentum *momentums, ChainScratch &scratch);

} // namespace parallel
