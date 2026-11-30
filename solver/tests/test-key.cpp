// SPDX-License-Identifier: MIT

#include "engine/turn.h"
#include "harness.h"
#include "test-util.h"

using namespace parallel;

TEST(key_初始哈希与core一致) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
    const World world = World::initial(rules);
    EXPECT_EQ(debugStateHash(rules, world),
              std::string("A@1:1,3|A@o:0|B@1:1,9|B@o:0"));
}

TEST(key_打包解包往返) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/2-2.json");
    World world = World::initial(rules);
    const Key key = packKey(rules, world);
    World unpacked;
    unpackKey(rules, key, unpacked);
    EXPECT_EQ(debugStateHash(rules, world), debugStateHash(rules, unpacked));
    EXPECT_TRUE(key == packKey(rules, unpacked));
}

TEST(key_移动后往返) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);

    const Key key = packKey(rules, world);
    World unpacked;
    unpackKey(rules, key, unpacked);
    EXPECT_EQ(debugStateHash(rules, world), debugStateHash(rules, unpacked));
    EXPECT_TRUE(key == packKey(rules, unpacked));
    EXPECT_EQ(world.cell[slotOf(rules, "A")].x, int16_t{2});
}

TEST(key_不同本源不同key) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
    World world = World::initial(rules);
    const Key before = packKey(rules, world);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);
    const Key after = packKey(rules, world);
    EXPECT_FALSE(before == after);
}

namespace {

    RuleSet hashFixtureRules() {
        return parseRules(R"({
            "maps": [
                {"id": "m", "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"]},
                {"id": "t", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}
            ],
            "objects": [
                {"type": "player", "id": "A", "map": "m", "position": {"x": 1, "y": 2}},
                {"type": "box", "id": "B", "map": "m", "position": {"x": 2, "y": 2}},
                {"type": "switch", "id": "s", "map": "m", "position": {"x": 3, "y": 2}},
                {"type": "key", "id": "k", "map": "m", "position": {"x": 4, "y": 2}},
                {"type": "keyhole", "id": "h", "map": "t", "position": {"x": 1, "y": 1}, "key": "k"}
            ],
            "conditions": []
        })");
    }

} // namespace

// 新增 World 字段时，先判断它属于本源还是派生，并在这里补上变异断言
TEST(key_所有本源字段都进入key) {
    const RuleSet rules = hashFixtureRules();
    const World base = World::initial(rules);
    const Key baseKey = packKey(rules, base);
    const std::string baseHash = debugStateHash(rules, base);

    World moved = base;
    moved.cell[slotOf(rules, "B")].x += int16_t{1};
    const std::string movedHash = debugStateHash(rules, moved);
    EXPECT_FALSE(baseKey == packKey(rules, moved));
    EXPECT_NE(baseHash, movedHash);

    World turned = base;
    turned.orient[slotOf(rules, "A")] = 1;
    const std::string turnedHash = debugStateHash(rules, turned);
    EXPECT_FALSE(baseKey == packKey(rules, turned));
    EXPECT_NE(baseHash, turnedHash);

    World dead = base;
    dead.alive &=
        ~(uint64_t{1} << static_cast<uint64_t>(slotOf(rules, "B")));
    const std::string deadHash = debugStateHash(rules, dead);
    EXPECT_FALSE(baseKey == packKey(rules, dead));
    EXPECT_NE(baseHash, deadHash);

    World latched = base;
    latched.latch |=
        uint64_t{1} << static_cast<uint64_t>(slotOf(rules, "s"));
    const std::string latchedHash = debugStateHash(rules, latched);
    EXPECT_FALSE(baseKey == packKey(rules, latched));
    EXPECT_NE(baseHash, latchedHash);

    World cut = base;
    const int targetMap = rules.mapIndexById.at("t");
    cut.cut |= uint32_t{1} << static_cast<uint32_t>(targetMap);
    const std::string cutHash = debugStateHash(rules, cut);
    EXPECT_FALSE(baseKey == packKey(rules, cut));
    EXPECT_NE(baseHash, cutHash);
}

// latchedKeys 是由位置推导的缓存，不能影响状态同一性
TEST(key_派生锁存钥匙不入key) {
    const RuleSet rules = hashFixtureRules();
    const World base = World::initial(rules);
    World derived = base;
    derived.latchedKeys |=
        uint64_t{1} << static_cast<uint64_t>(slotOf(rules, "k"));
    EXPECT_TRUE(packKey(rules, base) == packKey(rules, derived));
    EXPECT_EQ(debugStateHash(rules, base), debugStateHash(rules, derived));
}
