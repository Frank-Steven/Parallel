// SPDX-License-Identifier: MIT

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
            parseJson(readTextFile(repoPath("solver/tests/fixtures/legacy-levels/index.json")));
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
            RuleSet::fromLevel(loadLevelFile(repoPath("solver/tests/fixtures/legacy-levels/" + name)));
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

TEST(astar_推箱距离为下界) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWW",
            "W.....W",
            "W..W..W",
            "WWOa..W",
            "W.....W",
            "W.....W",
            "WWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 4, "y": 5}},
            {"type": "box", "id": "O", "position": {"x": 2, "y": 3}},
            {"type": "flag", "id": "a", "position": {"x": 3, "y": 3}}
        ],
        "conditions": [{"type": "match", "player": "O", "flag": "a"}]
    })");
    const World initial = World::initial(rules);
    const Heuristic safe(rules, Heuristic::Mode::Safe);
    const Outcome bfs = run(rules, false, false);
    EXPECT_TRUE(bfs.solved);
    EXPECT_TRUE(safe.estimate(initial) <= bfs.length);
    // 静态距离只有 1，箱子必须绕路推 3 次
    EXPECT_EQ(safe.estimate(initial), 3);

    // 中途状态同样可采纳
    World world = initial;
    TurnScratch scratch;
    runTurn(rules, world, Direction::North, scratch);
    SearchOptions options;
    const SearchResult remaining = Solver(rules).solveFrom(world, options);
    EXPECT_TRUE(remaining.solved);
    EXPECT_TRUE(safe.estimate(world) <= remaining.length);
    std::cout << "  推箱 h " << safe.estimate(initial) << " <= BFS "
              << bfs.length << "，中途 h " << safe.estimate(world)
              << " <= " << remaining.length << "\n";
}

TEST(astar_箱子死锁剪枝) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWW",
            "W.....W",
            "W.O...W",
            "W.A...W",
            "W.....W",
            "W.....W",
            "WWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 3, "y": 3}},
            {"type": "box", "id": "O", "position": {"x": 2, "y": 2}},
            {"type": "flag", "id": "f", "position": {"x": 5, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "O", "flag": "f"}]
    })");
    const World initial = World::initial(rules);
    EXPECT_FALSE(Heuristic(rules, Heuristic::Mode::Safe).dead(initial));
    const Outcome bfs = run(rules, false, false);
    EXPECT_TRUE(bfs.solved);
    EXPECT_TRUE(Heuristic(rules, Heuristic::Mode::Safe).estimate(initial) <=
                bfs.length);

    // 先把箱子推北再推西：箱子卡进角落，目标再也推不到
    World world = initial;
    TurnScratch scratch;
    runTurn(rules, world, Direction::West, scratch);
    runTurn(rules, world, Direction::North, scratch);
    EXPECT_FALSE(Heuristic(rules, Heuristic::Mode::Safe).dead(world));
    runTurn(rules, world, Direction::East, scratch);
    runTurn(rules, world, Direction::North, scratch);
    runTurn(rules, world, Direction::West, scratch);
    EXPECT_TRUE(Heuristic(rules, Heuristic::Mode::Safe).dead(world));
    EXPECT_TRUE(Heuristic(rules, Heuristic::Mode::Fast).dead(world));
    EXPECT_EQ(Heuristic(rules, Heuristic::Mode::Safe).estimate(world), 0);
    const SearchResult stuck = Solver(rules).solveFrom(world);
    EXPECT_FALSE(stuck.solved);

    // 初始就在角落、只能被墙挡住的箱子也直接判死
    const RuleSet corner = parseRules(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWW",
            "WO..W",
            "W.A.W",
            "W..fW",
            "WWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 2, "y": 2}},
            {"type": "box", "id": "O", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "f", "position": {"x": 3, "y": 3}}
        ],
        "conditions": [{"type": "match", "player": "O", "flag": "f"}]
    })");
    const World cornerWorld = World::initial(corner);
    EXPECT_TRUE(Heuristic(corner, Heuristic::Mode::Safe).dead(cornerWorld));
    EXPECT_TRUE(Heuristic(corner, Heuristic::Mode::Fast).dead(cornerWorld));
    EXPECT_FALSE(run(corner, false, false).solved);
}

TEST(astar_箱子传送带与传送门不误杀) {
    {
        // 箱子四周都是墙，只能靠传送带免费送到目标
        const RuleSet rules = parseRules(R"({
            "maps": [{"id": "m", "tiles": [
                "WWWWWWW",
                "WWW...W",
                "WWWWW.W",
                "W.....W",
                "WWWWWWW"
            ]}],
            "objects": [
                {"type": "player", "id": "A", "position": {"x": 4, "y": 3}},
                {"type": "box", "id": "O", "position": {"x": 3, "y": 1}},
                {"type": "conveyor", "id": "c1", "position": {"x": 3, "y": 1},
                 "entrance": "west", "exit": "east"},
                {"type": "conveyor", "id": "c2", "position": {"x": 4, "y": 1},
                 "entrance": "west", "exit": "east"},
                {"type": "conveyor", "id": "c3", "position": {"x": 5, "y": 1},
                 "entrance": "west", "exit": "east"},
                {"type": "flag", "id": "f", "position": {"x": 5, "y": 1}}
            ],
            "conditions": [{"type": "match", "player": "O", "flag": "f"}]
        })");
        const World initial = World::initial(rules);
        EXPECT_FALSE(Heuristic(rules, Heuristic::Mode::Safe).dead(initial));
        EXPECT_FALSE(Heuristic(rules, Heuristic::Mode::Fast).dead(initial));
        const Outcome bfs = run(rules, false, false);
        const Outcome safe = run(rules, true, true);
        EXPECT_TRUE(bfs.solved);
        EXPECT_EQ(bfs.length, 1);
        EXPECT_TRUE(safe.solved);
        EXPECT_EQ(safe.length, bfs.length);
        EXPECT_TRUE(Heuristic(rules, Heuristic::Mode::Safe).estimate(initial) <=
                    bfs.length);
    }
    {
        // 箱子必须推进传送门才能到目标
        const RuleSet rules = parseRules(R"({
            "maps": [{"id": "m", "tiles": [
                "WWWWWWWWW",
                "W...W...W",
                "W.O.W.f.W",
                "W...W...W",
                "W.A.....W",
                "W.......W",
                "WWWWWWWWW"
            ]}],
            "objects": [
                {"type": "player", "id": "A", "position": {"x": 2, "y": 4}},
                {"type": "box", "id": "O", "position": {"x": 2, "y": 2}},
                {"type": "portal", "id": "p1",
                 "a": {"position": {"x": 4, "y": 2}, "direction": "west"},
                 "b": {"position": {"x": 4, "y": 2}, "direction": "east"}},
                {"type": "flag", "id": "f", "position": {"x": 5, "y": 2}}
            ],
            "conditions": [{"type": "match", "player": "O", "flag": "f"}]
        })");
        const World initial = World::initial(rules);
        EXPECT_FALSE(Heuristic(rules, Heuristic::Mode::Safe).dead(initial));
        EXPECT_FALSE(Heuristic(rules, Heuristic::Mode::Fast).dead(initial));
        const Outcome bfs = run(rules, false, false);
        const Outcome safe = run(rules, true, true);
        EXPECT_TRUE(bfs.solved);
        EXPECT_TRUE(safe.solved);
        EXPECT_EQ(safe.length, bfs.length);
        EXPECT_TRUE(Heuristic(rules, Heuristic::Mode::Safe).estimate(initial) <=
                    bfs.length);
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

TEST(astar_自指与互含容器安全启发式不死循环) {
    // 槽位 0 是自指父箱（目标图 1），flag 在图 0；此前 map = parentOfMap(map) 会把槽位 0 当地图 0 触发死循环
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m0", "tiles": ["WWWWW", "W...W", "WWWWW"]},
            {"id": "m1", "tiles": [".....", ".....", "....."]}
        ],
        "objects": [
            {"type": "parabox", "id": "p1", "map": "m1", "position": {"x": 2, "y": 1}, "target": "m1"},
            {"type": "player", "id": "A", "map": "m1", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "f", "map": "m0", "position": {"x": 3, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "f"}]
    })");
    const Heuristic safe(rules, Heuristic::Mode::Safe);
    const int h = safe.estimate(World::initial(rules));
    EXPECT_TRUE(h >= 0);
}

TEST(astar_靠传送门墙面的箱子可穿墙推动不误判死局) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWWWW", "W.....W", "W..W..W", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "map": "m", "position": {"x": 2, "y": 2}},
            {"type": "box", "id": "B", "map": "m", "position": {"x": 4, "y": 2}},
            {"type": "flag", "id": "f", "map": "m", "position": {"x": 5, "y": 2}},
            {"type": "portal", "id": "pt",
             "a": {"mapId": "m", "position": {"x": 3, "y": 2}, "direction": "west"},
             "b": {"mapId": "m", "position": {"x": 3, "y": 2}, "direction": "east"}}
        ],
        "conditions": [{"type": "match", "player": "B", "flag": "f"}]
    })");
    const World start = World::initial(rules);
    EXPECT_FALSE(Heuristic(rules, Heuristic::Mode::Safe).dead(start));

    Solver solver(rules);
    SearchOptions safeOpts;
    safeOpts.astar = true;
    safeOpts.safeHeuristic = true;
    const SearchResult solved = solver.solve(safeOpts);
    EXPECT_TRUE(solved.solved);
    EXPECT_EQ(solved.length, 1);
}

TEST(astar_父箱经传送门跨图被门切不误判死局) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m1", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]},
            {"id": "m2", "tiles": ["WWWWW", "W...W", "WWWWW"]},
            {"id": "t", "tiles": ["WWW", "W.W", "WWW"]}
        ],
        "objects": [
            {"type": "switch", "id": "s", "map": "m1", "position": {"x": 1, "y": 1}, "active": true},
            {"type": "player", "id": "A", "map": "m1", "position": {"x": 1, "y": 2}},
            {"type": "parabox", "id": "P", "map": "m1", "position": {"x": 2, "y": 2}, "target": "t"},
            {"type": "door", "id": "d", "map": "m2", "position": {"x": 1, "y": 1}, "signals": ["s"]},
            {"type": "portal", "id": "pt",
             "a": {"mapId": "m1", "position": {"x": 4, "y": 2}, "direction": "west"},
             "b": {"mapId": "m2", "position": {"x": 0, "y": 1}, "direction": "east"}}
        ],
        "conditions": [{"type": "map-cut", "map": "t"}]
    })");
    const World start = World::initial(rules);
    EXPECT_FALSE(Heuristic(rules, Heuristic::Mode::Safe).dead(start));

    Solver solver(rules);
    SearchOptions safeOpts;
    safeOpts.astar = true;
    safeOpts.safeHeuristic = true;
    const SearchResult solved = solver.solve(safeOpts);
    EXPECT_TRUE(solved.solved);
}

TEST(deadlock_无限推力冻结剥离判死靠墙锁链与四箱风车) {
    // 1. 靠墙锁链：B1 在西北墙角，B2 紧贴北墙与 B1；即使无限推力 B2 也无法移动
    const RuleSet wallChain = parseRules(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWW",
            "W.....W",
            "W.....W",
            "W.....W",
            "WWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 4, "y": 3}},
            {"type": "box", "id": "B1", "position": {"x": 1, "y": 1}},
            {"type": "box", "id": "B2", "position": {"x": 2, "y": 1}},
            {"type": "flag", "id": "f", "position": {"x": 4, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "B2", "flag": "f"}]
    })");
    const DeadlockPruner chainPruner(wallChain);
    EXPECT_TRUE(chainPruner.freezeEnabled());
    EXPECT_TRUE(chainPruner.isDead(World::initial(wallChain)));
    const SearchResult chainRes = Solver(wallChain).solve();
    EXPECT_FALSE(chainRes.solved);
    EXPECT_EQ(chainRes.expanded, size_t{0});

    // 2. 四箱风车互锁（无任何单箱墙角，仅每箱各顶一侧墙构成循环锁）
    const RuleSet pinwheel = parseRules(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWWWW",
            "W..W....W",
            "W....W..W",
            "W.W.....W",
            "W...W...W",
            "W.......W",
            "WWWWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 7, "y": 5}},
            {"type": "box", "id": "B1", "position": {"x": 3, "y": 2}},
            {"type": "box", "id": "B4", "position": {"x": 4, "y": 2}},
            {"type": "box", "id": "B2", "position": {"x": 3, "y": 3}},
            {"type": "box", "id": "B3", "position": {"x": 4, "y": 3}},
            {"type": "flag", "id": "f", "position": {"x": 6, "y": 5}}
        ],
        "conditions": [{"type": "match", "player": "B1", "flag": "f"}]
    })");
    // B1(3,2)北墙(3,1), B4(4,2)东墙(5,2), B3(4,3)南墙(4,4), B2(3,3)西墙(2,3)
    const DeadlockPruner pinPruner(pinwheel);
    EXPECT_TRUE(pinPruner.freezeEnabled());
    EXPECT_TRUE(pinPruner.isDead(World::initial(pinwheel)));
    const SearchResult pinRes = Solver(pinwheel).solve();
    EXPECT_FALSE(pinRes.solved);
    EXPECT_EQ(pinRes.expanded, size_t{0});
}

TEST(deadlock_无限推力不误杀平行箱链与传送门墙面) {
    // 1. W W / B1 B2：经典 Sokoban 会判死，但 Parallel 可从西侧整排推向东侧旗子
    const RuleSet pushChain = parseRules(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWW",
            "W.....W",
            "W.....W",
            "W.....W",
            "WWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "box", "id": "B1", "position": {"x": 2, "y": 1}},
            {"type": "box", "id": "B2", "position": {"x": 3, "y": 1}},
            {"type": "flag", "id": "f", "position": {"x": 5, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "B2", "flag": "f"}]
    })");
    const DeadlockPruner pruner1(pushChain);
    EXPECT_FALSE(pruner1.isDead(World::initial(pushChain)));
    const SearchResult r1 = Solver(pushChain).solve();
    EXPECT_TRUE(r1.solved);
    EXPECT_EQ(r1.length, 2);

    // 2. 开阔空地 2x2 四箱阵列同样可被整排推出，不可误杀
    const RuleSet fourOpen = parseRules(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWWWW",
            "W.......W",
            "W.......W",
            "W.......W",
            "W.......W",
            "W.......W",
            "WWWWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 2, "y": 2}},
            {"type": "box", "id": "B1", "position": {"x": 3, "y": 2}},
            {"type": "box", "id": "B2", "position": {"x": 4, "y": 2}},
            {"type": "box", "id": "B3", "position": {"x": 3, "y": 3}},
            {"type": "box", "id": "B4", "position": {"x": 4, "y": 3}},
            {"type": "flag", "id": "f", "position": {"x": 6, "y": 2}}
        ],
        "conditions": [{"type": "match", "player": "B2", "flag": "f"}]
    })");
    EXPECT_FALSE(DeadlockPruner(fourOpen).isDead(World::initial(fourOpen)));
    const SearchResult r2 = Solver(fourOpen).solve();
    EXPECT_TRUE(r2.solved);
    EXPECT_EQ(r2.length, 2);

    // 3. 靠墙箱旁墙面带传送门：可穿墙推出，不可误判冻结
    const RuleSet portalWall = parseRules(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWW",
            "W.....W",
            "W.....W",
            "W.....W",
            "WWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 3, "y": 1}},
            {"type": "box", "id": "B1", "position": {"x": 1, "y": 1}},
            {"type": "box", "id": "B2", "position": {"x": 2, "y": 1}},
            {"type": "portal", "id": "pt",
             "a": {"mapId": "m", "position": {"x": 0, "y": 1}, "direction": "east"},
             "b": {"mapId": "m", "position": {"x": 0, "y": 3}, "direction": "east"}},
            {"type": "flag", "id": "f", "position": {"x": 1, "y": 3}}
        ],
        "conditions": [{"type": "match", "player": "B1", "flag": "f"}]
    })");
    EXPECT_FALSE(DeadlockPruner(portalWall).isDead(World::initial(portalWall)));
    const SearchResult r3 = Solver(portalWall).solve();
    EXPECT_TRUE(r3.solved);
    EXPECT_EQ(r3.length, 1);
}

TEST(heuristic_estimateVisual不对可见死锁箱归零并对消失实体记惩罚) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWW",
            "W.....W",
            "W.....W",
            "W.....W",
            "WWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 2, "y": 2}},
            {"type": "box", "id": "B", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "fb", "position": {"x": 5, "y": 3}}
        ],
        "conditions": [{"type": "match", "player": "B", "flag": "fb"}]
    })");
    const Heuristic hFast(rules, Heuristic::Mode::Fast);
    const int bSlot = rules.slotById.at("B");

    // 1. 可见死角箱子：estimate 因 dead 短路归零，estimateVisual 必须按静态视觉距离计分
    const World cornered = World::initial(rules);
    EXPECT_TRUE(hFast.dead(cornered));
    EXPECT_EQ(hFast.estimate(cornered), 0);
    EXPECT_TRUE(hFast.estimateVisual(cornered) >= 4);

    // 2. 被切消失的目标箱子：不读取残留坐标，必须给出高视觉惩罚 (>= 24)
    World cutBox = cornered;
    cutBox.alive &= ~(uint64_t{1} << static_cast<unsigned>(bSlot));
    EXPECT_TRUE(hFast.dead(cutBox));
    EXPECT_EQ(hFast.estimate(cutBox), 0);
    EXPECT_TRUE(hFast.estimateVisual(cutBox) >= 24);

    // 3. 正常活态：estimateVisual 与 estimate 完全一致
    World live = cornered;
    live.cell[bSlot] = Cell{0, 2, 2};
    live.cell[rules.slotById.at("A")] = Cell{0, 1, 2};
    EXPECT_FALSE(hFast.dead(live));
    EXPECT_EQ(hFast.estimateVisual(live), hFast.estimate(live));
}

TEST(heuristic_estimateVisual惩罚单箱静死墙且不对多箱冻结作弊) {
    // 1. 1-2.json：把 O1 向北推进左上死角 (4,1)，pushDistances_=-1 不得退回步行距离而低于 (4,2)
    const RuleSet r12 = RuleSet::fromLevel(loadLevelFile(repoPath("levels/1-2.json")));
    const Heuristic h12(r12, Heuristic::Mode::Fast);
    const World init12 = World::initial(r12);
    World at42 = init12;
    TurnScratch scratch;
    // A(4,7) 连走 4 步北把 O1 推到 (4,2)（仍可解），第 5 步推进死角 (4,1)（单箱静死）
    for (int i = 0; i < 4; ++i)
        runTurn(r12, at42, Direction::North, scratch);
    EXPECT_TRUE(at42.cell[r12.slotById.at("O1")] == (Cell{0, 4, 2}));
    EXPECT_FALSE(h12.dead(at42));
    World deadCorner = at42;
    runTurn(r12, deadCorner, Direction::North, scratch);
    EXPECT_TRUE(deadCorner.cell[r12.slotById.at("O1")] == (Cell{0, 4, 1}));
    EXPECT_TRUE(h12.dead(deadCorner));
    EXPECT_TRUE(h12.estimateVisual(deadCorner) >= 24);
    EXPECT_TRUE(h12.estimateVisual(deadCorner) > h12.estimateVisual(at42));

    // 2. 四箱风车互锁：每个单箱自身都静态可达，但四箱互锁判死；estimateVisual 不应作弊加 +24
    const RuleSet pinwheel = parseRules(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWWWW",
            "W..W....W",
            "W....W..W",
            "W.W.....W",
            "W...W...W",
            "W.......W",
            "WWWWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 7, "y": 5}},
            {"type": "box", "id": "B1", "position": {"x": 3, "y": 2}},
            {"type": "box", "id": "B4", "position": {"x": 4, "y": 2}},
            {"type": "box", "id": "B2", "position": {"x": 3, "y": 3}},
            {"type": "box", "id": "B3", "position": {"x": 4, "y": 3}},
            {"type": "flag", "id": "f", "position": {"x": 6, "y": 5}}
        ],
        "conditions": [{"type": "match", "player": "B1", "flag": "f"}]
    })");
    const Heuristic hPin(pinwheel, Heuristic::Mode::Fast);
    const World wPin = World::initial(pinwheel);
    EXPECT_TRUE(hPin.dead(wPin));
    const int visPin = hPin.estimateVisual(wPin);
    EXPECT_TRUE(visPin >= 6 && visPin < 24);

    // 3. 未就位箱子的视觉接近代价：玩家向未就位箱子靠近时视觉代价下降，紧贴后接近代价归零
    const RuleSet approachRules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWWWWWW", "W.......W", "WWWWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "box", "id": "B", "position": {"x": 5, "y": 1}},
            {"type": "flag", "id": "f", "position": {"x": 7, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "B", "flag": "f"}]
    })");
    const Heuristic hApp(approachRules, Heuristic::Mode::Fast);
    const World farA = World::initial(approachRules);
    World nearA = farA;
    nearA.cell[approachRules.slotById.at("A")] = Cell{0, 4, 1};
    // farA 距箱 4 格（接近代价 3）+ 推箱 2 = 5；nearA 紧贴箱（接近代价 0）+ 推箱 2 = 2
    EXPECT_EQ(hApp.estimateVisual(farA), 5);
    EXPECT_EQ(hApp.estimateVisual(nearA), 2);
    EXPECT_EQ(hApp.estimate(farA), 2);
}
