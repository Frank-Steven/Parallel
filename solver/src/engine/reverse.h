// SPDX-License-Identifier: MIT

#pragma once

#include "engine/direction.h"
#include "engine/rules.h"
#include "engine/turn.h"
#include "engine/world.h"

#include <cstddef>
#include <vector>

namespace parallel {

    /** 反图原像查询选项 */
    struct ReverseOptions {
        /** 候选状态回溯上限，防止高自由度空图组合爆炸 */
        size_t maxCandidates = 100000;
        /** 是否恢复本回合被关门切掉的非父箱实体（entity-cut） */
        bool includeEntityCut = true;
        /** 单次切割帧最多同时恢复的被切实体数 */
        int maxCutEntities = 2;
        /** 多帧传送带与真循环的自主逆闭包最大帧深；0 表示仅单帧 */
        int maxConveyorFrames = 32;
    };

    /** 单方向反图查询结果 */
    struct PredecessorResult {
        /** 所有经正向 runTurn 精确验真后等于目标态的前驱状态（按本源 Key 去重） */
        std::vector<World> predecessors;
        /** 是否触及 maxCandidates 上限提前截断 */
        bool truncated = false;
    };

    /** 全方向反图边 */
    struct ReverseEdge {
        Direction direction = Direction::North;
        World world;
    };

    /**
     * 求目标世界状态在输入 `direction` 下的精确前驱集合
     * @description 支持非 map-cut 的全部转移（单帧、entity-cut 关门切割恢复、多帧传送带连动与真循环），与 `src/core/reverse.ts` 同构。
     */
    PredecessorResult predecessors(const RuleSet &rules, const World &target,
                                   bool targetLooped, Direction direction,
                                   TurnScratch &scratch,
                                   const ReverseOptions &options = {});

    /** 求目标世界状态在全部四个输入方向（N/S/E/W）下的精确前驱边 */
    std::vector<ReverseEdge> allPredecessors(
        const RuleSet &rules, const World &target, bool targetLooped,
        TurnScratch &scratch, const ReverseOptions &options = {});

} // namespace parallel
