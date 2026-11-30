// SPDX-License-Identifier: MIT

#include "engine/level.h"
#include "engine/rules.h"
#include "harness.h"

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
    const LevelData level = loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/1-1.json"));
    EXPECT_EQ(level.maps.size(), size_t{1});
    EXPECT_TRUE(level.maps[0].width % 2 == 1);
    EXPECT_FALSE(level.objects.empty());
    EXPECT_FALSE(level.conditions.empty());
}

TEST(level_规则含Oracle地图) {
    const LevelData level = loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/1-1.json"));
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
    const LevelData level = loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/3-6.json"));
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

TEST(level_占格对象不能叠格) {
    bool threw = false;
    try {
        parallel::parseLevel(parallel::parseJson(R"({
            "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
            "objects": [
                {"type": "box", "id": "b1", "position": {"x": 1, "y": 1}},
                {"type": "box", "id": "b2", "position": {"x": 1, "y": 1}}
            ],
            "conditions": []
        })"));
    } catch (const std::runtime_error &) {
        threw = true;
    }
    EXPECT_TRUE(threw);

    const auto level = parallel::parseLevel(parallel::parseJson(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "box", "id": "b", "position": {"x": 1, "y": 1}},
            {"type": "plate", "id": "p", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "f", "position": {"x": 1, "y": 1}}
        ],
        "conditions": []
    })"));
    EXPECT_EQ(level.objects.size(), size_t{3});

    const auto latchedKey = parallel::parseLevel(parallel::parseJson(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "key", "id": "k", "position": {"x": 1, "y": 1}},
            {"type": "keyhole", "id": "h", "position": {"x": 1, "y": 1},
             "key": "k"}
        ],
        "conditions": []
    })"));
    EXPECT_EQ(latchedKey.objects.size(), size_t{3});
}

TEST(level_解析校验收口) {
    const auto throws = [](const std::string &json) {
        try {
            parallel::parseLevel(parallel::parseJson(json));
        } catch (const std::runtime_error &) {
            return true;
        }
        return false;
    };

    EXPECT_TRUE(throws(R"({
        "maps": [
            {"id": "m", "tiles": ["WWW", "W.W", "WWW"]},
            {"id": "m", "tiles": ["WWW", "W.W", "WWW"]}
        ],
        "objects": [],
        "conditions": []
    })"));

    EXPECT_TRUE(throws(R"({
        "maps": [{"id": "m", "tiles": ["WWW", "W.W", "WWW"]}],
        "objects": [{"type": "switch", "id": "s", "position": {"x": 0, "y": 1}}],
        "conditions": []
    })"));

    EXPECT_TRUE(throws(R"({
        "maps": [{"id": "m", "tiles": ["###", "#.#", "###"]}],
        "objects": [{"type": "switch", "id": "s", "position": {"x": 0, "y": 1}}],
        "conditions": []
    })"));

    EXPECT_TRUE(throws(R"({
        "maps": [{"id": "m", "tiles": ["WWW", "W.W", "WWW"]}],
        "objects": [{"type": "player", "id": "A", "position": {"x": 1.5, "y": 1}}],
        "conditions": []
    })"));

    EXPECT_TRUE(throws(R"({
        "maps": [{"id": "m", "tiles": ["WWW", "W.W", "WWW"]}],
        "objects": [{"type": "player", "id": "A", "position": {"x": 1, "y": 1},
                     "orientation": {"rotation": 4}}],
        "conditions": []
    })"));

    EXPECT_TRUE(throws(R"({
        "maps": [{"id": "m", "tiles": [".....", ".....", "....."]}],
        "objects": [{"type": "portal", "id": "p",
                     "a": {"position": {"x": 1, "y": 1}, "direction": "west"},
                     "b": {"position": {"x": 3, "y": 1}, "direction": "east"}}],
        "conditions": []
    })"));

    EXPECT_TRUE(throws(R"({
        "maps": [{"id": "m", "tiles": ["W....", "..WW.", "....."]}],
        "objects": [{"type": "portal", "id": "p",
                     "a": {"position": {"x": 2, "y": 1}, "direction": "east"},
                     "b": {"position": {"x": 0, "y": 0}, "direction": "south"}}],
        "conditions": []
    })"));

    const auto level = parallel::parseLevel(parallel::parseJson(R"({
        "maps": [
            {"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]},
            {"id": "n", "tiles": ["#####", "#...#", "#####"]}
        ],
        "objects": [{"type": "portal", "id": "p",
                     "a": {"mapId": "m", "position": {"x": 0, "y": 1}, "direction": "east"},
                     "b": {"mapId": "n", "position": {"x": 4, "y": 1}, "direction": "west"}}],
        "conditions": []
    })"));
    EXPECT_EQ(level.portalPairs.size(), size_t{1});

    const auto hashLevel = parallel::parseLevel(parallel::parseJson(R"({
        "maps": [{"id": "m", "tiles": ["###", "#.#", "###"]}],
        "objects": [],
        "conditions": []
    })"));
    const RuleSet hashRules = RuleSet::fromLevel(hashLevel);
    EXPECT_EQ(hashRules.maps[0].blocked[0], 1);
    EXPECT_EQ(hashRules.maps[0].blocked[4], 0);
}

TEST(level_新通关条件解析) {
    const auto level = parallel::parseLevel(parallel::parseJson(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "lamp", "id": "l1", "position": {"x": 2, "y": 1},
             "signals": ["s"]},
            {"type": "switch", "id": "s", "position": {"x": 3, "y": 1}},
            {"type": "box", "id": "b", "position": {"x": 1, "y": 2}},
            {"type": "parabox", "id": "p", "position": {"x": 2, "y": 2},
             "target": "m"}
        ],
        "conditions": [
            {"type": "enter-oracle", "player": "A", "source": "m",
             "kind": "epsilon"},
            {"type": "lamps", "on": ["l1"]},
            {"type": "map-cut", "map": "m"},
            {"type": "entity-cut", "player": "b"},
            {"type": "self-contain", "player": "p"},
            {"type": "loop"}
        ]
    })"));
    EXPECT_EQ(level.conditions.size(), size_t{6});
    EXPECT_TRUE(level.conditions[0].type ==
                parallel::WinConditionType::EnterOracle);
    EXPECT_TRUE(level.conditions[0].oracleEpsilon);
    EXPECT_TRUE(level.conditions[1].type ==
                parallel::WinConditionType::Lamps);
    EXPECT_EQ(level.conditions[1].on.size(), size_t{1});
    EXPECT_TRUE(level.conditions[2].type ==
                parallel::WinConditionType::MapCut);
    EXPECT_TRUE(level.conditions[3].type ==
                parallel::WinConditionType::EntityCut);
    EXPECT_TRUE(level.conditions[4].type ==
                parallel::WinConditionType::SelfContain);
    EXPECT_TRUE(level.conditions[5].type ==
                parallel::WinConditionType::Loop);

    const RuleSet rules = RuleSet::fromLevel(level);
    EXPECT_TRUE(rules.hasLoopCondition);
    EXPECT_EQ(rules.conditions.size(), size_t{6});
    EXPECT_EQ(rules.conditions[0].mapIndex, 0);
    EXPECT_EQ(rules.conditions[1].lampStates.size(), size_t{1});
    EXPECT_TRUE(rules.conditions[1].lampStates[0].second);
    EXPECT_EQ(rules.conditions[2].mapIndex, 0);
}

TEST(level_新通关条件引用校验) {
    const auto throws = [](const std::string &conditions) {
        const std::string json =
            R"({"maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
                "objects": [
                    {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
                    {"type": "lamp", "id": "l1", "position": {"x": 2, "y": 1},
                     "signals": ["s"]},
                    {"type": "switch", "id": "s", "position": {"x": 3, "y": 1}},
                    {"type": "clone", "id": "pc", "of": "p",
                     "position": {"x": 1, "y": 2}},
                    {"type": "parabox", "id": "p", "position": {"x": 2, "y": 2},
                     "target": "m"}
                ],
                "conditions": )" +
            conditions + "}";
        try {
            parallel::parseLevel(parallel::parseJson(json));
            return false;
        } catch (const std::runtime_error &) {
            return true;
        }
    };
    EXPECT_TRUE(throws(R"([{"type": "enter-oracle", "player": "A",
                             "source": "oracle:m:epsilon", "kind": "epsilon"}])"));
    EXPECT_TRUE(throws(R"([{"type": "enter-oracle", "player": "A",
                             "source": "m", "kind": "both"}])"));
    EXPECT_TRUE(throws(R"([{"type": "lamps"}])"));
    EXPECT_TRUE(throws(R"([{"type": "lamps", "on": ["A"]}])"));
    EXPECT_TRUE(throws(R"([{"type": "lamps", "on": ["l1"], "off": ["l1"]}])"));
    EXPECT_TRUE(throws(R"([{"type": "map-cut", "map": "nope"}])"));
    EXPECT_TRUE(throws(R"([{"type": "entity-cut", "player": "nope"}])"));
    EXPECT_TRUE(throws(R"([{"type": "self-contain", "player": "pc"}])"));
    EXPECT_TRUE(throws(R"([{"type": "bogus"}])"));
}

TEST(level_新通关条件边界) {
    const auto level = parallel::parseLevel(parallel::parseJson(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "lamp", "id": "l", "position": {"x": 2, "y": 1},
             "signals": ["s"]},
            {"type": "switch", "id": "s", "position": {"x": 3, "y": 1}}
        ],
        "conditions": [
            {"type": "enter-oracle", "player": "A", "source": "m",
             "kind": "infinity"},
            {"type": "lamps", "off": ["l"]},
            {"type": "map-cut", "map": "oracle:m:epsilon"}
        ]
    })"));
    EXPECT_FALSE(level.conditions[0].oracleEpsilon);
    EXPECT_EQ(level.conditions[1].off.size(), size_t{1});

    const RuleSet rules = RuleSet::fromLevel(level);
    auto oracle = rules.mapIndexById.find("oracle:m:epsilon");
    EXPECT_TRUE(oracle != rules.mapIndexById.end());
    EXPECT_EQ(rules.conditions[2].mapIndex, oracle->second);
}

TEST(level_新通关条件缺少字段) {
    const auto throws = [](const std::string &condition) {
        const std::string json =
            R"({"maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
                "objects": [{"type": "player", "id": "A",
                             "position": {"x": 1, "y": 1}}],
                "conditions": )" +
            condition + "}";
        try {
            parallel::parseLevel(parallel::parseJson(json));
            return false;
        } catch (const std::runtime_error &) {
            return true;
        }
    };
    EXPECT_TRUE(throws(
        R"([{"type": "enter-oracle", "player": "A", "source": "m"}])"));
    EXPECT_TRUE(throws(
        R"([{"type": "enter-oracle", "player": "A", "kind": "epsilon"}])"));
    EXPECT_TRUE(throws(
        R"([{"type": "enter-oracle", "source": "m", "kind": "epsilon"}])"));
    EXPECT_TRUE(throws(R"([{"type": "map-cut", "map": ""}])"));
    EXPECT_TRUE(throws(R"([{"type": "self-contain"}])"));
    EXPECT_TRUE(throws(R"([{"type": "entity-cut"}])"));
}

TEST(level_门内静态机关校验) {
    const auto throws = [](const std::string &objects) {
        const std::string json =
            R"({"maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
                "objects": )" +
            objects + R"(, "conditions": []})";
        try {
            parallel::parseLevel(parallel::parseJson(json));
            return false;
        } catch (const std::runtime_error &) {
            return true;
        }
    };
    EXPECT_TRUE(throws(R"([
        {"type": "switch", "id": "s", "position": {"x": 3, "y": 3}},
        {"type": "door", "id": "d", "position": {"x": 2, "y": 2},
         "signals": ["s"]},
        {"type": "conveyor", "id": "c", "position": {"x": 2, "y": 2},
         "entrance": "north", "exit": "south"}
    ])"));
    EXPECT_TRUE(throws(R"([
        {"type": "switch", "id": "s", "position": {"x": 3, "y": 3}},
        {"type": "door", "id": "d", "position": {"x": 2, "y": 2},
         "signals": ["s"]},
        {"type": "plate", "id": "p", "position": {"x": 2, "y": 2}}
    ])"));
    EXPECT_TRUE(throws(R"([
        {"type": "switch", "id": "s", "position": {"x": 2, "y": 2}},
        {"type": "door", "id": "d", "position": {"x": 2, "y": 2},
         "signals": ["s"]}
    ])"));
    EXPECT_TRUE(throws(R"([
        {"type": "switch", "id": "s", "position": {"x": 3, "y": 3}},
        {"type": "door", "id": "d", "position": {"x": 2, "y": 2},
         "signals": ["s"]},
        {"type": "lamp", "id": "l", "position": {"x": 2, "y": 2},
         "signals": ["s"]}
    ])"));
    EXPECT_TRUE(throws(R"([
        {"type": "switch", "id": "s", "position": {"x": 3, "y": 3}},
        {"type": "door", "id": "d1", "position": {"x": 2, "y": 2},
         "signals": ["s"]},
        {"type": "door", "id": "d2", "position": {"x": 2, "y": 2},
         "signals": ["s"]}
    ])"));

    EXPECT_FALSE(throws(R"([
        {"type": "switch", "id": "s", "position": {"x": 3, "y": 3}},
        {"type": "door", "id": "d", "position": {"x": 2, "y": 2},
         "signals": ["s"]}
    ])"));
    EXPECT_FALSE(throws(R"([
        {"type": "switch", "id": "s", "position": {"x": 3, "y": 3}},
        {"type": "door", "id": "d", "position": {"x": 2, "y": 2},
         "signals": ["s"]},
        {"type": "flag", "id": "f", "position": {"x": 2, "y": 2}}
    ])"));
    EXPECT_FALSE(throws(R"([
        {"type": "switch", "id": "s", "position": {"x": 3, "y": 3}},
        {"type": "door", "id": "d", "position": {"x": 2, "y": 2},
         "signals": ["s"]},
        {"type": "box", "id": "b", "position": {"x": 2, "y": 2}}
    ])"));
    EXPECT_FALSE(throws(R"([
        {"type": "switch", "id": "s", "position": {"x": 3, "y": 3}},
        {"type": "door", "id": "d", "position": {"x": 2, "y": 2},
         "signals": ["s"]},
        {"type": "key", "id": "k", "position": {"x": 1, "y": 1}},
        {"type": "keyhole", "id": "h", "position": {"x": 2, "y": 2},
         "key": "k"}
    ])"));
}
