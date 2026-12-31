// SPDX-License-Identifier: MIT

#pragma once

#include "analysis/metrics.h"
#include "engine/level.h"
#include "engine/rules.h"

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace parallel {

    /** 导出图出边哨兵值 */
    constexpr int32_t kExportNoEdge = -1;
    constexpr int32_t kExportWinLoop = -2;
    constexpr int32_t kExportDeadLoop = -3;
    constexpr int32_t kExportOutOfScope = -4;

    /** 微观节点位掩码 */
    constexpr uint8_t kNodeFlagWin = 1u << 0;
    constexpr uint8_t kNodeFlagOptimal = 1u << 1;
    constexpr uint8_t kNodeFlagWinLoopOut = 1u << 2;
    constexpr uint8_t kNodeFlagCliffEntry = 1u << 3;
    constexpr uint8_t kNodeFlagChoke = 1u << 4;
    constexpr uint8_t kNodeFlagIntuition = 1u << 5;

    /** 宏观 SCC 节点位掩码 */
    constexpr uint32_t kSccFlagHasWin = 1u << 0;
    constexpr uint32_t kSccFlagOnOptimal = 1u << 1;
    constexpr uint32_t kSccFlagMandatory = 1u << 2;

    struct GraphExportOptions {
        size_t maxStates = 300000;
        /** 死海折叠深度：< 0 关闭；>= 0 仅保留活态及距活态 <= deadDepth 步的必死态 */
        int deadDepth = -1;
        bool computeLayout = true;
        int threads = 0;
        double analyzeTimeoutSeconds = 5.0;
        std::string levelPath;
        /** 原始关卡 JSON 文本，内嵌至 .psg 头部以支持离线自包含预览 */
        std::string levelJson;
    };

    struct MacroEdge {
        uint32_t fromScc = 0;
        uint32_t toScc = 0;
        uint32_t count = 0;
    };

    struct ExportedStateGraph {
        std::string levelPath;
        std::string levelJson;
        bool truncated = false;
        bool layoutComputed = false;
        size_t maxStates = 300000;
        size_t prunedDeadStates = 0;
        std::string optimalMoves;
        int optimalLength = -1;

        /** 裁剪前完整探索图统计；score/misdirection/choke 仅在未截断且有解时可选填充 */
        StateGraphAnalysis stateGraph;
        bool hasScoreSummary = false;
        ScoreBreakdown score;
        double misdirectionScore = 0.0;
        int chokePoints = 0;
        double chokeRatio = 0.0;

        /** 微观节点列式数组（均与 nodeCount 对应） */
        std::vector<float> pos;               // nodeCount * 3
        std::vector<int32_t> out;             // nodeCount * 4 ([N, E, S, W])
        std::vector<int32_t> parent;          // nodeCount
        std::vector<int32_t> distToWin;       // nodeCount (-1 = 必死态)
        std::vector<int32_t> scc;             // nodeCount (-1 = 必死态)
        std::vector<uint16_t> distFromStart;  // nodeCount
        std::vector<int8_t> parentMove;       // nodeCount (-1 或 0..3)
        std::vector<uint8_t> flags;           // nodeCount

        /** 宏观 SCC 缩点 DAG 列式数组（均与 sccCount 对应） */
        std::vector<float> sccPos;            // sccCount * 3
        std::vector<uint32_t> sccSize;
        std::vector<int32_t> sccRepNode;
        std::vector<int32_t> sccMinDistToWin;
        std::vector<uint32_t> sccMinDistFromStart;
        std::vector<uint32_t> sccCliffOutCount;
        std::vector<uint32_t> sccFlags;
        std::vector<MacroEdge> macroEdges;
    };

    /**
     * 图优先状态空间导出：有界正向 BFS、反向标距、Tarjan 活态 SCC、
     * 可选死海折叠、SCC 缩点宏观图与限时评分附加
     */
    ExportedStateGraph buildExportedStateGraph(
        const LevelData &level, const RuleSet &rules,
        const GraphExportOptions &options = {});

    /** 多线程 3D Barnes-Hut 力导向布局（同时计算微观图与宏观 SCC 缩点图坐标） */
    void computeGraphLayout3D(ExportedStateGraph &graph, int threads = 0);

    /** 将 ExportedStateGraph 序列化为紧凑小端序 PSG1 二进制容器 */
    std::vector<uint8_t> serializePsgV1(const ExportedStateGraph &graph);

} // namespace parallel
