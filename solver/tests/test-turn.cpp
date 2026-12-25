// SPDX-License-Identifier: MIT

#include "engine/signals.h"
#include "engine/turn.h"
#include "harness.h"
#include "test-util.h"

using namespace parallel;

TEST(turn_简单移动) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
    World world = World::initial(rules);
    TurnScratch scratch;
    const TurnResult result = runTurn(rules, world, Direction::East, scratch);
    EXPECT_EQ(result.frames, 1);
    const int player = slotOf(rules, "A");
    EXPECT_EQ(world.cell[player].x, int16_t{2});
    EXPECT_EQ(world.cell[player].y, int16_t{3});
}

TEST(turn_撞墙不移动但记一帧) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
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

TEST(turn_自指父箱不能被推出自己的空间) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": [".....", ".....", ".....", ".....", "....."]}],
        "objects": [
            {"type": "parabox", "id": "p", "map": "m",
             "position": {"x": 0, "y": 2}, "target": "m"},
            {"type": "player", "id": "A", "map": "m",
             "position": {"x": 1, "y": 2}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::West, scratch);
    const int paraboxSlot = slotOf(rules, "p");
    const int playerSlot = slotOf(rules, "A");
    EXPECT_EQ(world.cell[paraboxSlot].map, int16_t{0});
    EXPECT_EQ(world.cell[paraboxSlot].x, int16_t{0});
    EXPECT_EQ(world.cell[paraboxSlot].y, int16_t{2});
    // 推不动，按「推得动就推，推不动才进」改为进入父箱
    EXPECT_EQ(world.cell[playerSlot].map, int16_t{0});
    EXPECT_EQ(world.cell[playerSlot].x, int16_t{4});
    EXPECT_EQ(world.cell[playerSlot].y, int16_t{2});
}

TEST(turn_自指父箱被推进另一个容器) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m",
             "tiles": ["WWWWWWW", "W...WWW", "W.....W", "W.....W", "WWWWWWW"]},
            {"id": "t", "tiles": [".....", ".....", ".....", ".....", "....."]}
        ],
        "objects": [
            {"type": "player", "id": "A", "map": "m",
             "position": {"x": 1, "y": 1}},
            {"type": "parabox", "id": "p1", "map": "m",
             "position": {"x": 2, "y": 1}, "target": "m"},
            {"type": "parabox", "id": "p2", "map": "m",
             "position": {"x": 3, "y": 1}, "target": "t"}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);
    const Cell &p1 = world.cell[slotOf(rules, "p1")];
    const Cell &p2 = world.cell[slotOf(rules, "p2")];
    const Cell &player = world.cell[slotOf(rules, "A")];
    EXPECT_EQ(p1.map, int16_t{1});
    EXPECT_EQ(p1.x, int16_t{0});
    EXPECT_EQ(p1.y, int16_t{2});
    EXPECT_EQ(p2.map, int16_t{0});
    EXPECT_EQ(p2.x, int16_t{3});
    EXPECT_EQ(player.map, int16_t{0});
    EXPECT_EQ(player.x, int16_t{2});
}

TEST(turn_自指父箱后方箱子推不动时推手进入) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWWWW", "W...WWW", "......W", "W.....W",
                            "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "map": "m",
             "position": {"x": 1, "y": 1}},
            {"type": "parabox", "id": "p1", "map": "m",
             "position": {"x": 2, "y": 1}, "target": "m"},
            {"type": "box", "id": "b", "map": "m",
             "position": {"x": 3, "y": 1}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);
    const Cell &player = world.cell[slotOf(rules, "A")];
    EXPECT_EQ(player.map, int16_t{0});
    EXPECT_EQ(player.x, int16_t{0});
    EXPECT_EQ(player.y, int16_t{2});
    const Cell &p1 = world.cell[slotOf(rules, "p1")];
    const Cell &box = world.cell[slotOf(rules, "b")];
    EXPECT_EQ(p1.x, int16_t{2});
    EXPECT_EQ(box.x, int16_t{3});
}

TEST(turn_自指父箱进入落点是墙时不动) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWWWW", "W...WWW", "W.....W", "W.....W",
                            "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "map": "m",
             "position": {"x": 1, "y": 1}},
            {"type": "parabox", "id": "p1", "map": "m",
             "position": {"x": 2, "y": 1}, "target": "m"},
            {"type": "box", "id": "b", "map": "m",
             "position": {"x": 3, "y": 1}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);
    const Cell &player = world.cell[slotOf(rules, "A")];
    EXPECT_EQ(player.map, int16_t{0});
    EXPECT_EQ(player.x, int16_t{1});
    EXPECT_EQ(player.y, int16_t{1});
    EXPECT_EQ(world.cell[slotOf(rules, "p1")].x, int16_t{2});
    EXPECT_EQ(world.cell[slotOf(rules, "b")].x, int16_t{3});
}

TEST(turn_装置顶住物体时loopFrom指向最后一帧) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "conveyor", "id": "c", "position": {"x": 2, "y": 1},
             "entrance": "west", "exit": "north"},
            {"type": "box", "id": "b", "position": {"x": 2, "y": 1}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    const TurnResult result = runTurn(rules, world, Direction::East, scratch);
    EXPECT_EQ(result.frames, 1);
    EXPECT_EQ(result.loopFrom, result.frames - 1);
    const Cell &box = world.cell[slotOf(rules, "b")];
    EXPECT_EQ(box.x, int16_t{2});
    EXPECT_EQ(box.y, int16_t{1});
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

TEST(turn_关门无实体时不改状态) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 2}},
            {"type": "plate", "id": "p", "position": {"x": 1, "y": 1}},
            {"type": "door", "id": "d", "position": {"x": 3, "y": 2}, "signals": ["p"]}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    const std::string before = debugStateHash(rules, world);
    uint64_t open = 0;
    EXPECT_FALSE(cutClosedDoors(rules, world, &open));
    EXPECT_TRUE(((open >> slotOf(rules, "d")) & 1) == 0);
    EXPECT_EQ(debugStateHash(rules, world), before);
}

TEST(turn_关门切开幂等) {
    const RuleSet rules = RuleSet::fromLevel(
        loadLevelFile(repoPath("solver/tests/levels/door-cut-parabox.json")));
    World world = World::initial(rules);
    uint64_t open = 0;
    EXPECT_TRUE(cutClosedDoors(rules, world, &open));
    const std::string settled = debugStateHash(rules, world);
    EXPECT_FALSE(cutClosedDoors(rules, world, &open));
    EXPECT_EQ(debugStateHash(rules, world), settled);
}

TEST(turn_循环内部分帧满足条件不算) {
    const RuleSet rules = loopPartialRules();
    World world = World::initial(rules);
    TurnScratch scratch;
    scratch.trackLoopWin = true;
    std::vector<World> frames;
    FrameObserver observer = [&frames](const World &frame) {
        frames.push_back(frame);
    };

    const TurnResult result =
        runTurn(rules, world, Direction::West, scratch, &observer);

    EXPECT_EQ(result.frames, 4);
    EXPECT_EQ(result.loopFrom, 0);
    EXPECT_TRUE(hasRealCycle(result));
    EXPECT_FALSE(result.loopSolved);
    EXPECT_EQ(frames.size(), size_t{4});
    EXPECT_TRUE(isSolvedExceptLoop(rules, frames[0]) == false);
    EXPECT_TRUE(isSolvedExceptLoop(rules, frames[1]));
    EXPECT_TRUE(isSolvedExceptLoop(rules, frames[2]) == false);
}

TEST(turn_循环内所有帧满足条件判胜) {
    const RuleSet rules = loopAllRules();
    World world = World::initial(rules);
    TurnScratch scratch;
    scratch.trackLoopWin = true;
    std::vector<World> frames;
    FrameObserver observer = [&frames](const World &frame) {
        frames.push_back(frame);
    };

    const TurnResult result =
        runTurn(rules, world, Direction::West, scratch, &observer);

    EXPECT_EQ(result.frames, 4);
    EXPECT_EQ(result.loopFrom, 0);
    EXPECT_TRUE(hasRealCycle(result));
    EXPECT_TRUE(result.loopSolved);
    EXPECT_EQ(frames.size(), size_t{4});
    for (const World &frame : frames)
        EXPECT_TRUE(isSolvedExceptLoop(rules, frame));
}

TEST(turn_循环前满足条件但环内不满足不算) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W",
                            "W.....W", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "box", "id": "O", "position": {"x": 1, "y": 3}},
            {"type": "conveyor", "id": "c0", "position": {"x": 1, "y": 3},
             "entrance": "west", "exit": "east"},
            {"type": "conveyor", "id": "c1", "position": {"x": 2, "y": 3},
             "entrance": "west", "exit": "east"},
            {"type": "conveyor", "id": "c2", "position": {"x": 3, "y": 3},
             "entrance": "north", "exit": "east"},
            {"type": "conveyor", "id": "c3", "position": {"x": 4, "y": 3},
             "entrance": "west", "exit": "north"},
            {"type": "conveyor", "id": "c4", "position": {"x": 4, "y": 2},
             "entrance": "north", "exit": "west"},
            {"type": "conveyor", "id": "c5", "position": {"x": 3, "y": 2},
             "entrance": "east", "exit": "south"},
            {"type": "flag", "id": "f", "position": {"x": 2, "y": 3}}
        ],
        "conditions": [
            {"type": "match", "player": "O", "flag": "f"},
            {"type": "loop"}
        ]
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    scratch.trackLoopWin = true;
    std::vector<World> frames;
    FrameObserver observer = [&frames](const World &frame) {
        frames.push_back(frame);
    };

    const TurnResult result =
        runTurn(rules, world, Direction::North, scratch, &observer);

    EXPECT_EQ(result.frames, 5);
    EXPECT_EQ(result.loopFrom, 1);
    EXPECT_TRUE(hasRealCycle(result));
    EXPECT_FALSE(result.loopSolved);
    EXPECT_EQ(frames.size(), size_t{5});
    EXPECT_TRUE(isSolvedExceptLoop(rules, frames[0]));
    for (size_t i = 1; i < frames.size(); ++i)
        EXPECT_FALSE(isSolvedExceptLoop(rules, frames[i]));
}

TEST(turn_单帧顶住不算循环胜利) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W",
                            "W.....W", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "box", "id": "O", "position": {"x": 1, "y": 3}},
            {"type": "conveyor", "id": "ce", "position": {"x": 1, "y": 3},
             "entrance": "west", "exit": "east"},
            {"type": "conveyor", "id": "cw", "position": {"x": 2, "y": 3},
             "entrance": "east", "exit": "west"},
            {"type": "flag", "id": "f", "position": {"x": 1, "y": 3}}
        ],
        "conditions": [
            {"type": "match", "player": "O", "flag": "f"},
            {"type": "loop"}
        ]
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    scratch.trackLoopWin = true;
    const TurnResult result =
        runTurn(rules, world, Direction::North, scratch);
    EXPECT_FALSE(hasRealCycle(result));
    EXPECT_FALSE(result.loopSolved);
}

TEST(turn_自指父箱外侧是墙时留在原地) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "....W", ".W..W", "....W", "WWWWW"]}],
        "objects": [
            {"type": "parabox", "id": "p", "map": "m", "position": {"x": 2, "y": 2}, "target": "m"},
            {"type": "player", "id": "A", "map": "m", "position": {"x": 0, "y": 3}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::West, scratch);
    EXPECT_EQ(world.cell[slotOf(rules, "A")].map, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].y, int16_t{3});
}

TEST(turn_自指父箱外侧是空地时普通离开) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "....W", ".W..W", "....W", "WWWWW"]}],
        "objects": [
            {"type": "parabox", "id": "p", "map": "m", "position": {"x": 3, "y": 2}, "target": "m"},
            {"type": "player", "id": "A", "map": "m", "position": {"x": 0, "y": 2}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::West, scratch);
    EXPECT_EQ(world.cell[slotOf(rules, "A")].map, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{2});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].y, int16_t{2});
}

TEST(turn_进入容器落到clone上时连推clone与箱子) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWWWW", "W.....W", "W.W....", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "map": "m",
             "position": {"x": 4, "y": 2}},
            {"type": "parabox", "id": "p", "map": "m",
             "position": {"x": 3, "y": 2}, "target": "m"},
            {"type": "box", "id": "O", "map": "m",
             "position": {"x": 5, "y": 2}},
            {"type": "clone", "id": "c", "of": "p", "map": "m",
             "position": {"x": 6, "y": 2}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::West, scratch);

    EXPECT_EQ(world.cell[slotOf(rules, "A")].map, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{6});
    EXPECT_EQ(world.cell[slotOf(rules, "c")].x, int16_t{5});
    EXPECT_EQ(world.cell[slotOf(rules, "O")].x, int16_t{4});
}

TEST(turn_进入容器落到clone上且链被墙挡住时进入epsilon) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWWWW", "W.....W", "WW..W..", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "map": "m",
             "position": {"x": 3, "y": 2}},
            {"type": "parabox", "id": "p", "map": "m",
             "position": {"x": 2, "y": 2}, "target": "m"},
            {"type": "box", "id": "O", "map": "m",
             "position": {"x": 5, "y": 2}},
            {"type": "clone", "id": "c", "of": "p", "map": "m",
             "position": {"x": 6, "y": 2}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::West, scratch);

    const int oracle = rules.oracleOf(0, true);
    EXPECT_TRUE(oracle >= 0);
    EXPECT_EQ(world.cell[slotOf(rules, "A")].map,
              static_cast<int16_t>(oracle));
}

TEST(turn_自指父箱不在边界时出口落回内部) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "a",
                  "tiles": [".....", ".....", ".....", ".....", "....."]}],
        "objects": [
            {"type": "player", "id": "A", "map": "a",
             "position": {"x": 4, "y": 1}},
            {"type": "parabox", "id": "pa", "map": "a",
             "position": {"x": 3, "y": 2}, "target": "a"}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);

    EXPECT_EQ(world.cell[slotOf(rules, "A")].map, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{4});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].y, int16_t{2});
}

TEST(turn_自指父箱在边界时出口进入infinity) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "a",
                  "tiles": [".....", ".....", ".....", ".....", "....."]}],
        "objects": [
            {"type": "player", "id": "A", "map": "a",
             "position": {"x": 4, "y": 1}},
            {"type": "parabox", "id": "pa", "map": "a",
             "position": {"x": 4, "y": 2}, "target": "a"}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);

    const int oracle = rules.oracleOf(0, false);
    EXPECT_TRUE(oracle >= 0);
    EXPECT_EQ(world.cell[slotOf(rules, "A")].map,
              static_cast<int16_t>(oracle));
}

TEST(turn_转移落点上的父箱可推时被推走) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": [".....", ".....", ".....", ".....", "..W.."]}],
        "objects": [
            {"type": "parabox", "id": "p", "map": "m",
             "position": {"x": 2, "y": 0}, "target": "m"},
            {"type": "clone", "id": "c", "of": "p", "map": "m",
             "position": {"x": 2, "y": 3}},
            {"type": "player", "id": "B", "map": "m",
             "position": {"x": 2, "y": 2}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::South, scratch);

    EXPECT_EQ(world.cell[slotOf(rules, "B")].map, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "B")].x, int16_t{2});
    EXPECT_EQ(world.cell[slotOf(rules, "B")].y, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "p")].y, int16_t{1});
}

TEST(turn_转移落点上的父箱被墙挡住时进入epsilon) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": [".....", "..W..", ".....", ".....", "..W.."]}],
        "objects": [
            {"type": "parabox", "id": "p", "map": "m",
             "position": {"x": 2, "y": 0}, "target": "m"},
            {"type": "clone", "id": "c", "of": "p", "map": "m",
             "position": {"x": 2, "y": 3}},
            {"type": "player", "id": "B", "map": "m",
             "position": {"x": 2, "y": 2}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::South, scratch);

    const int oracle = rules.oracleOf(0, true);
    EXPECT_TRUE(oracle >= 0);
    EXPECT_EQ(world.cell[slotOf(rules, "B")].map,
              static_cast<int16_t>(oracle));
}

TEST(turn_parabox可推时推它不进入) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m", "tiles": ["WWWWW", "WWWWW", "WA1.W", "WWWWW", "WWWWW"]},
            {"id": "t", "tiles": ["WWWWW", "WWWWW", ".....", "WWWWW", "WWWWW"]}
        ],
        "objects": [
            {"type": "player", "id": "A", "map": "m",
             "position": {"x": 1, "y": 2}},
            {"type": "parabox", "id": "1", "map": "m",
             "position": {"x": 2, "y": 2}, "target": "t"},
            {"type": "box", "id": "O", "map": "t",
             "position": {"x": 0, "y": 2}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);

    EXPECT_EQ(world.cell[slotOf(rules, "A")].map, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{2});
    EXPECT_EQ(world.cell[slotOf(rules, "1")].x, int16_t{3});
    EXPECT_EQ(world.cell[slotOf(rules, "O")].x, int16_t{0});
}

TEST(turn_parabox被墙挡住时进入并推开t里的箱子) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m", "tiles": ["WWWWW", "WWWWW", "WA1WW", "WWWWW", "WWWWW"]},
            {"id": "t", "tiles": ["WWWWW", "WWWWW", ".....", "WWWWW", "WWWWW"]}
        ],
        "objects": [
            {"type": "player", "id": "A", "map": "m",
             "position": {"x": 1, "y": 2}},
            {"type": "parabox", "id": "1", "map": "m",
             "position": {"x": 2, "y": 2}, "target": "t"},
            {"type": "box", "id": "O", "map": "t",
             "position": {"x": 0, "y": 2}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);

    EXPECT_EQ(world.cell[slotOf(rules, "A")].map, int16_t{1});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "1")].x, int16_t{2});
    EXPECT_EQ(world.cell[slotOf(rules, "O")].x, int16_t{1});
}

TEST(turn_parabox与t里的箱子都被挡住时全部不动) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m", "tiles": ["WWWWW", "WWWWW", "WA1WW", "WWWWW", "WWWWW"]},
            {"id": "t", "tiles": ["WWWWW", "WWWWW", ".W...", "WWWWW", "WWWWW"]}
        ],
        "objects": [
            {"type": "player", "id": "A", "map": "m",
             "position": {"x": 1, "y": 2}},
            {"type": "parabox", "id": "1", "map": "m",
             "position": {"x": 2, "y": 2}, "target": "t"},
            {"type": "box", "id": "O", "map": "t",
             "position": {"x": 0, "y": 2}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);

    EXPECT_EQ(world.cell[slotOf(rules, "A")].map, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{1});
    EXPECT_EQ(world.cell[slotOf(rules, "1")].x, int16_t{2});
    EXPECT_EQ(world.cell[slotOf(rules, "O")].x, int16_t{0});
}

TEST(turn_波前先消后复活继续推下游) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": [".......", ".......", ".......", ".......", "......."]}],
        "objects": [
            {"type": "player", "id": "A", "map": "m", "position": {"x": 1, "y": 2}},
            {"type": "box", "id": "B", "map": "m", "position": {"x": 2, "y": 2}},
            {"type": "box", "id": "C", "map": "m", "position": {"x": 3, "y": 2}},
            {"type": "player", "id": "D", "map": "m", "position": {"x": 4, "y": 2},
             "orientation": {"rotation": 2}},
            {"type": "player", "id": "E", "map": "m", "position": {"x": 2, "y": 1},
             "orientation": {"rotation": 1}},
            {"type": "box", "id": "F", "map": "m", "position": {"x": 2, "y": 3}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);

    EXPECT_EQ(world.cell[slotOf(rules, "B")].y, int16_t{3});
    EXPECT_EQ(world.cell[slotOf(rules, "F")].y, int16_t{4});
}

TEST(turn_进入旋转与镜像容器按内部方向推箱) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m", "tiles": ["WWWWW", "WWWWW", "W..WW", "WWWWW", "WWWWW"]},
            {"id": "t", "tiles": [".....", ".....", ".....", ".....", "....."]}
        ],
        "objects": [
            {"type": "player", "id": "A", "map": "m", "position": {"x": 1, "y": 2}},
            {"type": "parabox", "id": "P", "map": "m", "position": {"x": 2, "y": 2},
             "target": "t", "orientation": {"rotation": 1}},
            {"type": "box", "id": "B", "map": "t", "position": {"x": 2, "y": 0}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);

    EXPECT_EQ(world.cell[slotOf(rules, "A")].map, int16_t{1});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{2});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].y, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "B")].x, int16_t{2});
    EXPECT_EQ(world.cell[slotOf(rules, "B")].y, int16_t{1});
}

TEST(turn_连锁进入旋转容器不改写parabox朝向且key往返一致) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m", "tiles": ["WWWWW", "WWWWW", "W...W", "WWWWW", "WWWWW"]},
            {"id": "t1", "tiles": ["WWWWW", "WWWWW", ".W...", "WWWWW", "WWWWW"]},
            {"id": "t2", "tiles": [".....", ".....", ".....", ".....", "....."]},
            {"id": "t3", "tiles": [".....", ".....", ".....", ".....", "....."]}
        ],
        "objects": [
            {"type": "player", "id": "A", "map": "m", "position": {"x": 1, "y": 2}},
            {"type": "parabox", "id": "P2", "map": "m", "position": {"x": 2, "y": 2}, "target": "t3"},
            {"type": "parabox", "id": "P1", "map": "m", "position": {"x": 3, "y": 2}, "target": "t1"},
            {"type": "parabox", "id": "Q", "map": "t1", "position": {"x": 0, "y": 2},
             "target": "t2", "orientation": {"rotation": 1}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);

    const int p2 = slotOf(rules, "P2");
    EXPECT_EQ(world.cell[p2].map, int16_t{2});
    EXPECT_EQ(world.orient[p2], uint8_t{0});

    World roundtrip;
    unpackKey(rules, packKey(rules, world), roundtrip);
    EXPECT_EQ(roundtrip.orient[p2], world.orient[p2]);
}

TEST(turn_边界格走进受阻传送门不误退父箱) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m", "tiles": [".....", ".....", ".....", ".....", "....."]},
            {"id": "t", "tiles": [".W...", ".....", "....."]},
            {"id": "u", "tiles": ["WWWWW", "W...W", "WWWWW"]}
        ],
        "objects": [
            {"type": "parabox", "id": "P", "map": "m", "position": {"x": 2, "y": 2}, "target": "t"},
            {"type": "player", "id": "A", "map": "t", "position": {"x": 0, "y": 0}},
            {"type": "box", "id": "X", "map": "u", "position": {"x": 2, "y": 1}},
            {"type": "portal", "id": "pt",
             "a": {"mapId": "t", "position": {"x": 1, "y": 0}, "direction": "west"},
             "b": {"mapId": "u", "position": {"x": 2, "y": 2}, "direction": "north"}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);

    EXPECT_EQ(world.cell[slotOf(rules, "A")].map, int16_t{1});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].y, int16_t{0});
}

TEST(turn_retryBlockedMoves级联回滚转移推箱链) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m", "tiles": ["WWWWW", "WWWWW", "W..WW", "WWWWW", "WWWWW"]},
            {"id": "t", "tiles": ["WWWWW", ".W..W", "....W", ".W..W", "WWWWW"]}
        ],
        "objects": [
            {"type": "player", "id": "C", "map": "m", "position": {"x": 1, "y": 2}},
            {"type": "parabox", "id": "P", "map": "m", "position": {"x": 2, "y": 2}, "target": "t"},
            {"type": "player", "id": "A", "map": "t", "position": {"x": 0, "y": 1},
             "orientation": {"rotation": 1}},
            {"type": "conveyor", "id": "cvD", "map": "t", "position": {"x": 0, "y": 3},
             "entrance": "south", "exit": "north"},
            {"type": "box", "id": "D", "map": "t", "position": {"x": 0, "y": 3}},
            {"type": "box", "id": "B", "map": "t", "position": {"x": 0, "y": 2}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);

    EXPECT_EQ(world.cell[slotOf(rules, "C")].map, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "B")].x, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].y, int16_t{1});
}

TEST(turn_signalAll含未知信号源与core一致判关) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "map": "m", "position": {"x": 1, "y": 1}},
            {"type": "door", "id": "d", "map": "m", "position": {"x": 2, "y": 1},
             "signals": ["missing"], "signalMode": "all"}
        ],
        "conditions": []
    })");
    const World world = World::initial(rules);
    EXPECT_EQ((world.openDoors(rules) >> slotOf(rules, "d")) & 1, uint64_t{0});
}

TEST(turn_10_1原地自落与声明顺序无关) {
    const char *aBeforeB = R"({
        "maps": [
            {"id": "P", "tiles": [".........",".........",".........",".........",".........",".........",".........",".........","........."]},
            {"id": "Q", "tiles": [".......",".......",".......",".......",".......",".......","......."]}
        ],
        "objects": [
            {"type": "player", "id": "A", "map": "P", "position": {"x": 2, "y": 0}},
            {"type": "parabox", "id": "p", "map": "P", "position": {"x": 2, "y": 1}, "target": "P"},
            {"type": "parabox", "id": "q", "map": "P", "position": {"x": 2, "y": 2}, "target": "Q"},
            {"type": "player", "id": "B", "map": "Q", "position": {"x": 2, "y": 0}}
        ],
        "conditions": []
    })";
    const char *bBeforeA = R"({
        "maps": [
            {"id": "P", "tiles": [".........",".........",".........",".........",".........",".........",".........",".........","........."]},
            {"id": "Q", "tiles": [".......",".......",".......",".......",".......",".......","......."]}
        ],
        "objects": [
            {"type": "player", "id": "B", "map": "Q", "position": {"x": 2, "y": 0}},
            {"type": "parabox", "id": "q", "map": "P", "position": {"x": 2, "y": 2}, "target": "Q"},
            {"type": "parabox", "id": "p", "map": "P", "position": {"x": 2, "y": 1}, "target": "P"},
            {"type": "player", "id": "A", "map": "P", "position": {"x": 2, "y": 0}}
        ],
        "conditions": []
    })";

    for (const char *json : {aBeforeB, bBeforeA}) {
        const RuleSet rules = parseRules(json);
        World world = World::initial(rules);
        TurnScratch scratch;
        runTurn(rules, world, Direction::North, scratch);

        const int a = slotOf(rules, "A");
        const int b = slotOf(rules, "B");
        const int p = slotOf(rules, "p");
        EXPECT_EQ(world.cell[a].map, int16_t{0});
        EXPECT_EQ(world.cell[a].x, int16_t{2});
        EXPECT_EQ(world.cell[a].y, int16_t{0});
        EXPECT_EQ(world.cell[b].map, int16_t{0});
        EXPECT_EQ(world.cell[b].x, int16_t{4});
        EXPECT_EQ(world.cell[b].y, int16_t{8});
        EXPECT_EQ(world.cell[p].x, int16_t{2});
        EXPECT_EQ(world.cell[p].y, int16_t{1});
    }
}

TEST(turn_via沿推箱链传播且平地无via优先) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "P", "tiles": [".........",".........",".........",".........",".........",".........",".........",".........","........."]},
            {"id": "Q", "tiles": [".......",".......",".......",".......",".......",".......","......."]}
        ],
        "objects": [
            {"type": "player", "id": "A", "map": "P", "position": {"x": 1, "y": 0}, "orientation": {"rotation": 1}},
            {"type": "parabox", "id": "p", "map": "P", "position": {"x": 2, "y": 1}, "target": "P"},
            {"type": "parabox", "id": "q", "map": "P", "position": {"x": 2, "y": 2}, "target": "Q"},
            {"type": "player", "id": "B", "map": "Q", "position": {"x": 2, "y": 0}}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::North, scratch);

    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{2});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].y, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "p")].y, int16_t{1});
    EXPECT_EQ(world.cell[slotOf(rules, "B")].map, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "B")].x, int16_t{4});
    EXPECT_EQ(world.cell[slotOf(rules, "B")].y, int16_t{8});
}

TEST(turn_经中间箱子传递的前沿依赖) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m", "tiles": ["WWWWWWWWW", "WWWWWWW.W", "W....WWWW", "WWWWWWW.W", "WWWWWWWWW"]},
            {"id": "t1", "tiles": [".....", ".....", ".....", ".....", "....."]},
            {"id": "t2", "tiles": [".....", ".....", ".....", ".....", "....."]}
        ],
        "objects": [
            {"type": "player", "id": "A", "map": "m", "position": {"x": 1, "y": 2}},
            {"type": "parabox", "id": "p1", "map": "m", "position": {"x": 2, "y": 2}, "target": "t1"},
            {"type": "box", "id": "X", "map": "m", "position": {"x": 3, "y": 2}},
            {"type": "parabox", "id": "p2", "map": "m", "position": {"x": 4, "y": 2}, "target": "t2"}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);

    EXPECT_EQ(world.cell[slotOf(rules, "X")].map, int16_t{2});
    EXPECT_EQ(world.cell[slotOf(rules, "X")].x, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "p1")].map, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "p1")].x, int16_t{3});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].map, int16_t{0});
    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{2});
}

TEST(turn_离开落点在父图边界空地时停下不跳过) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "P", "tiles": [".........",".........",".........",".........",".........",".........",".........",".........","........."]},
            {"id": "Q", "tiles": [".......",".......",".......",".......",".......",".......","......."]}
        ],
        "objects": [
            {"type": "player", "id": "A", "map": "P", "position": {"x": 2, "y": 0}},
            {"type": "parabox", "id": "p", "map": "Q", "position": {"x": 2, "y": 1}, "target": "P"},
            {"type": "parabox", "id": "q", "map": "P", "position": {"x": 2, "y": 2}, "target": "Q"}
        ],
        "conditions": []
    })");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::North, scratch);

    const int a = slotOf(rules, "A");
    EXPECT_EQ(world.cell[a].map, int16_t{1});
    EXPECT_EQ(world.cell[a].x, int16_t{2});
    EXPECT_EQ(world.cell[a].y, int16_t{0});

    runTurn(rules, world, Direction::North, scratch);
    EXPECT_EQ(world.cell[a].map, int16_t{0});
    EXPECT_EQ(world.cell[a].x, int16_t{2});
    EXPECT_EQ(world.cell[a].y, int16_t{1});
}
