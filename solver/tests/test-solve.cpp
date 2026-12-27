// SPDX-License-Identifier: MIT

#include "harness.h"
#include "search/search.h"
#include "test-util.h"

#include <atomic>
#include <set>
#include <string>

using namespace parallel;

TEST(solve_深度上限标记limited) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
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
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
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

TEST(solve_新通关条件判定) {
    // enter-oracle
    {
        const RuleSet rules = parseRules(R"({
            "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
            "objects": [
                {"type": "player", "id": "A", "map": "oracle:m:epsilon",
                 "position": {"x": 1, "y": 1}}
            ],
            "conditions": [
                {"type": "enter-oracle", "player": "A", "source": "m",
                 "kind": "epsilon"}
            ]
        })");
        const World world = World::initial(rules);
        EXPECT_TRUE(isSolved(rules, world));
        EXPECT_TRUE(rules.conditions[0].kind ==
                    WinConditionType::EnterOracle);
    }
    // lamps
    {
        const RuleSet rules = parseRules(R"({
            "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W",
                                            "WWWWW"]}],
            "objects": [
                {"type": "lamp", "id": "l1", "position": {"x": 1, "y": 1},
                 "signals": ["plate"]},
                {"type": "plate", "id": "plate", "position": {"x": 2, "y": 1}},
                {"type": "box", "id": "b", "position": {"x": 2, "y": 1}},
                {"type": "lamp", "id": "l2", "position": {"x": 3, "y": 1},
                 "signals": ["s"]},
                {"type": "switch", "id": "s", "position": {"x": 3, "y": 2}}
            ],
            "conditions": [{"type": "lamps", "on": ["l1"], "off": ["l2"]}]
        })");
        const World world = World::initial(rules);
        EXPECT_TRUE(isSolved(rules, world));
    }
    // map-cut / entity-cut
    {
        const RuleSet rules = parseRules(R"({
            "maps": [
                {"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W",
                                       "WWWWW"]},
                {"id": "t", "tiles": ["WWWWW", "W...W", "WWWWW"]}
            ],
            "objects": [
                {"type": "switch", "id": "s", "map": "m",
                 "position": {"x": 1, "y": 1}},
                {"type": "door", "id": "d", "map": "m",
                 "position": {"x": 3, "y": 2}, "signals": ["s"]},
                {"type": "parabox", "id": "p", "map": "m",
                 "position": {"x": 3, "y": 2}, "target": "t"},
                {"type": "box", "id": "b", "map": "t",
                 "position": {"x": 1, "y": 1}},
                {"type": "player", "id": "A", "map": "m",
                 "position": {"x": 2, "y": 2}}
            ],
            "conditions": [
                {"type": "map-cut", "map": "t"},
                {"type": "entity-cut", "player": "b"}
            ]
        })");
        World world = World::initial(rules);
        EXPECT_FALSE(isSolved(rules, world));
        TurnScratch scratch;
        runTurn(rules, world, Direction::East, scratch);
        EXPECT_TRUE(isSolved(rules, world));
    }
    // self-contain
    {
        const RuleSet rules = parseRules(R"({
            "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
            "objects": [
                {"type": "parabox", "id": "p", "position": {"x": 2, "y": 1},
                 "target": "m"}
            ],
            "conditions": [{"type": "self-contain", "player": "p"}]
        })");
        const World world = World::initial(rules);
        EXPECT_TRUE(isSolved(rules, world));
    }
    // loop：真循环成立，单帧自环不成立
    {
        const RuleSet rules = parseRules(R"({
            "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W",
                                            "WWWWW"]}],
            "objects": [
                {"type": "conveyor", "id": "a", "position": {"x": 1, "y": 1},
                 "entrance": "west", "exit": "east"},
                {"type": "conveyor", "id": "b", "position": {"x": 2, "y": 1},
                 "entrance": "north", "exit": "south"},
                {"type": "conveyor", "id": "c", "position": {"x": 2, "y": 2},
                 "entrance": "east", "exit": "west"},
                {"type": "conveyor", "id": "d", "position": {"x": 1, "y": 2},
                 "entrance": "south", "exit": "north"},
                {"type": "box", "id": "x", "position": {"x": 1, "y": 1}}
            ],
            "conditions": [{"type": "loop"}]
        })");
        EXPECT_TRUE(rules.hasLoopCondition);
        World world = World::initial(rules);
        EXPECT_FALSE(isSolved(rules, world));
        TurnScratch scratch;
        const TurnResult turn =
            runTurn(rules, world, Direction::North, scratch);
        EXPECT_TRUE(hasRealCycle(turn));
        EXPECT_FALSE(isSolved(rules, world, false));
        EXPECT_TRUE(isSolved(rules, world, true));
    }
}

TEST(solve_新通关条件边界) {
    // enter-oracle：infinity 成立，epsilon 不成立
    {
        const auto level = [](const char *kind) {
            return std::string(R"({
                "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
                "objects": [
                    {"type": "player", "id": "A", "map": "oracle:m:infinity",
                     "position": {"x": 1, "y": 1}}
                ],
                "conditions": [
                    {"type": "enter-oracle", "player": "A", "source": "m",
                     "kind": ")") +
                   kind + R"("}
                ]
            })";
        };
        const RuleSet inf = parseRules(level("infinity"));
        const RuleSet eps = parseRules(level("epsilon"));
        EXPECT_TRUE(isSolved(inf, World::initial(inf)));
        EXPECT_FALSE(isSolved(eps, World::initial(eps)));
    }
    // 被切地图上的灯：cut 前 off 成立，cut 后 on/off 都不成立
    {
        const RuleSet rules = parseRules(R"({
            "maps": [
                {"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W",
                                       "WWWWW"]},
                {"id": "t", "tiles": ["WWWWW", "W...W", "WWWWW"]}
            ],
            "objects": [
                {"type": "switch", "id": "s", "map": "m",
                 "position": {"x": 1, "y": 1}},
                {"type": "lamp", "id": "l", "map": "t",
                 "position": {"x": 1, "y": 1}, "signals": ["s"]},
                {"type": "door", "id": "d", "map": "m",
                 "position": {"x": 3, "y": 2}, "signals": ["s"]},
                {"type": "parabox", "id": "p", "map": "m",
                 "position": {"x": 3, "y": 2}, "target": "t"},
                {"type": "player", "id": "A", "map": "m",
                 "position": {"x": 2, "y": 2}}
            ],
            "conditions": [{"type": "lamps", "off": ["l"]}]
        })");
        World world = World::initial(rules);
        EXPECT_TRUE(isSolved(rules, world));
        TurnScratch scratch;
        runTurn(rules, world, Direction::East, scratch);
        EXPECT_FALSE(isSolved(rules, world));
    }
    // loopFrom > 0 的真循环
    {
        const RuleSet rules = parseRules(R"({
            "maps": [{"id": "m",
                      "tiles": ["WWWWWWWWW", "W.......W", "W.......W",
                                "W.......W", "WWWWWWWWW"]}],
            "objects": [
                {"type": "conveyor", "id": "c0", "position": {"x": 1, "y": 1},
                 "entrance": "west", "exit": "east"},
                {"type": "conveyor", "id": "c1", "position": {"x": 2, "y": 1},
                 "entrance": "west", "exit": "east"},
                {"type": "conveyor", "id": "a", "position": {"x": 3, "y": 1},
                 "entrance": "west", "exit": "east"},
                {"type": "conveyor", "id": "b", "position": {"x": 4, "y": 1},
                 "entrance": "west", "exit": "south"},
                {"type": "conveyor", "id": "c", "position": {"x": 4, "y": 2},
                 "entrance": "north", "exit": "west"},
                {"type": "conveyor", "id": "d", "position": {"x": 3, "y": 2},
                 "entrance": "east", "exit": "north"},
                {"type": "box", "id": "x", "position": {"x": 1, "y": 1}}
            ],
            "conditions": [{"type": "loop"}]
        })");
        World world = World::initial(rules);
        TurnScratch scratch;
        const TurnResult turn =
            runTurn(rules, world, Direction::North, scratch);
        EXPECT_TRUE(turn.loopFrom > 0);
        EXPECT_TRUE(hasRealCycle(turn));
        EXPECT_TRUE(isSolved(rules, world, hasRealCycle(turn)));
    }
    // 单帧自环不算真循环
    {
        const RuleSet rules = parseRules(R"({
            "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
            "objects": [
                {"type": "conveyor", "id": "c", "position": {"x": 2, "y": 1},
                 "entrance": "west", "exit": "north"},
                {"type": "box", "id": "b", "position": {"x": 2, "y": 1}}
            ],
            "conditions": [{"type": "loop"}]
        })");
        World world = World::initial(rules);
        TurnScratch scratch;
        const TurnResult turn =
            runTurn(rules, world, Direction::East, scratch);
        EXPECT_FALSE(hasRealCycle(turn));
        EXPECT_FALSE(isSolved(rules, world, hasRealCycle(turn)));
    }
}

TEST(solve_枚举所有最短解) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "f", "position": {"x": 3, "y": 3}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "f"}]
    })");
    Solver solver(rules);
    SearchOptions options;
    const AllSolutionsResult all = solver.solveAll(options);
    EXPECT_TRUE(all.solved);
    EXPECT_EQ(all.length, 4);
    EXPECT_EQ(all.solutions.size(), size_t{6});
    EXPECT_FALSE(all.truncated);
    std::set<std::string> unique(all.solutions.begin(), all.solutions.end());
    EXPECT_EQ(unique.size(), all.solutions.size());
    for (const std::string &moves : all.solutions)
        EXPECT_EQ(moves.size(), size_t{4});

    options.maxSolutions = 2;
    const AllSolutionsResult capped = solver.solveAll(options);
    EXPECT_TRUE(capped.solved);
    EXPECT_EQ(capped.solutions.size(), size_t{2});
    EXPECT_TRUE(capped.truncated);
}

TEST(solve_枚举所有最短解无解与上限) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W.W.W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "f", "position": {"x": 3, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "f"}]
    })");
    Solver solver(rules);
    SearchOptions options;
    const AllSolutionsResult none = solver.solveAll(options);
    EXPECT_FALSE(none.solved);
    EXPECT_FALSE(none.limited);

    const RuleSet open = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "f", "position": {"x": 3, "y": 3}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "f"}]
    })");
    Solver openSolver(open);
    SearchOptions shallow;
    shallow.maxDepth = 2;
    const AllSolutionsResult limited = openSolver.solveAll(shallow);
    EXPECT_FALSE(limited.solved);
    EXPECT_TRUE(limited.limited);
}

TEST(solve_枚举指定步数与小于步数) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "f", "position": {"x": 3, "y": 2}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "f"}]
    })");
    Solver solver(rules);
    const auto collect = [&](CollectMode mode, int depth) {
        SearchOptions options;
        options.collectMode = mode;
        options.collectDepth = depth;
        return solver.solveAll(options);
    };

    const AllSolutionsResult exact3 = collect(CollectMode::Exact, 3);
    EXPECT_TRUE(exact3.solved);
    EXPECT_EQ(exact3.solutions.size(), size_t{3});
    for (const std::string &moves : exact3.solutions)
        EXPECT_EQ(moves.size(), size_t{3});

    const AllSolutionsResult exact4 = collect(CollectMode::Exact, 4);
    EXPECT_FALSE(exact4.solved);

    const AllSolutionsResult exact5 = collect(CollectMode::Exact, 5);
    EXPECT_TRUE(exact5.solved);
    for (const std::string &moves : exact5.solutions)
        EXPECT_EQ(moves.size(), size_t{5});

    const AllSolutionsResult under3 = collect(CollectMode::Under, 3);
    EXPECT_FALSE(under3.solved);

    const AllSolutionsResult under4 = collect(CollectMode::Under, 4);
    EXPECT_TRUE(under4.solved);
    EXPECT_EQ(under4.solutions.size(), size_t{3});

    const AllSolutionsResult under6 = collect(CollectMode::Under, 6);
    EXPECT_TRUE(under6.solved);
    EXPECT_EQ(under6.solutions.size(),
              exact3.solutions.size() + exact5.solutions.size());
    for (const std::string &moves : under6.solutions)
        EXPECT_TRUE(moves.size() < 6);
}

TEST(solve_循环内非全部帧满足条件不算) {
    const auto expectUnsolved = [](const RuleSet &rules) {
        for (int mode = 0; mode < 3; ++mode) {
            Solver solver(rules);
            SearchOptions options;
            options.maxDepth = 10;
            options.astar = mode != 0;
            options.safeHeuristic = mode == 2;
            const SearchResult result = solver.solve(options);
            EXPECT_FALSE(result.solved);
        }
    };
    expectUnsolved(loopPartialRules());
    expectUnsolved(loopFinalRules());
}

TEST(solve_循环内所有帧满足条件可解) {
    const RuleSet rules = loopAllRules();
    for (int mode = 0; mode < 3; ++mode) {
        Solver solver(rules);
        SearchOptions options;
        options.maxDepth = 10;
        options.astar = mode != 0;
        options.safeHeuristic = mode == 2;
        const SearchResult result = solver.solve(options);
        EXPECT_TRUE(result.solved);
        EXPECT_EQ(result.length, 1);
        EXPECT_EQ(result.moves, std::string("W"));
    }

    Solver solver(rules);
    SearchOptions options;
    options.maxDepth = 10;
    const AllSolutionsResult all = solver.solveAll(options);
    EXPECT_TRUE(all.solved);
    EXPECT_EQ(all.length, 1);
    EXPECT_FALSE(all.solutions.empty());
}

TEST(solve_真循环回合后不再搜索) {
    const RuleSet rules =
        loadRepoRules("solver/tests/fixtures/loop-terminal.json");
    for (int mode = 0; mode < 3; ++mode) {
        Solver solver(rules);
        SearchOptions options;
        options.maxDepth = 30;
        options.astar = mode != 0;
        options.safeHeuristic = mode == 2;
        const SearchResult result = solver.solve(options);
        EXPECT_FALSE(result.solved);
    }
}

TEST(solve_maxStates边界与重复求解) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
    Solver solver(rules);
    SearchOptions options;
    options.maxDepth = 40;
    options.maxStates = 2000000;
    const SearchResult reference = solver.solve(options);
    EXPECT_TRUE(reference.solved);
    EXPECT_EQ(reference.length, 6);
    EXPECT_TRUE(reference.visited > 1);

    // maxStates 为 0/1 时只有根节点入表，仍标记 limited
    for (const size_t maxStates : {size_t{0}, size_t{1}}) {
        options.maxStates = maxStates;
        const SearchResult result = solver.solve(options);
        EXPECT_FALSE(result.solved);
        EXPECT_TRUE(result.limited);
        EXPECT_EQ(result.visited, size_t{1});

        for (int mode = 0; mode < 2; ++mode) {
            options.astar = true;
            options.safeHeuristic = mode == 1;
            const SearchResult astar = solver.solve(options);
            EXPECT_FALSE(astar.solved);
            EXPECT_TRUE(astar.limited);
            EXPECT_EQ(astar.visited, size_t{1});
        }
        options.astar = false;
        options.safeHeuristic = false;
    }

    // maxStates=2 时根节点展开一回合后达到上限
    options.maxStates = 2;
    const SearchResult two = solver.solve(options);
    EXPECT_FALSE(two.solved);
    EXPECT_TRUE(two.limited);
    EXPECT_EQ(two.visited, size_t{2});

    // 同一个 Solver 反复求解：哈希表与节点必须完全复位
    options.maxStates = 2000000;
    for (int iteration = 0; iteration < 3; ++iteration) {
        const SearchResult again = solver.solve(options);
        EXPECT_TRUE(again.solved);
        EXPECT_EQ(again.length, reference.length);
        EXPECT_EQ(again.moves, reference.moves);
        EXPECT_EQ(again.expanded, reference.expanded);
        EXPECT_EQ(again.visited, reference.visited);
    }

    // 大预算缩回小预算再恢复，表容量两个方向都要能重建
    options.maxStates = 0;
    const SearchResult shrunk = solver.solve(options);
    EXPECT_FALSE(shrunk.solved);
    EXPECT_TRUE(shrunk.limited);
    options.maxStates = 2000000;
    const SearchResult restored = solver.solve(options);
    EXPECT_TRUE(restored.solved);
    EXPECT_EQ(restored.moves, reference.moves);
    EXPECT_EQ(restored.visited, reference.visited);

    // A* 的三种模式共用同一张表，重复求解结果应与新 Solver 一致
    for (int mode = 0; mode < 3; ++mode) {
        SearchOptions astarOptions;
        astarOptions.maxDepth = 40;
        astarOptions.maxStates = 2000000;
        astarOptions.astar = true;
        astarOptions.safeHeuristic = mode == 1;
        astarOptions.reopen = mode == 2;
        Solver fresh(rules);
        const SearchResult expected = fresh.solve(astarOptions);
        EXPECT_TRUE(expected.solved);
        Solver reused(rules);
        for (int iteration = 0; iteration < 2; ++iteration) {
            const SearchResult again = reused.solve(astarOptions);
            EXPECT_TRUE(again.solved);
            EXPECT_EQ(again.length, expected.length);
            EXPECT_EQ(again.moves, expected.moves);
            EXPECT_EQ(again.expanded, expected.expanded);
            EXPECT_EQ(again.visited, expected.visited);
        }
    }
}

TEST(solve_大搜索重复求解) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/3-6.json");
    Solver solver(rules);
    SearchOptions options;
    options.maxDepth = 40;
    options.maxStates = 2000000;
    const SearchResult first = solver.solve(options);
    EXPECT_TRUE(first.solved);
    // 超过一次性扩表阈值，覆盖扩表后复用同一 Solver 的路径
    EXPECT_TRUE(first.visited > 65536);

    for (int iteration = 0; iteration < 2; ++iteration) {
        const SearchResult again = solver.solve(options);
        EXPECT_TRUE(again.solved);
        EXPECT_EQ(again.length, first.length);
        EXPECT_EQ(again.moves, first.moves);
        EXPECT_EQ(again.expanded, first.expanded);
        EXPECT_EQ(again.visited, first.visited);
    }

    // 单线程与多线程（4 线程）给出相同最优长度，且多线程多次运行完全确定
    SearchOptions single = options;
    single.threads = 1;
    const SearchResult singleRes = solver.solve(single);
    EXPECT_TRUE(singleRes.solved);
    EXPECT_EQ(singleRes.length, first.length);

    SearchOptions multi = options;
    multi.threads = 4;
    const SearchResult m1 = solver.solve(multi);
    const SearchResult m2 = solver.solve(multi);
    EXPECT_TRUE(m1.solved);
    EXPECT_EQ(m1.length, singleRes.length);
    EXPECT_EQ(m1.moves, m2.moves);
    EXPECT_EQ(m1.expanded, m2.expanded);
    EXPECT_EQ(m1.visited, m2.visited);
}

TEST(solve_默认参数不受超时与取消影响) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
    Solver solver(rules);
    SearchOptions options;
    options.maxDepth = 40;
    options.maxStates = 2000000;
    const SearchResult result = solver.solve(options);
    EXPECT_TRUE(result.solved);
    EXPECT_EQ(result.length, 6);
    EXPECT_FALSE(result.timedOut);
    EXPECT_FALSE(result.cancelled);

    const AllSolutionsResult all = solver.solveAll(options);
    EXPECT_TRUE(all.solved);
    EXPECT_FALSE(all.timedOut);
    EXPECT_FALSE(all.cancelled);
}

TEST(solve_墙钟超时中断) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
    for (int mode = 0; mode < 4; ++mode) {
        Solver solver(rules);
        SearchOptions options;
        options.astar = mode != 0;
        options.safeHeuristic = mode == 2;
        options.reopen = mode == 3;
        options.timeoutSeconds = 1e-12;
        const SearchResult result = solver.solve(options);
        EXPECT_FALSE(result.solved);
        EXPECT_TRUE(result.timedOut);
        EXPECT_FALSE(result.cancelled);
        EXPECT_FALSE(result.limited);
        EXPECT_TRUE(result.moves.empty());
    }
}

TEST(solve_外部取消中断) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
    std::atomic<bool> cancel{true};
    for (int mode = 0; mode < 4; ++mode) {
        Solver solver(rules);
        SearchOptions options;
        options.astar = mode != 0;
        options.safeHeuristic = mode == 2;
        options.reopen = mode == 3;
        options.cancel = &cancel;
        const SearchResult result = solver.solve(options);
        EXPECT_FALSE(result.solved);
        EXPECT_TRUE(result.cancelled);
        EXPECT_FALSE(result.timedOut);
        EXPECT_FALSE(result.limited);
        EXPECT_TRUE(result.moves.empty());
    }
}

TEST(solve_枚举全部解超时与取消中断) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
    Solver solver(rules);

    SearchOptions timeoutOptions;
    timeoutOptions.timeoutSeconds = 1e-12;
    const AllSolutionsResult timed = solver.solveAll(timeoutOptions);
    EXPECT_FALSE(timed.solved);
    EXPECT_TRUE(timed.timedOut);
    EXPECT_FALSE(timed.cancelled);
    EXPECT_FALSE(timed.limited);
    EXPECT_TRUE(timed.solutions.empty());

    std::atomic<bool> cancel{true};
    SearchOptions cancelOptions;
    cancelOptions.cancel = &cancel;
    const AllSolutionsResult cancelled = solver.solveAll(cancelOptions);
    EXPECT_FALSE(cancelled.solved);
    EXPECT_TRUE(cancelled.cancelled);
    EXPECT_FALSE(cancelled.timedOut);
    EXPECT_FALSE(cancelled.limited);
    EXPECT_TRUE(cancelled.solutions.empty());
}

TEST(solve_精确双向BFS与单向BFS最短步数一致并减少展开) {
    const auto verifyMoves = [](const RuleSet &rules,
                                const std::string &moves) {
        World w = World::initial(rules);
        TurnScratch sc;
        sc.trackLoopWin = rules.hasLoopCondition;
        bool lastLooped = false;
        for (char c : moves) {
            Direction d = Direction::North;
            if (c == 'N')
                d = Direction::North;
            else if (c == 'S')
                d = Direction::South;
            else if (c == 'E')
                d = Direction::East;
            else if (c == 'W')
                d = Direction::West;
            const TurnResult tr = runTurn(rules, w, d, sc);
            EXPECT_TRUE(tr.frames > 0);
            lastLooped = hasRealCycle(tr);
        }
        EXPECT_TRUE(isSolved(rules, w, lastLooped));
    };

    for (const char *rel : {"levels/1-1.json", "levels/2-c2.json",
                            "levels/3-2.json", "levels/ex/ex1-2.json"}) {
        const RuleSet rules = loadRepoRules(rel);
        SearchOptions fwdOpt;
        fwdOpt.threads = 1;
        const SearchResult fwd = Solver(rules).solve(fwdOpt);
        EXPECT_TRUE(fwd.solved);

        SearchOptions biOpt;
        biOpt.threads = 1;
        biOpt.bidirectional = true;
        const SearchResult bi = Solver(rules).solve(biOpt);
        EXPECT_TRUE(bi.solved);
        EXPECT_TRUE(bi.usedBidirectional);
        EXPECT_TRUE(bi.bidirReverseDepthReached >= 1);
        EXPECT_EQ(bi.length, fwd.length);
        EXPECT_TRUE(bi.visited <= fwd.visited);
        verifyMoves(rules, bi.moves);
    }

    // 含 loop 或 map-cut 的关应自动回退单向 BFS 且结果完全一致
    for (const char *rel : {"levels/9-1.json", "levels/7-1.json"}) {
        const RuleSet rules = loadRepoRules(rel);
        SearchOptions fwdOpt;
        const SearchResult fwd = Solver(rules).solve(fwdOpt);
        SearchOptions biOpt;
        biOpt.bidirectional = true;
        const SearchResult bi = Solver(rules).solve(biOpt);
        EXPECT_TRUE(bi.solved);
        EXPECT_FALSE(bi.usedBidirectional);
        EXPECT_EQ(bi.length, fwd.length);
    }
}
