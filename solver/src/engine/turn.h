// SPDX-License-Identifier: MIT

#pragma once

#include "engine/momentum-chain.h"
#include "engine/rules.h"
#include "engine/world.h"

#include <cstdint>
#include <functional>
#include <string>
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

    /** 转移链的起点 */
    struct Transfer {
        int entity = -1;
        enum class Kind : uint8_t { Enter,
                                    Exit,
                                    ExitOob,
                                    Infinity } kind = Kind::Enter;
        bool hasLanding = false;
        Cell landing;
        bool hasLandingDirection = false;
        Direction landingDirection = Direction::North;
        int oobMap = -1;
        bool allowBoundaryContinue = false;
        bool viaPortal = false;
        int box = -1;
        int parent = -1;
        Direction direction = Direction::North;
        MoveType base = MoveType::Blocked;
        uint8_t orientation = 0;
        bool hasOrientation = false;
    };

    /** runTurn 的全部工作区；由求解器持有并复用 */
    struct TurnScratch {
        Momentum momentums[kMaxEntities];
        ChainScratch chain;

        MovePlan final[kMaxEntities];
        MovePlan attempted[kMaxEntities];
        /** 有计划的实体（可见实体）位掩码 */
        uint64_t planned = 0;
        /** 本轮会移动的实体位掩码与插入顺序 */
        uint64_t moved = 0;
        int movedOrder[kMaxEntities * 4] = {};
        int movedCount = 0;

        Transfer transfers[kMaxEntities];
        int transferCount = 0;
        /** 每个转移主体在本轮推走的箱子位掩码（仲裁落败时级联回滚） */
        uint64_t pushedByTransfer[kMaxEntities] = {};

        std::vector<std::pair<Key, int>> seenFrames;
        World lastFrame;
        bool hasLastFrame = false;
        /** 是否逐帧检查非 loop 胜利条件；由搜索/会话打开 */
        bool trackLoopWin = false;
        /** 本回合最后一个不满足全部非 loop 条件的帧下标；没有为 -1 */
        int lastUnsolvedFrame = -1;
        std::string chainKeyBuffer;
    };

    /**
     * 执行一次玩家输入，按动量循环反复推进直到稳定
     * @param world - 输入帧；返回时若 `frames > 0` 则为最后一帧
     * @param observer - 可选；每产生一个新帧时回调（真循环的重复帧不回调）
     * @returns 帧数与循环起点；`frames == 0` 表示没有动量、没有移动
     */
    TurnResult runTurn(const RuleSet &rules, World &world, Direction input,
                       TurnScratch &scratch,
                       FrameObserver *observer = nullptr);

} // namespace parallel
