#include "harness.h"
#include "test-util.h"
#include "engine/turn.h"

using namespace parallel;

TEST(turn_简单移动) {
    const RuleSet rules = loadRepoRules("levels/1-1.json");
    World world = World::initial(rules);
    TurnScratch scratch;
    const TurnResult result = runTurn(rules, world, Direction::East, scratch);
    EXPECT_EQ(result.frames, 1);
    const int player = slotOf(rules, "A");
    EXPECT_EQ(world.cell[player].x, int16_t{2});
    EXPECT_EQ(world.cell[player].y, int16_t{3});
}

TEST(turn_撞墙不移动但记一帧) {
    const RuleSet rules = loadRepoRules("levels/1-1.json");
    World world = World::initial(rules);
    const std::string before = debugStateHash(rules, world);
    TurnScratch scratch;
    const TurnResult result = runTurn(rules, world, Direction::North, scratch);
    EXPECT_EQ(result.frames, 1);
    EXPECT_EQ(debugStateHash(rules, world), before);
}

TEST(turn_推箱子) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "box", "id": "B", "position": {"x": 2, "y": 1}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    const TurnResult result = runTurn(rules, world, Direction::East, scratch);
    EXPECT_EQ(result.frames, 1);
    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{2});
    EXPECT_EQ(world.cell[slotOf(rules, "B")].x, int16_t{3});
}

TEST(turn_传送带多轮推进) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "conveyor", "id": "c", "position": {"x": 2, "y": 1},
             "entrance": "west", "exit": "east"}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    const TurnResult result = runTurn(rules, world, Direction::East, scratch);
    EXPECT_EQ(result.frames, 2);
    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{3});
}

TEST(turn_开关奇偶切换) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "switch", "id": "s", "position": {"x": 2, "y": 1}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);
    const int switchSlot = slotOf(rules, "s");
    EXPECT_TRUE((((world.latch >> switchSlot) & 1) != 0));
    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{1});

    runTurn(rules, world, Direction::East, scratch);
    EXPECT_TRUE((((world.latch >> switchSlot) & 1) == 0));
}

TEST(turn_钥匙推入钥匙孔锁存) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "key", "id": "k", "position": {"x": 2, "y": 1}},
            {"type": "keyhole", "id": "h", "position": {"x": 3, "y": 1}, "key": "k"}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);
    const int keySlot = slotOf(rules, "k");
    EXPECT_TRUE((((world.latchedKeys >> keySlot) & 1) != 0));
    EXPECT_FALSE(canMove(rules, world, keySlot));
}

TEST(turn_关门切开箱子) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "plate", "id": "p", "position": {"x": 1, "y": 2}},
            {"type": "door", "id": "d", "position": {"x": 3, "y": 1}, "signals": ["p"]},
            {"type": "box", "id": "B", "position": {"x": 3, "y": 1}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    const int box = slotOf(rules, "B");
    EXPECT_TRUE(world.visible(rules, box));
    TurnScratch scratch;
    const TurnResult result = runTurn(rules, world, Direction::North, scratch);
    EXPECT_EQ(result.frames, 1);
    EXPECT_FALSE(world.visible(rules, box));
}

TEST(turn_无玩家则没有帧) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "box", "id": "B", "position": {"x": 2, "y": 1}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    const TurnResult result = runTurn(rules, world, Direction::East, scratch);
    EXPECT_EQ(result.frames, 0);
}

TEST(turn_门切parabox连切目标图) {
    const RuleSet rules = RuleSet::fromLevel(
        loadLevelFile(repoPath("solver/tests/levels/door-cut-parabox.json")));
    World world = World::initial(rules);
    TurnScratch scratch;
    const TurnResult result =
        runTurn(rules, world, Direction::North, scratch);
    EXPECT_EQ(result.frames, 2);
    EXPECT_FALSE(world.visible(rules, slotOf(rules, "p")));
    EXPECT_FALSE(world.visible(rules, slotOf(rules, "B")));
    EXPECT_TRUE(world.visible(rules, slotOf(rules, "A")));
}
