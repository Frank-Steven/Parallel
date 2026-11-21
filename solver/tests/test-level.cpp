#include "harness.h"
#include "engine/level.h"
#include "engine/rules.h"

#include <stdexcept>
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
    EXPECT_EQ(rules.dynamicSlots.size(), size_t{2});
}

TEST(level_初始钥匙锁存) {
    const LevelData level = loadLevelFile(repoPath("levels/3-6.json"));
    const RuleSet rules = RuleSet::fromLevel(level);
    EXPECT_FALSE(rules.keySlots.empty());
    EXPECT_FALSE(rules.keyholeSlots.empty());
}

TEST(level_传送门双向) {
    const auto level = parallel::parseLevel(parallel::parseJson(R"({
        "maps": [{"id": "m", "tiles": ["WWWWWWW", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "portal", "id": "p1",
             "a": {"position": {"x": 1, "y": 0}, "direction": "south"},
             "b": {"position": {"x": 5, "y": 0}, "direction": "south"}}
        ],
        "conditions": []
    })"));
    EXPECT_EQ(level.portalPairs.size(), size_t{1});
    EXPECT_EQ(level.portalPairs[0].id, std::string("p1"));
    EXPECT_EQ(level.portalPairs[0].a.mapId, std::string("m"));
    EXPECT_EQ(level.portalPairs[0].a.x, 1);
    EXPECT_EQ(level.portalPairs[0].b.x, 5);

    const RuleSet rules = RuleSet::fromLevel(level);
    EXPECT_EQ(rules.portalLinks.size(), size_t{2});
    EXPECT_EQ(rules.portalExit(parallel::Cell{0, 1, 0}, parallel::Direction::North),
              0);
    EXPECT_EQ(rules.portalLinks[0].toX, 5);
    EXPECT_EQ(rules.portalExit(parallel::Cell{0, 5, 0}, parallel::Direction::North),
              1);
    EXPECT_EQ(rules.portalLinks[1].toX, 1);
}

TEST(level_传送门表面唯一) {
    bool threw = false;
    try {
        parallel::parseLevel(parallel::parseJson(R"({
            "maps": [{"id": "m", "tiles": ["WWWWWWW", "W.....W", "WWWWWWW"]}],
            "objects": [
                {"type": "portal", "id": "p1",
                 "a": {"position": {"x": 1, "y": 0}, "direction": "south"},
                 "b": {"position": {"x": 5, "y": 0}, "direction": "south"}},
                {"type": "portal", "id": "p2",
                 "a": {"position": {"x": 1, "y": 0}, "direction": "south"},
                 "b": {"position": {"x": 3, "y": 0}, "direction": "south"}}
            ],
            "conditions": []
        })"));
    } catch (const std::runtime_error &) {
        threw = true;
    }
    EXPECT_TRUE(threw);
}
