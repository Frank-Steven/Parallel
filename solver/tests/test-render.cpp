#include "cli/render.h"
#include "engine/turn.h"
#include "harness.h"
#include "test-util.h"

#include <string>

using namespace parallel;

namespace {

    bool has(const std::string &text, const std::string &needle) {
        return text.find(needle) != std::string::npos;
    }

    std::string renderInitial(const std::string &path, bool color = false,
                              bool legend = true) {
        const RuleSet rules =
            RuleSet::fromLevel(loadLevelFile(repoPath(path)));
        const World world = World::initial(rules);
        RenderOptions options;
        options.color = color;
        options.legend = legend;
        return renderWorld(rules, world, options);
    }

    std::string renderAscii(const std::string &path, bool wide = false) {
        const RuleSet rules =
            RuleSet::fromLevel(loadLevelFile(repoPath(path)));
        const World world = World::initial(rules);
        RenderOptions options;
        options.ascii = true;
        options.cellWidth = wide ? 5 : 1;
        options.cellHeight = wide ? 3 : 1;
        return renderWorld(rules, world, options);
    }

    bool pureAscii(const std::string &text) {
        for (unsigned char c : text) {
            if (c >= 0x80)
                return false;
        }
        return true;
    }

} // namespace

TEST(render_1_1初始棋盘) {
    const std::string text = renderInitial("solver/tests/fixtures/legacy-levels/1-1.json");
    EXPECT_TRUE(has(text, "[map 1 7×13]"));
    EXPECT_TRUE(has(text, "#######\n#.....#\n####.##\n#A....#\n##.####\n"
                          "#....x#\n#######\n#.....#\n####.##\n#B....#\n"
                          "##.####\n#....x#\n#######\n"));
    EXPECT_TRUE(has(text, "A 玩家 A @ 1(1,3) 朝北"));
    EXPECT_TRUE(has(text, "B 玩家 B @ 1(1,9) 朝北"));
    EXPECT_TRUE(has(text, "x 目标 a @ 1(5,5)"));
    EXPECT_TRUE(has(text, "x 目标 b @ 1(5,11)"));
    EXPECT_FALSE(has(text, "\x1b["));
}

TEST(render_1_2双角色与目标) {
    const std::string text = renderInitial("solver/tests/fixtures/legacy-levels/1-2.json");
    EXPECT_TRUE(has(text, "#A....#x#"));
    EXPECT_TRUE(has(text, "#x.....B#"));
    EXPECT_TRUE(has(text, "A 玩家 A @ 1(1,2) 朝北"));
    EXPECT_TRUE(has(text, "B 玩家 B @ 1(7,6) 朝北"));
    EXPECT_TRUE(has(text, "x 目标 a @ 1(7,2)"));
    EXPECT_TRUE(has(text, "x 目标 b @ 1(1,6)"));
}

TEST(render_3_6机关字形) {
    const std::string text = renderInitial("solver/tests/fixtures/legacy-levels/3-6.json");
    EXPECT_TRUE(has(text, "#.h..#....#"));
    EXPECT_TRUE(has(text, "#h.k.D..x.#"));
    EXPECT_TRUE(has(text, "#.k..#....#"));
    EXPECT_TRUE(has(text, "#....D..x.#"));
    EXPECT_TRUE(has(text, "A 玩家 A @ 1(3,5) 朝北"));
    EXPECT_TRUE(has(text, "B 玩家 B @ 1(1,4) 朝北"));
}

TEST(render_多parabox多地图) {
    const std::string text = renderInitial("solver/tests/levels/parabox-infinity.json");
    EXPECT_TRUE(has(text, "[map m 5×5 parent:q [2]]"));
    EXPECT_TRUE(has(text, "[map t 5×5 parent:p [1]]"));
    EXPECT_TRUE(has(text, ".1..."));
    EXPECT_TRUE(has(text, "A2..."));
    EXPECT_TRUE(has(text, "1 parabox p @ m(1,2) -> t"));
    EXPECT_TRUE(has(text, "2 parabox q @ t(1,2) -> m"));
    EXPECT_TRUE(has(text, "A 玩家 A @ t(0,2) 朝北"));
}

TEST(render_克隆字形) {
    const std::string text = renderInitial("solver/tests/levels/parabox-clone.json");
    EXPECT_TRUE(has(text, "1 parabox p @ m(2,2) -> t"));
    EXPECT_TRUE(has(text, "a 克隆 c @ m(4,2) of p -> t"));
}

TEST(render_固定装置实例ID) {
    const std::string text = renderInitial("solver/tests/fixtures/legacy-levels/4-4.json");
    EXPECT_TRUE(has(text, "s 开关 s1 @ 1(2,2)（关）"));
    EXPECT_TRUE(has(text, "h 钥匙孔 h1 @ 1(1,5)（未激活）"));
    EXPECT_TRUE(has(text, "_ 压力板 p1 @ 1(3,7)（未压）"));
    EXPECT_TRUE(has(text, "D 门 d1 @ 1(5,2)（关）"));
    EXPECT_TRUE(has(text, "D 门 d2 @ 1(5,6)（关）"));
}

TEST(render_灯实例ID) {
    const std::string text = renderInitial("solver/tests/fixtures/legacy-levels/3-7.json");
    EXPECT_TRUE(has(text, "l 灯 l1 @ 1(6,2)（灭）"));
}

TEST(render_配对颜色) {
    const std::string text = renderInitial("solver/tests/fixtures/legacy-levels/3-6.json", true);
    EXPECT_TRUE(has(text, "\x1b[31mA\x1b[0m 玩家 \x1b[31mA\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[31mx\x1b[0m 目标 \x1b[31ma\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[32mB\x1b[0m 玩家 \x1b[32mB\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[32mx\x1b[0m 目标 \x1b[32mb\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[33mk\x1b[0m 钥匙 \x1b[33mk1\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[33mh\x1b[0m 钥匙孔 \x1b[33mh1\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[34mk\x1b[0m 钥匙 \x1b[34mk2\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[34mh\x1b[0m 钥匙孔 \x1b[34mh2\x1b[0m"));
}

TEST(render_玩家与箱子共用归属色) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWWWWWW", "W.......W", "WWWWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "player", "id": "B", "position": {"x": 2, "y": 1}},
            {"type": "box", "id": "O1", "position": {"x": 3, "y": 1}},
            {"type": "box", "id": "O2", "position": {"x": 4, "y": 1}},
            {"type": "flag", "id": "a", "position": {"x": 6, "y": 1}},
            {"type": "flag", "id": "b", "position": {"x": 7, "y": 1}}
        ],
        "conditions": [
            {"type": "match", "player": "O1", "flag": "a"},
            {"type": "match", "player": "B", "flag": "b"}
        ]
    })");
    const std::vector<std::string_view> colors = entityColors(rules);
    const auto colorOf = [&](const std::string &id) {
        return colors[static_cast<size_t>(slotOf(rules, id))];
    };
    // 玩家先取色（含没有目标的玩家），有目标的箱子接在后面；
    // 实体与它的目标同色，无目标的箱子统一中性色。
    EXPECT_EQ(colorOf("A"), std::string_view("\x1b[31m"));
    EXPECT_EQ(colorOf("B"), std::string_view("\x1b[32m"));
    EXPECT_EQ(colorOf("b"), colorOf("B"));
    EXPECT_EQ(colorOf("O1"), std::string_view("\x1b[33m"));
    EXPECT_EQ(colorOf("a"), colorOf("O1"));
    EXPECT_EQ(colorOf("O2"), std::string_view("\x1b[90m"));

    RenderOptions compact;
    compact.color = true;
    compact.legend = false;
    const std::string compactText =
        renderWorld(rules, World::initial(rules), compact);
    EXPECT_TRUE(has(compactText, "\x1b[31mA\x1b[0m"));
    EXPECT_TRUE(has(compactText, "\x1b[32mB\x1b[0m"));
    EXPECT_TRUE(has(compactText, "\x1b[33mO\x1b[0m"));
    EXPECT_TRUE(has(compactText, "\x1b[90mO\x1b[0m"));
    EXPECT_TRUE(has(compactText, "\x1b[33mx\x1b[0m"));

    RenderOptions wide;
    wide.color = true;
    wide.legend = false;
    wide.cellWidth = 5;
    wide.cellHeight = 3;
    const std::string wideText =
        renderWorld(rules, World::initial(rules), wide);
    EXPECT_TRUE(has(wideText, "\x1b[33m|///|\x1b[0m"));
    EXPECT_TRUE(has(wideText, "\x1b[90m|///|\x1b[0m"));
    EXPECT_TRUE(has(wideText, "\x1b[33m| x |\x1b[0m"));
}

TEST(render_parabox与玩家箱子同池) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m", "tiles": ["WWWWWWW", "W.....W", "WWWWWWW"]},
            {"id": "t", "tiles": ["WWWWW", "W...W", "WWWWW"]}
        ],
        "objects": [
            {"type": "player", "id": "A", "map": "m",
             "position": {"x": 1, "y": 1}},
            {"type": "box", "id": "O1", "map": "m",
             "position": {"x": 2, "y": 1}},
            {"type": "parabox", "id": "p", "map": "m",
             "position": {"x": 3, "y": 1}, "target": "t"},
            {"type": "flag", "id": "a", "map": "m",
             "position": {"x": 5, "y": 1}},
            {"type": "flag", "id": "f", "map": "t",
             "position": {"x": 2, "y": 1}}
        ],
        "conditions": [
            {"type": "match", "player": "O1", "flag": "a"},
            {"type": "match", "player": "p", "flag": "f"}
        ]
    })");
    const std::vector<std::string_view> colors = entityColors(rules);
    const auto colorOf = [&](const std::string &id) {
        return colors[static_cast<size_t>(slotOf(rules, id))];
    };
    // parabox 接在玩家与有目标的箱子之后，同样从归属色池取色；
    // parabox 也可以是 match 的主体，它的目标与它同色。
    EXPECT_EQ(colorOf("A"), std::string_view("\x1b[31m"));
    EXPECT_EQ(colorOf("O1"), std::string_view("\x1b[32m"));
    EXPECT_EQ(colorOf("a"), colorOf("O1"));
    EXPECT_EQ(colorOf("p"), std::string_view("\x1b[33m"));
    EXPECT_EQ(colorOf("f"), colorOf("p"));
}

TEST(render_parabox目标图墙体同色) {
    const std::string text =
        renderInitial("solver/tests/levels/door-cut-parabox.json", true, false);
    // 目标图 t 的父箱是 p，墙体与 parabox 同色
    EXPECT_TRUE(has(text, "parent:\x1b[32mp\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[32m#\x1b[0m"));
    // 无 parabox 父箱的源图 m：墙保持不着色
    const size_t source = text.find("[map m");
    const size_t target = text.find("[map t");
    EXPECT_TRUE(source != std::string::npos && target != std::string::npos);
    const std::string sourceText = text.substr(source, target - source);
    EXPECT_TRUE(sourceText.find("#####") != std::string::npos);
    EXPECT_FALSE(has(sourceText, "\x1b[32m#\x1b[0m"));

    // 宽格同样：目标图整行墙用父箱色
    const RuleSet rules = RuleSet::fromLevel(
        loadLevelFile(repoPath("solver/tests/levels/door-cut-parabox.json")));
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    options.color = true;
    options.legend = false;
    const std::string wideText =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(wideText, "\x1b[32m#####\x1b[0m"));
}

TEST(render_关联信息) {
    const std::string text = renderInitial("solver/tests/fixtures/legacy-levels/3-7.json");
    EXPECT_TRUE(has(text, "关联:"));
    EXPECT_TRUE(has(text, "钥匙 k1 -> 钥匙孔 h1（未激活）"));
    EXPECT_TRUE(has(text, "门 d1 <- h1, p1（全部，当前关）"));
    EXPECT_TRUE(has(text, "灯 l1 <- h1（任一，当前灭）"));
    EXPECT_TRUE(has(text, "条件: A -> a, B -> b"));
}

TEST(render_传送门关联) {
    const std::string text = renderInitial("solver/tests/fixtures/legacy-levels/4-5.json");
    EXPECT_TRUE(has(text, "传送门 p1 (1): 1(5,2) west <-> 1(5,4) east"));
    EXPECT_TRUE(has(text, "传送门 p2 (2): 1(5,4) west <-> 1(5,2) east"));
}

TEST(render_宽格基础) {
    const RuleSet rules = RuleSet::fromLevel(
        loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/1-1.json")));
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "+-^-+"));
    EXPECT_TRUE(has(text, "|[A]|"));
    EXPECT_TRUE(has(text, "+---+"));
    EXPECT_TRUE(has(text, ".   ."));
}

TEST(render_宽格箱子钥匙) {
    const RuleSet rules = RuleSet::fromLevel(
        loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/4-4.json")));
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "|///|"));
    EXPECT_TRUE(has(text, "+   +"));
    EXPECT_TRUE(has(text, "  k  "));
}

TEST(render_宽格条件主体箱子颜色) {
    const RuleSet rules = RuleSet::fromLevel(
        loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/4-7.json")));
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    options.color = true;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    // 玩家先占 31/32，箱子与它的目标共用第三个归属色
    EXPECT_TRUE(has(text, "\x1b[31m|[A]|\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[32m|[B]|\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[33m|///|\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[33m| x |\x1b[0m"));
}

TEST(render_宽格压力板) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 2, "y": 1}},
            {"type": "plate", "id": "p", "position": {"x": 2, "y": 1}}
        ],
        "conditions": []
    })");
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "|[A]|"));
    EXPECT_TRUE(has(text, "+===+"));
}

TEST(render_宽格钥匙压板) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "plate", "id": "p", "position": {"x": 2, "y": 1}},
            {"type": "key", "id": "k", "position": {"x": 2, "y": 1}}
        ],
        "conditions": []
    })");
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "  k  "));
    EXPECT_TRUE(has(text, "+===+"));
}

TEST(render_宽格镜像) {
    const RuleSet rules = RuleSet::fromLevel(
        loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/1-3.json")));
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "+-^m+"));
    EXPECT_TRUE(has(text, "镜像"));
}

TEST(render_宽格clone) {
    const RuleSet rules = RuleSet::fromLevel(
        loadLevelFile(repoPath("solver/tests/levels/parabox-clone.json")));
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "+c^-+"));
    EXPECT_TRUE(has(text, "|[1]|"));
}

TEST(render_宽格传送带直行) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "WW.WW", "WWWWW"]}],
        "objects": [
            {"type": "conveyor", "id": "C1", "position": {"x": 2, "y": 1},
             "entrance": "north", "exit": "south"}
        ],
        "conditions": []
    })");
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "+-v-+"));
    EXPECT_TRUE(has(text, "| v |"));
}

TEST(render_宽格传送带转弯) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "WW.WW", "WWWWW"]}],
        "objects": [
            {"type": "conveyor", "id": "C1", "position": {"x": 2, "y": 1},
             "entrance": "north", "exit": "west"}
        ],
        "conditions": []
    })");
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "+-v-+"));
    EXPECT_TRUE(has(text, "< / |"));
    EXPECT_TRUE(has(text, "+---+"));
}

TEST(render_传送带实例显隐) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "WW.WW", "WWWWW"]}],
        "objects": [
            {"type": "conveyor", "id": "C1", "position": {"x": 2, "y": 1},
             "entrance": "west", "exit": "east"}
        ],
        "conditions": []
    })");
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string shown =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(shown, "传送带 C1 @ m(2,1)（入口 west → 出口 east）"));
    options.conveyorDetails = false;
    const std::string hidden =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(!has(hidden, "传送带 C1"));
}

TEST(render_宽格传送门) {
    const RuleSet rules = RuleSet::fromLevel(
        loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/4-5.json")));
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "|###|"));
    EXPECT_TRUE(has(text, "传送门 p1 (1):"));
    EXPECT_TRUE(has(text, "传送门 p2 (2):"));
}

TEST(render_窄格传送门墙颜色) {
    const std::string text = renderInitial("solver/tests/fixtures/legacy-levels/4-5.json", true);
    EXPECT_TRUE(has(text, "\x1b[97m@"));
    EXPECT_FALSE(has(text, "\x1b[97m#"));
}

TEST(render_窄格传送门在墙上显示at) {
    const std::string text = renderInitial("solver/tests/fixtures/legacy-levels/4-5.json");
    EXPECT_TRUE(has(text, "@"));
}

TEST(render_父箱视图上色) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWW", "....W", ".W..W", "....W", "WWWWW"]}],
        "objects": [
            {"type": "parabox", "id": "p", "map": "m",
             "position": {"x": 0, "y": 2}, "target": "m"},
            {"type": "clone", "id": "pc", "of": "p", "map": "m",
             "position": {"x": 3, "y": 3}},
            {"type": "player", "id": "A", "map": "m",
             "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "fa", "map": "m",
             "position": {"x": 3, "y": 1}},
            {"type": "flag", "id": "fb", "map": "oracle:m:epsilon",
             "position": {"x": 1, "y": 1}}
        ],
        "conditions": []
    })");
    RenderOptions options;
    options.color = true;
    options.legend = false;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "parent:\x1b[32mp\x1b[0m \x1b[32m[1]\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[32m#\x1b[0m"));
}

TEST(render_宽格父箱墙与Oracle标识) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWW", "....W", ".W..W", "....W", "WWWWW"]}],
        "objects": [
            {"type": "parabox", "id": "p", "map": "m",
             "position": {"x": 0, "y": 2}, "target": "m"},
            {"type": "clone", "id": "pc", "of": "p", "map": "m",
             "position": {"x": 3, "y": 3}},
            {"type": "player", "id": "A", "map": "m",
             "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "fa", "map": "m",
             "position": {"x": 3, "y": 1}},
            {"type": "flag", "id": "fb", "map": "oracle:m:epsilon",
             "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "fc", "map": "oracle:m:infinity",
             "position": {"x": 3, "y": 3}}
        ],
        "conditions": []
    })");
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    options.color = true;
    options.legend = false;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "\x1b[32m#eps#\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[32m#[1]#\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[32m#inf#\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[32m#####\x1b[0m"));
}

TEST(render_宽格开门与压力板) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "plate", "id": "p", "position": {"x": 1, "y": 1}},
            {"type": "door", "id": "d", "position": {"x": 3, "y": 1}, "signals": ["p"]}
        ],
        "conditions": []
    })");
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "|[A]|"));
    EXPECT_TRUE(has(text, "+===+"));
    EXPECT_TRUE(has(text, "  d  "));
}

TEST(render_宽格钥匙孔激活) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "key", "id": "k", "position": {"x": 2, "y": 1}},
            {"type": "keyhole", "id": "h", "position": {"x": 2, "y": 1}, "key": "k"}
        ],
        "conditions": []
    })");
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "|[H]|"));
}

TEST(render_只有地图) {
    const RuleSet rules = RuleSet::fromLevel(
        loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/3-6.json")));
    RenderOptions options;
    options.legend = false;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "[map 1"));
    EXPECT_FALSE(has(text, "图例:"));
    EXPECT_FALSE(has(text, "A 玩家"));
    EXPECT_FALSE(has(text, "关联:"));
}

TEST(render_只有详情) {
    const RuleSet rules = RuleSet::fromLevel(
        loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/3-6.json")));
    RenderOptions options;
    options.showMap = false;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_FALSE(has(text, "[map "));
    EXPECT_TRUE(has(text, "图例:"));
    EXPECT_TRUE(has(text, "A 玩家"));
    EXPECT_TRUE(has(text, "关联:"));
}

TEST(render_单地图过滤) {
    const RuleSet rules = RuleSet::fromLevel(
        loadLevelFile(repoPath("solver/tests/levels/parabox-enter.json")));
    const auto map = rules.mapIndexById.find("m");
    EXPECT_TRUE(map != rules.mapIndexById.end());
    RenderOptions options;
    options.mapFilter = map->second;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "[map m 7×7]"));
    EXPECT_FALSE(has(text, "[map t"));
    EXPECT_TRUE(has(text, "A 玩家 A @ m(1,2) 朝北"));
    EXPECT_FALSE(has(text, "O 箱子 B @ t(3,2)"));
}

TEST(render_切图标注) {
    const RuleSet rules = RuleSet::fromLevel(
        loadLevelFile(repoPath("solver/tests/levels/door-cut-parabox.json")));
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::North, scratch);
    const std::string text = renderWorld(rules, world, RenderOptions{});
    EXPECT_TRUE(has(text, "[map t 5×5 parent:p [1] (cut)]"));
    EXPECT_FALSE(has(text, "parabox p"));
}

TEST(render_跳过空神谕地图) {
    const std::string text =
        renderInitial("solver/tests/levels/parabox-enter.json");
    EXPECT_FALSE(has(text, "[oracle"));
    EXPECT_TRUE(has(text, "[map m 7×7]"));
    EXPECT_TRUE(has(text, "[map t 5×5 parent:p [1]]"));
}

TEST(render_颜色开关) {
    const std::string plain = renderInitial("solver/tests/fixtures/legacy-levels/1-1.json", false);
    const std::string colored = renderInitial("solver/tests/fixtures/legacy-levels/1-1.json", true);
    EXPECT_FALSE(has(plain, "\x1b["));
    EXPECT_TRUE(has(colored, "\x1b["));
}

TEST(render_新条件文本) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W",
                                   "WWWWW"]},
            {"id": "t", "tiles": ["WWWWW", "W...W", "WWWWW"]}
        ],
        "objects": [
            {"type": "player", "id": "A", "map": "m",
             "position": {"x": 1, "y": 1}},
            {"type": "lamp", "id": "l", "map": "m",
             "position": {"x": 2, "y": 1}, "signals": ["s"]},
            {"type": "switch", "id": "s", "map": "m",
             "position": {"x": 3, "y": 1}},
            {"type": "box", "id": "b", "map": "m",
             "position": {"x": 1, "y": 2}},
            {"type": "parabox", "id": "p", "map": "m",
             "position": {"x": 2, "y": 2}, "target": "m"}
        ],
        "conditions": [
            {"type": "enter-oracle", "player": "A", "source": "m",
             "kind": "epsilon"},
            {"type": "lamps", "on": ["l"]},
            {"type": "map-cut", "map": "t"},
            {"type": "entity-cut", "player": "b"},
            {"type": "self-contain", "player": "p"},
            {"type": "loop"}
        ]
    })");
    const std::string text =
        renderWorld(rules, World::initial(rules), RenderOptions{});
    EXPECT_TRUE(has(text, "A -> oracle:m:epsilon"));
    EXPECT_TRUE(has(text, "灯 l 亮"));
    EXPECT_TRUE(has(text, "切地图 t"));
    EXPECT_TRUE(has(text, "b 被切"));
    EXPECT_TRUE(has(text, "p 在自己空间"));
    EXPECT_TRUE(has(text, "构造循环"));
}

TEST(render_宽格目标压板) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "f", "position": {"x": 2, "y": 1}},
            {"type": "plate", "id": "p", "position": {"x": 2, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "f"}]
    })");
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "| x |"));
    EXPECT_TRUE(has(text, "+___+"));
}

TEST(render_宽格目标传送带) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "f", "position": {"x": 2, "y": 1}},
            {"type": "conveyor", "id": "c", "position": {"x": 2, "y": 1},
             "entrance": "north", "exit": "south"}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "f"}]
    })");
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "+-v-+"));
    EXPECT_TRUE(has(text, "| v |"));
    EXPECT_TRUE(has(text, "+xv-+"));
    EXPECT_TRUE(!has(text, "+_v_+"));
}

TEST(render_宽格压力板静态重合) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "plate", "id": "p1", "position": {"x": 1, "y": 1}},
            {"type": "switch", "id": "s", "position": {"x": 1, "y": 1}},
            {"type": "plate", "id": "p2", "position": {"x": 2, "y": 1}},
            {"type": "conveyor", "id": "c", "position": {"x": 2, "y": 1},
             "entrance": "north", "exit": "south"}
        ],
        "conditions": []
    })");
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string text =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(text, "| s |"));
    EXPECT_TRUE(has(text, "+___+"));
    EXPECT_TRUE(has(text, "+-v-+"));
    EXPECT_TRUE(has(text, "+_v_+"));
}

TEST(render_宽格压力板单独与激活) {
    const RuleSet alone = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "plate", "id": "p", "position": {"x": 2, "y": 1}}
        ],
        "conditions": []
    })");
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    const std::string plateText =
        renderWorld(alone, World::initial(alone), options);
    EXPECT_TRUE(has(plateText, "| _ |"));
    EXPECT_TRUE(has(plateText, "+___+"));

    const RuleSet pressed = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "plate", "id": "p", "position": {"x": 2, "y": 1}},
            {"type": "box", "id": "b", "position": {"x": 2, "y": 1}}
        ],
        "conditions": []
    })");
    const std::string pressedText =
        renderWorld(pressed, World::initial(pressed), options);
    EXPECT_TRUE(has(pressedText, "|///|"));
    EXPECT_TRUE(has(pressedText, "+===+"));
}

TEST(render_压力板身份颜色) {
    const RuleSet alone = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "plate", "id": "p", "position": {"x": 2, "y": 1}}
        ],
        "conditions": []
    })");
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;
    options.color = true;
    const std::string aloneText =
        renderWorld(alone, World::initial(alone), options);
    EXPECT_TRUE(has(aloneText, "\x1b[31m| _ |"));
    EXPECT_TRUE(has(aloneText, "\x1b[31m+___+"));
    EXPECT_TRUE(has(aloneText, "\x1b[31m_\x1b[0m 压力板"));

    RenderOptions compact;
    compact.color = true;
    const std::string compactText =
        renderWorld(alone, World::initial(alone), compact);
    EXPECT_TRUE(has(compactText, "\x1b[31m_"));

    // 同一关两块压力板各取一色；压住只改字形（_ -> =），不改身份色
    const RuleSet twoPlates = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "plate", "id": "p1", "position": {"x": 1, "y": 1}},
            {"type": "plate", "id": "p2", "position": {"x": 2, "y": 1}},
            {"type": "box", "id": "b", "position": {"x": 2, "y": 1}}
        ],
        "conditions": []
    })");
    const std::string twoText =
        renderWorld(twoPlates, World::initial(twoPlates), options);
    EXPECT_TRUE(has(twoText, "\x1b[31m| _ |"));
    EXPECT_TRUE(has(twoText, "\x1b[31m+___+"));
    EXPECT_TRUE(has(twoText, "\x1b[32m=\x1b[0m"));
    EXPECT_TRUE(!has(twoText, "\x1b[32m+\x1b[0m"));

    const RuleSet pressed = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "plate", "id": "p", "position": {"x": 2, "y": 1}},
            {"type": "box", "id": "b", "position": {"x": 2, "y": 1}}
        ],
        "conditions": []
    })");
    const std::string pressedText =
        renderWorld(pressed, World::initial(pressed), options);
    EXPECT_TRUE(has(pressedText, "\x1b[31m=\x1b[0m"));
    EXPECT_TRUE(!has(pressedText, "\x1b[31m+"));
    EXPECT_TRUE(has(pressedText, "\x1b[31m=\x1b[0m 压力板"));

    const RuleSet flag = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "f", "position": {"x": 2, "y": 1}},
            {"type": "plate", "id": "p", "position": {"x": 2, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "f"}]
    })");
    const std::string flagText =
        renderWorld(flag, World::initial(flag), options);
    EXPECT_TRUE(has(flagText, "\x1b[31m| x |"));
    EXPECT_TRUE(has(flagText, "\x1b[32m_\x1b[0m"));
    EXPECT_TRUE(has(flagText, "\x1b[31m+\x1b[0m"));
    EXPECT_TRUE(!has(flagText, "\x1b[32m+"));

    const RuleSet conveyor = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "plate", "id": "p", "position": {"x": 2, "y": 1}},
            {"type": "conveyor", "id": "c", "position": {"x": 2, "y": 1},
             "entrance": "north", "exit": "south"}
        ],
        "conditions": []
    })");
    const std::string conveyorText =
        renderWorld(conveyor, World::initial(conveyor), options);
    EXPECT_TRUE(has(conveyorText, "\x1b[31m_\x1b[0m"));
    EXPECT_TRUE(!has(conveyorText, "\x1b[31mv"));
    EXPECT_TRUE(!has(conveyorText, "\x1b[31m+"));
}

TEST(render_门与压力板独立配色) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W",
                            "WWWWWWW"]}],
        "objects": [
            {"type": "door", "id": "d1", "position": {"x": 2, "y": 1},
             "signals": ["s"]},
            {"type": "door", "id": "d2", "position": {"x": 3, "y": 1},
             "signals": ["s"]},
            {"type": "plate", "id": "p1", "position": {"x": 1, "y": 2}},
            {"type": "plate", "id": "p2", "position": {"x": 2, "y": 2}},
            {"type": "switch", "id": "s", "position": {"x": 3, "y": 2}}
        ],
        "conditions": []
    })");
    const std::vector<std::string_view> colors = entityColors(rules);
    const auto colorOf = [&](const std::string &id) {
        return colors[static_cast<size_t>(slotOf(rules, id))];
    };
    EXPECT_FALSE(colorOf("d1").empty());
    EXPECT_FALSE(colorOf("d2").empty());
    EXPECT_NE(colorOf("d1"), colorOf("d2"));
    EXPECT_FALSE(colorOf("p1").empty());
    EXPECT_FALSE(colorOf("p2").empty());
    EXPECT_NE(colorOf("p1"), colorOf("p2"));

    RenderOptions options;
    options.color = true;
    options.legend = false;
    const std::string board =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(board, "\x1b[31mD\x1b[0m"));
    EXPECT_TRUE(has(board, "\x1b[32mD\x1b[0m"));
    EXPECT_TRUE(has(board, "\x1b[33m_\x1b[0m"));
    EXPECT_TRUE(has(board, "\x1b[34m_\x1b[0m"));

    // 详情沿用它：实例行首字形带身份色（关联里的 id 见 render_关联信息着色）
    options.legend = true;
    const std::string details =
        renderWorld(rules, World::initial(rules), options);
    EXPECT_TRUE(has(details, "\x1b[31mD\x1b[0m 门 \x1b[31md1\x1b[0m"));
    EXPECT_TRUE(has(details, "\x1b[32mD\x1b[0m 门 \x1b[32md2\x1b[0m"));
    EXPECT_TRUE(has(details, "\x1b[33m_\x1b[0m 压力板 \x1b[33mp1\x1b[0m"));
    EXPECT_TRUE(has(details, "\x1b[34m_\x1b[0m 压力板 \x1b[34mp2\x1b[0m"));
}

TEST(render_无目标箱子同色与装置独立配色) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W",
                            "W.....W", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "box", "id": "b1", "position": {"x": 1, "y": 1}},
            {"type": "box", "id": "b2", "position": {"x": 2, "y": 1}},
            {"type": "switch", "id": "s1", "position": {"x": 1, "y": 3}},
            {"type": "switch", "id": "s2", "position": {"x": 2, "y": 3}},
            {"type": "conveyor", "id": "c1", "position": {"x": 1, "y": 5},
             "entrance": "north", "exit": "south"},
            {"type": "conveyor", "id": "c2", "position": {"x": 2, "y": 5},
             "entrance": "north", "exit": "south"}
        ],
        "conditions": []
    })");
    const std::vector<std::string_view> colors = entityColors(rules);
    const auto colorOf = [&](const std::string &id) {
        return colors[static_cast<size_t>(slotOf(rules, id))];
    };
    for (const char *id : {"b1", "b2", "s1", "s2"})
        EXPECT_FALSE(colorOf(id).empty());
    // 没有目标的箱子共用中性色，不占归属色
    EXPECT_EQ(colorOf("b1"), colorOf("b2"));
    EXPECT_EQ(colorOf("b1"), std::string_view("\x1b[90m"));
    EXPECT_NE(colorOf("s1"), colorOf("s2"));
    // 传送带保持不上色
    EXPECT_TRUE(colorOf("c1").empty());
    EXPECT_TRUE(colorOf("c2").empty());

    RenderOptions compact;
    compact.color = true;
    compact.legend = false;
    const std::string compactText =
        renderWorld(rules, World::initial(rules), compact);
    EXPECT_TRUE(has(compactText, "\x1b[90mO\x1b[0m"));
    EXPECT_TRUE(has(compactText, "\x1b[31ms\x1b[0m"));
    EXPECT_TRUE(has(compactText, "\x1b[32ms\x1b[0m"));
    EXPECT_TRUE(has(compactText, "#vv...#"));

    RenderOptions wide;
    wide.color = true;
    wide.legend = false;
    wide.cellWidth = 5;
    wide.cellHeight = 3;
    const std::string wideText =
        renderWorld(rules, World::initial(rules), wide);
    EXPECT_TRUE(has(wideText, "\x1b[90m|///|\x1b[0m"));
    EXPECT_TRUE(has(wideText, "\x1b[31m| s |\x1b[0m"));
    EXPECT_TRUE(has(wideText, "\x1b[32m| s |\x1b[0m"));
    EXPECT_TRUE(!has(wideText, "\x1b[35m| v |"));
    EXPECT_TRUE(!has(wideText, "\x1b[36m| v |"));
    EXPECT_TRUE(has(wideText, "| v || v |"));

    // 详情/图例沿用同一套颜色；传送带行保持原样
    RenderOptions details;
    details.color = true;
    const std::string detailsText =
        renderWorld(rules, World::initial(rules), details);
    EXPECT_TRUE(has(detailsText, "\x1b[90mO\x1b[0m 箱子 \x1b[90mb1\x1b[0m"));
    EXPECT_TRUE(has(detailsText, "\x1b[31ms\x1b[0m 开关 \x1b[31ms1\x1b[0m"));
    EXPECT_TRUE(has(detailsText, "\nv 传送带 c1"));
}

TEST(render_宽格重叠角标) {
    RenderOptions options;
    options.cellWidth = 5;
    options.cellHeight = 3;

    const RuleSet conveyor = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "box", "id": "b", "position": {"x": 2, "y": 1}},
            {"type": "conveyor", "id": "c", "position": {"x": 2, "y": 1},
             "entrance": "north", "exit": "south"}
        ],
        "conditions": []
    })");
    const std::string conveyorText =
        renderWorld(conveyor, World::initial(conveyor), options);
    EXPECT_TRUE(has(conveyorText, "+--~+"));

    const RuleSet plateConveyor = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "box", "id": "b", "position": {"x": 2, "y": 1}},
            {"type": "plate", "id": "p", "position": {"x": 2, "y": 1}},
            {"type": "conveyor", "id": "c", "position": {"x": 2, "y": 1},
             "entrance": "north", "exit": "south"}
        ],
        "conditions": []
    })");
    const std::string plateConveyorText =
        renderWorld(plateConveyor, World::initial(plateConveyor), options);
    EXPECT_TRUE(has(plateConveyorText, "+==~+"));

    EXPECT_TRUE(has(conveyorText, "~ 传送带(重叠)"));

    const RuleSet doorBox = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "box", "id": "b", "position": {"x": 2, "y": 1}},
            {"type": "door", "id": "d", "position": {"x": 2, "y": 1},
             "signals": ["p2"]},
            {"type": "plate", "id": "p2", "position": {"x": 1, "y": 1}},
            {"type": "box", "id": "b2", "position": {"x": 1, "y": 1}}
        ],
        "conditions": []
    })");
    const std::string doorBoxText =
        renderWorld(doorBox, World::initial(doorBox), options);
    EXPECT_TRUE(has(doorBoxText, "+d--+"));

    const RuleSet switchConveyor = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "box", "id": "b", "position": {"x": 2, "y": 1}},
            {"type": "switch", "id": "s", "position": {"x": 2, "y": 1}},
            {"type": "conveyor", "id": "c", "position": {"x": 2, "y": 1},
             "entrance": "north", "exit": "south"}
        ],
        "conditions": []
    })");
    const std::string switchConveyorText =
        renderWorld(switchConveyor, World::initial(switchConveyor), options);
    EXPECT_TRUE(has(switchConveyorText, "+s-~+"));

    const RuleSet switchBox = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "box", "id": "b", "position": {"x": 2, "y": 1}},
            {"type": "switch", "id": "s", "position": {"x": 2, "y": 1}}
        ],
        "conditions": []
    })");
    const std::string switchText =
        renderWorld(switchBox, World::initial(switchBox), options);
    EXPECT_TRUE(has(switchText, "+s--+"));
}

TEST(render_关联信息着色) {
    const std::string text = renderInitial("solver/tests/fixtures/legacy-levels/3-7.json", true);
    EXPECT_TRUE(has(text, "\x1b[33mk1\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[33mh1\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[34mp1\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[36md1\x1b[0m"));
    EXPECT_TRUE(has(text, "条件: \x1b[31mA\x1b[0m"));
    EXPECT_TRUE(has(text, "条件: \x1b[31mA\x1b[0m -> \x1b[31ma\x1b[0m"));
    EXPECT_TRUE(has(text, "\x1b[32mB\x1b[0m -> \x1b[32mb\x1b[0m"));

    const std::string portals = renderInitial("solver/tests/fixtures/legacy-levels/4-5.json", true);
    EXPECT_TRUE(has(portals, "\x1b[31mp1\x1b[0m (1):"));
    EXPECT_TRUE(has(portals, "\x1b[32mp2\x1b[0m (2):"));
}

TEST(render_ascii英文图例与关联) {
    const std::string text = renderAscii("solver/tests/fixtures/legacy-levels/3-7.json");
    EXPECT_TRUE(has(text, "[map 1 11x9]"));
    EXPECT_TRUE(has(text, "A player A @ 1(2,4) facing N"));
    EXPECT_TRUE(has(text, "k key k1 @ 1(3,2)"));
    EXPECT_TRUE(has(text, "h keyhole h1 @ 1(1,2) (inactive)"));
    EXPECT_TRUE(has(text, "D door d1 @ 1(5,4) (closed)"));
    EXPECT_TRUE(has(text, "legend: # wall  @ portal(wall)"));
    EXPECT_TRUE(has(text, "relations:"));
    EXPECT_TRUE(has(text, "key k1 -> keyhole h1 (inactive)"));
    EXPECT_TRUE(has(text, "door d1 <- h1, p1 (all, now closed)"));
    EXPECT_TRUE(has(text, "lamp l1 <- h1 (any, now off)"));
    EXPECT_TRUE(has(text, "conditions: A -> a, B -> b"));
    EXPECT_TRUE(pureAscii(text));
}

TEST(render_ascii宽格与传送带详情) {
    const std::string wide = renderAscii("solver/tests/fixtures/legacy-levels/5-5.json", true);
    EXPECT_TRUE(has(wide, "[map m 5x5 parent:p [1]]"));
    EXPECT_TRUE(has(wide, "[oracle m:epsilon 5x5]"));
    EXPECT_TRUE(has(wide, "parabox p @ m(0,2) -> m"));
    EXPECT_TRUE(has(wide, "x target fb @ oracle:m:epsilon(1,1)"));
    EXPECT_TRUE(pureAscii(wide));

    const std::string conveyors = renderAscii("solver/tests/fixtures/legacy-levels/2-1.json");
    EXPECT_TRUE(has(conveyors, "(in: west -> out: east)"));
    EXPECT_TRUE(pureAscii(conveyors));
}

TEST(render_parent标题着色) {
    const std::string text = renderInitial("solver/tests/fixtures/legacy-levels/5-1.json", true);
    EXPECT_TRUE(has(text, "parent:\x1b["));
    EXPECT_TRUE(has(text, "parent:"));
}

TEST(render_灯条件与颜色) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "switch", "id": "s", "position": {"x": 2, "y": 2}},
            {"type": "lamp", "id": "l1", "position": {"x": 1, "y": 1},
             "signals": ["s"]},
            {"type": "lamp", "id": "l2", "position": {"x": 2, "y": 1},
             "signals": ["s"]},
            {"type": "lamp", "id": "l3", "position": {"x": 3, "y": 1},
             "signals": ["s"]}
        ],
        "conditions": [{"type": "lamps", "on": ["l1", "l2"],
                        "off": ["l3"]}]
    })");
    const World world = World::initial(rules);
    const std::vector<std::string_view> colors = entityColors(rules);
    EXPECT_FALSE(colors[static_cast<size_t>(slotOf(rules, "l1"))].empty());
    EXPECT_FALSE(colors[static_cast<size_t>(slotOf(rules, "l2"))].empty());
    EXPECT_FALSE(colors[static_cast<size_t>(slotOf(rules, "l3"))].empty());

    RenderOptions options;
    options.ascii = true;
    options.showMap = false;
    options.legend = true;
    const std::string text = renderWorld(rules, world, options);
    EXPECT_TRUE(has(text,
                    "conditions: lamp l1 on, lamp l2 on, lamp l3 off"));

    options.color = true;
    const std::string colored = renderWorld(rules, world, options);
    EXPECT_TRUE(colored.find("\x1b[") != std::string::npos);
}

TEST(render_详情显示parabox朝向) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-1.json");
    const World world = World::initial(rules);
    RenderOptions options;
    options.ascii = true;
    options.legend = true;
    const std::string text = renderWorld(rules, world, options);
    EXPECT_TRUE(has(text, "parabox p"));
    EXPECT_TRUE(has(text, "facing N"));
}
