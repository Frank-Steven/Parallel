// SPDX-License-Identifier: MIT

#include "engine/reverse.h"
#include "harness.h"
#include "test-util.h"
#include "util/json.h"

#include <fstream>
#include <iostream>
#include <string>
#include <unordered_set>
#include <vector>

using namespace parallel;

namespace {

    struct KeyHash {
        int words = 1;
        size_t operator()(const Key &k) const {
            return static_cast<size_t>(hashKey(k, words));
        }
    };

    /**
     * 在给定关卡上跑限定规模正向 BFS，收集所有「非切割、单帧」真实转移边 (S, dir) -> S'，
     * 逐条验证 Precision = 100% 且 Recall = 100%。
     */
    size_t verifyPrecisionAndRecall(const RuleSet &rules,
                                    size_t maxForwardStates,
                                    size_t maxCheckedEdges) {
        constexpr Direction kDirs[4] = {Direction::North, Direction::East,
                                        Direction::South, Direction::West};
        const int words = rules.layout.wordCount;
        TurnScratch scratch;
        scratch.trackLoopWin = true;

        std::vector<World> queue;
        std::unordered_set<Key, KeyHash> seen(256, KeyHash{words});
        World start = World::initial(rules);
        queue.push_back(start);
        seen.insert(packKey(rules, start));

        struct Edge {
            World from;
            Direction dir;
            World to;
        };
        std::vector<Edge> edges;
        edges.reserve(maxCheckedEdges);

        for (size_t head = 0;
             head < queue.size() && edges.size() < maxCheckedEdges; ++head) {
            const World cur = queue[head]; // 值拷贝：内层 queue.push_back 扩容不会使引用失效
            for (Direction dir : kDirs) {
                World next = cur;
                const TurnResult turn = runTurn(rules, next, dir, scratch);
                if (turn.frames == 0)
                    continue;
                const bool noCut =
                    next.cut == cur.cut && next.alive == cur.alive;
                const bool singleFrame =
                    turn.frames == 1 && !hasRealCycle(turn);
                if (noCut && singleFrame && edges.size() < maxCheckedEdges) {
                    edges.push_back(Edge{cur, dir, next});
                }
                if (!hasRealCycle(turn) && seen.size() < maxForwardStates) {
                    const Key nk = packKey(rules, next);
                    if (seen.insert(nk).second)
                        queue.push_back(next);
                }
            }
        }

        EXPECT_TRUE(!edges.empty());

        for (const Edge &edge : edges) {
            const Key fromKey = packKey(rules, edge.from);
            const Key toKey = packKey(rules, edge.to);
            const PredecessorResult res =
                predecessors(rules, edge.to, false, edge.dir, scratch);
            EXPECT_FALSE(res.truncated);

            bool recalled = false;
            for (const World &pred : res.predecessors) {
                World replay = pred;
                const TurnResult turn =
                    runTurn(rules, replay, edge.dir, scratch);
                EXPECT_TRUE(turn.frames > 0);
                EXPECT_FALSE(hasRealCycle(turn));
                EXPECT_TRUE(keyEquals(packKey(rules, replay), toKey, words));
                if (keyEquals(packKey(rules, pred), fromKey, words))
                    recalled = true;
            }
            if (!recalled) {
                std::cerr << "RECALL MISS dir=" << static_cast<int>(edge.dir)
                          << "\n  from=" << debugStateHash(rules, edge.from)
                          << "\n  to  =" << debugStateHash(rules, edge.to)
                          << "\n  returned=" << res.predecessors.size()
                          << "\n";
            }
            EXPECT_TRUE(recalled);
        }

        return edges.size();
    }

} // namespace

TEST(reverse_十章代表关卡精确率与召回率100) {
    const char *levels[] = {
        "levels/1-1.json",   "levels/1-4.json",  "levels/2-3.json",
        "levels/2-c4.json",  "levels/3-1.json",  "levels/3-2.json",
        "levels/4-1.json",   "levels/5-1.json",  "levels/5-3.json",
        "levels/5-4.json",   "levels/5-c2.json", "levels/6-1.json",
        "levels/6-3.json",   "levels/6-4.json",  "levels/6-c5.json",
        "levels/7-3.json",   "levels/8-1.json",  "levels/8-c2.json",
        "levels/9-1.json",   "levels/10-1.json",
    };
    size_t totalEdges = 0;
    for (const char *rel : levels) {
        const RuleSet rules = loadRepoRules(rel);
        totalEdges += verifyPrecisionAndRecall(rules, 40, 60);
    }
    std::cout << "  reverse checked " << totalEdges
              << " real transitions across 20 levels (Precision=100%, Recall=100%)\n";
}

TEST(reverse_全67关非切割单帧精确率与召回率100) {
    const Json index = parseJson(readTextFile(repoPath("levels/index.json")));
    std::vector<std::string> files;
    for (const Json &chapter : index.at("chapters").array) {
        for (const Json &lvl : chapter.at("levels").array)
            files.push_back("levels/" + lvl.string);
        if (const Json *challenges = chapter.find("challenges")) {
            for (const Json &lvl : challenges->array)
                files.push_back("levels/" + lvl.string);
        }
    }
    EXPECT_EQ(files.size(), size_t{67});

    size_t totalEdges = 0;
    size_t levelsWithEdges = 0;
    for (const std::string &rel : files) {
        const RuleSet rules = loadRepoRules(rel);
        // 某些关如 9-1 开局大部分方向立刻进多帧传送带，跳过 0 条单帧边的情况
        constexpr Direction kDirs[4] = {Direction::North, Direction::East,
                                        Direction::South, Direction::West};
        const int words = rules.layout.wordCount;
        TurnScratch scratch;
        scratch.trackLoopWin = true;

        std::vector<World> queue;
        std::unordered_set<Key, KeyHash> seen(128, KeyHash{words});
        World start = World::initial(rules);
        queue.push_back(start);
        seen.insert(packKey(rules, start));

        struct Edge {
            World from;
            Direction dir;
            World to;
        };
        std::vector<Edge> edges;
        for (size_t head = 0; head < queue.size() && edges.size() < 25;
             ++head) {
            const World cur = queue[head]; // 值拷贝：内层 queue.push_back 扩容不会使引用失效
            for (Direction dir : kDirs) {
                World next = cur;
                const TurnResult turn = runTurn(rules, next, dir, scratch);
                if (turn.frames == 0)
                    continue;
                const bool noCut =
                    next.cut == cur.cut && next.alive == cur.alive;
                const bool singleFrame =
                    turn.frames == 1 && !hasRealCycle(turn);
                if (noCut && singleFrame && edges.size() < 25)
                    edges.push_back(Edge{cur, dir, next});
                if (!hasRealCycle(turn) && seen.size() < 30) {
                    const Key nk = packKey(rules, next);
                    if (seen.insert(nk).second)
                        queue.push_back(next);
                }
            }
        }
        if (edges.empty())
            continue;
        ++levelsWithEdges;
        for (const Edge &edge : edges) {
            const Key fromKey = packKey(rules, edge.from);
            const Key toKey = packKey(rules, edge.to);
            const PredecessorResult res =
                predecessors(rules, edge.to, false, edge.dir, scratch);
            if (res.truncated) {
                std::cerr << "TRUNCATED on " << rel << " dir="
                          << static_cast<int>(edge.dir) << "\n";
            }
            EXPECT_FALSE(res.truncated);
            bool recalled = false;
            for (const World &pred : res.predecessors) {
                World replay = pred;
                const TurnResult turn =
                    runTurn(rules, replay, edge.dir, scratch);
                EXPECT_TRUE(turn.frames > 0);
                EXPECT_FALSE(hasRealCycle(turn));
                EXPECT_TRUE(keyEquals(packKey(rules, replay), toKey, words));
                if (keyEquals(packKey(rules, pred), fromKey, words))
                    recalled = true;
            }
            if (!recalled) {
                std::cerr << "RECALL MISS on " << rel
                          << " dir=" << static_cast<int>(edge.dir)
                          << "\n  from=" << debugStateHash(rules, edge.from)
                          << "\n  to  =" << debugStateHash(rules, edge.to)
                          << "\n";
            }
            EXPECT_TRUE(recalled);
        }
        totalEdges += edges.size();
    }
    std::cout << "  all-67 audit: " << levelsWithEdges << "/67 levels, "
              << totalEdges << " edges verified (Precision=100%, Recall=100%)\n";
}

TEST(reverse_全67关witness完整轨迹精确率与召回率100) {
    std::ifstream in(repoPath("solver/tests/witnesses.txt"));
    EXPECT_TRUE(static_cast<bool>(in));

    size_t checkedSteps = 0;
    size_t skippedSteps = 0;
    size_t levels = 0;
    std::string line;
    while (std::getline(in, line)) {
        if (line.empty())
            continue;
        const size_t colon = line.find(':');
        EXPECT_NE(colon, std::string::npos);
        const std::string levelName = line.substr(0, colon);
        const std::string moves = line.substr(colon + 1);
        const RuleSet rules = loadRepoRules("levels/" + levelName);
        const int words = rules.layout.wordCount;
        TurnScratch scratch;
        scratch.trackLoopWin = true;
        World cur = World::initial(rules);
        ++levels;

        for (size_t stepIdx = 0; stepIdx < moves.size(); ++stepIdx) {
            const char ch = moves[stepIdx];
            Direction dir = Direction::North;
            if (ch == 'N')
                dir = Direction::North;
            else if (ch == 'S')
                dir = Direction::South;
            else if (ch == 'E')
                dir = Direction::East;
            else if (ch == 'W')
                dir = Direction::West;
            else
                continue;

            World next = cur;
            const TurnResult turn = runTurn(rules, next, dir, scratch);
            EXPECT_TRUE(turn.frames > 0);
            const bool noMapCut = next.cut == cur.cut;
            if (noMapCut) {
                const bool looped = hasRealCycle(turn);
                const Key fromKey = packKey(rules, cur);
                const Key toKey = packKey(rules, next);
                const PredecessorResult res =
                    predecessors(rules, next, looped, dir, scratch);
                if (res.truncated) {
                    std::cerr << "WITNESS TRUNCATED on " << levelName
                              << " step " << stepIdx << "\n";
                }
                EXPECT_FALSE(res.truncated);
                bool recalled = false;
                for (const World &pred : res.predecessors) {
                    World replay = pred;
                    const TurnResult rt = runTurn(rules, replay, dir, scratch);
                    EXPECT_TRUE(rt.frames > 0);
                    EXPECT_EQ(hasRealCycle(rt), looped);
                    EXPECT_TRUE(
                        keyEquals(packKey(rules, replay), toKey, words));
                    if (keyEquals(packKey(rules, pred), fromKey, words))
                        recalled = true;
                }
                if (!recalled) {
                    std::cerr << "WITNESS RECALL MISS on " << levelName
                              << " step " << stepIdx << " dir=" << ch
                              << " frames=" << turn.frames
                              << " looped=" << looped
                              << "\n  from=" << debugStateHash(rules, cur)
                              << "\n  to  =" << debugStateHash(rules, next)
                              << "\n";
                }
                EXPECT_TRUE(recalled);
                ++checkedSteps;
            } else {
                ++skippedSteps;
            }
            cur = next;
        }
    }
    EXPECT_EQ(levels, size_t{67});
    std::cout << "  witness-67 audit: " << checkedSteps
              << " non-map-cut steps verified (incl. entity-cut, multi-frame conveyor & loop), "
              << skippedSteps << " map-cut steps skipped (Precision=100%, Recall=100%)\n";
}

TEST(reverse_出容器直穿传送门与旋转自含) {
    const RuleSet rules = parseRules(R"({
        "maps": [
            {"id": "m", "tiles": ["WWWWWWW", "W..W..W", "W..W..W", "W..W..W", "WWWWWWW"]},
            {"id": "t", "tiles": ["WWW", "W..", "WWW"]}
        ],
        "objects": [
            {"type": "player", "id": "A", "map": "t", "position": {"x": 2, "y": 1}},
            {"type": "parabox", "id": "P", "map": "m", "position": {"x": 2, "y": 2}, "target": "t"},
            {"type": "portal", "id": "pt",
             "a": {"mapId": "m", "position": {"x": 3, "y": 2}, "direction": "west"},
             "b": {"mapId": "m", "position": {"x": 3, "y": 2}, "direction": "east"}}
        ],
        "conditions": []
    })");
    World start = World::initial(rules);
    World next = start;
    TurnScratch scratch;
    const TurnResult turn = runTurn(rules, next, Direction::East, scratch);
    EXPECT_EQ(turn.frames, 1);

    const PredecessorResult res =
        predecessors(rules, next, false, Direction::East, scratch);
    EXPECT_FALSE(res.truncated);
    bool found = false;
    const Key startKey = packKey(rules, start);
    for (const World &pred : res.predecessors) {
        if (keyEquals(packKey(rules, pred), startKey, rules.layout.wordCount))
            found = true;
    }
    EXPECT_TRUE(found);
    EXPECT_TRUE(allPredecessors(rules, next, false, scratch).size() >=
                res.predecessors.size());
}

TEST(reverse_单步传送带主入口抢格) {
    const RuleSet rules = parseRules(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "map": "m", "position": {"x": 1, "y": 1}},
            {"type": "player", "id": "B", "map": "m", "position": {"x": 2, "y": 2},
             "orientation": {"rotation": 3}},
            {"type": "conveyor", "id": "c", "map": "m", "position": {"x": 2, "y": 1},
             "entrance": "west", "exit": "north"}
        ],
        "conditions": []
    })");
    World start = World::initial(rules);
    World next = start;
    TurnScratch scratch;
    const TurnResult turn = runTurn(rules, next, Direction::East, scratch);
    EXPECT_EQ(turn.frames, 1);

    const PredecessorResult res =
        predecessors(rules, next, false, Direction::East, scratch);
    EXPECT_FALSE(res.truncated);
    bool found = false;
    const Key startKey = packKey(rules, start);
    for (const World &pred : res.predecessors) {
        if (keyEquals(packKey(rules, pred), startKey, rules.layout.wordCount))
            found = true;
    }
    EXPECT_TRUE(found);
}
