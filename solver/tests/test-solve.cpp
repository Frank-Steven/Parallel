#include "harness.h"
#include "search/search.h"
#include "test-util.h"

#include <filesystem>
#include <iostream>
#include <string>
#include <vector>

using namespace parallel;

namespace {

    std::vector<std::string> levelNames() {
        std::vector<std::string> names;
        const Json index = parseJson(readTextFile(repoPath("levels/index.json")));
        for (const Json &chapter : index.at("chapters").array) {
            for (const Json &level : chapter.at("levels").array) {
                names.push_back(level.string);
            }
        }
        return names;
    }

} // namespace

TEST(solve_全部关卡可解且与golden等长) {
    const std::vector<std::string> names = levelNames();
    EXPECT_FALSE(names.empty());

    size_t solved = 0;
    for (const std::string &name : names) {
        const RuleSet rules =
            RuleSet::fromLevel(loadLevelFile(repoPath("levels/" + name)));
        Solver solver(rules);
        SearchOptions options;
        options.maxDepth = 40;
        options.maxStates = 2000000;
        const SearchResult result = solver.solve(options);
        EXPECT_TRUE(result.solved);

        const std::string tracePath =
            repoPath("solver/tests/traces/" + name);
        if (std::filesystem::exists(tracePath)) {
            const Json trace = parseJson(readTextFile(tracePath));
            if (const Json *solution = trace.find("solution")) {
                const int expected =
                    static_cast<int>(solution->at("length").number);
                if (result.length != expected) {
                    std::cout << "  " << name << "：C++ " << result.length
                              << " 步，golden " << expected << " 步\n";
                }
                EXPECT_EQ(result.length, expected);
            }
        }
        ++solved;
        std::cout << "  " << name << ": " << result.length << " 步, "
                  << result.expanded << " expanded, " << result.visited
                  << " visited, " << result.seconds << "s\n";
    }
    EXPECT_EQ(solved, names.size());
}

TEST(solve_深度上限标记limited) {
    const RuleSet rules = loadRepoRules("levels/1-1.json");
    SearchOptions options;
    options.maxDepth = 1;
    for (int mode = 0; mode < 3; ++mode) {
        Solver solver(rules);
        options.astar = mode != 0;
        options.safeHeuristic = mode == 2;
        const SearchResult result = solver.solve(options);
        EXPECT_FALSE(result.solved);
        EXPECT_TRUE(result.limited);
    }
}

TEST(solve_真无解不标记limited) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWWWW", "W..W..W", "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "a", "position": {"x": 5, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "a"}]
    })");
    Solver solver(rules);
    SearchOptions options;
    options.maxDepth = 40;
    const SearchResult result = solver.solve(options);
    EXPECT_FALSE(result.solved);
    EXPECT_FALSE(result.limited);
}

TEST(solve_从当前状态求解) {
    const RuleSet rules = loadRepoRules("levels/1-1.json");
    Solver solver(rules);
    SearchOptions options;
    const SearchResult full = solver.solve(options);
    EXPECT_TRUE(full.solved);
    EXPECT_TRUE(!full.moves.empty());
    EXPECT_EQ(full.moves[0], 'E');

    World world = World::initial(rules);
    TurnScratch scratch;
    const TurnResult turn =
        runTurn(rules, world, Direction::East, scratch);
    EXPECT_TRUE(turn.frames > 0);

    const SearchResult rest = solver.solveFrom(world, options);
    EXPECT_TRUE(rest.solved);
    EXPECT_EQ(rest.length, full.length - 1);
}
