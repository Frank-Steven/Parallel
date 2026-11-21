#include "cli/session.h"

namespace parallel {

    GameSession::GameSession(const RuleSet &rules)
        : rules_(rules), initial_(World::initial(rules)), world_(initial_) {}

    bool GameSession::solved() const { return isSolved(rules_, world_); }

    TurnResult GameSession::apply(Direction input) {
        const World before = world_;
        const TurnResult result = runTurn(rules_, world_, input, scratch_);
        if (result.frames > 0)
            undoStack_.push_back(before);
        return result;
    }

    bool GameSession::undo() {
        if (undoStack_.empty())
            return false;
        world_ = undoStack_.back();
        undoStack_.pop_back();
        ++undoCount_;
        return true;
    }

    void GameSession::reset() {
        world_ = initial_;
        undoStack_.clear();
        undoCount_ = 0;
    }

} // namespace parallel
