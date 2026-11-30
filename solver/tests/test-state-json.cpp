// SPDX-License-Identifier: MIT

#include "cli/state-json.h"

#include "cli/session.h"
#include "engine/level.h"
#include "engine/world.h"
#include "harness.h"
#include "test-util.h"
#include "util/json.h"

#include <string>

using namespace parallel;

namespace {

    RuleSet reloadRules(const std::string &json) {
        return RuleSet::fromLevel(parseLevel(parseJson(json)));
    }

} // namespace

TEST(state_json_初始状态可回读) {
    const LevelData level = loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/5-5.json"));
    const RuleSet rules = RuleSet::fromLevel(level);
    const World world = World::initial(rules);
    const StateJsonResult snapshot = levelStateJson(level, rules, world, false);
    const RuleSet reloaded = reloadRules(snapshot.text);
    EXPECT_EQ(debugStateHash(rules, world),
              debugStateHash(reloaded, World::initial(reloaded)));
    EXPECT_EQ(reloaded.conditions.size(), rules.conditions.size());
}

TEST(state_json_移动后状态可回读) {
    const LevelData level = loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/5-5.json"));
    const RuleSet rules = RuleSet::fromLevel(level);
    GameSession session(rules);
    session.apply(Direction::North);
    const StateJsonResult snapshot =
        levelStateJson(level, rules, session.world(), false);
    const RuleSet reloaded = reloadRules(snapshot.text);
    EXPECT_EQ(debugStateHash(rules, session.world()),
              debugStateHash(reloaded, World::initial(reloaded)));
}

TEST(state_json_保留朝向) {
    const LevelData level = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1},
             "orientation": {"rotation": 1, "mirrored": true}}
        ],
        "conditions": []
    })"));
    const RuleSet rules = RuleSet::fromLevel(level);
    const World world = World::initial(rules);
    const StateJsonResult snapshot = levelStateJson(level, rules, world, false);
    const RuleSet reloaded = reloadRules(snapshot.text);
    EXPECT_EQ(debugStateHash(rules, world),
              debugStateHash(reloaded, World::initial(reloaded)));
    EXPECT_TRUE(snapshot.text.find("\"mirrored\":true") != std::string::npos);
}

TEST(state_json_开关锁存可回读) {
    const LevelData level = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "switch", "id": "s", "position": {"x": 2, "y": 1}}
        ],
        "conditions": []
    })"));
    const RuleSet rules = RuleSet::fromLevel(level);
    World world = World::initial(rules);
    const int switchSlot = slotOf(rules, "s");
    world.latch |= uint64_t{1} << static_cast<uint64_t>(switchSlot);
    const StateJsonResult snapshot = levelStateJson(level, rules, world, false);
    const RuleSet reloaded = reloadRules(snapshot.text);
    const World restored = World::initial(reloaded);
    EXPECT_TRUE(((restored.latch >> slotOf(reloaded, "s")) & 1) != 0);
    EXPECT_EQ(debugStateHash(rules, world), debugStateHash(reloaded, restored));
}

TEST(state_json_切图状态可回读) {
    const LevelData level = loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/1-1.json"));
    const RuleSet rules = RuleSet::fromLevel(level);
    World world = World::initial(rules);
    world.cut = 1;
    const StateJsonResult snapshot = levelStateJson(level, rules, world, false);
    const RuleSet reloaded = reloadRules(snapshot.text);
    const World restored = World::initial(reloaded);
    EXPECT_EQ(restored.cut, world.cut);
    EXPECT_EQ(debugStateHash(rules, world), debugStateHash(reloaded, restored));
}

TEST(state_json_looped与实体cut可回读) {
    const LevelData level = loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/1-1.json"));
    const RuleSet rules = RuleSet::fromLevel(level);
    World world = World::initial(rules);
    const int playerSlot = slotOf(rules, "A");
    world.alive &= ~(uint64_t{1} << static_cast<uint64_t>(playerSlot));
    const StateJsonResult snapshot =
        levelStateJson(level, rules, world, true);
    EXPECT_TRUE(snapshot.text.find("\"looped\": true") != std::string::npos);
    EXPECT_TRUE(snapshot.text.find("\"cut\":true") != std::string::npos);
    const LevelData parsed = parseLevel(parseJson(snapshot.text));
    EXPECT_TRUE(parsed.looped);
    const RuleSet reloaded = RuleSet::fromLevel(parsed);
    const World restored = World::initial(reloaded);
    EXPECT_EQ(debugStateHash(rules, world), debugStateHash(reloaded, restored));
}
