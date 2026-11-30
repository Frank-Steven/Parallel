// SPDX-License-Identifier: MIT

#include "cli/tui/frame.h"

#include "harness.h"
#include "test-util.h"

#include <string>
#include <vector>

using namespace parallel;
using namespace parallel::tui;

namespace {

    bool has(const std::string &text, const std::string &needle) {
        return text.find(needle) != std::string::npos;
    }

    bool pureAscii(const std::string &text) {
        for (unsigned char byte : text) {
            if (byte >= 0x80)
                return false;
        }
        return true;
    }

    void expectFrameShape(const Frame &frame, int cols, int rows) {
        EXPECT_EQ(frame.lines.size(), static_cast<size_t>(rows));
        for (const std::string &line : frame.lines) {
            EXPECT_EQ(displayWidth(line), cols);
            EXPECT_TRUE(line.find('\n') == std::string::npos);
            EXPECT_TRUE(line.find('\r') == std::string::npos);
        }
    }

    ViewState asciiView() {
        ViewState state;
        state.ascii = true;
        state.levelName = "5-5.json";
        state.steps = 3;
        state.undoCount = 1;
        state.hint = "off (h)";
        state.keyHelp = "Tab map  m details";
        return state;
    }

} // namespace

TEST(tui_显示宽度) {
    EXPECT_EQ(displayWidth(""), 0);
    EXPECT_EQ(displayWidth("abc"), 3);
    EXPECT_EQ(displayWidth("中文"), 4);
    EXPECT_EQ(displayWidth("a中b"), 4);
    EXPECT_EQ(displayWidth("\x1b[31mabc\x1b[0m"), 3);
    EXPECT_EQ(displayWidth("\x1b[1;31m中\x1b[0m"), 2);
}

TEST(tui_行宽截断与补白) {
    EXPECT_EQ(fitLine("abcdef", 3), std::string("abc"));
    EXPECT_EQ(fitLine("abc", 5), std::string("abc  "));
    EXPECT_EQ(fitLine("中文字", 4), std::string("中文"));
    EXPECT_EQ(fitLine("", 3), std::string("   "));

    const std::string styled =
        fitLine("\x1b[31mabcdef\x1b[0m", 3);
    EXPECT_EQ(displayWidth(styled), 3);
    EXPECT_TRUE(has(styled, "\x1b[31mabc"));
    EXPECT_TRUE(has(styled, "\x1b[0m"));
}

TEST(tui_文本折行) {
    const std::vector<std::string> plain = wrapText("abcdef", 3);
    EXPECT_EQ(plain.size(), size_t{2});
    EXPECT_EQ(plain[0], std::string("abc"));
    EXPECT_EQ(plain[1], std::string("def"));

    const std::vector<std::string> cjk = wrapText("中文字", 4);
    EXPECT_EQ(cjk.size(), size_t{2});
    EXPECT_EQ(cjk[0], std::string("中文"));
    EXPECT_EQ(cjk[1], std::string("字"));

    EXPECT_EQ(wrapText("abc", 5).size(), size_t{1});
}

TEST(tui_帧在宽终端包含侧栏与全部地图) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-5.json");
    const World world = World::initial(rules);
    const ViewState state = asciiView();
    const Frame frame = composeFrame(rules, world, state, 120, 32);
    expectFrameShape(frame, 120, 32);
    EXPECT_TRUE(has(frame.lines[0], "parallel"));
    EXPECT_TRUE(has(frame.lines[0], "step 3"));
    EXPECT_TRUE(has(frame.lines[0], "undo 1"));
    EXPECT_TRUE(has(frame.lines[0], "[compact]"));
    const std::string text = [&frame] {
        std::string joined;
        for (const std::string &line : frame.lines)
            joined += line + "\n";
        return joined;
    }();
    EXPECT_TRUE(has(text, "[map m 5x5 parent:p [1]]"));
    EXPECT_TRUE(has(text, "[oracle m:epsilon 5x5]"));
    EXPECT_TRUE(has(text, "details"));
    EXPECT_TRUE(pureAscii(text));
}

TEST(tui_帧在窄终端隐藏侧栏) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-5.json");
    const World world = World::initial(rules);
    const ViewState state = asciiView();
    const Frame frame = composeFrame(rules, world, state, 80, 24);
    expectFrameShape(frame, 80, 24);
    std::string text;
    for (const std::string &line : frame.lines)
        text += line + "\n";
    EXPECT_TRUE(has(text, "[map m 5x5 parent:p [1]]"));
    EXPECT_FALSE(has(text, " | details"));
    EXPECT_TRUE(pureAscii(text));
}

TEST(tui_帧宽格模式) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-5.json");
    const World world = World::initial(rules);
    ViewState state = asciiView();
    state.wide = true;
    const Frame frame = composeFrame(rules, world, state, 120, 40);
    expectFrameShape(frame, 120, 40);
    std::string text;
    for (const std::string &line : frame.lines)
        text += line + "\n";
    EXPECT_TRUE(has(frame.lines[0], "[wide]"));
    EXPECT_TRUE(has(text, "+-^-+"));
    // 宽格放得下时不收窄侧栏：地图区保留默认的 83 列
    EXPECT_EQ(frame.lines[1].find(" | details"), size_t{83});
}

TEST(tui_宽格放不下时先收窄侧栏) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m0", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]},
            {"id": "m1", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]},
            {"id": "m2", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]},
            {"id": "m3", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]},
            {"id": "m4", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}
        ],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 2, "y": 2},
             "map": "m0"}
        ],
        "conditions": []
    })");
    const World world = World::initial(rules);
    ViewState state = asciiView();
    state.wide = true;
    // 110 列下默认侧栏 34 列只给地图区留 73 列，5 张宽格地图放不下；
    // 侧栏收到 28 列（地图区 79 列）后可以排成 3+2 两行
    const Frame frame = composeFrame(rules, world, state, 110, 40);
    expectFrameShape(frame, 110, 40);
    EXPECT_TRUE(has(frame.lines[0], "[wide]"));
    EXPECT_EQ(frame.lines[1].find(" | details"), size_t{79});
    std::string text;
    for (const std::string &line : frame.lines)
        text += line + "\n";
    EXPECT_TRUE(has(text, "|[A]|"));
    for (int i = 0; i < 5; ++i)
        EXPECT_TRUE(has(text, "[map m" + std::to_string(i) + " 5x5]"));
    // 宽格仍然生效，不需要提示退回
    EXPECT_FALSE(has(text, "showing compact"));
}

TEST(tui_宽格侧栏挤没后不再显示侧栏) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m0", "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W",
                                   "W.....W", "W.....W", "WWWWWWW"]},
            {"id": "m1", "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W",
                                   "W.....W", "W.....W", "WWWWWWW"]},
            {"id": "m2", "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W",
                                   "W.....W", "W.....W", "WWWWWWW"]}
        ],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1},
             "map": "m0"}
        ],
        "conditions": []
    })");
    const World world = World::initial(rules);
    ViewState state = asciiView();
    state.wide = true;
    // 三张宽格地图并排需要 109 列，默认侧栏收窄到 1 列也只有 106 列；
    // 侧栏完全让出（地图区 110 列）后宽格仍然优先，侧栏被挤到隐藏
    const Frame frame = composeFrame(rules, world, state, 110, 40);
    expectFrameShape(frame, 110, 40);
    EXPECT_TRUE(has(frame.lines[0], "[wide]"));
    std::string text;
    for (const std::string &line : frame.lines)
        text += line + "\n";
    EXPECT_FALSE(has(text, " | details"));
    EXPECT_TRUE(has(text, "|[A]|"));
    EXPECT_TRUE(has(text, "[map m0 7x7]"));
    EXPECT_TRUE(has(text, "[map m1 7x7]"));
    EXPECT_TRUE(has(text, "[map m2 7x7]"));
}

TEST(tui_宽格挤占侧栏仍放不下时退回紧凑并恢复侧栏) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m0", "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W",
                                   "W.....W", "W.....W", "WWWWWWW"]},
            {"id": "m1", "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W",
                                   "W.....W", "W.....W", "WWWWWWW"]},
            {"id": "m2", "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W",
                                   "W.....W", "W.....W", "WWWWWWW"]},
            {"id": "m3", "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W",
                                   "W.....W", "W.....W", "WWWWWWW"]}
        ],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 3, "y": 3},
             "map": "m0"}
        ],
        "conditions": []
    })");
    const World world = World::initial(rules);
    ViewState state = asciiView();
    state.wide = true;
    // 4 张 7×7 宽格地图占满 110 列也要两行（44 行），高于正文的 37 行；
    // 退回紧凑模式后恢复 34 列侧栏，地图区回到 73 列
    const Frame frame = composeFrame(rules, world, state, 110, 40);
    expectFrameShape(frame, 110, 40);
    EXPECT_TRUE(has(frame.lines[0], "[compact]"));
    EXPECT_EQ(frame.lines[1].find(" | details"), size_t{73});
    std::string text;
    for (const std::string &line : frame.lines)
        text += line + "\n";
    EXPECT_FALSE(has(text, "|[A]|"));
    EXPECT_FALSE(has(text, "+-^-+"));
    for (int i = 0; i < 4; ++i)
        EXPECT_TRUE(has(text, "[map m" + std::to_string(i) + " 7x7]"));
    // 宽格请求失败，底栏明确提示退回紧凑
    EXPECT_TRUE(has(frame.lines.back(), "wide doesn't fit; showing compact"));
}

TEST(tui_帧过小窗口) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-5.json");
    const World world = World::initial(rules);
    const ViewState state = asciiView();
    const Frame frame = composeFrame(rules, world, state, 40, 10);
    expectFrameShape(frame, 40, 10);
    std::string text;
    for (const std::string &line : frame.lines)
        text += line + "\n";
    EXPECT_TRUE(has(text, "terminal too small"));
    EXPECT_TRUE(pureAscii(text));
}

TEST(tui_帧详情浮层) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-5.json");
    const World world = World::initial(rules);
    ViewState state = asciiView();
    state.showDetails = true;
    state.overlayLines = {"hello", "world"};
    const Frame frame = composeFrame(rules, world, state, 100, 30);
    expectFrameShape(frame, 100, 30);
    std::string text;
    for (const std::string &line : frame.lines)
        text += line + "\n";
    EXPECT_TRUE(has(text, "+ details"));
    EXPECT_TRUE(has(text, "hello"));
    EXPECT_TRUE(has(text, "world"));
    EXPECT_TRUE(pureAscii(text));
}

TEST(tui_命令光标位置) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-5.json");
    const World world = World::initial(rules);
    ViewState state = asciiView();
    state.promptActive = true;
    state.command = "map wide";
    const Frame frame = composeFrame(rules, world, state, 100, 30);
    expectFrameShape(frame, 100, 30);
    EXPECT_EQ(frame.cursorRow, 30);
    EXPECT_EQ(frame.cursorCol, 10);
    EXPECT_TRUE(has(frame.lines.back(), ":map wide"));
}

TEST(tui_条件进度与详情文本) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-5.json");
    const World world = World::initial(rules);
    EXPECT_EQ(rules.conditions.size(), size_t{2});
    const std::vector<std::string> first =
        conditionLines(rules, world, rules.conditions[0], true, false, false);
    EXPECT_EQ(first.size(), size_t{1});
    EXPECT_TRUE(has(first[0], "[ ] "));
    EXPECT_TRUE(has(first[0], "A -> fa"));

    const std::vector<std::string> details =
        detailLines(rules, world, true, false, false, true);
    std::string joined;
    for (const std::string &line : details)
        joined += line + "\n";
    EXPECT_TRUE(has(joined, "conditions"));
    EXPECT_TRUE(has(joined, "[ ] B -> fb"));
    EXPECT_TRUE(has(joined, "player A"));
    EXPECT_TRUE(has(joined, "relations:"));
}

TEST(tui_详情浮层不带图例) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-5.json");
    const World world = World::initial(rules);
    const std::vector<std::string> withoutLegend =
        detailLines(rules, world, true, false, false, true, false);
    std::string joined;
    for (const std::string &line : withoutLegend)
        joined += line + "\n";
    EXPECT_FALSE(has(joined, "legend:"));
    EXPECT_TRUE(has(joined, "player A"));
    EXPECT_TRUE(has(joined, "conditions"));
    EXPECT_TRUE(has(joined, "[ ] B -> fb"));

    const std::vector<std::string> withLegend =
        detailLines(rules, world, true, false, false, true);
    std::string joinedWithLegend;
    for (const std::string &line : withLegend)
        joinedWithLegend += line + "\n";
    EXPECT_TRUE(has(joinedWithLegend, "legend:"));
}

TEST(tui_胜利条件浮层) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-5.json");
    const World world = World::initial(rules);
    const std::vector<std::string> lines =
        victoryLines(rules, world, true, false, false);
    std::string joined;
    for (const std::string &line : lines)
        joined += line + "\n";
    EXPECT_TRUE(has(joined, "victory conditions (all)"));
    EXPECT_TRUE(has(joined, "[ ] A -> fa"));
    EXPECT_TRUE(has(joined, "[ ] B -> fb"));

    ViewState state = asciiView();
    state.showConditions = true;
    state.overlayLines = lines;
    const Frame frame = composeFrame(rules, world, state, 100, 30);
    expectFrameShape(frame, 100, 30);
    std::string text;
    for (const std::string &line : frame.lines)
        text += line + "\n";
    EXPECT_TRUE(has(text, "+ conditions"));
    EXPECT_TRUE(has(text, "A -> fa"));
    EXPECT_TRUE(pureAscii(text));
}

TEST(tui_顶栏显示地图与通关) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-5.json");
    const World world = World::initial(rules);
    ViewState state = asciiView();
    state.mapLabel = "m";
    state.solved = true;
    const Frame frame = composeFrame(rules, world, state, 100, 30);
    expectFrameShape(frame, 100, 30);
    EXPECT_TRUE(has(frame.lines[0], "map: m"));
    EXPECT_TRUE(has(frame.lines[0], "[solved]"));
}

TEST(tui_折行保留颜色) {
    const std::vector<std::string> lines =
        wrapText("\x1b[31mhello world\x1b[0m", 5);
    EXPECT_EQ(lines.size(), size_t{2});
    EXPECT_TRUE(has(lines[0], "\x1b[31mhello"));
    EXPECT_TRUE(has(lines[1], "\x1b[31mworld"));
    EXPECT_EQ(displayWidth(lines[0]), 5);
    EXPECT_EQ(displayWidth(lines[1]), 5);
    EXPECT_TRUE(has(lines[0], "\x1b[0m"));
    EXPECT_TRUE(has(lines[1], "\x1b[0m"));
}

TEST(tui_详情保留颜色) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-5.json");
    const World world = World::initial(rules);
    const std::vector<std::string> lines =
        detailLines(rules, world, true, false, true, true);
    std::string joined;
    for (const std::string &line : lines)
        joined += line + "\n";
    EXPECT_TRUE(joined.find("\x1b[") != std::string::npos);
    EXPECT_TRUE(has(joined, "player \x1b["));
}

TEST(tui_详情含门与压力板身份色) {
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
    const World world = World::initial(rules);
    const std::vector<std::string> lines =
        detailLines(rules, world, false, false, true, true);
    std::string joined;
    for (const std::string &line : lines)
        joined += line + "\n";
    EXPECT_TRUE(has(joined, "\x1b[31mD\x1b[0m 门 \x1b[31md1\x1b[0m"));
    EXPECT_TRUE(has(joined, "\x1b[32mD\x1b[0m 门 \x1b[32md2\x1b[0m"));
    EXPECT_TRUE(has(joined, "\x1b[33m_\x1b[0m 压力板 \x1b[33mp1\x1b[0m"));
    EXPECT_TRUE(has(joined, "\x1b[34m_\x1b[0m 压力板 \x1b[34mp2\x1b[0m"));
}

TEST(tui_灯条件逐盏拆分) {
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
    const std::vector<std::string> lines =
        conditionLines(rules, world, rules.conditions[0], false, false, false);
    EXPECT_EQ(lines.size(), size_t{3});
    EXPECT_TRUE(has(lines[0], "[ ] l1 亮"));
    EXPECT_TRUE(has(lines[1], "[ ] l2 亮"));
    EXPECT_TRUE(has(lines[2], "[x] l3 灭"));

    const std::vector<std::string> colored =
        conditionLines(rules, world, rules.conditions[0], false, false, true);
    EXPECT_TRUE(colored[0].find("\x1b[") != std::string::npos);
}

TEST(tui_侧栏隐藏传送带实例) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/2-1.json");
    const World world = World::initial(rules);
    const ViewState state = asciiView();
    const Frame frame = composeFrame(rules, world, state, 120, 34);
    std::string sidebar;
    for (const std::string &line : frame.lines)
        sidebar += line + "\n";
    EXPECT_FALSE(has(sidebar, "conveyor C1"));

    const std::vector<std::string> overlay =
        detailLines(rules, world, true, false, false, true);
    std::string details;
    for (const std::string &line : overlay)
        details += line + "\n";
    EXPECT_TRUE(has(details, "conveyor C1"));
}

TEST(tui_帧宽格flag与传送带重合) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "f", "position": {"x": 2, "y": 1}},
            {"type": "conveyor", "id": "c", "position": {"x": 2, "y": 1},
             "entrance": "north", "exit": "south"}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "f"}]
    })");
    const World world = World::initial(rules);
    ViewState state = asciiView();
    state.levelName = "flag-conveyor";
    state.wide = true;
    const Frame frame = composeFrame(rules, world, state, 80, 30);
    std::string text;
    for (const std::string &line : frame.lines)
        text += line + "\n";
    EXPECT_TRUE(has(text, "+xv-+"));
    EXPECT_FALSE(has(text, "+_v_+"));
}
