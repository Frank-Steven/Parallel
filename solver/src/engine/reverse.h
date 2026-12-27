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
     * @description 覆盖非切割、单帧态，与 `src/core/reverse.ts` 同构；采用静止闸门完备候选超集加正向 `runTurn` 验真。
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
