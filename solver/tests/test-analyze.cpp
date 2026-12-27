// SPDX-License-Identifier: MIT

#include "analysis/metrics.h"
#include "harness.h"
#include "test-util.h"
#include "util/json.h"

#include <algorithm>
#include <string>

using namespace parallel;

namespace {

    bool hasTag(const std::vector<AnalyzeTag> &tags, const std::string &code) {
        for (const AnalyzeTag &t : tags) {
            if (t.code == code)
                return true;
        }
        return false;
    }

} // namespace

TEST(analyze_紧致直线关识别强咽喉与零废格) {
    const LevelData level = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": ["WWWWWWW", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "box", "id": "B", "position": {"x": 2, "y": 1}},
            {"type": "flag", "id": "fb", "position": {"x": 5, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "B", "flag": "fb"}]
    })"));
    const RuleSet rules = RuleSet::fromLevel(level);

    AnalyzeOptions opt;
    opt.ablate = true;
    opt.reverseDepth = 3;
    const LevelAnalysis res = analyzeLevel(level, rules, opt);

    EXPECT_TRUE(res.ok);
    EXPECT_EQ(res.source, std::string("bfs"));
    EXPECT_TRUE(res.optimalKnown);
    EXPECT_EQ(res.length, 3);
    EXPECT_TRUE(res.dagKnown);
    EXPECT_EQ(res.solutionCount, size_t{1});
    EXPECT_EQ(res.chokePoints, 2);
    EXPECT_EQ(res.floorCells, 5);
    EXPECT_EQ(res.visitedFloorCells, 5);
    EXPECT_EQ(res.redundantCount, 0);
    EXPECT_EQ(res.pushSteps, 3);
    EXPECT_TRUE(res.predecessors1 >= 1);
    EXPECT_TRUE(res.score.total > 0.0 && res.score.total <= 100.0);
}

TEST(analyze_废格消融与闲置机关准确触发告警) {
    // 底部整条走廊完全无关，且有一个从未被触发的开关
    const LevelData level = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWW",
            "W.....W",
            "W.WWW.W",
            "W.....W",
            "WWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "fa", "position": {"x": 3, "y": 1}},
            {"type": "switch", "id": "sw", "position": {"x": 5, "y": 3}, "active": false}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "fa"}]
    })"));
    const RuleSet rules = RuleSet::fromLevel(level);

    AnalyzeOptions opt;
    opt.ablate = true;
    opt.reverseDepth = 3;
    const LevelAnalysis res = analyzeLevel(level, rules, opt);

    EXPECT_TRUE(res.ok);
    EXPECT_EQ(res.length, 2);
    EXPECT_TRUE(res.ablationRan);
    EXPECT_EQ(res.ablationMode, std::string("exact-bfs"));
    EXPECT_TRUE(res.redundantCount >= 6);
    EXPECT_EQ(res.totalMechanisms, 1);
    EXPECT_EQ(res.usedMechanisms, 0);
    EXPECT_TRUE(hasTag(res.warnings, "DEAD_SPACE"));
    EXPECT_TRUE(hasTag(res.warnings, "UNUSED_MECHANISM"));
}

TEST(analyze_反直觉离旗回撤与真循环收尾正常统计) {
    // 9-1 末步进入环长 4 真循环，反图漏斗与循环标签均应命中
    const LevelData level = loadLevelFile(repoPath("levels/9-1.json"));
    const RuleSet rules = RuleSet::fromLevel(level);

    AnalyzeOptions opt;
    opt.reverseDepth = 4;
    const LevelAnalysis res = analyzeLevel(level, rules, opt);

    EXPECT_TRUE(res.ok);
    EXPECT_EQ(res.length, 5);
    EXPECT_TRUE(res.loopTriggered);
    EXPECT_TRUE(res.funnelFromPreLoop);
    EXPECT_EQ(res.loopCycleLength, 4);
    EXPECT_TRUE(res.loopIgnitionPlayers >= 1);
    EXPECT_TRUE(res.reverseDepthReached >= 1);
    EXPECT_TRUE(hasTag(res.highlights, "SPECTACLE_LOOP"));

    // 9-c1 环长 28 的传送带吸引域不应误判终局漏风，点火位应紧凑
    const LevelData l9c1 = loadLevelFile(repoPath("levels/9-c1.json"));
    const RuleSet r9c1 = RuleSet::fromLevel(l9c1);
    AnalyzeOptions o9c1;
    o9c1.reverseDepth = 5;
    const LevelAnalysis a9c1 = analyzeLevel(l9c1, r9c1, o9c1);
    EXPECT_TRUE(a9c1.ok);
    EXPECT_TRUE(a9c1.funnelFromPreLoop);
    EXPECT_EQ(a9c1.loopCycleLength, 28);
    EXPECT_TRUE(a9c1.loopIgnitionPlayers <= 2);
    EXPECT_FALSE(hasTag(a9c1.warnings, "LOOSE_ENDGAME"));
    EXPECT_TRUE(a9c1.score.total >= 78.0);
}

TEST(analyze_给定路径回放模式与真实关卡1_1和5_c2) {
    // 1-1 自动求解与 witness 回放模式对比
    const LevelData l11 = loadLevelFile(repoPath("levels/1-1.json"));
    const RuleSet r11 = RuleSet::fromLevel(l11);
    const LevelAnalysis a11 = analyzeLevel(l11, r11);
    EXPECT_TRUE(a11.ok);
    EXPECT_TRUE(a11.optimalKnown);
    EXPECT_TRUE(a11.dagKnown);
    EXPECT_TRUE(a11.length > 0);
    EXPECT_TRUE(a11.reverseDepthReached >= 1);

    AnalyzeOptions verifyOpt;
    verifyOpt.forceGivenMoves = true;
    verifyOpt.givenMoves = a11.moves;
    verifyOpt.reverseDepth = 3;
    const LevelAnalysis v11 = analyzeLevel(l11, r11, verifyOpt);
    EXPECT_TRUE(v11.ok);
    EXPECT_EQ(v11.source, std::string("verify"));
    EXPECT_FALSE(v11.optimalKnown);
    EXPECT_EQ(v11.length, a11.length);
    EXPECT_TRUE(hasTag(v11.warnings, "SOLVER_FALLBACK"));

    // 5-c2 末步含跨传送门 entity-cut，确认反图漏斗可跨 entity-cut 正常展开
    const LevelData l5c2 = loadLevelFile(repoPath("levels/5-c2.json"));
    const RuleSet r5c2 = RuleSet::fromLevel(l5c2);
    AnalyzeOptions o5c2;
    o5c2.reverseDepth = 3;
    const LevelAnalysis a5c2 = analyzeLevel(l5c2, r5c2, o5c2);
    EXPECT_TRUE(a5c2.ok);
    EXPECT_FALSE(a5c2.funnelSkippedMapCut);
    EXPECT_TRUE(a5c2.predecessors1 >= 1);
    EXPECT_TRUE(a5c2.cutEvents >= 1);
    EXPECT_TRUE(a5c2.portalCrossings >= 1);
}

TEST(analyze_误导体检区分单线窄管子与真实诱饵关) {
    // 1. 单线直推走廊应判定为纯贪心直通且单线窄管子，误导副分极低
    const LevelData tube = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": ["WWWWWWW", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "box", "id": "B", "position": {"x": 2, "y": 1}},
            {"type": "flag", "id": "fb", "position": {"x": 5, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "B", "flag": "fb"}]
    })"));
    const RuleSet rTube = RuleSet::fromLevel(tube);
    const LevelAnalysis aTube = analyzeLevel(tube, rTube);
    EXPECT_TRUE(aTube.ok);
    EXPECT_TRUE(aTube.misdirection.analyzed);
    EXPECT_TRUE(aTube.misdirection.greedySolved);
    EXPECT_TRUE(hasTag(aTube.misdirection.tags, "GREEDY_SOLVABLE"));
    EXPECT_TRUE(hasTag(aTube.misdirection.tags, "LINEAR_TUBE"));
    EXPECT_TRUE(aTube.misdirection.score <= 2.0);

    // 2. 真实误导关 ex2-8（焚桥）包含早期切父箱诱饵，不应贪心直通且误导副分显著高于窄管子
    const LevelData lure = loadLevelFile(repoPath("levels/ex/ex2-8.json"));
    const RuleSet rLure = RuleSet::fromLevel(lure);
    const LevelAnalysis aLure = analyzeLevel(lure, rLure);
    EXPECT_TRUE(aLure.ok);
    EXPECT_TRUE(aLure.misdirection.analyzed);
    EXPECT_FALSE(aLure.misdirection.greedySolved);
    EXPECT_FALSE(hasTag(aLure.misdirection.tags, "LINEAR_TUBE"));
    EXPECT_TRUE(aLure.misdirection.deadCliffs +
                    aLure.misdirection.highRegretBranches >=
                1);
    EXPECT_TRUE(aLure.misdirection.score > aTube.misdirection.score + 5.0);
}

TEST(analyze_全状态图活态率延迟死锁与SCC不可逆阶段) {
    // 1. 纯可逆单人空房：活态率 100%，零死态，仅 1 个活态 SCC 阶段且无绕段
    const LevelData rev = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWW",
            "W...W",
            "W...W",
            "W...W",
            "WWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "fa", "position": {"x": 3, "y": 3}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "fa"}]
    })"));
    const RuleSet rRev = RuleSet::fromLevel(rev);
    const LevelAnalysis aRev = analyzeLevel(rev, rRev);
    EXPECT_TRUE(aRev.ok);
    EXPECT_TRUE(aRev.stateGraph.complete);
    EXPECT_EQ(aRev.stateGraph.deadStates, size_t{0});
    EXPECT_EQ(aRev.stateGraph.cliffEdges, size_t{0});
    EXPECT_TRUE(aRev.stateGraph.liveRatio >= 0.999);
    EXPECT_EQ(aRev.stateGraph.maxDelayedDeadlockDepth, 0);
    EXPECT_EQ(aRev.stateGraph.liveSccCount, 1);
    EXPECT_EQ(aRev.stateGraph.optimalPhaseCount, 1);
    EXPECT_EQ(aRev.stateGraph.mandatoryPhases, 1);
    EXPECT_FALSE(aRev.stateGraph.hasPhaseBypass);

    // 2. 真实多阶段含早切陷阱关（ex2-8 焚桥）：应完整建图，含死态、延迟死锁深与多个必经 SCC 阶段
    const LevelData ex28 = loadLevelFile(repoPath("levels/ex/ex2-8.json"));
    const RuleSet rEx28 = RuleSet::fromLevel(ex28);
    const LevelAnalysis aEx28 = analyzeLevel(ex28, rEx28);
    EXPECT_TRUE(aEx28.ok);
    EXPECT_TRUE(aEx28.stateGraph.complete);
    EXPECT_TRUE(aEx28.stateGraph.deadStates > 0);
    EXPECT_TRUE(aEx28.stateGraph.liveRatio > 0.0 &&
                aEx28.stateGraph.liveRatio < 1.0);
    EXPECT_TRUE(aEx28.stateGraph.cliffEdges > 0);
    EXPECT_TRUE(aEx28.stateGraph.maxDelayedDeadlockDepth >= 2);
    EXPECT_TRUE(aEx28.stateGraph.mandatoryPhases >= 2);
    EXPECT_TRUE(aEx28.misdirection.analyzed);
    EXPECT_TRUE(aEx28.misdirection.score >= 14.0);
}
