#include "engine/turn.h"
#include "harness.h"
#include "test-util.h"

#include <cstdlib>
#include <filesystem>
#include <iostream>
#include <stdexcept>
#include <string>
#include <unordered_set>
#include <vector>

using namespace parallel;

namespace {

    struct KeyHash {
        int words = 1;
        size_t operator()(const Key &key) const {
            return static_cast<size_t>(hashKey(key, words));
        }
    };

    struct KeyEqual {
        bool operator()(const Key &a, const Key &b) const { return a == b; }
    };

    RuleSet loadTraceLevel(const std::string &name) {
        const std::string inLevels = repoPath("solver/tests/fixtures/legacy-levels/" + name);
        if (std::filesystem::exists(inLevels)) {
            return RuleSet::fromLevel(loadLevelFile(inLevels));
        }
        const std::string inSolver = repoPath("solver/tests/levels/" + name);
        return RuleSet::fromLevel(loadLevelFile(inSolver));
    }

} // namespace

TEST(trace_逐节点对拍) {
    const std::string traceDir = repoPath("solver/tests/traces");
    std::vector<std::string> files;
    if (std::filesystem::exists(traceDir)) {
        for (const auto &entry :
             std::filesystem::directory_iterator(traceDir)) {
            if (entry.path().extension() == ".json") {
                files.push_back(entry.path().string());
            }
        }
    }
    if (files.empty()) {
        if (std::getenv("SOLVER_REQUIRE_TRACE") != nullptr) {
            throw std::runtime_error(
                "未生成 golden trace；请先运行 solver-trace.test.ts");
        }
        std::cout << "  [跳过] 未生成 golden trace，生成命令：\n"
                  << "    SOLVER_TRACE=1 SOLVER_TRACE_SOLVE=1 "
                     "SOLVER_TRACE_DEPTH=7 yarn test "
                     "src/core/solver-trace.test.ts\n";
        return;
    }

    size_t totalNodes = 0;
    for (const std::string &file : files) {
        const Json root = parseJson(readTextFile(file));
        const std::string levelName = root.at("level").string;
        const int maxDepth =
            static_cast<int>(root.at("depth").number);
        const bool truncated =
            root.find("truncated") != nullptr &&
            root.at("truncated").boolean;

        const RuleSet rules = loadTraceLevel(levelName);
        World start = World::initial(rules);
        EXPECT_EQ(digestOf(rules, start), root.at("root").string);

        TurnScratch scratch;
        struct Entry {
            World world;
            int depth;
        };
        std::vector<Entry> queue;
        queue.push_back(Entry{start, 0});
        std::unordered_set<Key, KeyHash, KeyEqual> visited(
            16, KeyHash{rules.layout.wordCount});
        visited.insert(packKey(rules, start));

        size_t head = 0;
        const Json &nodes = root.at("nodes");
        for (size_t i = 0; i < nodes.array.size(); ++i) {
            const Json &record = nodes.array[i];
            if (head >= queue.size()) {
                throw std::runtime_error(levelName + " 第 " +
                                         std::to_string(i) +
                                         " 个节点在 C++ 队列中不存在");
            }
            Entry current = queue[head++];
            ++totalNodes;
            EXPECT_EQ(digestOf(rules, current.world),
                      record.at("i").string);

            const Json &succ = record.at("s");
            EXPECT_EQ(succ.array.size(), size_t{4});

            for (int d = 0; d < 4; ++d) {
                World next = current.world;
                const TurnResult turn = runTurn(
                    rules, next, static_cast<Direction>(d), scratch);
                const Json &entry = succ.array[static_cast<size_t>(d)];
                const int states =
                    static_cast<int>(entry.array[0].number);
                if (turn.frames != states) {
                    throw std::runtime_error(
                        levelName + " 节点 " + std::to_string(i) + " 方向 " +
                        std::to_string(d) + "：帧数 C++ " +
                        std::to_string(turn.frames) + "，golden " +
                        std::to_string(states) + "\n状态：" +
                        debugStateHash(rules, current.world));
                }
                if (states == 0) {
                    EXPECT_TRUE(entry.array[1].type == Json::Type::Null);
                    continue;
                }
                const std::string actual = digestOf(rules, next);
                if (actual != entry.array[1].string) {
                    throw std::runtime_error(
                        levelName + " 节点 " + std::to_string(i) + " 方向 " +
                        std::to_string(d) + "：后继不同\n  起点：" +
                        debugStateHash(rules, current.world) + "\n  终点：" +
                        debugStateHash(rules, next) + "\n  C++ " + actual +
                        "，golden " + entry.array[1].string);
                }

                const Key key = packKey(rules, next);
                if (current.depth < maxDepth &&
                    visited.insert(key).second) {
                    queue.push_back(Entry{next, current.depth + 1});
                }
            }
        }
        if (!truncated) {
            EXPECT_EQ(head, queue.size());
        }
    }
    EXPECT_TRUE(totalNodes > 0);
}
