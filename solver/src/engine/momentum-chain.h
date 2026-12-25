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

    /** 跨打开容器的统一单步空间转移结果 */
    struct UnifiedStep {
        Cell cell;
        Direction direction = Direction::North;
        bool viaParabox = false;
        bool viaPortal = false;
        bool passedPortal = false;
        ConveyorEntry conveyor = ConveyorEntry::None;
        uint8_t orientation = 0;
        bool hasOrientation = false;
        bool blocked = false;
        /** 若在地图边界或嵌套越界中受阻于尚未打开的父箱（非静态封死/非自落） */
        int16_t blockedByParent = -1;
        /** 若离开落点在父图空边界格且外层父箱尚未打开（非静态封死/非自落） */
        int16_t touchedBoundaryParent = -1;
    };

    /** 检查从 `moveDir` 进入容器 `boxSlot` 是否静态可行（非墙、非传送带出口、非原地自落） */
    bool canStaticEnter(const RuleSet &rules, const World &world, int boxSlot,
                        Direction moveDir, const Cell &origin);

    /** 检查 `entity` 经父箱 `parentSlot` 沿 `outwardDir` 离开是否静态可行 */
    bool canStaticExit(const RuleSet &rules, const World &world, int entity,
                       int parentSlot, Direction outwardDir, const Cell &origin,
                       int fromMap);

    /** 在已知 `openContainers` 位掩码下的统一单步空间转移原语 */
    UnifiedStep stepUnified(const RuleSet &rules, const World &world,
                            int entity, const Cell &from, Direction direction,
                            Orientation orientation, uint64_t openContainers,
                            uint64_t doors);

    struct ChainMember {
        int16_t entity = -1;
        uint8_t direction = 0;
        uint8_t type = 0;
        bool viaParabox = false;
        bool stepViaParabox = false;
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
            bool viaParabox;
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
        bool extraDisabled[kMaxChainMembers] = {};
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
     * 铺出本趟全部动量链（复用 `scratch.chains` 与 `scratch.members`，清零 `extraDisabled`）
     */
    void buildMomentumChains(const RuleSet &rules, const World &world,
                             const Momentum *momentums, uint64_t openContainers,
                             uint64_t doors, ChainScratch &scratch);

    /**
     * 基于已铺好的链与 `scratch.extraDisabled`，运行同步波前并重算每个实体的 `on` 与 `viaMask`
     */
    void solveMomentumWavefront(const RuleSet &rules, Momentum *momentums,
                                ChainScratch &scratch);

    /** 便捷入口：无打开容器时一步铺链并求解 */
    void resolveMomentumChains(const RuleSet &rules, const World &world,
                               Momentum *momentums, ChainScratch &scratch,
                               uint64_t openContainers = 0, uint64_t doors = 0);

} // namespace parallel
