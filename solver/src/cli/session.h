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
        };

        const RuleSet &rules_;
        World initial_;
        World world_;
        std::vector<HistoryEntry> undoStack_;
        int undoCount_ = 0;
        /** 产生当前状态的那一回合是否形成真循环 */
        bool looped_ = false;
        TurnScratch scratch_;
    };

} // namespace parallel
