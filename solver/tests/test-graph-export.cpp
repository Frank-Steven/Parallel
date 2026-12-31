// SPDX-License-Identifier: MIT

#include "analysis/graph-export.h"
#include "engine/turn.h"
#include "harness.h"
#include "test-util.h"
#include "util/json.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

using namespace parallel;

namespace {

    constexpr Direction kExportDirs[4] = {Direction::North, Direction::East,
                                          Direction::South, Direction::West};

    void verifyParentChain(const RuleSet &rules, const ExportedStateGraph &g,
                           int32_t targetNode) {
        std::vector<int8_t> moves;
        int32_t cur = targetNode;
        size_t guard = 0;
        while (cur > 0) {
            EXPECT_TRUE(guard++ <= g.parent.size());
            const int8_t mv = g.parentMove[static_cast<size_t>(cur)];
            EXPECT_TRUE(mv >= 0 && mv < 4);
            moves.push_back(mv);
            cur = g.parent[static_cast<size_t>(cur)];
            EXPECT_TRUE(cur >= 0);
        }
        EXPECT_EQ(cur, 0);
        std::reverse(moves.begin(), moves.end());
        EXPECT_EQ(moves.size(),
                  static_cast<size_t>(
                      g.distFromStart[static_cast<size_t>(targetNode)]));

        World w = World::initial(rules);
        TurnScratch scratch;
        int32_t walked = 0;
        for (int8_t mv : moves) {
            const int32_t nextNode =
                g.out[static_cast<size_t>(walked) * 4 + static_cast<size_t>(mv)];
            EXPECT_TRUE(nextNode >= 0);
            runTurn(rules, w, kExportDirs[mv], scratch);
            walked = nextNode;
        }
        EXPECT_EQ(walked, targetNode);
    }

} // namespace

TEST(graph_export_basic_level) {
    const std::string path = repoPath("levels/1-1.json");
    const std::string raw = readTextFile(path);
    const LevelData level = parseLevel(parseJson(raw));
    const RuleSet rules = RuleSet::fromLevel(level);

    GraphExportOptions opt;
    opt.computeLayout = false;
    opt.levelPath = "levels/1-1.json";
    opt.levelJson = raw;
    const ExportedStateGraph g = buildExportedStateGraph(level, rules, opt);

    EXPECT_FALSE(g.truncated);
    EXPECT_TRUE(g.parent.size() > 1);
    EXPECT_EQ(g.parent[0], -1);
    EXPECT_EQ(g.parentMove[0], -1);
    EXPECT_TRUE(g.optimalLength > 0);
    EXPECT_EQ(static_cast<int>(g.optimalMoves.size()), g.optimalLength);
    EXPECT_TRUE(g.hasScoreSummary);
    EXPECT_TRUE(g.score.total > 0.0);
    EXPECT_TRUE(g.sccSize.size() >= 1);

    size_t sccTotal = 0;
    for (uint32_t sz : g.sccSize)
        sccTotal += sz;
    EXPECT_EQ(sccTotal, g.stateGraph.liveStates);

    const size_t step = std::max<size_t>(1, g.parent.size() / 16);
    for (size_t u = 0; u < g.parent.size(); u += step)
        verifyParentChain(rules, g, static_cast<int32_t>(u));
}

TEST(graph_export_truncation_uses_out_of_scope_sentinel) {
    const LevelData level = loadLevelFile(repoPath("levels/1-1.json"));
    const RuleSet rules = RuleSet::fromLevel(level);

    GraphExportOptions opt;
    opt.maxStates = 8;
    opt.computeLayout = false;
    const ExportedStateGraph g = buildExportedStateGraph(level, rules, opt);

    EXPECT_TRUE(g.truncated);
    EXPECT_EQ(g.parent.size(), size_t{8});
    EXPECT_FALSE(g.hasScoreSummary);

    bool sawOutOfScope = false;
    for (int32_t target : g.out) {
        if (target == kExportOutOfScope) {
            sawOutOfScope = true;
            break;
        }
    }
    EXPECT_TRUE(sawOutOfScope);
    // 含活态 SCC 的截断无死局关卡：截断前沿 -4 不得误计为 SCC 悬崖出边
    const LevelData room = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWW",
            "W.....W",
            "W.....W",
            "W.....W",
            "WWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 2, "y": 2}},
            {"type": "flag", "id": "f", "position": {"x": 3, "y": 2}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "f"}]
    })"));
    const RuleSet roomRules = RuleSet::fromLevel(room);
    GraphExportOptions roomOpt;
    roomOpt.maxStates = 6;
    roomOpt.computeLayout = false;
    const ExportedStateGraph rg = buildExportedStateGraph(room, roomRules, roomOpt);
    EXPECT_TRUE(rg.truncated);
    EXPECT_TRUE(rg.sccSize.size() >= 1);
    for (uint32_t cliffOut : rg.sccCliffOutCount) {
        EXPECT_EQ(cliffOut, uint32_t{0});
    }
}

TEST(graph_export_dead_depth_pruning_preserves_parent_chain_and_preprune_stats) {
    // 带可推箱死角的关卡：确保同时存在活态与深层必死态
    const std::string raw = R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWW",
            "W.....W",
            "W.....W",
            "W.....W",
            "WWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 2, "y": 2}},
            {"type": "box", "id": "B", "position": {"x": 3, "y": 2}},
            {"type": "flag", "id": "fb", "position": {"x": 4, "y": 2}}
        ],
        "conditions": [{"type": "match", "player": "B", "flag": "fb"}]
    })";
    const LevelData level = parseLevel(parseJson(raw));
    const RuleSet rules = RuleSet::fromLevel(level);

    GraphExportOptions fullOpt;
    fullOpt.computeLayout = false;
    fullOpt.deadDepth = -1;
    const ExportedStateGraph full =
        buildExportedStateGraph(level, rules, fullOpt);

    GraphExportOptions prunedOpt;
    prunedOpt.computeLayout = false;
    prunedOpt.deadDepth = 0;
    const ExportedStateGraph pruned =
        buildExportedStateGraph(level, rules, prunedOpt);

    EXPECT_TRUE(full.stateGraph.deadStates > 0);
    EXPECT_EQ(pruned.stateGraph.totalStates, full.stateGraph.totalStates);
    EXPECT_EQ(pruned.stateGraph.liveStates, full.stateGraph.liveStates);
    EXPECT_EQ(pruned.stateGraph.deadStates, full.stateGraph.deadStates);
    EXPECT_EQ(pruned.parent.size() + pruned.prunedDeadStates,
              full.parent.size());
    EXPECT_TRUE(pruned.prunedDeadStates > 0);

    bool sawOutOfScope = false;
    for (int32_t target : pruned.out) {
        if (target == kExportOutOfScope) {
            sawOutOfScope = true;
            break;
        }
    }
    EXPECT_TRUE(sawOutOfScope);

    for (size_t u = 0; u < pruned.parent.size(); ++u)
        verifyParentChain(rules, pruned, static_cast<int32_t>(u));
}

TEST(graph_export_unwinnable_skips_dead_depth) {
    const std::string raw = R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWW",
            "W..W..W",
            "WWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "fa", "position": {"x": 5, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "fa"}]
    })";
    const LevelData level = parseLevel(parseJson(raw));
    const RuleSet rules = RuleSet::fromLevel(level);

    GraphExportOptions opt;
    opt.computeLayout = false;
    opt.deadDepth = 0;
    const ExportedStateGraph g = buildExportedStateGraph(level, rules, opt);

    EXPECT_EQ(g.parent.size(), size_t{2});
    EXPECT_EQ(g.prunedDeadStates, size_t{0});
    EXPECT_EQ(g.optimalLength, -1);
    EXPECT_TRUE(g.optimalMoves.empty());
    EXPECT_FALSE(g.hasScoreSummary);
}

TEST(graph_export_loop_level_marks_win_loop_out) {
    const LevelData level =
        loadLevelFile(repoPath("solver/tests/astar-levels/loop-goal.json"));
    const RuleSet rules = RuleSet::fromLevel(level);

    GraphExportOptions opt;
    opt.computeLayout = false;
    const ExportedStateGraph g = buildExportedStateGraph(level, rules, opt);

    EXPECT_TRUE(g.optimalLength > 0);
    bool sawWinLoop = false;
    bool sawWinLoopFlag = false;
    for (size_t u = 0; u < g.parent.size(); ++u) {
        for (int d = 0; d < 4; ++d) {
            if (g.out[u * 4 + static_cast<size_t>(d)] == kExportWinLoop) {
                sawWinLoop = true;
                if ((g.flags[u] & kNodeFlagWinLoopOut) != 0)
                    sawWinLoopFlag = true;
            }
        }
    }
    EXPECT_TRUE(sawWinLoop);
    EXPECT_TRUE(sawWinLoopFlag);
}

TEST(graph_layout_3d_finite_and_spread) {
    const LevelData level = loadLevelFile(repoPath("levels/1-1.json"));
    const RuleSet rules = RuleSet::fromLevel(level);

    GraphExportOptions opt;
    opt.computeLayout = true;
    const ExportedStateGraph g = buildExportedStateGraph(level, rules, opt);

    const size_t N = g.parent.size();
    const size_t S = g.sccSize.size();
    EXPECT_TRUE(g.layoutComputed);
    EXPECT_EQ(g.pos.size(), N * 3);
    EXPECT_EQ(g.sccPos.size(), S * 3);

    float minX = 1e30f, maxX = -1e30f;
    float minY = 1e30f, maxY = -1e30f;
    float minZ = 1e30f, maxZ = -1e30f;
    for (size_t i = 0; i < N; ++i) {
        const float x = g.pos[i * 3 + 0];
        const float y = g.pos[i * 3 + 1];
        const float z = g.pos[i * 3 + 2];
        EXPECT_TRUE(std::isfinite(x));
        EXPECT_TRUE(std::isfinite(y));
        EXPECT_TRUE(std::isfinite(z));
        minX = std::min(minX, x);
        maxX = std::max(maxX, x);
        minY = std::min(minY, y);
        maxY = std::max(maxY, y);
        minZ = std::min(minZ, z);
        maxZ = std::max(maxZ, z);
    }
    for (float c : g.sccPos)
        EXPECT_TRUE(std::isfinite(c));

    const float span = std::max({maxX - minX, maxY - minY, maxZ - minZ});
    EXPECT_TRUE(span > 0.5f);
}

TEST(psg_v1_binary_roundtrip) {
    const std::string path = repoPath("levels/1-1.json");
    const std::string raw = readTextFile(path);
    const LevelData level = parseLevel(parseJson(raw));
    const RuleSet rules = RuleSet::fromLevel(level);

    GraphExportOptions opt;
    opt.computeLayout = true;
    opt.levelPath = "levels/1-1.json";
    opt.levelJson = raw;
    const ExportedStateGraph g = buildExportedStateGraph(level, rules, opt);

    const std::vector<uint8_t> bin = serializePsgV1(g);
    EXPECT_TRUE(bin.size() > 8);
    EXPECT_EQ(bin[0], static_cast<uint8_t>('P'));
    EXPECT_EQ(bin[1], static_cast<uint8_t>('S'));
    EXPECT_EQ(bin[2], static_cast<uint8_t>('G'));
    EXPECT_EQ(bin[3], static_cast<uint8_t>('1'));

    uint32_t headerLen = 0;
    std::memcpy(&headerLen, bin.data() + 4, sizeof(uint32_t));
    EXPECT_TRUE(headerLen > 10);
    EXPECT_TRUE(8 + headerLen <= bin.size());

    const std::string headerStr(
        reinterpret_cast<const char *>(bin.data() + 8), headerLen);
    const Json header = parseJson(headerStr);
    const size_t N = g.parent.size();
    const size_t S = g.sccSize.size();
    const size_t E = g.macroEdges.size();

    EXPECT_EQ(static_cast<size_t>(header.at("nodeCount").number), N);
    EXPECT_EQ(static_cast<size_t>(header.at("sccCount").number), S);
    EXPECT_EQ(static_cast<size_t>(header.at("macroEdgeCount").number), E);
    EXPECT_EQ(header.at("levelPath").string, std::string("levels/1-1.json"));
    EXPECT_EQ(header.at("levelJson").string, raw);
    EXPECT_TRUE(header.at("layoutComputed").boolean);

    size_t offset = 8 + headerLen;
    offset = (offset + 3) & ~size_t{3};
    const size_t expectedSize = offset + N * 44 + S * 36 + E * 12;
    EXPECT_EQ(bin.size(), expectedSize);

    // 校验微观数组首元素与字段精确一致
    float x0 = 0.0f;
    std::memcpy(&x0, bin.data() + offset, sizeof(float));
    EXPECT_EQ(x0, g.pos[0]);

    const size_t outOff = offset + N * 12;
    int32_t out0 = 0;
    std::memcpy(&out0, bin.data() + outOff, sizeof(int32_t));
    EXPECT_EQ(out0, g.out[0]);

    const size_t parentOff = outOff + N * 16;
    int32_t parent1 = 0;
    std::memcpy(&parent1, bin.data() + parentOff + sizeof(int32_t),
                sizeof(int32_t));
    EXPECT_EQ(parent1, g.parent[1]);

    const size_t distFromStartOff = parentOff + N * 12;
    uint16_t d0 = 999;
    std::memcpy(&d0, bin.data() + distFromStartOff, sizeof(uint16_t));
    EXPECT_EQ(d0, g.distFromStart[0]);

    const size_t flagsOff = distFromStartOff + N * 2 + N;
    EXPECT_EQ(bin[flagsOff], g.flags[0]);

    const size_t sccOff = offset + N * 44;
    if (S > 0) {
        uint32_t sz0 = 0;
        std::memcpy(&sz0, bin.data() + sccOff + S * 12, sizeof(uint32_t));
        EXPECT_EQ(sz0, g.sccSize[0]);
    }
}
