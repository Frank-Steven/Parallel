#include "harness.h"
#include "test-util.h"
#include "engine/turn.h"

using namespace parallel;

TEST(key_初始哈希与core一致) {
    const RuleSet rules = loadRepoRules("levels/1-1.json");
    const World world = World::initial(rules);
    EXPECT_EQ(debugStateHash(rules, world),
              std::string("A@1:1,3|A@o:0|B@1:1,9|B@o:0"));
}

TEST(key_打包解包往返) {
    const RuleSet rules = loadRepoRules("levels/2-2.json");
    World world = World::initial(rules);
    const Key key = packKey(rules, world);
    World unpacked;
    unpackKey(rules, key, unpacked);
    EXPECT_EQ(debugStateHash(rules, world), debugStateHash(rules, unpacked));
    EXPECT_TRUE(key == packKey(rules, unpacked));
}

TEST(key_移动后往返) {
    const RuleSet rules = loadRepoRules("levels/1-1.json");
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
    const RuleSet rules = loadRepoRules("levels/1-1.json");
    World world = World::initial(rules);
    const Key before = packKey(rules, world);
    TurnScratch scratch;
    runTurn(rules, world, Direction::East, scratch);
    const Key after = packKey(rules, world);
    EXPECT_FALSE(before == after);
}
