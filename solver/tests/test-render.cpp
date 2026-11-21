#include "harness.h"
#include "cli/render.h"
#include "test-util.h"
#include "engine/turn.h"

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

} // namespace

TEST(render_1_1初始棋盘) {
    const std::string text = renderInitial("levels/1-1.json");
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
    const std::string text = renderInitial("levels/1-2.json");
    EXPECT_TRUE(has(text, "#A....#x#"));
    EXPECT_TRUE(has(text, "#x.....B#"));
    EXPECT_TRUE(has(text, "A 玩家 A @ 1(1,2) 朝北"));
    EXPECT_TRUE(has(text, "B 玩家 B @ 1(7,6) 朝北"));
    EXPECT_TRUE(has(text, "x 目标 a @ 1(7,2)"));
    EXPECT_TRUE(has(text, "x 目标 b @ 1(1,6)"));
}

TEST(render_3_6机关字形) {
    const std::string text = renderInitial("levels/3-6.json");
    EXPECT_TRUE(has(text, "#.h..#....#"));
    EXPECT_TRUE(has(text, "#h.k.D..x.#"));
    EXPECT_TRUE(has(text, "#.k..#....#"));
    EXPECT_TRUE(has(text, "#....D..x.#"));
    EXPECT_TRUE(has(text, "A 玩家 A @ 1(3,5) 朝北"));
    EXPECT_TRUE(has(text, "B 玩家 B @ 1(1,4) 朝北"));
}

TEST(render_多parabox多地图) {
    const std::string text = renderInitial("solver/tests/levels/parabox-infinity.json");
    EXPECT_TRUE(has(text, "[map m 5×5 parent:q]"));
    EXPECT_TRUE(has(text, "[map t 5×5 parent:p]"));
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

TEST(render_切图标注) {
    const RuleSet rules = RuleSet::fromLevel(
        loadLevelFile(repoPath("solver/tests/levels/door-cut-parabox.json")));
    World world = World::initial(rules);
    TurnScratch scratch;
    runTurn(rules, world, Direction::North, scratch);
    const std::string text = renderWorld(rules, world, RenderOptions{});
    EXPECT_TRUE(has(text, "[map t 5×5 parent:p (cut)]"));
    EXPECT_FALSE(has(text, "parabox p"));
}

TEST(render_跳过空神谕地图) {
    const std::string text =
        renderInitial("solver/tests/levels/parabox-enter.json");
    EXPECT_FALSE(has(text, "[oracle"));
    EXPECT_TRUE(has(text, "[map m 7×7]"));
    EXPECT_TRUE(has(text, "[map t 5×5 parent:p]"));
}

TEST(render_颜色开关) {
    const std::string plain = renderInitial("levels/1-1.json", false);
    const std::string colored = renderInitial("levels/1-1.json", true);
    EXPECT_FALSE(has(plain, "\x1b["));
    EXPECT_TRUE(has(colored, "\x1b["));
}
