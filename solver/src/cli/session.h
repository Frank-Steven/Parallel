// SPDX-License-Identifier: MIT

#pragma once

#include "engine/rules.h"
#include "engine/turn.h"
#include "engine/world.h"

#include <vector>

namespace parallel {

    /** 按输入推进的游戏会话；供回放、校验与行式游玩复用 */
    class GameSession {
    public:
        explicit GameSession(const RuleSet &rules);

        const RuleSet &rules() const { return rules_; }
        const World &world() const { return world_; }
        bool solved() const;
        int steps() const {
            return static_cast<int>(undoStack_.size());
        }
        /** 成功撤销的次数；reset 后清零 */
        int undoCount() const { return undoCount_; }
        /** 产生当前状态的那一回合是否形成真循环 */
        bool looped() const { return looped_; }
        /** 当前状态是否由「循环内所有帧满足全部条件」判胜 */
        bool loopSolved() const { return loopSolved_; }
        /** 当前状态是否由真循环回合产生（此时以 loopSolved 为唯一判胜依据） */
        bool loopChecked() const { return loopChecked_; }
        /** 判胜循环的帧数；非循环胜利为 0 */
        int loopWinCount() const { return loopWinCount_; }

        /** 应用一次输入；`frames == 0` 表示没有动量、没有移动；可选逐帧回调 */
        TurnResult apply(Direction input,
                         FrameObserver *observer = nullptr);
        /** 撤销上一次输入；没有可撤销的步时返回 false */
        bool undo();
        /** 回到初始状态 */
        void reset();

    private:
        struct HistoryEntry {
            World world;
            bool looped = false;
            bool loopChecked = false;
            bool loopSolved = false;
            int loopWinCount = 0;
        };

        const RuleSet &rules_;
        World initial_;
        World world_;
        std::vector<HistoryEntry> undoStack_;
        int undoCount_ = 0;
        /** 产生当前状态的那一回合是否形成真循环 */
        bool looped_ = false;
        /** 当前状态是否由真循环回合产生；此时以 loopSolved_ 为唯一判胜依据 */
        bool loopChecked_ = false;
        /** 当前状态是否由循环内所有帧满足全部条件判胜 */
        bool loopSolved_ = false;
        int loopWinCount_ = 0;
        TurnScratch scratch_;
    };

} // namespace parallel
