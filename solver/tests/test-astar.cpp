#include "harness.h"
#include "search/search.h"
#include "test-util.h"

#include <algorithm>
#include <filesystem>
#include <iostream>
#include <string>
#include <vector>

using namespace parallel;

namespace {

    struct Outcome {
        bool solved = false;
        int length = 0;
        size_t expanded = 0;
        size_t visited = 0;
        double seconds = 0;
    };

    Outcome run(const RuleSet &rules, bool astar, bool safe,
                bool reopen = false) {
        Solver solver(rules);
        SearchOptions options;
        options.astar = astar;
        options.safeHeuristic = safe;
        options.reopen = reopen;
        options.weight = 1.0;
        options.maxDepth = 40;
        options.maxStates = 2000000;
        const SearchResult result = solver.solve(options);
        return Outcome{result.solved, result.length, result.expanded,
                       result.visited, result.seconds};
    }

    std::vector<std::string> astarLevelFiles() {
        std::vector<std::string> files;
        const std::string dir = repoPath("solver/tests/astar-levels");
        if (!std::filesystem::exists(dir))
            return files;
        for (const auto &entry : std::filesystem::directory_iterator(dir)) {
            if (entry.path().extension() == ".json")
                files.push_back(entry.path().string());
        }
        std::sort(files.begin(), files.end());
        return files;
    }

    std::vector<std::string> realLevelNames() {
        std::vector<std::string> names;
        const Json index =
            parseJson(readTextFile(repoPath("levels/index.json")));
        for (const Json &chapter : index.at("chapters").array) {
            for (const Json &level : chapter.at("levels").array) {
                names.push_back(level.string);
            }
        }
        return names;
    }

    std::vector<std::string> syntheticLevelFiles() {
        std::vector<std::string> files;
        const std::string dir = repoPath("solver/tests/levels");
        if (!std::filesystem::exists(dir))
            return files;
        for (const auto &entry : std::filesystem::directory_iterator(dir)) {
            if (entry.path().extension() == ".json")
                files.push_back(entry.path().string());
        }
        std::sort(files.begin(), files.end());
        return files;
    }

} // namespace

TEST(astar_基准关卡) {
    const std::vector<std::string> files = astarLevelFiles();
    EXPECT_FALSE(files.empty());
    for (const std::string &file : files) {
        const RuleSet rules = RuleSet::fromLevel(loadLevelFile(file));
        const Outcome bfs = run(rules, false, false);
        const Outcome fast = run(rules, true, false);
        const Outcome safe = run(rules, true, true);
        EXPECT_TRUE(bfs.solved);
        EXPECT_TRUE(fast.solved);
        EXPECT_TRUE(safe.solved);
        EXPECT_EQ(safe.length, bfs.length);
        std::cout << "  " << std::filesystem::path(file).filename().string()
                  << ": BFS " << bfs.length << "/" << bfs.expanded
                  << "  fast " << fast.length << "/" << fast.expanded
                  << "  safe " << safe.length << "/" << safe.expanded << "\n";
    }
}

TEST(astar_重开模式) {
    for (const std::string &file : astarLevelFiles()) {
        const RuleSet rules = RuleSet::fromLevel(loadLevelFile(file));
        const Outcome reopen = run(rules, true, false, true);
        EXPECT_TRUE(reopen.solved);
        std::cout << "  " << std::filesystem::path(file).filename().string()
                  << ": reopen " << reopen.length << "/" << reopen.expanded
                  << "\n";
    }
}

TEST(astar_安全启发式为下界) {
    for (const std::string &file : astarLevelFiles()) {
        const RuleSet rules = RuleSet::fromLevel(loadLevelFile(file));
        const Outcome bfs = run(rules, false, false);
        const Heuristic heuristic(rules, Heuristic::Mode::Safe);
        const int estimate = heuristic.estimate(World::initial(rules));
        EXPECT_TRUE(estimate <= bfs.length);
        std::cout << "  " << std::filesystem::path(file).filename().string()
                  << ": safe h " << estimate << " <= BFS " << bfs.length
                  << "\n";
    }
}

TEST(astar_合成关卡) {
    const std::vector<std::string> files = syntheticLevelFiles();
    EXPECT_FALSE(files.empty());
    for (const std::string &file : files) {
        const RuleSet rules = RuleSet::fromLevel(loadLevelFile(file));
        const Outcome bfs = run(rules, false, false);
        const Outcome safe = run(rules, true, true);
        EXPECT_TRUE(bfs.solved);
        EXPECT_TRUE(safe.solved);
        EXPECT_EQ(safe.length, bfs.length);
        std::cout << "  " << std::filesystem::path(file).filename().string()
                  << ": BFS " << bfs.length << "/" << bfs.expanded
                  << "  safe " << safe.length << "/" << safe.expanded << "\n";
    }
}

TEST(astar_全部关卡) {
    const std::vector<std::string> names = realLevelNames();
    EXPECT_FALSE(names.empty());
    for (const std::string &name : names) {
        const RuleSet rules =
            RuleSet::fromLevel(loadLevelFile(repoPath("levels/" + name)));
        const Outcome bfs = run(rules, false, false);
        const Outcome fast = run(rules, true, false);
        const Outcome safe = run(rules, true, true);
        EXPECT_TRUE(bfs.solved);
        EXPECT_TRUE(fast.solved);
        EXPECT_TRUE(safe.solved);
        EXPECT_EQ(safe.length, bfs.length);
        std::cout << "  " << name << ": BFS " << bfs.length << "/"
                  << bfs.expanded << "  fast " << fast.length << "/"
                  << fast.expanded << "  safe " << safe.length << "/"
                  << safe.expanded << "\n";
    }
}

TEST(astar_不可能条件剪枝) {
    {
        const RuleSet rules = parseRules(R"({
            "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
            "objects": [
                {"type": "player", "id": "A", "position": {"x": 1, "y": 1}}
            ],
            "conditions": [{"type": "map-cut", "map": "m"}]
        })");
        const World world = World::initial(rules);
        EXPECT_TRUE(Heuristic(rules, Heuristic::Mode::Safe).dead(world));
        EXPECT_TRUE(Heuristic(rules, Heuristic::Mode::Fast).dead(world));
    }
    {
        const RuleSet rules = parseRules(R"({
            "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
            "objects": [
                {"type": "player", "id": "A", "position": {"x": 1, "y": 1}}
            ],
            "conditions": [
                {"type": "enter-oracle", "player": "A", "source": "m",
                 "kind": "epsilon"}
            ]
        })");
        EXPECT_TRUE(
            Heuristic(rules, Heuristic::Mode::Safe).dead(World::initial(rules)));
    }
    {
        const RuleSet rules = parseRules(R"({
            "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
            "objects": [
                {"type": "lamp", "id": "l", "position": {"x": 1, "y": 1},
                 "signals": ["s"]},
                {"type": "switch", "id": "s", "position": {"x": 2, "y": 1}}
            ],
            "conditions": [{"type": "entity-cut", "player": "l"}]
        })");
        EXPECT_TRUE(
            Heuristic(rules, Heuristic::Mode::Safe).dead(World::initial(rules)));
    }
    {
        const RuleSet rules =
            RuleSet::fromLevel(loadLevelFile(
                repoPath("solver/tests/astar-levels/cut-goal.json")));
        EXPECT_FALSE(
            Heuristic(rules, Heuristic::Mode::Safe).dead(World::initial(rules)));
        EXPECT_FALSE(
            Heuristic(rules, Heuristic::Mode::Fast).dead(World::initial(rules)));
    }
}
