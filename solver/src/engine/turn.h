// SPDX-License-Identifier: MIT

#pragma once

#include "engine/momentum-chain.h"
#include "engine/rules.h"
#include "engine/world.h"

#include <cstdint>
#include <functional>
#include <utility>
#include <vector>

namespace parallel {

    /** 每产生一个新帧时回调；只读，可为 nullptr */
    using FrameObserver = std::function<void(const World &)>;

    /** 一次输入的推进结果 */
    struct TurnResult {
        /** 每轮循环后的帧数（不含起始帧，也不含回到旧状态的那一帧） */
        int frames = 0;
        /** 出现循环时，环在帧序列里的起点；没有循环为 -1；单帧自环时为 frames - 1 */
        int loopFrom = -1;
        /** 真循环内是否**所有**帧都满足全部胜利条件（loop 条件视为循环内为真） */
        bool loopSolved = false;
    };

    /** 回合是否形成真循环（环长至少为 2；单帧自环表示装置顶住物体） */
    inline bool hasRealCycle(const TurnResult &result) {
        return result.loopFrom >= 0 && result.frames - result.loopFrom >= 2;
    }

    struct MovePlan {
        Cell cell;
        MoveType type = MoveType::Blocked;
        /** -1 表示没有单一动量方向 */
        int8_t direction = -1;
        bool via = false;
        bool viaPortal = false;
        uint8_t orientation = 0;
        bool hasOrientation = false;
    };

    /** runTurn 的全部工作区；由求解器持有并复用 */
    struct TurnScratch {
        Momentum momentums[kMaxEntities];
        ChainScratch chain;

        MovePlan final[kMaxEntities];
        UnifiedStep steps[kMaxEntities];
        uint64_t hasStep = 0;
        /** 有计划的实体（可见实体）位掩码 */
        uint64_t planned = 0;
        /** 本轮会移动的实体位掩码与插入顺序 */
        uint64_t moved = 0;
        int movedOrder[kMaxEntities * 4] = {};
        int movedCount = 0;

        std::vector<std::pair<Key, int>> seenFrames;
        World lastFrame;
        bool hasLastFrame = false;
        /** 是否逐帧检查非 loop 胜利条件；由搜索/会话打开 */
        bool trackLoopWin = false;
        /** 本回合最后一个不满足全部非 loop 条件的帧下标；没有为 -1 */
        int lastUnsolvedFrame = -1;
    };

    /**
     * 执行一次玩家输入，按统一迭代动量引擎反复推进直到稳定
     * @param world - 输入帧；返回时若 `frames > 0` 则为最后一帧
     * @param observer - 可选；每产生一个新帧时回调（真循环的重复帧不回调）
     * @returns 帧数与循环起点；`frames == 0` 表示没有动量、没有移动
     */
    TurnResult runTurn(const RuleSet &rules, World &world, Direction input,
                       TurnScratch &scratch,
                       FrameObserver *observer = nullptr);

    /**
     * 在无玩家输入的情况下推进单帧自主演化（关门切割或传送带单步）
     * @description 与 runTurn 第 1 帧之后的单轮迭代一致；若无切割且无传送带动量返回 false。
     */
    bool stepAutonomousFrame(const RuleSet &rules, World &world,
                             TurnScratch &scratch);

    /**
     * 仅执行玩家输入 input 的第 0 帧（不含前置关门切割与后续自主帧）
     * @description 若存在前置关门切割或无任何初动量返回 false。
     */
    bool stepPlayerFrame(const RuleSet &rules, World &world, Direction input,
                         TurnScratch &scratch);

} // namespace parallel
