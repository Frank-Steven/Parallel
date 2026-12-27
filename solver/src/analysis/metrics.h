// SPDX-License-Identifier: MIT

#pragma once

#include "engine/level.h"
#include "engine/rules.h"
#include "engine/world.h"

#include <cstddef>
#include <string>
#include <vector>

namespace parallel {

    /** 关卡结构分析选项 */
    struct AnalyzeOptions {
        int maxDepth = 50;
        size_t maxStates = 2000000;
        int threads = 0;
        double timeoutSeconds = 0.0;
        /** 若非空，作为 BFS 未完成时的回退轨迹，或在 forceGivenMoves 时直接分析 */
        std::string givenMoves;
        /** true 时跳过自动 BFS，直接分析 givenMoves */
        bool forceGivenMoves = false;
        /** 构造最优解 DAG 时的最大枚举最短解条数 */
        size_t maxDagSolutions = 512;
        /** 构造最优解 DAG 时的正向已访问状态上限，避免超大关耗尽内存 */
        size_t maxDagVisited = 1500000;
        /** 从终局出发的反向漏斗深度（0 表示关闭反图漏斗） */
        int reverseDepth = 5;
        /** 反向漏斗最大展开状态数 */
        size_t maxReverseStates = 1200;
        /** 单步反图前驱查询候选上限 */
        size_t reverseMaxCandidates = 50000;
        /** 是否开启未踏足地板格逐格封墙消融体检 */
        bool ablate = false;
        /** 精确 BFS 消融的状态上限；超过时退化为轨迹回放消融 */
        size_t maxExactAblationVisited = 250000;
        /** 是否开启误导度实验体检（独立副分，不影响现有 5 维总分） */
        bool analyzeMisdirection = true;
        /** 沿最优路径检测旁支悬崖/高代价偏离的最大探测状态数 */
        size_t maxMisdirectionProbes = 48;
        /** 单次旁支探测的 BFS 状态上限 */
        size_t maxMisdirectionProbeStates = 12000;
        /** 近乎成功陷阱扫描的正向 BFS 状态上限 */
        size_t maxMisdirectionBfsStates = 8000;
        /** 是否开启全可达状态图反向标距与活态 SCC 阶段体检 */
        bool analyzeStateGraph = true;
        /** 全状态图最大展开状态数；超出时平稳跳过并回退有界探测 */
        size_t maxStateGraphStates = 100000;
        /** 是否开启基于全状态图的确定性玩家直觉探索体检 */
        bool analyzePlayerExplore = true;
        /** 是否开启基于全状态图的次优逃课与稳健咽喉审计 */
        bool analyzeCheeseAudit = true;
        /** 判定为低代价次优绕过的最大步数差阈值 */
        int cheeseDeltaThreshold = 4;
        /** 次优容忍带稳健咽喉的步数放宽余量 */
        int slackBandMargin = 4;
        /** 是否开启可选拟人试玩模拟（默认关闭，通过 --simulate 开启） */
        bool simulate = false;
        /** 拟人试玩模拟局数（固定确定性种子，范围 1..2000） */
        int simRuns = 128;
    };

    /** 全可达状态图、死局结构与活态 SCC 缩点分析结果 */
    struct StateGraphAnalysis {
        bool attempted = false;
        bool complete = false;
        bool truncated = false;
        size_t totalStates = 0;
        size_t liveStates = 0;
        size_t deadStates = 0;
        size_t winStates = 0;
        /** 非终态可达空间中仍有解状态的占比 */
        double liveRatio = 1.0;
        size_t liveEdges = 0;
        size_t cliffEdges = 0;
        /** 从活态出发一步跌入必死态的边占比 */
        double cliffEdgeRatio = 0.0;
        /** 与活态一步相邻的必死入口态数量 */
        size_t cliffEntries = 0;
        /** 踩入必死态后还能继续探索的最深无重复距离（上限 20） */
        int maxDelayedDeadlockDepth = 0;
        /** 各必死入口态的平均延迟死锁深度 */
        double avgDelayedDeadlockDepth = 0.0;
        /** 活态子图 Tarjan 强连通分量总数 */
        int liveSccCount = 0;
        /** 全图活态子图最大强连通分量规模（全局最大可逆泥潭尺寸） */
        size_t maxLiveSccSize = 0;
        /** 最优解路径跨越的不同活态 SCC 阶段数 */
        int optimalPhaseCount = 0;
        /** 全局必经阶段数（移除该 SCC 后起点无法以任意步数通关） */
        int mandatoryPhases = 0;
        /** 是否存在绕过最优解某不可逆阶段的全局替代路线 */
        bool hasPhaseBypass = false;
    };

    /** 确定性直觉玩家全图探索分析结果 */
    struct PlayerExploreAnalysis {
        bool analyzed = false;
        /** 直觉首次撞到任意通关态前展开的状态数 */
        size_t expanded = 0;
        /** 直觉探索倍率：expanded / max(1, baseOptimalLength) */
        double exploreRatio = 0.0;
        /** 直觉探索树首次撞线路径步数 */
        int winLength = 0;
        /** 首次撞到的终态在全图中的真实最短距离 */
        int winShortestDist = 0;
        /** 展开中踩进不可逆死局的状态数 */
        size_t deadExpanded = 0;
        /** 展开中踩进不可逆死局的占比 */
        double deadRatio = 0.0;
        /** 直觉探索从最深诱人低谷爬出所跨越的最大势能抬升 */
        int intuitionBarrier = 0;
        /** 探索触及的最大活态可逆 SCC 规模 */
        size_t maxVisitedSccSize = 0;
        /** 近似无回溯直觉直通（expanded <= baseOptimalLength + 2 且零死区展开） */
        bool intuitivePass = false;
    };

    /** 单项可绕过机制或对象的审计记录 */
    struct BypassItem {
        std::string id;
        std::string kind;
        int bypassLength = 0;
        int delta = 0;
    };

    /** 非最优解次优逃课与稳健咽喉审计结果 */
    struct CheeseAuditAnalysis {
        bool analyzed = false;
        int auditedItems = 0;
        int hardRequiredItems = 0;
        int lowCostBypassCount = 0;
        /** 最小绕过步数差；-1 表示全部审计项硬必经或无审计项 */
        int minBypassDelta = -1;
        std::vector<BypassItem> bypasses;
        int slackMargin = 4;
        size_t slackBandStates = 0;
        int slackBaseChokes = 0;
        int slackChokePoints = 0;
        double slackChokeRetention = 1.0;
    };

    /** 可选拟人试玩模拟结果（--simulate） */
    struct SimulationAnalysis {
        bool ran = false;
        /** 是否直接运行在完整全状态图上；false 表示截断大关实时 runTurn 采样 */
        bool fromFullGraph = false;
        int runs = 0;
        int solvedRuns = 0;
        double solveRate = 0.0;
        /** 几何分布期望重开次数 (1 - p) / p；无通关局时为 -1 */
        double expectedRestarts = -1.0;
        /** 通关局的中位步数；无通关局时为 0 */
        int medianWinSteps = 0;
        /** 模拟总步数中落入必死态的占比；仅全图路径精确统计，实时降级时为 -1 */
        double deadStepRatio = -1.0;
    };

    /** 告警或亮点条目 */
    struct AnalyzeTag {
        std::string code;
        std::string zh;
        std::string en;
    };

    /** 误导度独立体检指标（实验副分 0..20，暂不并入 5 维总分） */
    struct MisdirectionAnalysis {
        bool analyzed = false;
        /** 沿最优解每步平均有效选择数（排除撞墙与立即回退上一步） */
        double avgChoices = 0.0;
        /** 第 0 步是否存在启发式直觉上更诱人的非最优分支 */
        bool counterIntuitiveStart = false;
        /** 前 3 步中存在更诱人错步的决策点数量 */
        int earlyTemptingSteps = 0;
        /** 全路径非最优但直觉更诱人的分支总数 */
        int temptingMoves = 0;
        /** 存在更诱人错步的步数占比（不含末步） */
        double temptingRatio = 0.0;
        /** 纯贪心直觉玩家从起点出发能否直接通关 */
        bool greedySolved = false;
        /** 早期贪心诱饵进入死局或高代价陷阱后的虚假推进深度 */
        int greedyLureDepth = 0;
        /** 沿最优解旁支确证无解的不可逆悬崖数量 */
        int deadCliffs = 0;
        /** 偏离后仍保留可观可动空间（延迟暴露失败）的高质量悬崖数 */
        int delayedCliffs = 0;
        /** 偏离后剩余步数明显恶化（regret >= 4 或超出窗口）的旁支数 */
        int highRegretBranches = 0;
        /** 可恢复旁支中测得的最大步数惩罚 */
        int maxBranchRegret = 0;
        /** 可达图中确证无解的近乎成功陷阱态数量 */
        int nearMissDeadEnds = 0;
        /** 看似只差临门一脚但 5 步内无解的假顶峰态数量 */
        int nearMissFarCount = 0;
        /** 最早出现的近乎成功陷阱深度；-1 表示未发现 */
        int earliestNearMissDepth = -1;
        /** 独立实验参考分（0..20） */
        double score = 0.0;
        /** 误导体检诊断标签 */
        std::vector<AnalyzeTag> tags;
    };

    /** 分项子分与综合参考分（每项 0..20，总分 0..100） */
    struct ScoreBreakdown {
        double density = 0.0;
        double bottleneck = 0.0;
        double endgame = 0.0;
        double depthReuse = 0.0;
        double cleanliness = 0.0;
        double total = 0.0;
    };

    /** 单关结构分析与量化评分结果 */
    struct LevelAnalysis {
        bool ok = false;
        std::string error;
        /** 解轨迹来源："bfs" | "witness" | "verify" */
        std::string source;
        bool optimalKnown = false;

        std::string moves;
        int length = 0;
        size_t bfsVisited = 0;
        size_t bfsExpanded = 0;
        double solveSeconds = 0.0;
        double totalSeconds = 0.0;

        /** 最优解骨架 DAG 统计 */
        bool dagKnown = false;
        size_t solutionCount = 0;
        bool solutionsTruncated = false;
        int chokePoints = 0;
        double chokeRatio = 0.0;
        double avgDagWidth = 0.0;
        size_t maxDagWidth = 0;
        std::vector<size_t> dagLayerWidths;

        /** 终局反图漏斗统计 */
        int reverseDepthRequested = 0;
        int reverseDepthReached = 0;
        bool funnelSkippedMapCut = false;
        bool funnelTruncated = false;
        /** 是否以真循环点火前态 S_{L-1} 做单帧玩家决策漏斗（剥离传送带极限环吸引域） */
        bool funnelFromPreLoop = false;
        size_t predecessors1 = 0;
        size_t reverseTotalStates = 0;
        int forcedTailSteps = 0;
        double reverseBranching = 0.0;
        std::vector<size_t> reverseLayerCounts;
        /** 真循环终局的环长、原始吸引域 1 步前驱数与玩家点火位置组合数 */
        int loopCycleLength = 0;
        size_t loopBasinPredecessors1 = 0;
        size_t loopIgnitionPlayers = 0;

        /** 空间与信息密度统计 */
        int declaredMaps = 0;
        int floorCells = 0;
        int visitedFloorCells = 0;
        int breathingCells = 0;
        int deadPocketCells = 0;
        int deadPocketCount = 0;
        int dynamicEntities = 0;
        int totalMechanisms = 0;
        int usedMechanisms = 0;
        double stepsPerFloor = 0.0;
        double stepsPerEntity = 0.0;
        double spatialCoverage = 0.0;
        /** 留白指数：健康留白格占总地板格比例（不含孤立/纵深废区） */
        double whitespaceIndex = 0.0;
        /** 孤立/纵深废区格占总地板格比例 */
        double deadPocketRatio = 0.0;
        double mechanismUtilization = 1.0;

        /** 深度、反直觉与元件复用统计 */
        int pushSteps = 0;
        double pushRatio = 0.0;
        int goalDetours = 0;
        int flagVacates = 0;
        int portalCrossings = 0;
        int containerTransfers = 0;
        int switchToggles = 0;
        int doorTransitions = 0;
        int conveyorFrames = 0;
        int cutEvents = 0;
        bool loopTriggered = false;
        int multiRoleEntities = 0;
        int extraEntityRoles = 0;

        /** 赶路与操作噪点统计 */
        int straightRunSteps = 0;
        int maxStraightRun = 0;
        int tediousWalkSteps = 0;
        int phaseShiftWalkSteps = 0;
        int maxUnisonRun = 0;
        int noOpSteps = 0;
        double tediumRatio = 0.0;

        /** 可选废格消融统计 */
        bool ablationRan = false;
        /** "exact-bfs" | "replay" | "" */
        std::string ablationMode;
        int ablationTested = 0;
        int redundantCount = 0;
        double redundantRatio = 0.0;
        std::vector<std::string> redundantCells;

        ScoreBreakdown score;
        MisdirectionAnalysis misdirection;
        StateGraphAnalysis stateGraph;
        PlayerExploreAnalysis playerExplore;
        CheeseAuditAnalysis cheeseAudit;
        SimulationAnalysis simulation;
        std::vector<AnalyzeTag> warnings;
        std::vector<AnalyzeTag> highlights;
    };

    /**
     * 对单个关卡执行正向求解、最优解骨架、终局反图漏斗、深度复用与可选消融体检
     * @param level - 关卡原始数据（消融模式下用于构造封墙变体）
     * @param rules - 已构建好的关卡静态规则
     * @param options - 分析参数
     * @returns 完整的结构统计、分项参考分与告警/亮点列表
     */
    LevelAnalysis analyzeLevel(const LevelData &level, const RuleSet &rules,
                               const AnalyzeOptions &options = {});

} // namespace parallel
