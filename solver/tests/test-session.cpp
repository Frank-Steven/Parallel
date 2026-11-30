// SPDX-License-Identifier: MIT

#include "cli/session.h"
#include "engine/turn.h"
#include "harness.h"
#include "test-util.h"

#include <string>
#include <vector>

using namespace parallel;

namespace {

    Direction directionFromCanonical(char c) {
        switch (c) {
        case 'N':
            return Direction::North;
        case 'S':
            return Direction::South;
        case 'W':
            return Direction::West;
        default:
            return Direction::East;
        }
    }

} // namespace

TEST(session_移动与撞墙) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
    GameSession session(rules);
    const int player = slotOf(rules, "A");

    const TurnResult first = session.apply(Direction::East);
    EXPECT_EQ(first.frames, 1);
    EXPECT_EQ(session.steps(), 1);
    EXPECT_EQ(session.world().cell[player].x, int16_t{2});
    const std::string afterEast = debugStateHash(rules, session.world());

    const TurnResult bump = session.apply(Direction::North);
    EXPECT_EQ(bump.frames, 1);
    EXPECT_EQ(session.steps(), 2);
    EXPECT_EQ(debugStateHash(rules, session.world()), afterEast);
}

TEST(session_撤销与重置) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
    GameSession session(rules);
    const int player = slotOf(rules, "A");
    const std::string initial = debugStateHash(rules, session.world());

    EXPECT_FALSE(session.undo());
    session.apply(Direction::East);
    EXPECT_TRUE(session.undo());
    EXPECT_EQ(session.steps(), 0);
    EXPECT_EQ(debugStateHash(rules, session.world()), initial);

    session.apply(Direction::East);
    session.reset();
    EXPECT_EQ(session.steps(), 0);
    EXPECT_EQ(session.world().cell[player].x, int16_t{1});
    EXPECT_EQ(debugStateHash(rules, session.world()), initial);
}

TEST(session_无移动不计步) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "box", "id": "B", "position": {"x": 2, "y": 1}}
        ],
        "conditions": []
    })");
    GameSession session(rules);
    const TurnResult turn = session.apply(Direction::East);
    EXPECT_EQ(turn.frames, 0);
    EXPECT_EQ(session.steps(), 0);
}

TEST(session_撤销计数) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
    GameSession session(rules);
    EXPECT_FALSE(session.undo());
    EXPECT_EQ(session.undoCount(), 0);

    session.apply(Direction::East);
    session.apply(Direction::East);
    EXPECT_EQ(session.steps(), 2);
    EXPECT_EQ(session.undoCount(), 0);

    EXPECT_TRUE(session.undo());
    EXPECT_EQ(session.steps(), 1);
    EXPECT_EQ(session.undoCount(), 1);

    session.apply(Direction::East);
    EXPECT_EQ(session.steps(), 2);
    EXPECT_EQ(session.undoCount(), 1);

    session.reset();
    EXPECT_EQ(session.steps(), 0);
    EXPECT_EQ(session.undoCount(), 0);
}

TEST(session_完整通关) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
    GameSession session(rules);
    for (char c : std::string("ESSEEE")) {
        session.apply(directionFromCanonical(c));
    }
    EXPECT_TRUE(session.solved());
    EXPECT_EQ(session.steps(), 6);
}

TEST(session_真循环可撤销) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWWWWWW", "W.......W", "W.......W",
                            "W.......W", "WWWWWWWWW"]}],
        "objects": [
            {"type": "conveyor", "id": "c0", "position": {"x": 1, "y": 1},
             "entrance": "west", "exit": "east"},
            {"type": "conveyor", "id": "c1", "position": {"x": 2, "y": 1},
             "entrance": "west", "exit": "east"},
            {"type": "conveyor", "id": "a", "position": {"x": 3, "y": 1},
             "entrance": "west", "exit": "east"},
            {"type": "conveyor", "id": "b", "position": {"x": 4, "y": 1},
             "entrance": "west", "exit": "south"},
            {"type": "conveyor", "id": "c", "position": {"x": 4, "y": 2},
             "entrance": "north", "exit": "west"},
            {"type": "conveyor", "id": "d", "position": {"x": 3, "y": 2},
             "entrance": "east", "exit": "north"},
            {"type": "box", "id": "x", "position": {"x": 1, "y": 1}}
        ],
        "conditions": [{"type": "loop"}]
    })");
    GameSession session(rules);
    const std::string initial = debugStateHash(rules, session.world());
    EXPECT_FALSE(session.solved());

    const TurnResult turn = session.apply(Direction::North);

    EXPECT_EQ(turn.frames, 5);
    EXPECT_EQ(turn.loopFrom, 1);
    EXPECT_EQ(turn.frames - turn.loopFrom, 4);
    EXPECT_TRUE(hasRealCycle(turn));
    EXPECT_TRUE(session.solved());
    EXPECT_EQ(session.steps(), 1);
    EXPECT_TRUE(session.undo());
    EXPECT_FALSE(session.solved());
    EXPECT_EQ(session.steps(), 0);
    EXPECT_EQ(debugStateHash(rules, session.world()), initial);

    session.apply(Direction::North);
    EXPECT_TRUE(session.solved());
    session.reset();
    EXPECT_FALSE(session.solved());
}

TEST(session_逐帧观察者) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/2-2.json");
    GameSession session(rules);
    const std::string initial = debugStateHash(rules, session.world());

    std::vector<World> frames;
    FrameObserver observer = [&frames](const World &world) {
        frames.push_back(world);
    };
    const TurnResult turn = session.apply(Direction::South, &observer);

    EXPECT_EQ(turn.frames, 4);
    EXPECT_EQ(frames.size(), static_cast<size_t>(turn.frames));
    EXPECT_EQ(debugStateHash(rules, frames.back()),
              debugStateHash(rules, session.world()));
    EXPECT_FALSE(debugStateHash(rules, frames.front()) == initial);
}

TEST(session_循环内部分帧满足条件不算) {
    const RuleSet rules = loopPartialRules();
    GameSession session(rules);
    EXPECT_FALSE(session.solved());
    EXPECT_FALSE(session.loopChecked());

    const TurnResult turn = session.apply(Direction::West);
    EXPECT_FALSE(turn.loopSolved);
    EXPECT_TRUE(session.loopChecked());
    EXPECT_FALSE(session.loopSolved());
    EXPECT_EQ(session.loopWinCount(), 0);
    EXPECT_FALSE(session.solved());

    EXPECT_TRUE(session.undo());
    EXPECT_FALSE(session.loopChecked());
    EXPECT_FALSE(session.solved());
}

TEST(session_循环末帧满足但其他帧不满足不算) {
    const RuleSet rules = loopFinalRules();
    GameSession session(rules);
    const TurnResult turn = session.apply(Direction::West);

    EXPECT_FALSE(turn.loopSolved);
    EXPECT_TRUE(session.loopChecked());
    EXPECT_FALSE(session.loopSolved());
    EXPECT_EQ(session.loopWinCount(), 0);
    // 末帧本身是满足条件的；真循环的 veto 必须压过它
    EXPECT_TRUE(isSolved(rules, session.world(), true));
    EXPECT_FALSE(session.solved());

    EXPECT_TRUE(session.undo());
    EXPECT_FALSE(session.loopChecked());
    EXPECT_FALSE(session.solved());
}

TEST(session_循环内所有帧满足条件判胜可撤销) {
    const RuleSet rules = loopAllRules();
    GameSession session(rules);
    EXPECT_FALSE(session.solved());

    const TurnResult turn = session.apply(Direction::West);
    EXPECT_TRUE(turn.loopSolved);
    EXPECT_TRUE(session.loopChecked());
    EXPECT_TRUE(session.loopSolved());
    EXPECT_EQ(session.loopWinCount(), 4);
    EXPECT_TRUE(session.solved());

    EXPECT_TRUE(session.undo());
    EXPECT_FALSE(session.loopChecked());
    EXPECT_FALSE(session.solved());

    session.apply(Direction::West);
    EXPECT_TRUE(session.solved());
    session.reset();
    EXPECT_FALSE(session.solved());
    EXPECT_FALSE(session.loopChecked());
}

TEST(session_真循环后拒绝移动) {
    const RuleSet rules =
        loadRepoRules("solver/tests/fixtures/loop-terminal.json");
    GameSession session(rules);
    for (char c : std::string("NNWWWWNNN"))
        session.apply(directionFromCanonical(c));

    const TurnResult loop = session.apply(Direction::East);
    EXPECT_TRUE(hasRealCycle(loop));
    EXPECT_FALSE(loop.loopSolved);
    EXPECT_TRUE(session.loopChecked());
    EXPECT_FALSE(session.solved());

    const World before = session.world();
    const TurnResult blocked = session.apply(Direction::North);
    EXPECT_EQ(blocked.frames, 0);
    EXPECT_EQ(debugStateHash(rules, session.world()),
              debugStateHash(rules, before));

    EXPECT_TRUE(session.undo());
    EXPECT_FALSE(session.loopChecked());
    EXPECT_EQ(session.steps(), 9);
}
