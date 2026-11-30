// SPDX-License-Identifier: MIT

#include "engine/world.h"
#include "harness.h"
#include "search/search.h"
#include "test-util.h"

#include <cstdint>
#include <iostream>
#include <string>

using namespace parallel;

namespace {

    /** 两个可互换箱子；需把一个推上压力板才能开门，最短解需要推箱 */
    RuleSet twoBoxRules() {
        return parseRules(R"({
            "maps": [{"id": "m", "tiles": [
                "WWWWWWWWW",
                "W.......W",
                "W.......W",
                "W.......W",
                "W.......W",
                "W.......W",
                "WWWW.WWWW",
                "W.......W",
                "WWWWWWWWW"
            ]}],
            "objects": [
                {"type": "player", "id": "A", "position": {"x": 4, "y": 4}},
                {"type": "box", "id": "O1", "position": {"x": 3, "y": 2}},
                {"type": "box", "id": "O2", "position": {"x": 5, "y": 2}},
                {"type": "plate", "id": "p", "position": {"x": 2, "y": 5}},
                {"type": "door", "id": "d", "position": {"x": 4, "y": 6},
                 "signals": ["p"]},
                {"type": "flag", "id": "f", "position": {"x": 4, "y": 7}}
            ],
            "conditions": [{"type": "match", "player": "A", "flag": "f"}]
        })");
    }

    /** 两箱跨地图；R 被 entity-cut 引用，不能进对称组 */
    RuleSet crossMapRules() {
        return parseRules(R"({
            "maps": [
                {"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W",
                                       "WWWWW"]},
                {"id": "t", "tiles": ["WWWWW", "W...W", "W...W", "W...W",
                                       "WWWWW"]}
            ],
            "objects": [
                {"type": "player", "id": "A", "map": "m",
                 "position": {"x": 1, "y": 1}},
                {"type": "box", "id": "O1", "map": "m",
                 "position": {"x": 2, "y": 1}},
                {"type": "box", "id": "O2", "map": "t",
                 "position": {"x": 1, "y": 1}},
                {"type": "box", "id": "R", "map": "m",
                 "position": {"x": 3, "y": 2}},
                {"type": "flag", "id": "f", "map": "m",
                 "position": {"x": 3, "y": 1}}
            ],
            "conditions": [
                {"type": "match", "player": "A", "flag": "f"},
                {"type": "entity-cut", "player": "R"}
            ]
        })");
    }

    /** 一箱被 match 引用，另一箱可互换 */
    RuleSet referencedBoxRules() {
        return parseRules(R"({
            "maps": [{"id": "m", "tiles": ["WWWWWWW", "W.....W", "W.....W",
                                            "W.....W", "WWWWWWW"]}],
            "objects": [
                {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
                {"type": "box", "id": "O1", "position": {"x": 3, "y": 2}},
                {"type": "box", "id": "O2", "position": {"x": 5, "y": 2}},
                {"type": "flag", "id": "f", "position": {"x": 1, "y": 3}}
            ],
            "conditions": [{"type": "match", "player": "O1", "flag": "f"}]
        })");
    }

    /** 长通道关卡：门口到旗的步数较多，搜索会推开箱子并产生交换态 */
    RuleSet longPathRules() {
        return parseRules(R"({
            "maps": [{"id": "m", "tiles": [
                "WWWWWWWWWWW",
                "W.........W",
                "W.........W",
                "W.........W",
                "W.........W",
                "W.........W",
                "W.........W",
                "WWWW.WWWWWW",
                "W.........W",
                "W.........W",
                "W.........W",
                "W....f....W",
                "WWWWWWWWWWW"
            ]}],
            "objects": [
                {"type": "player", "id": "A", "position": {"x": 5, "y": 5}},
                {"type": "box", "id": "O1", "position": {"x": 3, "y": 2}},
                {"type": "box", "id": "O2", "position": {"x": 6, "y": 2}},
                {"type": "plate", "id": "p", "position": {"x": 1, "y": 6}},
                {"type": "door", "id": "d", "position": {"x": 4, "y": 7},
                 "signals": ["p"]},
                {"type": "flag", "id": "f", "position": {"x": 5, "y": 11}}
            ],
            "conditions": [{"type": "match", "player": "A", "flag": "f"}]
        })");
    }

    Direction directionOf(char letter) {
        switch (letter) {
        case 'N':
            return Direction::North;
        case 'S':
            return Direction::South;
        case 'E':
            return Direction::East;
        case 'W':
            return Direction::West;
        default:
            return Direction::North;
        }
    }

    bool replaySolved(const RuleSet &rules, const World &start,
                      const std::string &moves) {
        World world = start;
        TurnScratch scratch;
        for (char letter : moves) {
            const TurnResult turn =
                runTurn(rules, world, directionOf(letter), scratch);
            if (turn.frames == 0)
                return false;
        }
        return isSolved(rules, world, false);
    }

} // namespace

TEST(symmetry_跨地图箱子同组且排除条件引用) {
    const RuleSet rules = crossMapRules();
    EXPECT_EQ(rules.boxSymmetrySlots.size(), size_t{2});
    EXPECT_EQ(rules.boxSymmetrySlots[0], slotOf(rules, "O1"));
    EXPECT_EQ(rules.boxSymmetrySlots[1], slotOf(rules, "O2"));
}

TEST(symmetry_被条件引用的箱子不进入对称组) {
    const RuleSet rules = referencedBoxRules();
    EXPECT_EQ(rules.boxSymmetrySlots.size(), size_t{1});
    EXPECT_EQ(rules.boxSymmetrySlots[0], slotOf(rules, "O2"));

    const RuleSet both = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWWWW", "W.....W", "W.....W",
                                        "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "box", "id": "O1", "position": {"x": 3, "y": 2}},
            {"type": "box", "id": "O2", "position": {"x": 5, "y": 2}},
            {"type": "flag", "id": "f", "position": {"x": 1, "y": 3}}
        ],
        "conditions": [
            {"type": "match", "player": "O1", "flag": "f"},
            {"type": "entity-cut", "player": "O2"}
        ]
    })");
    EXPECT_TRUE(both.boxSymmetrySlots.empty());
}

TEST(symmetry_交换箱子后规范化key相同) {
    const RuleSet rules = twoBoxRules();
    const int first = slotOf(rules, "O1");
    const int second = slotOf(rules, "O2");
    World base = World::initial(rules);
    World swapped = base;
    const Cell firstCell = swapped.cell[first];
    swapped.cell[first] = swapped.cell[second];
    swapped.cell[second] = firstCell;

    EXPECT_FALSE(packKey(rules, base) == packKey(rules, swapped));
    canonicalizeBoxSymmetry(rules, base);
    canonicalizeBoxSymmetry(rules, swapped);
    const Key canonical = packKey(rules, base);
    EXPECT_TRUE(canonical == packKey(rules, swapped));

    canonicalizeBoxSymmetry(rules, swapped);
    EXPECT_TRUE(canonical == packKey(rules, swapped));
}

TEST(symmetry_存活位参与规范化) {
    const RuleSet rules = twoBoxRules();
    const int first = slotOf(rules, "O1");
    const int second = slotOf(rules, "O2");
    const uint64_t firstBit = uint64_t{1} << static_cast<uint64_t>(first);
    const uint64_t secondBit = uint64_t{1} << static_cast<uint64_t>(second);

    World firstAlive = World::initial(rules);
    firstAlive.alive &= ~secondBit;

    World secondAlive = World::initial(rules);
    secondAlive.alive &= ~firstBit;
    secondAlive.cell[first] = secondAlive.cell[second];
    secondAlive.cell[second] = firstAlive.cell[first];

    EXPECT_FALSE(packKey(rules, firstAlive) == packKey(rules, secondAlive));
    canonicalizeBoxSymmetry(rules, firstAlive);
    canonicalizeBoxSymmetry(rules, secondAlive);
    const Key canonical = packKey(rules, firstAlive);
    EXPECT_TRUE(canonical == packKey(rules, secondAlive));

    World deadMoved = World::initial(rules);
    deadMoved.alive &= ~secondBit;
    deadMoved.cell[second].x = int16_t{1};
    deadMoved.cell[second].y = int16_t{1};
    canonicalizeBoxSymmetry(rules, deadMoved);
    EXPECT_TRUE(canonical == packKey(rules, deadMoved));
}

TEST(symmetry_cut地图上的箱子也参与规范化) {
    const RuleSet rules = crossMapRules();
    const int first = slotOf(rules, "O1");
    const int second = slotOf(rules, "O2");
    const int targetMap = rules.mapIndexById.at("t");

    World base = World::initial(rules);
    base.cut |= uint32_t{1} << static_cast<uint32_t>(targetMap);
    World swapped = base;
    const Cell firstCell = swapped.cell[first];
    swapped.cell[first] = swapped.cell[second];
    swapped.cell[second] = firstCell;

    EXPECT_FALSE(packKey(rules, base) == packKey(rules, swapped));
    canonicalizeBoxSymmetry(rules, base);
    canonicalizeBoxSymmetry(rules, swapped);
    EXPECT_TRUE(packKey(rules, base) == packKey(rules, swapped));
}

TEST(symmetry_引用箱子交换后不合并) {
    const RuleSet rules = referencedBoxRules();
    const int referenced = slotOf(rules, "O1");
    const int free = slotOf(rules, "O2");
    World base = World::initial(rules);
    World swapped = base;
    const Cell referencedCell = swapped.cell[referenced];
    swapped.cell[referenced] = swapped.cell[free];
    swapped.cell[free] = referencedCell;

    canonicalizeBoxSymmetry(rules, base);
    canonicalizeBoxSymmetry(rules, swapped);
    EXPECT_FALSE(packKey(rules, base) == packKey(rules, swapped));
}

TEST(symmetry_搜索最短长度不变且visited更少) {
    const RuleSet rules = longPathRules();
    Solver plain(rules);
    Solver symmetric(rules);
    SearchOptions off;
    off.maxDepth = 40;
    off.maxStates = 2000000;
    off.boxSymmetry = false;
    SearchOptions on = off;
    on.boxSymmetry = true;

    const SearchResult raw = plain.solve(off);
    const SearchResult merged = symmetric.solve(on);
    std::cout << "  symmetry: plain " << raw.length << "/" << raw.visited
              << "  merged " << merged.length << "/" << merged.visited << "\n";
    EXPECT_TRUE(raw.solved);
    EXPECT_TRUE(merged.solved);
    EXPECT_EQ(merged.length, raw.length);
    EXPECT_TRUE(merged.visited < raw.visited);
    EXPECT_TRUE(replaySolved(rules, World::initial(rules), merged.moves));
}

TEST(symmetry_从交换后的起始状态求解) {
    const RuleSet rules = longPathRules();
    const int first = slotOf(rules, "O1");
    const int second = slotOf(rules, "O2");
    World swapped = World::initial(rules);
    const Cell firstCell = swapped.cell[first];
    swapped.cell[first] = swapped.cell[second];
    swapped.cell[second] = firstCell;

    SearchOptions options;
    options.maxDepth = 40;
    options.maxStates = 2000000;
    options.boxSymmetry = true;

    Solver reference(rules);
    const SearchResult base = reference.solve(options);
    Solver solver(rules);
    const SearchResult result = solver.solveFrom(swapped, options);
    EXPECT_TRUE(result.solved);
    EXPECT_EQ(result.length, base.length);
    EXPECT_TRUE(replaySolved(rules, swapped, result.moves));
}

TEST(symmetry_全解枚举忽略对称开关) {
    const RuleSet rules = twoBoxRules();
    Solver solver(rules);
    SearchOptions off;
    off.boxSymmetry = false;
    SearchOptions on = off;
    on.boxSymmetry = true;

    const AllSolutionsResult raw = solver.solveAll(off);
    const AllSolutionsResult merged = solver.solveAll(on);
    EXPECT_TRUE(raw.solved);
    EXPECT_TRUE(merged.solved);
    EXPECT_EQ(merged.length, raw.length);
    EXPECT_EQ(merged.solutions.size(), raw.solutions.size());
    EXPECT_EQ(merged.truncated, raw.truncated);
    EXPECT_TRUE(merged.solutions == raw.solutions);
}
