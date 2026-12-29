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
    // 9-1 末步进入环长 8 真循环，反图漏斗与循环标签均应命中
    const LevelData level = loadLevelFile(repoPath("levels/9-1.json"));
    const RuleSet rules = RuleSet::fromLevel(level);

    AnalyzeOptions opt;
    opt.reverseDepth = 4;
    const LevelAnalysis res = analyzeLevel(level, rules, opt);

    EXPECT_TRUE(res.ok);
    EXPECT_EQ(res.length, 4);
    EXPECT_TRUE(res.loopTriggered);
    EXPECT_TRUE(res.funnelFromPreLoop);
    EXPECT_EQ(res.loopCycleLength, 8);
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

TEST(analyze_直觉探索区分顺推关与低势能死区陷阱) {
    // 1. 单线顺推走廊：零死区展开、近似直觉直通，且 off-flag Match 箱子 B 不计入审计项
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
    EXPECT_TRUE(aTube.playerExplore.analyzed);
    EXPECT_TRUE(aTube.playerExplore.intuitivePass);
    EXPECT_EQ(aTube.playerExplore.deadExpanded, size_t{0});
    EXPECT_TRUE(aTube.playerExplore.exploreRatio <= 1.5);
    EXPECT_EQ(aTube.playerExplore.winShortestDist, aTube.length);
    EXPECT_TRUE(aTube.stateGraph.maxLiveSccSize >= size_t{1});
    EXPECT_TRUE(aTube.cheeseAudit.analyzed);
    EXPECT_EQ(aTube.cheeseAudit.auditedItems, 0);
    EXPECT_EQ(aTube.cheeseAudit.minBypassDelta, -1);
    EXPECT_EQ(aTube.cheeseAudit.lowCostBypassCount, 0);
    EXPECT_FALSE(hasTag(aTube.warnings, "SUBOPTIMAL_CHEESE"));

    // 2. 真实低势能死区陷阱关（ex2-8 焚桥）：直觉探索会踩入死区且探索倍率显著高于顺推关
    const LevelData ex28 = loadLevelFile(repoPath("levels/ex/ex2-8.json"));
    const RuleSet rEx28 = RuleSet::fromLevel(ex28);
    const LevelAnalysis aEx28 = analyzeLevel(ex28, rEx28);
    EXPECT_TRUE(aEx28.ok);
    EXPECT_TRUE(aEx28.playerExplore.analyzed);
    EXPECT_FALSE(aEx28.playerExplore.intuitivePass);
    EXPECT_TRUE(aEx28.playerExplore.deadExpanded > 0);
    EXPECT_TRUE(aEx28.playerExplore.deadRatio > 0.1);
    EXPECT_TRUE(aEx28.playerExplore.exploreRatio >
                aTube.playerExplore.exploreRatio * 3.0);
    EXPECT_TRUE(aEx28.playerExplore.winShortestDist >= aEx28.length);
    EXPECT_TRUE(aEx28.playerExplore.winLength >=
                aEx28.playerExplore.winShortestDist);
    EXPECT_TRUE(aEx28.stateGraph.maxLiveSccSize >= size_t{1});
}

TEST(analyze_次优逃课审计点名低代价绕过并排除共享信号旁观门) {
    // 1. 辅助开关门捷径（最优 5 步，绕上路完全不碰开关与门需 8 步，delta = 3 <= 4）
    const LevelData cheese = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWW",
            "W.....W",
            "W..WW.W",
            "W.....W",
            "WWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 3}},
            {"type": "switch", "id": "sw1", "position": {"x": 2, "y": 2}},
            {"type": "door", "id": "d1", "position": {"x": 3, "y": 3},
             "signals": ["sw1"]},
            {"type": "flag", "id": "fa", "position": {"x": 5, "y": 3}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "fa"}]
    })"));
    const RuleSet rCheese = RuleSet::fromLevel(cheese);
    const LevelAnalysis aCheese = analyzeLevel(cheese, rCheese);
    EXPECT_TRUE(aCheese.ok);
    EXPECT_EQ(aCheese.length, 5);
    EXPECT_TRUE(aCheese.cheeseAudit.analyzed);
    EXPECT_TRUE(aCheese.cheeseAudit.lowCostBypassCount >= 1);
    EXPECT_EQ(aCheese.cheeseAudit.minBypassDelta, 3);
    bool foundSw1 = false;
    for (const BypassItem &bi : aCheese.cheeseAudit.bypasses) {
        if (bi.id == "sw1") {
            foundSw1 = true;
            EXPECT_EQ(bi.delta, 3);
            EXPECT_EQ(bi.bypassLength, 8);
        }
    }
    EXPECT_TRUE(foundSw1);
    EXPECT_TRUE(hasTag(aCheese.warnings, "SUBOPTIMAL_CHEESE"));
    // +4 容忍带允许 8 <= 9 步绕上路，最短解 4 个必经点全部可绕开
    EXPECT_EQ(aCheese.cheeseAudit.slackBaseChokes, 4);
    EXPECT_EQ(aCheese.cheeseAudit.slackChokePoints, 0);
    EXPECT_TRUE(aCheese.cheeseAudit.slackChokeRetention < 0.01);

    // 2. 封死上路后 sw1 与 d1 成为硬必经，且门格与出口格为 +4 稳健咽喉
    const LevelData strict = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWW",
            "W..W..W",
            "W..WW.W",
            "W.....W",
            "WWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 3}},
            {"type": "switch", "id": "sw1", "position": {"x": 2, "y": 2}},
            {"type": "door", "id": "d1", "position": {"x": 3, "y": 3},
             "signals": ["sw1"]},
            {"type": "flag", "id": "fa", "position": {"x": 5, "y": 3}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "fa"}]
    })"));
    const RuleSet rStrict = RuleSet::fromLevel(strict);
    const LevelAnalysis aStrict = analyzeLevel(strict, rStrict);
    EXPECT_TRUE(aStrict.ok);
    EXPECT_EQ(aStrict.length, 5);
    EXPECT_TRUE(aStrict.cheeseAudit.analyzed);
    EXPECT_EQ(aStrict.cheeseAudit.lowCostBypassCount, 0);
    EXPECT_EQ(aStrict.cheeseAudit.minBypassDelta, -1);
    EXPECT_EQ(aStrict.cheeseAudit.hardRequiredItems, 2);
    EXPECT_FALSE(hasTag(aStrict.warnings, "SUBOPTIMAL_CHEESE"));
    EXPECT_TRUE(aStrict.cheeseAudit.slackChokePoints >= 2);
    EXPECT_TRUE(aStrict.cheeseAudit.slackChokeRetention > 0.4);

    // 3. 共享信号多门关 4-2：旁观危险门 d2 不应因 openDoors 翻转被误审计
    const LevelData l42 = loadLevelFile(repoPath("levels/4-2.json"));
    const RuleSet r42 = RuleSet::fromLevel(l42);
    const LevelAnalysis a42 = analyzeLevel(l42, r42);
    EXPECT_TRUE(a42.ok);
    EXPECT_TRUE(a42.cheeseAudit.analyzed);
    for (const BypassItem &bi : a42.cheeseAudit.bypasses) {
        EXPECT_TRUE(bi.id != "d2");
    }

    // 4. 真循环关 9-1：kGraphWinTerminal 边正确终止直觉探索与逃课审计
    const LevelData l91 = loadLevelFile(repoPath("levels/9-1.json"));
    const RuleSet r91 = RuleSet::fromLevel(l91);
    const LevelAnalysis a91 = analyzeLevel(l91, r91);
    EXPECT_TRUE(a91.ok);
    EXPECT_TRUE(a91.playerExplore.analyzed);
    EXPECT_EQ(a91.playerExplore.winShortestDist, a91.length);
    EXPECT_TRUE(a91.cheeseAudit.analyzed);
}

TEST(analyze_非最优verify基准与全图截断回退安全) {
    // 1. 传入比 2-1 最优解更长的合法路径，verify 模式下不出现负 delta 或除零
    const LevelData l21 = loadLevelFile(repoPath("levels/2-1.json"));
    const RuleSet r21 = RuleSet::fromLevel(l21);
    const LevelAnalysis base = analyzeLevel(l21, r21);
    EXPECT_TRUE(base.ok);

    AnalyzeOptions verOpt;
    verOpt.forceGivenMoves = true;
    // 在最优解首步前加可逆空走（先向东再向西回到初始位置），确保合法到达且长度 > 最优
    verOpt.givenMoves = "EW" + base.moves;
    const LevelAnalysis ver = analyzeLevel(l21, r21, verOpt);
    EXPECT_TRUE(ver.ok);
    EXPECT_EQ(ver.source, std::string("verify"));
    EXPECT_TRUE(ver.stateGraph.complete);
    EXPECT_TRUE(ver.cheeseAudit.analyzed);
    EXPECT_TRUE(ver.cheeseAudit.slackBaseChokes > 0);
    EXPECT_TRUE(ver.cheeseAudit.minBypassDelta == -1 ||
                ver.cheeseAudit.minBypassDelta >= 0);
    for (const BypassItem &bi : ver.cheeseAudit.bypasses) {
        EXPECT_TRUE(bi.delta >= 0);
    }
    EXPECT_TRUE(ver.cheeseAudit.slackChokeRetention >= 0.0 &&
                ver.cheeseAudit.slackChokeRetention <= 1.0);

    // 2. 强制极小状态上限触发截断：playerExplore 与 cheeseAudit 平稳跳过不崩溃
    AnalyzeOptions truncOpt;
    truncOpt.maxStateGraphStates = 5;
    const LevelAnalysis trunc = analyzeLevel(l21, r21, truncOpt);
    EXPECT_TRUE(trunc.ok);
    EXPECT_TRUE(trunc.stateGraph.truncated);
    EXPECT_FALSE(trunc.playerExplore.analyzed);
    EXPECT_FALSE(trunc.cheeseAudit.analyzed);
}

TEST(analyze_拟人试玩模拟确定性且覆盖全图与截断实时降级) {
    const LevelData l11 = loadLevelFile(repoPath("levels/1-1.json"));
    const RuleSet r11 = RuleSet::fromLevel(l11);

    // 1. 默认关闭时不运行模拟
    const LevelAnalysis defRun = analyzeLevel(l11, r11);
    EXPECT_TRUE(defRun.ok);
    EXPECT_FALSE(defRun.simulation.ran);

    // 2. 开启后在完整全图上运行且同配置两次结果逐位一致
    AnalyzeOptions simOpt;
    simOpt.simulate = true;
    simOpt.simRuns = 64;
    const LevelAnalysis simA = analyzeLevel(l11, r11, simOpt);
    const LevelAnalysis simB = analyzeLevel(l11, r11, simOpt);
    EXPECT_TRUE(simA.ok);
    EXPECT_TRUE(simA.simulation.ran);
    EXPECT_TRUE(simA.simulation.fromFullGraph);
    EXPECT_EQ(simA.simulation.runs, 64);
    EXPECT_TRUE(simA.simulation.deadStepRatio >= 0.0 &&
                simA.simulation.deadStepRatio <= 1.0);
    EXPECT_EQ(simA.simulation.solvedRuns, simB.simulation.solvedRuns);
    EXPECT_EQ(simA.simulation.solveRate, simB.simulation.solveRate);
    EXPECT_EQ(simA.simulation.expectedRestarts,
              simB.simulation.expectedRestarts);
    EXPECT_EQ(simA.simulation.medianWinSteps, simB.simulation.medianWinSteps);
    EXPECT_EQ(simA.simulation.deadStepRatio, simB.simulation.deadStepRatio);

    // 3. 全图截断时无缝降级为实时 runTurn 采样（fromFullGraph = false，deadStepRatio = -1）
    AnalyzeOptions truncSim = simOpt;
    truncSim.maxStateGraphStates = 5;
    truncSim.simRuns = 32;
    const LevelAnalysis simTrunc = analyzeLevel(l11, r11, truncSim);
    EXPECT_TRUE(simTrunc.ok);
    EXPECT_TRUE(simTrunc.stateGraph.truncated);
    EXPECT_TRUE(simTrunc.simulation.ran);
    EXPECT_FALSE(simTrunc.simulation.fromFullGraph);
    EXPECT_EQ(simTrunc.simulation.runs, 32);
    EXPECT_EQ(simTrunc.simulation.deadStepRatio, -1.0);

    // 4. 真循环终局边：1 步触发真循环通关在全图与实时降级两条路径下均须 100% 识别为立即通关
    const LevelData oneStepLoop = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWW",
            "W.WWW.W",
            "W.....W",
            "W.....W",
            "WWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 2}},
            {"type": "player", "id": "B", "position": {"x": 5, "y": 2}},
            {"type": "box", "id": "w1", "position": {"x": 2, "y": 2}},
            {"type": "box", "id": "w2", "position": {"x": 5, "y": 3}},
            {"type": "conveyor", "id": "k1", "position": {"x": 3, "y": 2},
             "entrance": "south", "exit": "east"},
            {"type": "conveyor", "id": "k2", "position": {"x": 4, "y": 2},
             "entrance": "west", "exit": "south"},
            {"type": "conveyor", "id": "k3", "position": {"x": 4, "y": 3},
             "entrance": "north", "exit": "west"},
            {"type": "conveyor", "id": "k4", "position": {"x": 3, "y": 3},
             "entrance": "east", "exit": "north"},
            {"type": "flag", "id": "fa", "position": {"x": 2, "y": 2}},
            {"type": "flag", "id": "fb", "position": {"x": 5, "y": 2}},
            {"type": "flag", "id": "fw", "position": {"x": 5, "y": 3}}
        ],
        "conditions": [
            {"type": "match", "player": "A", "flag": "fa"},
            {"type": "match", "player": "B", "flag": "fb"},
            {"type": "match", "player": "w2", "flag": "fw"},
            {"type": "loop"}
        ]
    })"));
    const RuleSet rLoop = RuleSet::fromLevel(oneStepLoop);
    AnalyzeOptions loopSim;
    loopSim.simulate = true;
    loopSim.simRuns = 16;
    const LevelAnalysis simLoopFull = analyzeLevel(oneStepLoop, rLoop, loopSim);
    EXPECT_TRUE(simLoopFull.ok);
    EXPECT_TRUE(simLoopFull.simulation.ran);
    EXPECT_TRUE(simLoopFull.simulation.fromFullGraph);
    EXPECT_EQ(simLoopFull.simulation.solvedRuns, 16);
    EXPECT_EQ(simLoopFull.simulation.medianWinSteps, 1);

    AnalyzeOptions loopSimLive = loopSim;
    loopSimLive.maxStateGraphStates = 1;
    const LevelAnalysis simLoopLive =
        analyzeLevel(oneStepLoop, rLoop, loopSimLive);
    EXPECT_TRUE(simLoopLive.ok);
    EXPECT_TRUE(simLoopLive.simulation.ran);
    EXPECT_FALSE(simLoopLive.simulation.fromFullGraph);
    EXPECT_EQ(simLoopLive.simulation.solvedRuns, 16);
    EXPECT_EQ(simLoopLive.simulation.medianWinSteps, 1);
}

TEST(analyze_容器出格直穿与途经传送门审计一致不误报) {
    // 1. 普通出容器落在未使用传送门前工作格：不应误将 pp 纳入审计并产生 +0 假逃课
    const LevelData landBesidePortal = parseLevel(parseJson(R"({
        "maps": [
            {"id": "m", "tiles": [
                "WWWWWWW",
                "W..W..W",
                "W.....W",
                "W.....W",
                "WWWWWWW"
            ]},
            {"id": "t", "tiles": [
                "WWW",
                "W..",
                "WWW"
            ]}
        ],
        "objects": [
            {"type": "parabox", "id": "P", "map": "m", "position": {"x": 2, "y": 2},
             "target": "t"},
            {"type": "player", "id": "A", "map": "t", "position": {"x": 2, "y": 1}},
            {"type": "portal", "id": "pp",
             "a": {"mapId": "m", "position": {"x": 3, "y": 1}, "direction": "south"},
             "b": {"mapId": "m", "position": {"x": 0, "y": 3}, "direction": "east"}},
            {"type": "flag", "id": "fa", "map": "m", "position": {"x": 3, "y": 2}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "fa"}]
    })"));
    const RuleSet rBeside = RuleSet::fromLevel(landBesidePortal);
    const LevelAnalysis aBeside = analyzeLevel(landBesidePortal, rBeside);
    EXPECT_TRUE(aBeside.ok);
    EXPECT_EQ(aBeside.length, 1);
    EXPECT_TRUE(aBeside.cheeseAudit.analyzed);
    EXPECT_EQ(aBeside.cheeseAudit.lowCostBypassCount, 0);
    EXPECT_FALSE(hasTag(aBeside.warnings, "SUBOPTIMAL_CHEESE"));
    for (const BypassItem &bi : aBeside.cheeseAudit.bypasses)
        EXPECT_TRUE(bi.id != "pp");

    // 2. 出容器直接穿过父箱外侧传送门通关：pp 必须被识别为硬必经而非 +0 绕过
    const LevelData exitThroughPortal = parseLevel(parseJson(R"({
        "maps": [
            {"id": "m", "tiles": [
                "WWWWWWW",
                "W..W..W",
                "W..W..W",
                "W..W..W",
                "WWWWWWW"
            ]},
            {"id": "t", "tiles": [
                "WWW",
                "W..",
                "WWW"
            ]}
        ],
        "objects": [
            {"type": "parabox", "id": "P", "map": "m", "position": {"x": 2, "y": 2},
             "target": "t"},
            {"type": "player", "id": "A", "map": "t", "position": {"x": 2, "y": 1}},
            {"type": "portal", "id": "pp",
             "a": {"mapId": "m", "position": {"x": 3, "y": 2}, "direction": "west"},
             "b": {"mapId": "m", "position": {"x": 3, "y": 2}, "direction": "east"}},
            {"type": "flag", "id": "fa", "map": "m", "position": {"x": 4, "y": 2}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "fa"}]
    })"));
    const RuleSet rThru = RuleSet::fromLevel(exitThroughPortal);
    const LevelAnalysis aThru = analyzeLevel(exitThroughPortal, rThru);
    EXPECT_TRUE(aThru.ok);
    EXPECT_EQ(aThru.length, 1);
    EXPECT_TRUE(aThru.cheeseAudit.analyzed);
    EXPECT_EQ(aThru.cheeseAudit.lowCostBypassCount, 0);
    EXPECT_EQ(aThru.cheeseAudit.minBypassDelta, -1);
    EXPECT_TRUE(aThru.cheeseAudit.hardRequiredItems >= 2);
    EXPECT_FALSE(hasTag(aThru.warnings, "SUBOPTIMAL_CHEESE"));
}

TEST(analyze_无传送带多帧关门切割边正确记录门审计事件) {
    // 无传送带：A 离开压板 pl 同拍把箱子 B 推上开启中的门 d1，第 1 帧关门将 B 切开通关
    const LevelData multiFrameCut = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWW",
            "W.....W",
            "W.....W",
            "W.....W",
            "WWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "box", "id": "B", "position": {"x": 2, "y": 1}},
            {"type": "plate", "id": "pl", "position": {"x": 1, "y": 1}},
            {"type": "door", "id": "d1", "position": {"x": 3, "y": 1},
             "signals": ["pl"]}
        ],
        "conditions": [{"type": "entity-cut", "player": "B"}]
    })"));
    const RuleSet rCut = RuleSet::fromLevel(multiFrameCut);
    EXPECT_FALSE(rCut.hasConveyors);
    EXPECT_TRUE(rCut.hasDoors);
    const LevelAnalysis aCut = analyzeLevel(multiFrameCut, rCut);
    EXPECT_TRUE(aCut.ok);
    EXPECT_EQ(aCut.length, 1);
    EXPECT_TRUE(aCut.cheeseAudit.analyzed);
    EXPECT_EQ(aCut.cheeseAudit.lowCostBypassCount, 0);
    EXPECT_EQ(aCut.cheeseAudit.minBypassDelta, -1);
    EXPECT_FALSE(hasTag(aCut.warnings, "SUBOPTIMAL_CHEESE"));
    for (const BypassItem &bi : aCut.cheeseAudit.bypasses)
        EXPECT_TRUE(bi.id != "d1");
}

TEST(analyze_容器与离旗回撤逃课审计验证) {
    // 验证真实关 ex2-8（焚桥）：容器等核心机制为硬必经，离旗回撤为 +2 低代价绕过
    const LevelData ex28 = loadLevelFile(repoPath("levels/ex/ex2-8.json"));
    const RuleSet rEx28 = RuleSet::fromLevel(ex28);
    const LevelAnalysis aEx28 = analyzeLevel(ex28, rEx28);
    EXPECT_TRUE(aEx28.ok);
    EXPECT_TRUE(aEx28.cheeseAudit.analyzed);
    EXPECT_TRUE(aEx28.cheeseAudit.hardRequiredItems >= 4);
    bool foundVacate = false;
    for (const BypassItem &bi : aEx28.cheeseAudit.bypasses) {
        if (bi.id == "flag-vacate") {
            foundVacate = true;
            EXPECT_EQ(bi.kind, std::string("flag-vacate"));
            EXPECT_EQ(bi.delta, 2);
        }
    }
    EXPECT_TRUE(foundVacate);
}

TEST(analyze_教程关直觉探索试玩首通与无零代价离旗误报) {
    // 1. 1-1.json：无任何机关，某条最短解偶然跨过旗子不应误报 +0 离旗逃课
    const LevelData l11 = loadLevelFile(repoPath("levels/1-1.json"));
    const RuleSet r11 = RuleSet::fromLevel(l11);
    AnalyzeOptions simOpt;
    simOpt.simulate = true;
    simOpt.simRuns = 128;
    const LevelAnalysis a11 = analyzeLevel(l11, r11, simOpt);
    EXPECT_TRUE(a11.ok);
    EXPECT_FALSE(hasTag(a11.warnings, "SUBOPTIMAL_CHEESE"));
    EXPECT_EQ(a11.cheeseAudit.lowCostBypassCount, 0);
    EXPECT_TRUE(a11.simulation.solveRate >= 0.20);

    // 2. 1-2.json：修复单箱静死墙视觉回退后，死区探索与死区耗步大幅收敛，首通率显著回升
    const LevelData l12 = loadLevelFile(repoPath("levels/1-2.json"));
    const RuleSet r12 = RuleSet::fromLevel(l12);
    const LevelAnalysis a12 = analyzeLevel(l12, r12, simOpt);
    EXPECT_TRUE(a12.ok);
    EXPECT_TRUE(a12.playerExplore.analyzed);
    EXPECT_TRUE(a12.playerExplore.exploreRatio <= 25.0);
    EXPECT_TRUE(a12.playerExplore.deadRatio < 0.20);
    EXPECT_TRUE(a12.simulation.deadStepRatio >= 0.0 &&
                a12.simulation.deadStepRatio < 0.20);
    EXPECT_TRUE(a12.simulation.solveRate >= 0.05);

    // 3. 2-1.json：镜像教学关首通率高于高难陷阱关，形成清晰梯度
    const LevelData l21 = loadLevelFile(repoPath("levels/2-1.json"));
    const RuleSet r21 = RuleSet::fromLevel(l21);
    const LevelAnalysis a21 = analyzeLevel(l21, r21, simOpt);
    EXPECT_TRUE(a21.ok);
    EXPECT_TRUE(a21.simulation.solveRate >= 0.04);

    // 4. ex2-8.json：真高难陷阱关仍保持极低首通率与高探索倍率
    const LevelData ex28 = loadLevelFile(repoPath("levels/ex/ex2-8.json"));
    const RuleSet rEx28 = RuleSet::fromLevel(ex28);
    const LevelAnalysis aEx28 = analyzeLevel(ex28, rEx28, simOpt);
    EXPECT_TRUE(aEx28.ok);
    EXPECT_TRUE(aEx28.playerExplore.exploreRatio > 50.0);
    EXPECT_TRUE(aEx28.simulation.solveRate <= 0.02);
    EXPECT_TRUE(a11.simulation.solveRate > a12.simulation.solveRate);
    EXPECT_TRUE(a12.simulation.solveRate > aEx28.simulation.solveRate);
}

TEST(analyze_留白指数区分健康留白与孤立废区) {
    // 1. 1-1.json：规整两房留白，应有可观健康留白指数且不误触发废区/密度低告警
    const LevelData l11 = loadLevelFile(repoPath("levels/1-1.json"));
    const RuleSet r11 = RuleSet::fromLevel(l11);
    const LevelAnalysis a11 = analyzeLevel(l11, r11);
    EXPECT_TRUE(a11.ok);
    EXPECT_EQ(a11.visitedFloorCells + a11.breathingCells + a11.deadPocketCells,
              a11.floorCells);
    EXPECT_TRUE(a11.breathingCells >= 6);
    EXPECT_TRUE(a11.whitespaceIndex > 0.20);
    EXPECT_TRUE(a11.deadPocketRatio < 0.10);
    EXPECT_FALSE(hasTag(a11.warnings, "DEAD_SPACE"));
    EXPECT_FALSE(hasTag(a11.warnings, "LOW_DENSITY"));

    // 2. 单格窄口死房（4+ 格未踏足且仅 1 格开口邻接主路）：必须整片识别为孤立废区并告警
    const LevelData alcove = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWWWW",
            "W....WWWW",
            "WWWW.WWWW",
            "WWWW..WWW",
            "WWWW..WWW",
            "WWWWWWWWW",
            "WWWWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "fa", "position": {"x": 3, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "fa"}]
    })"));
    const RuleSet rAlc = RuleSet::fromLevel(alcove);
    const LevelAnalysis aAlc = analyzeLevel(alcove, rAlc);
    EXPECT_TRUE(aAlc.ok);
    EXPECT_EQ(aAlc.visitedFloorCells + aAlc.breathingCells +
                  aAlc.deadPocketCells,
              aAlc.floorCells);
    EXPECT_TRUE(aAlc.deadPocketCount >= 1);
    EXPECT_TRUE(aAlc.deadPocketCells >= 5);
    EXPECT_TRUE(aAlc.deadPocketRatio >= 0.40);
    EXPECT_TRUE(hasTag(aAlc.warnings, "DEAD_SPACE"));

    // 3. 完全隔绝的未踏足密室（touchCount == 0）：必须全部记为孤立废区
    const LevelData isolated = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWWWW",
            "W...W...W",
            "WWWWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "fa", "position": {"x": 3, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "fa"}]
    })"));
    const RuleSet rIso = RuleSet::fromLevel(isolated);
    const LevelAnalysis aIso = analyzeLevel(isolated, rIso);
    EXPECT_TRUE(aIso.ok);
    EXPECT_EQ(aIso.visitedFloorCells + aIso.breathingCells +
                  aIso.deadPocketCells,
              aIso.floorCells);
    EXPECT_EQ(aIso.deadPocketCount, 1);
    EXPECT_EQ(aIso.deadPocketCells, 3);
    EXPECT_EQ(aIso.breathingCells, 0);

    // 4. 100% 踏足紧致关：留白指数与废区率均为 0
    const LevelData tight = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": ["WWWWW", "W...W", "WWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "fa", "position": {"x": 3, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "fa"}]
    })"));
    const RuleSet rTight = RuleSet::fromLevel(tight);
    const LevelAnalysis aTight = analyzeLevel(tight, rTight);
    EXPECT_TRUE(aTight.ok);
    EXPECT_EQ(aTight.breathingCells, 0);
    EXPECT_EQ(aTight.deadPocketCells, 0);
    EXPECT_EQ(aTight.whitespaceIndex, 0.0);
    EXPECT_EQ(aTight.deadPocketRatio, 0.0);
}

TEST(analyze_无效赶路排除短步与抵墙错位并命中长齐步直走) {
    // 1. 合成抵墙错位关：B 顶住东墙，A 连续 3 步东错位对齐到达旗子，零无效赶路
    const LevelData desync = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": [
            "WWWWWWWWW",
            "W....WWWW",
            "WWWWW.WWW",
            "WWWWWWWWW",
            "WWWWWWWWW"
        ]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "player", "id": "B", "position": {"x": 5, "y": 2}},
            {"type": "flag", "id": "fa", "position": {"x": 4, "y": 1}},
            {"type": "flag", "id": "fb", "position": {"x": 5, "y": 2}}
        ],
        "conditions": [
            {"type": "match", "player": "A", "flag": "fa"},
            {"type": "match", "player": "B", "flag": "fb"}
        ]
    })"));
    const RuleSet rDes = RuleSet::fromLevel(desync);
    const LevelAnalysis aDes = analyzeLevel(desync, rDes);
    EXPECT_TRUE(aDes.ok);
    EXPECT_EQ(aDes.length, 3);
    EXPECT_EQ(aDes.phaseShiftWalkSteps, 3);
    EXPECT_EQ(aDes.tediousWalkSteps, 0);
    EXPECT_EQ(aDes.tediumRatio, 0.0);
    EXPECT_FALSE(hasTag(aDes.warnings, "HIGH_TEDIUM"));

    // 2. 真实关 1-1 与 6-3：不应因短 2 步或抵墙错位误报 HIGH_TEDIUM
    const LevelData l11 = loadLevelFile(repoPath("levels/1-1.json"));
    const RuleSet r11 = RuleSet::fromLevel(l11);
    const LevelAnalysis a11 = analyzeLevel(l11, r11);
    EXPECT_TRUE(a11.ok);
    EXPECT_TRUE(a11.phaseShiftWalkSteps >= 4);
    EXPECT_TRUE(a11.tediumRatio < 0.15);
    EXPECT_FALSE(hasTag(a11.warnings, "HIGH_TEDIUM"));

    const LevelData l63 = loadLevelFile(repoPath("levels/6-3.json"));
    const RuleSet r63 = RuleSet::fromLevel(l63);
    const LevelAnalysis a63 = analyzeLevel(l63, r63);
    EXPECT_TRUE(a63.ok);
    EXPECT_TRUE(a63.maxUnisonRun <= 2);
    EXPECT_EQ(a63.tediousWalkSteps, 0);
    EXPECT_FALSE(hasTag(a63.warnings, "HIGH_TEDIUM"));

    // 3. 合成 6 格纯齐步长走廊：必须命中 maxUnisonRun == 6、无效赶路 4 步与 HIGH_TEDIUM
    const LevelData hall = parseLevel(parseJson(R"({
        "maps": [{"id": "m", "tiles": ["WWWWWWWWW", "W.......W", "WWWWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 1, "y": 1}},
            {"type": "flag", "id": "fa", "position": {"x": 7, "y": 1}}
        ],
        "conditions": [{"type": "match", "player": "A", "flag": "fa"}]
    })"));
    const RuleSet rHall = RuleSet::fromLevel(hall);
    const LevelAnalysis aHall = analyzeLevel(hall, rHall);
    EXPECT_TRUE(aHall.ok);
    EXPECT_EQ(aHall.length, 6);
    EXPECT_EQ(aHall.maxUnisonRun, 6);
    EXPECT_EQ(aHall.tediousWalkSteps, 4);
    EXPECT_TRUE(aHall.tediumRatio > 0.60);
    EXPECT_TRUE(hasTag(aHall.warnings, "HIGH_TEDIUM"));
}
