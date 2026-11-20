#include "harness.h"
#include "level.h"
#include "rules.h"

#include <string>

#ifndef PARALLEL_REPO_ROOT
#define PARALLEL_REPO_ROOT "."
#endif

using parallel::LevelData;
using parallel::loadLevelFile;
using parallel::ObjectType;
using parallel::RuleSet;

namespace {

    std::string repoPath(const std::string &relative) {
        return std::string(PARALLEL_REPO_ROOT) + "/" + relative;
    }

} // namespace

TEST(level_加载1_1) {
    const LevelData level = loadLevelFile(repoPath("levels/1-1.json"));
    EXPECT_EQ(level.maps.size(), size_t{1});
    EXPECT_TRUE(level.maps[0].width % 2 == 1);
    EXPECT_FALSE(level.objects.empty());
    EXPECT_FALSE(level.conditions.empty());
}

TEST(level_规则含Oracle地图) {
    const LevelData level = loadLevelFile(repoPath("levels/1-1.json"));
    const RuleSet rules = RuleSet::fromLevel(level);
    EXPECT_EQ(rules.maps.size(), size_t{3});
    EXPECT_TRUE(rules.maps[0].oracle == false);
    EXPECT_TRUE(rules.maps[1].oracle);
    EXPECT_TRUE(rules.maps[2].oracle);
    EXPECT_EQ(rules.oracleOf(0, true), 1);
    EXPECT_EQ(rules.oracleOf(0, false), 2);
    EXPECT_EQ(rules.entityCount,
              static_cast<int>(level.objects.size()));
    EXPECT_EQ(rules.dynamicSlots.size(), size_t{1});
}

TEST(level_初始钥匙锁存) {
    const LevelData level = loadLevelFile(repoPath("levels/4-1.json"));
    const RuleSet rules = RuleSet::fromLevel(level);
    EXPECT_FALSE(rules.keySlots.empty());
    EXPECT_FALSE(rules.keyholeSlots.empty());
}

TEST(level_传送门展开) {
    const auto level = parallel::parseLevel(parallel::parseJson(R"({
        "maps": [{"id": "m", "tiles": ["WWWWWWW", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "portal", "id": "p1", "position": {"x": 1, "y": 0}, "pair": "p2"},
            {"type": "portal", "id": "p2", "position": {"x": 5, "y": 1}, "pair": "p1"}
        ],
        "conditions": []
    })"));
    EXPECT_EQ(level.portalUnits.size(), size_t{8});
    EXPECT_EQ(level.portalUnits[0].id, std::string("p1:north"));
    EXPECT_EQ(level.portalUnits[0].to.x, 5);
    EXPECT_EQ(level.portalUnits[0].to.y, 1);
    const RuleSet rules = RuleSet::fromLevel(level);
    EXPECT_EQ(rules.units.size(), size_t{8});
}
