#include "cli/session.h"

namespace parallel {

    GameSession::GameSession(const RuleSet &rules)
        : rules_(rules), initial_(World::initial(rules)), world_(initial_),
          looped_(rules.initialLooped) {}

    bool GameSession::solved() const {
        return isSolved(rules_, world_, looped_);
    }

    TurnResult GameSession::apply(Direction input, FrameObserver *observer) {
        const World before = world_;
        const TurnResult result =
            runTurn(rules_, world_, input, scratch_, observer);
        if (result.frames > 0)
            undoStack_.push_back(HistoryEntry{before, looped_});
        looped_ = hasRealCycle(result);
        return result;
    }

    bool GameSession::undo() {
        if (undoStack_.empty())
            return false;
        const HistoryEntry entry = undoStack_.back();
        world_ = entry.world;
        looped_ = entry.looped;
        undoStack_.pop_back();
        ++undoCount_;
        return true;
    }

    void GameSession::reset() {
        world_ = initial_;
        looped_ = rules_.initialLooped;
        undoStack_.clear();
        undoCount_ = 0;
    }

} // namespace parallel
