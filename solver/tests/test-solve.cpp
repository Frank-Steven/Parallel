#include "harness.h"
#include "search.h"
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
