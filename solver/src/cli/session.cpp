// SPDX-License-Identifier: MIT

#include "cli/session.h"

namespace parallel {

    GameSession::GameSession(const RuleSet &rules)
        : rules_(rules), initial_(World::initial(rules)), world_(initial_),
          looped_(rules.initialLooped) {
        scratch_.trackLoopWin = true;
    }

    bool GameSession::solved() const {
        // 真循环回合必须循环内所有帧都满足；末帧满足不能覆盖失败帧。
        if (loopChecked_)
            return loopSolved_;
        return isSolved(rules_, world_, looped_);
    }

    TurnResult GameSession::apply(Direction input, FrameObserver *observer) {
        // 真循环是终态：进入循环后不再接受任何移动
        if (loopChecked_)
            return TurnResult{};
        const World before = world_;
        const bool beforeLooped = looped_;
        const bool beforeLoopChecked = loopChecked_;
        const bool beforeLoopSolved = loopSolved_;
        const int beforeLoopWinCount = loopWinCount_;
        const TurnResult result =
            runTurn(rules_, world_, input, scratch_, observer);
        if (result.frames > 0) {
            undoStack_.push_back(HistoryEntry{
                before, beforeLooped, beforeLoopChecked, beforeLoopSolved,
                beforeLoopWinCount});
            looped_ = hasRealCycle(result);
            loopChecked_ = looped_;
            loopSolved_ = result.loopSolved;
            loopWinCount_ =
                loopSolved_ ? result.frames - result.loopFrom : 0;
        }
        return result;
    }

    bool GameSession::undo() {
        if (undoStack_.empty())
            return false;
        const HistoryEntry entry = undoStack_.back();
        world_ = entry.world;
        looped_ = entry.looped;
        loopChecked_ = entry.loopChecked;
        loopSolved_ = entry.loopSolved;
        loopWinCount_ = entry.loopWinCount;
        undoStack_.pop_back();
        ++undoCount_;
        return true;
    }

    void GameSession::reset() {
        world_ = initial_;
        looped_ = rules_.initialLooped;
        loopChecked_ = false;
        loopSolved_ = false;
        loopWinCount_ = 0;
        undoStack_.clear();
        undoCount_ = 0;
    }

} // namespace parallel
