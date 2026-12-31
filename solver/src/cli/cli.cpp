// SPDX-License-Identifier: MIT

#include "cli/cli.h"

#include "cli/notation.h"
#include "cli/render.h"
#include "cli/session.h"
#include "cli/state-json.h"
#include "cli/terminal.h"
#include "cli/text.h"
#include "cli/tui/app.h"
#include "cli/tui/frame.h"
#include "analysis/graph-export.h"
#include "analysis/metrics.h"
#include "engine/level.h"
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif
#include "engine/rules.h"
#include "engine/world.h"
#include "search/search.h"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <charconv>
#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <unordered_set>
#include <vector>

namespace parallel {

    namespace {

        struct Options {
            std::vector<std::string> paths;
            std::string outPath;
            std::string verifyMoves;
            std::string viaPath;
            std::string witnessFile;

            bool analyze = false;
            bool exportGraph = false;
            size_t maxGraphStates = 300000;
            bool maxGraphStatesExplicit = false;
            int deadDepth = -1;
            bool deadDepthExplicit = false;
            bool noLayout = false;
            bool ablate = false;
            bool simulate = false;
            int simRuns = 128;
            bool simRunsExplicit = false;
            int reverseDepth = 5;
            bool reverseDepthExplicit = false;

            bool astar = false;
            bool astarSafe = false;
            bool astarReopen = false;
            double weight = 1.0;
            bool json = false;
            bool bench = false;
            bool emitHash = false;

            bool play = false;
            bool tui = false;
            bool replay = false;
            bool dump = false;
            bool dumpFinal = false;
            bool state = false;
            bool step = false;
            bool hash = false;
            bool wide = false;
            bool ascii = false;

            int maxDepth = 40;
            size_t maxStates = 2000000;
            int threads = 0;
            bool bidirectional = false;
            int repeat = 1;
            bool allSolutions = false;
            int solutionAt = -1;
            int solutionUnder = -1;
            size_t maxSolutions = 1000;
            bool maxSolutionsExplicit = false;
            /** 单次求解的墙钟超时（秒）；0 表示不限制 */
            double timeoutSeconds = 0.0;

            Notation notation = Notation::Nsew;
            bool notationExplicit = false;
            ColorMode color = ColorMode::Auto;
        };

        void printUsage(bool ascii, const char *program) {
            const std::string programName =
                program != nullptr && *program != '\0' ? program
                                                       : "parallel_solver";
            if (ascii) {
                std::cout
                    << "Usage:\n"
                    << "  " << programName
                    << " <level file or directory>... [options]\n"
                    << "\n"
                    << "Options accept both --name value and --name=value; "
                       "arguments after --\n"
                    << "are treated as paths\n"
                    << "\n"
                    << "Paths:\n"
                    << "  Directories are scanned recursively for *.json "
                       "(index.json is ignored);\n"
                    << "  multiple files or directories may be given\n"
                    << "  With multiple files, --json emits an array and "
                       "--bench prints totals\n"
                    << "\n"
                    << "Solving:\n"
                    << "  --astar             A* fast mode (static shortcut "
                       "heuristic; may be non-optimal)\n"
                    << "  --astar-safe        A* safe mode (admissible lower "
                       "bounds; optimal)\n"
                    << "  --astar-reopen      A* with the fast heuristic and a "
                       "reopening closed set\n"
                       "                      (weighted, may be non-optimal)\n"
                    << "  --weight W          A* heuristic weight (default 1.0, "
                       "fast/reopen modes only)\n"
                    << "  --via <file>        two-stage solve: first reach the "
                       "conditions in <file>\n"
                    << "                      (level JSON or "
                       "{\"conditions\": [...]}), then solve the full level\n"
                    << "                      from that state (single level; "
                       "each stage obeys --max-depth)\n"
                    << "  --max-depth N       maximum steps (default 40)\n"
                    << "  --max-states N      maximum states (default 2000000)\n"
                    << "  --threads N         BFS worker threads (default 0 = "
                       "auto, 1 = single-threaded)\n"
                    << "  --bidir             enable exact reverse-graph "
                       "bidirectional BFS (auto-fallback)\n"
                    << "  --timeout S         wall-clock timeout per solve in "
                       "seconds (default 0 = unlimited)\n"
                    << "  A real loop is solved only if every frame inside it "
                       "meets all win conditions\n"
                    << "  (single-frame self-loops do not count)\n"
                    << "  --repeat N          solve a single level N times; print "
                       "min/median/mean\n"
                    << "  --all-solution      enumerate every shortest solution "
                       "(BFS only)\n"
                    << "  --solution-at N     enumerate every solution of "
                       "exactly N steps (BFS only)\n"
                    << "  --solution-under N  enumerate every solution shorter "
                       "than N steps (BFS only)\n"
                    << "  --max-solutions N   cap output at N solutions "
                       "(default 1000, 0 = unlimited)\n"
                    << "  The three collection modes are mutually exclusive and "
                       "cannot be combined\n"
                    << "  with --astar/--astar-safe\n"
                    << "  --bench             print per-level stats and totals\n"
                    << "  --emit-hash         print the initial state debug "
                       "hash\n"
                    << "\n"
                    << "Analysis:\n"
                    << "  --analyze           compute structural metrics, "
                       "scores (0-100) and warnings\n"
                    << "  --ablate            with --analyze, test blocking "
                       "unvisited floor tiles\n"
                    << "  --simulate          with --analyze, run deterministic "
                       "play simulation (128 runs)\n"
                    << "  --sim-runs N        with --analyze, simulation runs "
                       "(1-2000; implies --simulate)\n"
                    << "  --reverse-depth N   with --analyze, reverse funnel "
                       "BFS depth (default 5)\n"
                    << "  --witness-file <f>  with --analyze, fallback "
                       "filename:MOVES witness file\n"
                    << "  --export-graph      export state-space graph in "
                       "PSG1 binary format (to --out or stdout)\n"
                    << "  --max-graph-states N  with --export-graph, max "
                       "explored states (default 300000)\n"
                    << "  --dead-depth K      with --export-graph, prune dead "
                       "states beyond K steps from live states\n"
                    << "  --no-layout         with --export-graph, skip C++ "
                       "3D force layout\n"
                    << "\n"
                    << "Output:\n"
                    << "  --notation <nsew|vim|emacs|arrows|wasd|lrud>\n"
                    << "                      move keys (default nsew; --play "
                       "defaults to wasd;\n"
                    << "                      npfb is an emacs alias)\n"
                    << "  --out <file>        write the single-level solution to "
                       "a file\n"
                    << "  --json              JSON output (with notation and "
                       "keys)\n"
                    << "  --dump              print the initial board "
                       "(with --verify, print every state along the moves)\n"
                    << "  --dump-final        print the final board "
                       "(with --verify, the verified final state)\n"
                    << "  --state             with --dump/--dump-final, print a "
                       "level JSON snapshot\n"
                    << "                      (--dump: initial state; "
                       "--dump-final: final state)\n"
                    << "  --hash              attach the debug hash to boards\n"
                    << "  --wide              5x3 wide cells; show facing and "
                       "portal faces\n"
                    << "  --ascii             English output with pure ASCII "
                       "glyphs\n"
                    << "  --color <auto|always|never>\n"
                    << "                      ANSI colors (default auto)\n"
                    << "\n"
                    << "Replay and verify:\n"
                    << "  --verify <moves>    replay and verify the given "
                       "solution (single level;\n"
                    << "                      loops print their frames)\n"
                    << "                      with --dump: print every state "
                       "along the moves\n"
                    << "                      with --dump-final: print the "
                       "final state\n"
                    << "                      add --state: output the final "
                       "state as level JSON\n"
                    << "  --replay            replay the solution step by step "
                       "(single level)\n"
                    << "  --step              wait for Enter at every replay "
                       "step\n"
                    << "\n"
                    << "Play:\n"
                    << "  --play              line-based play "
                       "(:check/:next/:map/:u/:r/:q)\n"
                    << "  --tui               interactive full-screen TUI "
                       "(--replay/--step supported)\n"
                    << "  --help              show this help\n";
                return;
            }
            std::cout
                << "用法：\n"
                << "  " << programName << " <关卡文件或目录>... [选项]\n"
                << "\n"
                << "选项可写作 --name value 或 --name=value；-- 之后的参数全部当作路径\n"
                << "\n"
                << "路径：\n"
                << "  目录会递归收集 *.json（忽略 index.json）；可以传多个文件或目录\n"
                << "  多个文件时 --json 输出数组，--bench 输出总计\n"
                << "\n"
                << "求解：\n"
                << "  --astar             A* 快速模式（静态捷径启发式，可能非最短解）\n"
                << "  --astar-safe        A* 保守模式（可采纳下界，解最短）\n"
                << "  --astar-reopen      A* 快速启发式 + 重开闭集（加权，可能非最短）\n"
                << "  --weight W          A* 启发式权重（默认 1.0，快速/重开模式）\n"
                << "  --via <文件>        两段求解：先达到 <文件> 的子目标 conditions\n"
                << "                      （关卡 JSON 或 {\"conditions\": [...]}），\n"
                << "                      再从该状态解完整关卡（仅单关；两段各自受\n"
                << "                      --max-depth 限制）\n"
                << "  --max-depth N       最大步数（默认 40）\n"
                << "  --max-states N      最大状态数（默认 2000000）\n"
                << "  --threads N         BFS 并行线程数（默认 0 表示自动，1 表示单线程）\n"
                << "  --bidir             开启基于精确反图的轻量双向 BFS（不满足时自动回退）\n"
                << "  --timeout S         单次求解的墙钟超时秒数（默认 0 表示不限制）\n"
                << "  真循环内所有帧都满足全部通关条件才判胜（单帧顶住不算）\n"
                << "  --repeat N          单关重复求解 N 次，输出 min/median/mean\n"
                << "  --all-solution      枚举全部最短解（仅 BFS）\n"
                << "  --solution-at N     枚举恰好 N 步的全部解（仅 BFS）\n"
                << "  --solution-under N  枚举小于 N 步的全部解（仅 BFS）\n"
                << "  --max-solutions N   最多输出 N 条解（默认 1000，0 表示不限制）\n"
                << "  以上三种收集模式互斥，且不能与 --astar/--astar-safe 同时使用\n"
                << "  --bench             输出每一关的统计与总计\n"
                << "  --emit-hash         输出初始状态的调试哈希\n"
                << "\n"
                << "结构分析与评分：\n"
                << "  --analyze           输出关卡量化结构指标、0-100 参考分与告警标签\n"
                << "  --ablate            配合 --analyze，逐格封墙消融排查冗余废格\n"
                << "  --simulate          配合 --analyze，开启固定种子拟人试玩模拟（默认 128 局）\n"
                << "  --sim-runs N        配合 --analyze，指定试玩模拟局数（1-2000，隐式开启 --simulate）\n"
                << "  --reverse-depth N   配合 --analyze，终局反图漏斗搜索深度（默认 5）\n"
                << "  --witness-file <f>  配合 --analyze，指定 filename:MOVES 回退解表\n"
                << "  --export-graph      以 PSG1 二进制格式导出状态空间图（输出至 --out 或 stdout）\n"
                << "  --max-graph-states N  配合 --export-graph，最大展开状态数（默认 300000）\n"
                << "  --dead-depth K      配合 --export-graph，折叠距活态超过 K 步的深层死局\n"
                << "  --no-layout         配合 --export-graph，跳过 C++ 3D 力导向布局计算\n"
                << "\n"
                << "输出：\n"
                << "  --notation <nsew|vim|emacs|arrows|wasd|lrud>\n"
                << "                      解路径键位（默认 nsew，--play 默认 wasd；emacs 别名 npfb）\n"
                << "  --out <file>        把单关解写入文件\n"
                << "  --json              JSON 输出（含 notation 与 keys）\n"
                << "  --dump              打印初始棋盘（配合 --verify 时打印全部移动状态）\n"
                << "  --dump-final        打印最终棋盘（配合 --verify 时为校验终态）\n"
                << "  --state             配合 --dump/--dump-final 输出关卡 JSON 快照\n"
                << "                      （--dump 初始态，--dump-final 最终态）\n"
                << "  --hash              棋盘附带调试哈希\n"
                << "  --wide              5×3 宽格，显示方向与传送门面\n"
                << "  --ascii             英文 + 纯 ASCII 输出（含帮助、错误、棋盘与游玩）\n"
                << "  --color <auto|always|never>\n"
                << "                      ANSI 颜色（默认 auto）\n"
                << "\n"
                << "回放与校验：\n"
                << "  --verify <moves>    按 --notation 回放并校验给定解（单关）\n"
                << "                      配合 --dump 打印全部移动状态\n"
                << "                      配合 --dump-final 打印最终状态\n"
                << "                      再加 --state 输出最终态关卡 JSON\n"
                << "  --replay            逐步回放求解结果（单关）\n"
                << "  --step              回放时每一步等待回车\n"
                << "\n"
                << "游玩：\n"
                << "  --play              行式游玩（:check/:next/:map/:u/:r/:q）\n"
                << "  --tui               全屏交互式 TUI（支持 --replay/--step）\n"
                << "  --help              显示本帮助\n";
        }

        bool hasFlag(int argc, char **argv, const char *flag) {
            for (int i = 1; i < argc; ++i) {
                if (std::string_view(argv[i]) == "--")
                    return false;
                if (std::string_view(argv[i]) == flag)
                    return true;
            }
            return false;
        }

        /** 下一个参数是否看起来仍是选项；用于区分缺值与负数值 */
        bool looksLikeOption(const std::string &value) {
            if (value.size() < 2 || value[0] != '-')
                return false;
            return !(std::isdigit(static_cast<unsigned char>(value[1])) ||
                     value[1] == '.');
        }

        /** 整数范围文案；上界为 long long 最大值时只写下界 */
        std::string rangeText(long long minValue, long long maxValue) {
            if (maxValue == std::numeric_limits<long long>::max())
                return ">= " + std::to_string(minValue);
            return std::to_string(minValue) + ".." + std::to_string(maxValue);
        }

        /**
         * 严格解析十进制整数
         * @param name - 选项名，用于错误文案
         * @param text - 参数原文
         * @param minValue - 允许的最小值（含）
         * @param maxValue - 允许的最大值（含）
         * @throws std::runtime_error 非完整整数或超出范围
         */
        long long parseOptionInteger(const std::string &name,
                                     const std::string &text,
                                     long long minValue, long long maxValue,
                                     bool ascii) {
            long long value = 0;
            const char *end = text.data() + text.size();
            const std::from_chars_result parsed =
                std::from_chars(text.data(), end, value);
            if (text.empty() || parsed.ec != std::errc{} || parsed.ptr != end) {
                throw std::runtime_error(
                    name +
                    tr(ascii, " 必须是整数：", " must be an integer: ") + text);
            }
            if (value < minValue || value > maxValue) {
                throw std::runtime_error(
                    name + tr(ascii, " 超出允许范围：", " is out of range: ") +
                    text + tr(ascii, "（要求 ", " (expected ") +
                    rangeText(minValue, maxValue) + tr(ascii, "）", ")"));
            }
            return value;
        }

        /** 下界文案；避免 1 被打印成 1.000000 */
        std::string boundText(double value) {
            std::ostringstream stream;
            stream << value;
            return stream.str();
        }

        /**
         * 严格解析有限 double
         * @param name - 选项名，用于错误文案
         * @param text - 参数原文
         * @param minimum - 下界
         * @param exclusive - 下界是否不可取等号
         * @throws std::runtime_error 非完整数值、非有限值或不满足下界
         */
        double parseOptionDouble(const std::string &name,
                                 const std::string &text, double minimum,
                                 bool exclusive, bool ascii) {
            char *end = nullptr;
            const double value = std::strtod(text.c_str(), &end);
            if (text.empty() || end != text.c_str() + text.size() ||
                !std::isfinite(value)) {
                throw std::runtime_error(
                    name + tr(ascii, " 必须是有限数值：", " must be a finite number: ") +
                    text);
            }
            if (exclusive ? value <= minimum : value < minimum) {
                throw std::runtime_error(
                    name +
                    (exclusive ? tr(ascii, " 必须大于 ", " must be greater than ")
                               : tr(ascii, " 必须不小于 ", " must be at least ")) +
                    boundText(minimum) + tr(ascii, "：", ": ") + text);
            }
            return value;
        }

        Options parseArgs(int argc, char **argv, bool ascii) {
            Options options;
            options.ascii = ascii;
            bool pathsOnly = false;
            for (int i = 1; i < argc; ++i) {
                const std::string arg = argv[i];
                if (pathsOnly) {
                    options.paths.push_back(arg);
                    continue;
                }
                if (arg == "--") {
                    pathsOnly = true;
                    continue;
                }
                if (arg == "--help" || arg == "-h") {
                    printUsage(ascii, argv[0]);
                    std::exit(0);
                }

                const bool longOption = arg.rfind("--", 0) == 0;
                const size_t equals =
                    longOption ? arg.find('=') : std::string::npos;
                const bool hasInlineValue = equals != std::string::npos;
                const std::string name = hasInlineValue
                                             ? arg.substr(0, equals)
                                             : arg;

                const auto noValue = [&]() {
                    if (hasInlineValue) {
                        throw std::runtime_error(
                            name +
                            tr(ascii, " 不接受值：", " does not take a value: ") +
                            arg);
                    }
                };
                const auto takeValue = [&]() -> std::string {
                    if (hasInlineValue) {
                        const std::string value = arg.substr(equals + 1);
                        if (value.empty())
                            throw std::runtime_error(
                                name + tr(ascii, " 缺少值",
                                          " requires a value"));
                        return value;
                    }
                    if (i + 1 >= argc || looksLikeOption(argv[i + 1]))
                        throw std::runtime_error(
                            name + tr(ascii, " 缺少值", " requires a value"));
                    return argv[++i];
                };
                const auto takeInteger =
                    [&](long long minValue, long long maxValue) {
                        return parseOptionInteger(name, takeValue(), minValue,
                                                  maxValue, ascii);
                    };

                if (name == "--ascii") {
                    noValue();
                    options.ascii = true;
                } else if (name == "--astar") {
                    noValue();
                    options.astar = true;
                } else if (name == "--astar-safe") {
                    noValue();
                    options.astar = true;
                    options.astarSafe = true;
                } else if (name == "--astar-reopen") {
                    noValue();
                    options.astar = true;
                    options.astarReopen = true;
                } else if (name == "--weight") {
                    options.weight = parseOptionDouble(
                        name, takeValue(), 1.0, false, ascii);
                } else if (name == "--timeout") {
                    options.timeoutSeconds = parseOptionDouble(
                        name, takeValue(), 0.0, false, ascii);
                } else if (name == "--via") {
                    options.viaPath = takeValue();
                } else if (name == "--json") {
                    noValue();
                    options.json = true;
                } else if (name == "--bench") {
                    noValue();
                    options.bench = true;
                } else if (name == "--emit-hash") {
                    noValue();
                    options.emitHash = true;
                } else if (name == "--analyze") {
                    noValue();
                    options.analyze = true;
                } else if (name == "--ablate") {
                    noValue();
                    options.ablate = true;
                } else if (name == "--simulate") {
                    noValue();
                    options.simulate = true;
                } else if (name == "--sim-runs") {
                    options.simRuns = static_cast<int>(takeInteger(1, 2000));
                    options.simRunsExplicit = true;
                    options.simulate = true;
                } else if (name == "--reverse-depth") {
                    options.reverseDepth = static_cast<int>(takeInteger(0, 12));
                    options.reverseDepthExplicit = true;
                } else if (name == "--witness-file") {
                    options.witnessFile = takeValue();
                } else if (name == "--export-graph") {
                    noValue();
                    options.exportGraph = true;
                } else if (name == "--max-graph-states") {
                    options.maxGraphStates =
                        static_cast<size_t>(takeInteger(1, 5000000));
                    options.maxGraphStatesExplicit = true;
                } else if (name == "--dead-depth") {
                    options.deadDepth =
                        static_cast<int>(takeInteger(0, 1000));
                    options.deadDepthExplicit = true;
                } else if (name == "--no-layout") {
                    noValue();
                    options.noLayout = true;
                } else if (name == "--play") {
                    noValue();
                    options.play = true;
                } else if (name == "--tui") {
                    noValue();
                    options.tui = true;
                } else if (name == "--replay") {
                    noValue();
                    options.replay = true;
                } else if (name == "--dump") {
                    noValue();
                    options.dump = true;
                } else if (name == "--dump-final") {
                    noValue();
                    options.dumpFinal = true;
                } else if (name == "--state") {
                    noValue();
                    options.state = true;
                } else if (name == "--step") {
                    noValue();
                    options.step = true;
                } else if (name == "--hash") {
                    noValue();
                    options.hash = true;
                } else if (name == "--wide") {
                    noValue();
                    options.wide = true;
                } else if (name == "--max-depth") {
                    options.maxDepth =
                        static_cast<int>(takeInteger(0, 65535));
                } else if (name == "--max-states") {
                    options.maxStates = static_cast<size_t>(
                        takeInteger(1, std::numeric_limits<long long>::max()));
                } else if (name == "--threads") {
                    options.threads = static_cast<int>(takeInteger(0, 256));
                } else if (name == "--bidir") {
                    noValue();
                    options.bidirectional = true;
                } else if (name == "--repeat") {
                    options.repeat = static_cast<int>(takeInteger(
                        1, std::numeric_limits<int>::max()));
                } else if (name == "--all-solution") {
                    noValue();
                    if (options.allSolutions || options.solutionAt >= 0 ||
                        options.solutionUnder >= 0) {
                        throw std::runtime_error(
                            tr(ascii, "只能指定一种解收集模式",
                               "only one collection mode may be specified"));
                    }
                    options.allSolutions = true;
                } else if (name == "--solution-at") {
                    if (options.allSolutions || options.solutionAt >= 0 ||
                        options.solutionUnder >= 0) {
                        throw std::runtime_error(
                            tr(ascii, "只能指定一种解收集模式",
                               "only one collection mode may be specified"));
                    }
                    options.solutionAt =
                        static_cast<int>(takeInteger(0, 65535));
                } else if (name == "--solution-under") {
                    if (options.allSolutions || options.solutionAt >= 0 ||
                        options.solutionUnder >= 0) {
                        throw std::runtime_error(
                            tr(ascii, "只能指定一种解收集模式",
                               "only one collection mode may be specified"));
                    }
                    options.solutionUnder =
                        static_cast<int>(takeInteger(1, 65535));
                } else if (name == "--max-solutions") {
                    options.maxSolutions = static_cast<size_t>(
                        takeInteger(0, std::numeric_limits<long long>::max()));
                    options.maxSolutionsExplicit = true;
                } else if (name == "--out") {
                    options.outPath = takeValue();
                } else if (name == "--verify") {
                    options.verifyMoves = takeValue();
                } else if (name == "--notation") {
                    const std::string notationName = takeValue();
                    if (!parseNotation(notationName, options.notation)) {
                        throw std::runtime_error(
                            std::string(tr(ascii, "未知键位：",
                                           "unknown notation: ")) +
                            notationName);
                    }
                    options.notationExplicit = true;
                } else if (name == "--color") {
                    const std::string colorName = takeValue();
                    if (!parseColorMode(colorName, options.color)) {
                        throw std::runtime_error(
                            std::string(tr(ascii, "未知颜色模式：",
                                           "unknown color mode: ")) +
                            colorName);
                    }
                } else if (name == "--all") {
                    throw std::runtime_error(
                        tr(ascii, "--all 已移除；直接传文件或目录路径即可",
                           "--all was removed; pass file or directory paths "
                           "directly"));
                } else if (!arg.empty() && arg[0] == '-') {
                    throw std::runtime_error(
                        std::string(tr(ascii, "未知选项：", "unknown option: ")) +
                        arg);
                } else {
                    options.paths.push_back(arg);
                }
            }

            if (options.paths.empty()) {
                throw std::runtime_error(
                    tr(ascii, "缺少关卡文件或目录",
                       "no level files or directories given"));
            }
            if (options.play && !options.tui) {
                if (options.json || options.bench)
                    throw std::runtime_error(
                        tr(ascii, "--play 不能与 --json/--bench 组合",
                           "--play cannot be combined with --json/--bench"));
                if (!options.verifyMoves.empty())
                    throw std::runtime_error(
                        tr(ascii, "--play 不能与 --verify 组合",
                           "--play cannot be combined with --verify"));
                if (!options.outPath.empty())
                    throw std::runtime_error(
                        tr(ascii, "--play 不能与 --out 组合",
                           "--play cannot be combined with --out"));
                if (options.replay || options.dump || options.dumpFinal ||
                    options.step) {
                    throw std::runtime_error(
                        tr(ascii,
                           "--play 不能与 --replay/--dump/--dump-final/--step 组合",
                           "--play cannot be combined with "
                           "--replay/--dump/--dump-final/--step"));
                }
            }
            if (options.tui) {
                if (options.state)
                    throw std::runtime_error(
                        tr(ascii, "--tui 不能与 --state 组合",
                           "--tui cannot be combined with --state"));
                if (options.json || options.bench)
                    throw std::runtime_error(
                        tr(ascii, "--tui 不能与 --json/--bench 组合",
                           "--tui cannot be combined with --json/--bench"));
                if (!options.verifyMoves.empty())
                    throw std::runtime_error(
                        tr(ascii, "--tui 不能与 --verify 组合",
                           "--tui cannot be combined with --verify"));
                if (!options.outPath.empty())
                    throw std::runtime_error(
                        tr(ascii, "--tui 不能与 --out 组合",
                           "--tui cannot be combined with --out"));
                if (options.dump || options.dumpFinal) {
                    throw std::runtime_error(
                        tr(ascii,
                           "--tui 不能与 --dump/--dump-final 组合",
                           "--tui cannot be combined with "
                           "--dump/--dump-final"));
                }
                if (options.repeat > 1) {
                    throw std::runtime_error(
                        tr(ascii, "--tui 不能与 --repeat 组合",
                           "--tui cannot be combined with --repeat"));
                }
            }
            if (options.json && options.replay) {
                throw std::runtime_error(
                    tr(ascii, "--json 不能与 --replay 组合",
                       "--json cannot be combined with --replay"));
            }
            if (!options.verifyMoves.empty() && !options.outPath.empty()) {
                throw std::runtime_error(
                    tr(ascii, "--verify 不能与 --out 组合",
                       "--verify cannot be combined with --out"));
            }
            if (options.step && !options.replay) {
                throw std::runtime_error(
                    tr(ascii, "--step 只能与 --replay 组合",
                       "--step requires --replay"));
            }
            if (options.repeat < 1) {
                throw std::runtime_error(
                    tr(ascii, "--repeat 必须是正整数",
                       "--repeat must be a positive integer"));
            }
            if (options.weight < 1.0) {
                throw std::runtime_error(
                    tr(ascii, "--weight 必须 >= 1.0", "--weight must be >= 1.0"));
            }
            if (options.astarSafe)
                options.weight = 1.0;
            if (options.bidirectional &&
                (options.astar || options.astarSafe || options.astarReopen)) {
                throw std::runtime_error(
                    tr(ascii,
                       "--bidir 仅支持 BFS，不能与 --astar/--astar-safe/"
                       "--astar-reopen 同时使用",
                       "--bidir only supports BFS and cannot be combined with "
                       "--astar/--astar-safe/--astar-reopen"));
            }
            if (options.repeat > 1 &&
                (options.play || options.replay ||
                 !options.verifyMoves.empty())) {
                throw std::runtime_error(
                    tr(ascii, "--repeat 只支持单关求解",
                       "--repeat only supports single-level solving"));
            }
            const bool collectEnabled =
                options.allSolutions || options.solutionAt >= 0 ||
                options.solutionUnder >= 0;
            if (collectEnabled) {
                if (options.astar || options.astarSafe ||
                    options.bidirectional) {
                    throw std::runtime_error(
                        tr(ascii,
                           "--all-solution/--solution-at/--solution-under "
                           "只支持单向 BFS，不能与 --astar/--astar-safe/"
                           "--bidir 同时使用",
                           "--all-solution/--solution-at/--solution-under only "
                           "support forward BFS and cannot be combined with "
                           "--astar/--astar-safe/--bidir"));
                }
                if (options.play || options.tui || options.replay ||
                    !options.verifyMoves.empty() || options.dump ||
                    options.dumpFinal || options.step || options.bench ||
                    options.repeat > 1 || !options.outPath.empty()) {
                    throw std::runtime_error(
                        tr(ascii,
                           "--all-solution/--solution-at/--solution-under "
                           "不能与 --play/--tui/--replay/--verify/--dump/"
                           "--dump-final/--step/--bench/--repeat/--out 组合",
                           "--all-solution/--solution-at/--solution-under "
                           "cannot be combined with "
                           "--play/--tui/--replay/--verify/--dump/"
                           "--dump-final/--step/--bench/--repeat/--out"));
                }
            }
            if (options.maxSolutionsExplicit && !collectEnabled) {
                throw std::runtime_error(
                    tr(ascii, "--max-solutions 只能与解收集模式一起使用",
                       "--max-solutions only applies to collection modes"));
            }
            if (options.state) {
                const int dumpCount =
                    (options.dump ? 1 : 0) + (options.dumpFinal ? 1 : 0);
                if (dumpCount != 1) {
                    throw std::runtime_error(
                        tr(ascii,
                           "--state 必须且只能与 --dump 或 --dump-final 之一组合",
                           "--state requires exactly one of --dump or "
                           "--dump-final"));
                }
                if (options.json || options.bench || options.play ||
                    options.tui || options.replay || options.step ||
                    options.repeat > 1 || !options.outPath.empty() ||
                    options.hash || options.emitHash || collectEnabled) {
                    throw std::runtime_error(
                        tr(ascii,
                           "--state 不能与 json/bench/play/tui/replay/step/"
                           "repeat/out/hash/emit-hash/收集模式组合",
                           "--state cannot be combined with json/bench/play/"
                           "tui/replay/step/repeat/out/hash/emit-hash/"
                           "collection modes"));
                }
                if (!options.verifyMoves.empty() && !options.dumpFinal) {
                    throw std::runtime_error(
                        tr(ascii,
                           "--verify 搭配 --state 时只能使用 --dump-final",
                           "--verify with --state requires --dump-final"));
                }
            }
            if (options.ablate && !options.analyze) {
                throw std::runtime_error(
                    tr(ascii, "--ablate 必须配合 --analyze 使用",
                       "--ablate requires --analyze"));
            }
            if (options.simRunsExplicit && !options.analyze) {
                throw std::runtime_error(
                    tr(ascii, "--sim-runs 必须配合 --analyze 使用",
                       "--sim-runs requires --analyze"));
            }
            if (options.simulate && !options.analyze) {
                throw std::runtime_error(
                    tr(ascii, "--simulate 必须配合 --analyze 使用",
                       "--simulate requires --analyze"));
            }
            if (options.reverseDepthExplicit && !options.analyze) {
                throw std::runtime_error(
                    tr(ascii, "--reverse-depth 必须配合 --analyze 使用",
                       "--reverse-depth requires --analyze"));
            }
            if (!options.witnessFile.empty() && !options.analyze) {
                throw std::runtime_error(
                    tr(ascii, "--witness-file 必须配合 --analyze 使用",
                       "--witness-file requires --analyze"));
            }
            if (options.maxGraphStatesExplicit && !options.exportGraph) {
                throw std::runtime_error(
                    tr(ascii, "--max-graph-states 必须配合 --export-graph 使用",
                       "--max-graph-states requires --export-graph"));
            }
            if (options.deadDepthExplicit && !options.exportGraph) {
                throw std::runtime_error(
                    tr(ascii, "--dead-depth 必须配合 --export-graph 使用",
                       "--dead-depth requires --export-graph"));
            }
            if (options.noLayout && !options.exportGraph) {
                throw std::runtime_error(
                    tr(ascii, "--no-layout 必须配合 --export-graph 使用",
                       "--no-layout requires --export-graph"));
            }
            if (options.exportGraph) {
                if (options.analyze || options.play || options.tui ||
                    options.replay || options.state || options.dump ||
                    options.dumpFinal || options.step || options.bench ||
                    options.repeat > 1 || !options.viaPath.empty() ||
                    !options.verifyMoves.empty() || collectEnabled) {
                    throw std::runtime_error(
                        tr(ascii,
                           "--export-graph 不能与 --analyze/--play/--tui/"
                           "--replay/--state/--dump/--dump-final/--step/"
                           "--bench/--repeat/--via/--verify/解收集模式组合",
                           "--export-graph cannot be combined with --analyze/"
                           "--play/--tui/--replay/--state/--dump/--dump-final/"
                           "--step/--bench/--repeat/--via/--verify/"
                           "collection modes"));
                }
            }
            if (options.analyze) {
                if (options.play || options.tui || options.replay ||
                    options.state || options.dump || options.dumpFinal ||
                    options.step || options.bench || options.repeat > 1 ||
                    !options.outPath.empty() || !options.viaPath.empty() ||
                    collectEnabled) {
                    throw std::runtime_error(
                        tr(ascii,
                           "--analyze 不能与 --play/--tui/--replay/--state/"
                           "--dump/--dump-final/--step/--bench/--repeat/--out/"
                           "--via/解收集模式组合",
                           "--analyze cannot be combined with --play/--tui/"
                           "--replay/--state/--dump/--dump-final/--step/"
                           "--bench/--repeat/--out/--via/collection modes"));
                }
            }
            if (!options.viaPath.empty()) {
                if (options.play || options.tui || options.state ||
                    !options.verifyMoves.empty() || collectEnabled ||
                    options.repeat > 1) {
                    throw std::runtime_error(
                        tr(ascii,
                           "--via 只支持单关求解，不能与 --play/--tui/--state/"
                           "--verify/解收集模式/--repeat 组合",
                           "--via only supports single-level solving and "
                           "cannot be combined with --play/--tui/--state/"
                           "--verify/collection modes/--repeat"));
                }
            }
            return options;
        }

        std::vector<std::string> collectLevelFiles(
            const std::vector<std::string> &paths, bool ascii) {
            std::vector<std::string> files;
            for (const std::string &raw : paths) {
                const std::filesystem::path path(raw);
                std::error_code error;
                const bool directory =
                    std::filesystem::is_directory(path, error);
                if (error) {
                    if (ascii) {
                        throw std::runtime_error(
                            "cannot access path " + raw + " (error " +
                            std::to_string(error.value()) + ")");
                    }
                    throw std::runtime_error("无法访问路径 " + raw + "：" +
                                             error.message());
                }
                if (directory) {
#ifdef _WIN32
                    constexpr std::wstring_view kJsonExt = L".json";
                    constexpr std::wstring_view kIndexName = L"index.json";
#else
                    constexpr std::string_view kJsonExt = ".json";
                    constexpr std::string_view kIndexName = "index.json";
#endif
                    std::vector<std::string> found;
                    std::error_code iterError;
                    for (std::filesystem::recursive_directory_iterator
                             it(path,
                                std::filesystem::directory_options::
                                    skip_permission_denied,
                                iterError),
                         end;
                         !iterError && it != end; it.increment(iterError)) {
                        std::error_code fileError;
                        if (!it->is_regular_file(fileError) || fileError)
                            continue;
                        if (it->path().extension().native() != kJsonExt)
                            continue;
                        if (it->path().filename().native() == kIndexName)
                            continue;
                        found.push_back(it->path().string());
                    }
                    if (iterError) {
                        if (ascii) {
                            throw std::runtime_error(
                                "cannot scan directory " + raw + " (error " +
                                std::to_string(iterError.value()) + ")");
                        }
                        throw std::runtime_error("遍历目录 " + raw + " 失败：" +
                                                 iterError.message());
                    }
                    std::sort(found.begin(), found.end());
                    files.insert(files.end(), found.begin(), found.end());
                    continue;
                }

                error.clear();
                const bool regular =
                    std::filesystem::is_regular_file(path, error);
                if (error) {
                    if (ascii) {
                        throw std::runtime_error(
                            "cannot access path " + raw + " (error " +
                            std::to_string(error.value()) + ")");
                    }
                    throw std::runtime_error("无法访问路径 " + raw + "：" +
                                             error.message());
                }
                if (!regular) {
                    throw std::runtime_error(
                        tr(ascii, "路径不存在或不是文件/目录：",
                           "path does not exist or is not a file/directory: ") +
                        raw);
                }
                files.push_back(path.string());
            }

            std::unordered_set<std::string> seen;
            std::vector<std::string> unique;
            unique.reserve(files.size());
            for (const std::string &file : files) {
                if (seen.insert(file).second)
                    unique.push_back(file);
            }
            if (unique.empty()) {
                throw std::runtime_error(
                    tr(ascii, "没有找到关卡文件", "no level files found"));
            }
            return unique;
        }

        void requireSingleFile(const std::vector<std::string> &files,
                               const char *zhLabel, const char *enLabel,
                               bool ascii) {
            if (files.size() != 1) {
                throw std::runtime_error(
                    std::string(ascii ? enLabel : zhLabel) +
                    tr(ascii, " 只支持单个关卡文件",
                       " only supports a single level file"));
            }
        }

        std::string readTextFile(const std::string &path, bool ascii) {
            std::ifstream input(path, std::ios::binary);
            if (!input) {
                throw std::runtime_error(
                    std::string(tr(ascii, "无法打开文件：",
                                   "cannot open file: ")) +
                    path);
            }
            std::ostringstream buffer;
            buffer << input.rdbuf();
            return buffer.str();
        }

        void printJsonString(const std::string &value) {
            std::cout << '"';
            for (char c : value) {
                if (c == '"' || c == '\\') {
                    std::cout << '\\' << c;
                } else if (c == '\n') {
                    std::cout << "\\n";
                } else if (c == '\t') {
                    std::cout << "\\t";
                } else {
                    std::cout << c;
                }
            }
            std::cout << '"';
        }

        bool waitEnter() {
            std::string line;
            return static_cast<bool>(std::getline(std::cin, line));
        }

        std::string trimText(const std::string &value) {
            size_t begin = 0;
            while (begin < value.size() &&
                   (value[begin] == ' ' || value[begin] == '\t' ||
                    value[begin] == '\r')) {
                ++begin;
            }
            size_t end = value.size();
            while (end > begin &&
                   (value[end - 1] == ' ' || value[end - 1] == '\t' ||
                    value[end - 1] == '\r')) {
                --end;
            }
            return value.substr(begin, end - begin);
        }

        RenderOptions renderOptions(const Options &options, bool color,
                                    bool legend, int mapFilter = -1) {
            RenderOptions result;
            result.color = color;
            result.ascii = options.ascii;
            result.legend = legend;
            result.hash = options.hash;
            result.mapFilter = mapFilter;
            result.cellWidth = options.wide ? 5 : 1;
            result.cellHeight = options.wide ? 3 : 1;
            return result;
        }

        std::string renderToString(const RuleSet &rules, const World &world,
                                   const Options &options, bool legend) {
            return renderWorld(rules, world,
                               renderOptions(options, false, legend));
        }

        /** 追加打印一个状态：标题 + 棋盘，不重绘、不空行 */
        void printState(const RuleSet &rules, const World &world,
                        const Options &options, const std::string &header,
                        int mapFilter = -1) {
            RenderOptions render =
                renderOptions(options, useColor(options.color), true,
                              mapFilter);
            render.conveyorDetails = false;
            std::cout << header << "\n";
            std::cout << renderWorld(rules, world, render);
            std::cout << "\n";
        }

        void printLoopFrames(const RuleSet &rules,
                             const std::vector<World> &frames,
                             const std::string &stepHeader,
                             const Options &options, int cycleLength,
                             bool loopSolved) {
            for (size_t i = 0; i < frames.size(); ++i) {
                const bool last = i + 1 == frames.size();
                RenderOptions render = renderOptions(
                    options, useColor(options.color), last, -1);
                render.conveyorDetails = false;
                std::cout << stepHeader
                          << tr(options.ascii, " 帧 ", " frame ") << i + 1
                          << "/" << frames.size() << "\n"
                          << renderWorld(rules, frames[i], render) << "\n";
            }
            std::cout << stepHeader
                      << tr(options.ascii, "（进入无限循环：环长 ",
                            " (entered an infinite loop: cycle ")
                      << cycleLength << tr(options.ascii, "）", ")")
                      << "\n";
            if (loopSolved) {
                std::cout << stepHeader
                          << tr(options.ascii, "（循环内全部 ",
                                " (all loop frames meet win conditions: ")
                          << cycleLength
                          << tr(options.ascii, " 帧满足条件）", ")") << "\n";
            }
        }

        void printStateSnapshot(const LevelData &level, const RuleSet &rules,
                                const World &world, bool looped) {
            std::cout << levelStateJson(level, rules, world, looped).text;
        }

        void printVictory(const GameSession &session, bool ascii) {
            std::cout << tr(ascii, "通关！步数 ", "solved in ")
                      << session.steps() << tr(ascii, "，撤销 ", " steps, ")
                      << session.undoCount() << tr(ascii, " 次", " undos");
            if (session.loopSolved())
                std::cout << tr(ascii, "（循环内全部 ", " (all ")
                          << session.loopWinCount()
                          << tr(ascii, " 帧满足条件）",
                                " loop frames meet win conditions)");
            std::cout << "\n";
        }

        World finalWorld(const RuleSet &rules,
                         const std::vector<Direction> &moves) {
            GameSession session(rules);
            for (Direction direction : moves)
                session.apply(direction);
            return session.world();
        }

        std::string canonicalFromDirections(
            const std::vector<Direction> &moves) {
            std::string canonical;
            canonical.reserve(moves.size());
            for (Direction direction : moves) {
                switch (direction) {
                case Direction::North:
                    canonical += 'N';
                    break;
                case Direction::South:
                    canonical += 'S';
                    break;
                case Direction::West:
                    canonical += 'W';
                    break;
                case Direction::East:
                    canonical += 'E';
                    break;
                }
            }
            return canonical;
        }

        std::vector<Direction> canonicalMoves(const std::string &moves) {
            std::vector<Direction> result;
            result.reserve(moves.size());
            for (char c : moves) {
                switch (c) {
                case 'N':
                    result.push_back(Direction::North);
                    break;
                case 'S':
                    result.push_back(Direction::South);
                    break;
                case 'W':
                    result.push_back(Direction::West);
                    break;
                case 'E':
                    result.push_back(Direction::East);
                    break;
                default:
                    break;
                }
            }
            return result;
        }

        void replayMoves(const RuleSet &rules,
                         const std::vector<Direction> &moves,
                         const Options &options) {
            GameSession session(rules);
            bool stepping = options.step;

            printState(rules, session.world(), options,
                       tr(options.ascii, "初始状态", "initial state"));
            if (stepping && !waitEnter())
                stepping = false;

            for (size_t i = 0; i < moves.size(); ++i) {
                std::vector<World> frames;
                FrameObserver observer = [&frames](const World &frame) {
                    frames.push_back(frame);
                };
                const TurnResult turn = session.apply(moves[i], &observer);
                const std::string header =
                    std::string(tr(options.ascii, "第 ", "step ")) +
                    std::to_string(i + 1) + "/" +
                    std::to_string(moves.size()) +
                    tr(options.ascii, " 步: ", ": ") +
                    encodeMove(moves[i], options.notation, options.ascii);
                if (turn.frames == 0) {
                    std::cout
                        << header
                        << tr(options.ascii, "（无移动）", " (no movement)")
                        << "\n";
                    continue;
                }
                if (hasRealCycle(turn)) {
                    printLoopFrames(rules, frames, header, options,
                                    turn.frames - turn.loopFrom,
                                    turn.loopSolved);
                } else {
                    printState(rules, session.world(), options, header);
                }
                if (stepping && !waitEnter())
                    stepping = false;
            }

            if (session.solved()) {
                printVictory(session, options.ascii);
            } else {
                std::cout << tr(options.ascii, "未通关", "not solved") << "\n";
            }
        }

        SearchOptions makeSearchOptions(const Options &options) {
            SearchOptions searchOptions;
            searchOptions.astar = options.astar;
            searchOptions.safeHeuristic = options.astarSafe;
            searchOptions.reopen = options.astarReopen;
            searchOptions.weight = options.weight;
            searchOptions.maxDepth = options.maxDepth;
            searchOptions.maxStates = options.maxStates;
            searchOptions.threads = options.threads;
            searchOptions.bidirectional = options.bidirectional;
            searchOptions.timeoutSeconds = options.timeoutSeconds;
            return searchOptions;
        }

        /**
         * --via 两段求解：先用替换 conditions 的规则解到子目标，再回放到主规则，
         * 从子目标状态解完整关卡，最后校验拼接解。
         */
        SearchResult solveVia(const std::string &path, const RuleSet &mainRules,
                              const Options &options, int &firstLength,
                              int &secondLength) {
            const Json mainRoot =
                parseJson(readTextFile(path, options.ascii));
            const Json viaRoot =
                parseJson(readTextFile(options.viaPath, options.ascii));
            if (viaRoot.type != Json::Type::Object) {
                throw std::runtime_error(
                    tr(options.ascii,
                       "--via 文件必须是关卡 JSON 或 {\"conditions\": [...]}",
                       "--via file must be a level JSON or "
                       "{\"conditions\": [...]}"));
            }
            const Json *viaConditions = viaRoot.find("conditions");
            if (viaConditions == nullptr) {
                throw std::runtime_error(
                    tr(options.ascii, "--via 文件缺少 conditions",
                       "--via file has no conditions"));
            }
            if (viaConditions->type != Json::Type::Array) {
                throw std::runtime_error(
                    tr(options.ascii, "--via 的 conditions 必须是数组",
                       "--via conditions must be an array"));
            }

            // maps/objects 取自主关卡，只替换 conditions
            Json stageRoot = mainRoot;
            bool replaced = false;
            for (auto &member : stageRoot.object) {
                if (member.first == "conditions") {
                    member.second = *viaConditions;
                    replaced = true;
                }
            }
            if (!replaced)
                stageRoot.object.emplace_back("conditions", *viaConditions);
            const LevelData stageLevel = parseLevel(stageRoot);
            const RuleSet stageRules = RuleSet::fromLevel(stageLevel);

            Solver stageSolver(stageRules);
            SearchResult first = stageSolver.solve(makeSearchOptions(options));
            firstLength = first.length;

            SearchResult second;
            if (first.solved) {
                GameSession subgoal(mainRules);
                for (Direction direction : canonicalMoves(first.moves))
                    subgoal.apply(direction);

                SearchOptions secondOptions = makeSearchOptions(options);
                secondOptions.looped = subgoal.looped();
                Solver fullSolver(mainRules);
                second = fullSolver.solveFrom(subgoal.world(), secondOptions);
                secondLength = second.length;
            }

            SearchResult combined;
            combined.solved = first.solved && second.solved;
            combined.limited = first.limited || second.limited;
            combined.timedOut = first.timedOut || second.timedOut;
            combined.cancelled = first.cancelled || second.cancelled;
            combined.moves = first.moves + second.moves;
            combined.length = static_cast<int>(combined.moves.size());
            combined.expanded = first.expanded + second.expanded;
            combined.visited = first.visited + second.visited;
            combined.seconds = first.seconds + second.seconds;

            if (combined.solved) {
                GameSession check(mainRules);
                for (Direction direction : canonicalMoves(combined.moves))
                    check.apply(direction);
                if (!check.solved()) {
                    throw std::runtime_error(
                        tr(options.ascii,
                           "两段解拼接后未通过完整规则校验",
                           "joined moves do not solve the full level"));
                }
            }
            return combined;
        }

        struct LevelRun {
            std::string name;
            SearchResult result;
            std::string hash;
            std::string initialState;
            std::string finalState;
            std::string finalStateColored;
            bool via = false;
            int viaFirstLength = 0;
            int viaSecondLength = 0;
            int repeat = 1;
            double minSeconds = 0;
            double medianSeconds = 0;
            double meanSeconds = 0;
        };

        LevelRun solveLevel(const std::string &path, const Options &options) {
            const LevelData level = loadLevelFile(path);
            const RuleSet rules = RuleSet::fromLevel(level);
            const std::string name =
                std::filesystem::path(path).filename().string();

            LevelRun run;
            run.name = name;
            Solver solver(rules);
            if (options.emitHash)
                run.hash = solver.initialStateHash();

            const World initial = World::initial(rules);
            if (options.dump) {
                run.initialState = renderToString(rules, initial, options, true);
                if (!options.json) {
                    std::cout << tr(options.ascii, "初始状态", "initial state")
                              << "\n"
                              << renderWorld(rules, initial,
                                             renderOptions(
                                                 options,
                                                 useColor(options.color),
                                                 true));
                }
            }

            run.result = solver.solve(makeSearchOptions(options));

            if (options.dumpFinal) {
                const std::vector<Direction> moves =
                    canonicalMoves(run.result.moves);
                const World final = finalWorld(rules, moves);
                run.finalState = renderToString(rules, final, options, true);
                if (!options.json) {
                    RenderOptions render = renderOptions(
                        options, useColor(options.color), true);
                    render.conveyorDetails = false;
                    run.finalStateColored =
                        renderWorld(rules, final, render);
                }
            }
            return run;
        }

        void printJsonResult(const LevelRun &run, const Options &options) {
            const std::string keys =
                encodeMoves(run.result.moves, options.notation, options.ascii);
            std::cout << "{";
            std::cout << "\"level\":";
            printJsonString(run.name);
            std::cout << ",\"solved\":"
                      << (run.result.solved ? "true" : "false");
            std::cout << ",\"limited\":"
                      << (run.result.limited ? "true" : "false");
            std::cout << ",\"timedOut\":"
                      << (run.result.timedOut ? "true" : "false");
            std::cout << ",\"cancelled\":"
                      << (run.result.cancelled ? "true" : "false");
            std::cout << ",\"length\":" << run.result.length;
            std::cout << ",\"moves\":";
            printJsonString(run.result.moves);
            std::cout << ",\"notation\":";
            printJsonString(std::string(notationName(options.notation)));
            std::cout << ",\"keys\":";
            printJsonString(keys);
            std::cout << ",\"expanded\":" << run.result.expanded;
            std::cout << ",\"visited\":" << run.result.visited;
            std::cout << ",\"seconds\":" << std::fixed
                      << std::setprecision(6) << run.result.seconds;
            if (run.via) {
                std::cout << ",\"via\":{\"firstLength\":"
                          << run.viaFirstLength << ",\"secondLength\":"
                          << run.viaSecondLength << "}";
            }
            if (options.astar) {
                std::cout << ",\"safe\":"
                          << (options.astarSafe ? "true" : "false");
                std::cout << ",\"weight\":" << std::fixed
                          << std::setprecision(3) << options.weight;
            }
            if (options.bidirectional) {
                std::cout << ",\"bidirectional\":"
                          << (run.result.usedBidirectional ? "true" : "false");
                std::cout << ",\"bidirReverseDepth\":"
                          << run.result.bidirReverseDepthReached;
            }
            if (run.repeat > 1) {
                std::cout << ",\"repeat\":" << run.repeat;
                std::cout << ",\"minSeconds\":" << std::fixed
                          << std::setprecision(6) << run.minSeconds;
                std::cout << ",\"medianSeconds\":" << std::fixed
                          << std::setprecision(6) << run.medianSeconds;
                std::cout << ",\"meanSeconds\":" << std::fixed
                          << std::setprecision(6) << run.meanSeconds;
            }
            if (!run.hash.empty()) {
                std::cout << ",\"hash\":";
                printJsonString(run.hash);
            }
            if (!run.initialState.empty()) {
                std::cout << ",\"state\":";
                printJsonString(run.initialState);
            }
            if (!run.finalState.empty()) {
                std::cout << ",\"finalState\":";
                printJsonString(run.finalState);
            }
            std::cout << "}";
        }

        void printTextResult(const LevelRun &run, const Options &options) {
            if (!run.hash.empty())
                std::cout << "hash: " << run.hash << "\n";
            const std::string keys =
                encodeMoves(run.result.moves, options.notation, options.ascii);
            std::cout << run.name << ": ";
            if (run.result.solved) {
                std::cout << run.result.length
                          << tr(options.ascii, " 步 ", " steps ") << keys;
            } else if (run.result.timedOut) {
                std::cout << tr(options.ascii, "未找到解（超时）",
                                "no solution (timed out)");
            } else if (run.result.cancelled) {
                std::cout << tr(options.ascii, "未找到解（已取消）",
                                "no solution (cancelled)");
            } else if (run.result.limited) {
                std::cout << tr(options.ascii, "未找到解（达到搜索上限）",
                                "no solution within limits");
            } else {
                std::cout << tr(options.ascii, "无解", "unsolvable");
            }
            if (run.via) {
                std::cout << "  [via " << run.viaFirstLength << "+"
                          << run.viaSecondLength << "]";
            }
            if (options.bench) {
                std::cout << "  [expanded " << run.result.expanded
                          << ", visited " << run.result.visited << ", "
                          << std::fixed << std::setprecision(3)
                          << run.result.seconds << "s]";
            }
            std::cout << "\n";
            if (run.repeat > 1) {
                std::cout << "repeat " << run.repeat << ": min " << std::fixed
                          << std::setprecision(6) << run.minSeconds
                          << "s, median " << run.medianSeconds << "s, mean "
                          << run.meanSeconds << "s\n";
            }
            if (options.dumpFinal && !options.replay &&
                !run.finalState.empty()) {
                std::cout << tr(options.ascii, "最终状态", "final state") << "\n"
                          << (run.finalStateColored.empty()
                                  ? run.finalState
                                  : run.finalStateColored);
            }
        }

        int runVerify(const std::string &path, const Options &options) {
            const LevelData level = loadLevelFile(path);
            const RuleSet rules = RuleSet::fromLevel(level);

            std::vector<Direction> moves;
            std::string error;
            if (!decodeMoves(options.verifyMoves, options.notation, moves,
                             error, options.ascii)) {
                throw std::runtime_error(
                    std::string(tr(options.ascii, "解路径解析失败：",
                                   "cannot parse moves: ")) +
                    error);
            }

            const bool replayStates =
                options.replay || (options.dump && !options.json);

            std::string initialState;
            if (options.dump) {
                initialState = renderToString(
                    rules, World::initial(rules), options, true);
            }
            if (replayStates)
                replayMoves(rules, moves, options);

            GameSession session(rules);
            int noOps = 0;
            for (size_t i = 0; i < moves.size(); ++i) {
                const TurnResult turn = session.apply(moves[i]);
                if (turn.frames == 0)
                    ++noOps;
            }
            const bool solved = session.solved();
            if (options.state) {
                printStateSnapshot(level, rules, session.world(),
                                   session.looped());
                return solved ? 0 : 2;
            }

            std::string finalState;
            if (options.dumpFinal || (options.dump && options.json)) {
                finalState =
                    renderToString(rules, session.world(), options, true);
            }

            if (options.json) {
                std::cout << "{\"level\":";
                printJsonString(
                    std::filesystem::path(path).filename().string());
                std::cout << ",\"solved\":" << (solved ? "true" : "false");
                std::cout << ",\"steps\":" << moves.size();
                std::cout << ",\"noOps\":" << noOps;
                std::cout << ",\"notation\":";
                printJsonString(std::string(notationName(options.notation)));
                std::cout << ",\"keys\":";
                printJsonString(encodeMoves(canonicalFromDirections(moves),
                                            options.notation, options.ascii));
                if (!initialState.empty()) {
                    std::cout << ",\"state\":";
                    printJsonString(initialState);
                }
                if (!finalState.empty()) {
                    std::cout << ",\"finalState\":";
                    printJsonString(finalState);
                }
                std::cout << "}\n";
            } else {
                std::cout << (solved
                                  ? tr(options.ascii, "验证通过：", "verified: ")
                                  : tr(options.ascii,
                                       "验证失败：未满足通关条件，",
                                       "not solved: win conditions unmet, "))
                          << moves.size() << tr(options.ascii, " 步", " steps");
                if (noOps > 0)
                    std::cout << tr(options.ascii, "（其中 ", " (")
                              << noOps
                              << tr(options.ascii, " 步无移动）", " no-op steps)");
                std::cout << "\n";
            }
            if (!options.json && !replayStates && options.dumpFinal) {
                printState(rules, session.world(), options,
                           tr(options.ascii, "最终状态", "final state"));
            }
            return solved ? 0 : 2;
        }

        int runSingle(const std::string &path, const Options &options) {
            const LevelData level = loadLevelFile(path);
            const RuleSet rules = RuleSet::fromLevel(level);
            const std::string name =
                std::filesystem::path(path).filename().string();

            LevelRun run;
            run.name = name;
            Solver solver(rules);
            if (options.emitHash)
                run.hash = solver.initialStateHash();

            const World initial = World::initial(rules);
            if (options.state && options.dump) {
                printStateSnapshot(level, rules, initial,
                                   rules.initialLooped);
                return 0;
            }
            if (options.dump) {
                run.initialState = renderToString(rules, initial, options,
                                                  true);
                if (!options.json)
                    printState(rules, initial, options,
                               tr(options.ascii, "初始状态", "initial state"));
            }

            SearchResult lastResult;
            if (!options.viaPath.empty()) {
                run.via = true;
                lastResult =
                    solveVia(path, rules, options, run.viaFirstLength,
                             run.viaSecondLength);
            } else {
                const SearchOptions searchOptions =
                    makeSearchOptions(options);
                std::vector<double> times;
                times.reserve(static_cast<size_t>(options.repeat));
                for (int iteration = 0; iteration < options.repeat;
                     ++iteration) {
                    lastResult = solver.solve(searchOptions);
                    times.push_back(lastResult.seconds);
                }
                if (options.repeat > 1) {
                    std::sort(times.begin(), times.end());
                    run.repeat = options.repeat;
                    run.minSeconds = times.front();
                    run.medianSeconds = times[times.size() / 2];
                    double sum = 0;
                    for (double value : times)
                        sum += value;
                    run.meanSeconds =
                        sum / static_cast<double>(times.size());
                    lastResult.seconds = run.medianSeconds;
                }
            }
            run.result = lastResult;

            const std::vector<Direction> moves =
                canonicalMoves(run.result.moves);
            if (options.state) {
                if (!run.result.solved) {
                    std::cerr
                        << tr(options.ascii, "未找到解，无法导出状态",
                              "no solution to export as state")
                        << "\n";
                    return 2;
                }
                GameSession finalSession(rules);
                for (Direction direction : moves)
                    finalSession.apply(direction);
                printStateSnapshot(level, rules, finalSession.world(),
                                   finalSession.looped());
                return 0;
            }
            if (options.dumpFinal) {
                const World final = finalWorld(rules, moves);
                run.finalState = renderToString(rules, final, options, true);
                if (!options.json) {
                    RenderOptions render = renderOptions(
                        options, useColor(options.color), true);
                    render.conveyorDetails = false;
                    run.finalStateColored =
                        renderWorld(rules, final, render);
                }
            }

            if (options.json) {
                printJsonResult(run, options);
                std::cout << "\n";
            } else {
                printTextResult(run, options);
            }

            if (!options.outPath.empty()) {
                if (!run.result.solved) {
                    std::cerr << tr(options.ascii, "未找到解，未写入 ",
                                    "no solution, nothing written to ")
                              << options.outPath << "\n";
                } else {
                    std::ofstream output(options.outPath);
                    if (!output) {
                        throw std::runtime_error(
                            std::string(tr(options.ascii, "无法写入文件：",
                                           "cannot write file: ")) +
                            options.outPath);
                    }
                    output << encodeMoves(run.result.moves, options.notation,
                                          options.ascii)
                           << "\n";
                }
            }

            if (options.replay) {
                if (!run.result.solved) {
                    std::cerr << tr(options.ascii, "未找到解，无法回放",
                                    "no solution to replay")
                              << "\n";
                    return 2;
                }
                replayMoves(rules, moves, options);
            }

            return run.result.solved ? 0 : 2;
        }

        int runMany(const std::vector<std::string> &files,
                    const Options &options) {
            if (options.json)
                std::cout << "[";
            size_t solvedCount = 0;
            size_t failedCount = 0;
            size_t totalExpanded = 0;
            size_t totalVisited = 0;
            double totalSeconds = 0;
            for (size_t i = 0; i < files.size(); ++i) {
                if (options.json && i > 0)
                    std::cout << ",";
                try {
                    const LevelRun run = solveLevel(files[i], options);
                    if (run.result.solved)
                        ++solvedCount;
                    totalExpanded += run.result.expanded;
                    totalVisited += run.result.visited;
                    totalSeconds += run.result.seconds;
                    if (options.json)
                        printJsonResult(run, options);
                    else
                        printTextResult(run, options);
                } catch (const std::exception &error) {
                    ++failedCount;
                    const std::string name =
                        std::filesystem::path(files[i]).filename().string();
                    if (options.json) {
                        std::cout << "{\"level\":";
                        printJsonString(name);
                        std::cout << ",\"error\":";
                        printJsonString(error.what());
                        std::cout << ",\"solved\":false}";
                    } else {
                        std::cerr << name
                                  << tr(options.ascii, "：", ": ")
                                  << error.what() << "\n";
                    }
                }
            }
            if (options.json)
                std::cout << "]\n";
            if (options.bench && !options.json) {
                std::cout << tr(options.ascii, "总计：", "total: ")
                          << solvedCount << "/" << files.size()
                          << tr(options.ascii, " 关有解", " levels solved");
                if (failedCount > 0)
                    std::cout << tr(options.ascii, "，", ", ") << failedCount
                              << tr(options.ascii, " 关失败", " failed");
                std::cout << tr(options.ascii, "，expanded ", ", expanded ")
                          << totalExpanded << ", visited " << totalVisited
                          << tr(options.ascii, "，", ", ") << std::fixed
                          << std::setprecision(3) << totalSeconds << "s\n";
            }
            if (failedCount > 0)
                return 1;
            return solvedCount == files.size() ? 0 : 2;
        }

        void printPlayHelp(const Options &options) {
            if (options.ascii) {
                std::cout << "Enter moves for the current notation "
                          << notationName(options.notation)
                          << "; several moves may be given at once, e.g. "
                          << encodeMoves("ESSEEE", options.notation, true)
                          << "\n";
                std::cout << "Commands: :check can the current state still be "
                             "solved   :next [n|all] next move hint\n";
                std::cout << "      :map [wide|compact] [id] show only the "
                             "map\n";
                std::cout << "      :detail show only the legend and entity "
                             "details\n";
                std::cout << "      :u [n] undo n steps   :r reset   :q quit   "
                             ":help help\n";
                return;
            }
            std::cout << "输入一行走法（当前键位 "
                      << notationName(options.notation) << "），可一次输入多个，例如 "
                      << encodeMoves("ESSEEE", options.notation) << "\n";
            std::cout << "命令：:check 当前状态是否能通关   :next [n|all] 下一步建议\n";
            std::cout << "      :map [wide|compact] [id] 只看地图\n";
            std::cout << "      :detail 只看图例与实例信息\n";
            std::cout << "      :u [n] 撤销 n 步   :r 重置   :q 退出   :help 帮助\n";
        }

        int runAllSolutions(const std::string &path, const Options &options) {
            const LevelData level = loadLevelFile(path);
            const RuleSet rules = RuleSet::fromLevel(level);
            Solver solver(rules);
            CollectMode mode = CollectMode::Shortest;
            int depth = -1;
            if (options.solutionAt >= 0) {
                mode = CollectMode::Exact;
                depth = options.solutionAt;
            } else if (options.solutionUnder >= 0) {
                mode = CollectMode::Under;
                depth = options.solutionUnder;
            }
            SearchOptions search;
            search.maxDepth = options.maxDepth;
            search.maxStates = options.maxStates;
            search.maxSolutions = options.maxSolutions;
            search.collectMode = mode;
            search.collectDepth = depth;
            search.timeoutSeconds = options.timeoutSeconds;
            const AllSolutionsResult result = solver.solveAll(search);
            const std::string name =
                std::filesystem::path(path).filename().string();
            const char *modeName = mode == CollectMode::Shortest
                                       ? "shortest"
                                   : mode == CollectMode::Exact ? "exact"
                                                                : "under";

            if (options.json) {
                std::cout << "{\"level\":";
                printJsonString(name);
                std::cout << ",\"mode\":";
                printJsonString(modeName);
                if (depth >= 0)
                    std::cout << ",\"depth\":" << depth;
                std::cout << ",\"solved\":"
                          << (result.solved ? "true" : "false");
                std::cout << ",\"limited\":"
                          << (result.limited ? "true" : "false");
                std::cout << ",\"timedOut\":"
                          << (result.timedOut ? "true" : "false");
                std::cout << ",\"cancelled\":"
                          << (result.cancelled ? "true" : "false");
                if (result.solved) {
                    if (mode != CollectMode::Under)
                        std::cout << ",\"length\":" << result.length;
                    std::cout << ",\"truncated\":"
                              << (result.truncated ? "true" : "false");
                    std::cout << ",\"notation\":";
                    printJsonString(
                        std::string(notationName(options.notation)));
                    std::cout << ",\"solutions\":[";
                    for (size_t i = 0; i < result.solutions.size(); ++i) {
                        if (i > 0)
                            std::cout << ",";
                        printJsonString(encodeMoves(
                            result.solutions[i], options.notation,
                            options.ascii));
                    }
                    std::cout << "]";
                    if (mode == CollectMode::Under) {
                        std::cout << ",\"lengths\":[";
                        for (size_t i = 0; i < result.solutions.size(); ++i) {
                            if (i > 0)
                                std::cout << ",";
                            std::cout << result.solutions[i].size();
                        }
                        std::cout << "]";
                    }
                }
                std::cout << "}\n";
                return result.solved ? 0 : 2;
            }

            if (!result.solved) {
                if (result.timedOut) {
                    std::cout << name
                              << tr(options.ascii, ": 未找到解（超时）",
                                    ": no solution (timed out)")
                              << "\n";
                } else if (result.cancelled) {
                    std::cout << name
                              << tr(options.ascii, ": 未找到解（已取消）",
                                    ": no solution (cancelled)")
                              << "\n";
                } else if (result.limited) {
                    std::cout << name
                              << tr(options.ascii, ": 在搜索上限内未找到解",
                                    ": no solution within limits")
                              << "\n";
                } else if (mode == CollectMode::Exact) {
                    std::cout << name
                              << tr(options.ascii, ": 恰好 ", ": no solution of exactly ")
                              << depth << tr(options.ascii, " 步没有解", " steps")
                              << "\n";
                } else if (mode == CollectMode::Under) {
                    std::cout << name
                              << tr(options.ascii, ": 小于 ", ": no solution shorter than ")
                              << depth << tr(options.ascii, " 步没有解", " steps")
                              << "\n";
                } else {
                    std::cout << name << tr(options.ascii, ": 无解", ": unsolvable")
                              << "\n";
                }
                return 2;
            }

            if (mode == CollectMode::Shortest) {
                std::cout << name << ": " << result.length
                          << tr(options.ascii, " 步，", " steps, ")
                          << result.solutions.size()
                          << tr(options.ascii, " 条最短解",
                                " shortest solution(s)");
            } else if (mode == CollectMode::Exact) {
                std::cout << name << tr(options.ascii, ": 恰好 ", ": exactly ")
                          << depth << tr(options.ascii, " 步，", " steps, ")
                          << result.solutions.size()
                          << tr(options.ascii, " 条解", " solution(s)");
            } else {
                std::cout << name << tr(options.ascii, ": 小于 ", ": shorter than ")
                          << depth << tr(options.ascii, " 步，共 ", " steps, ")
                          << result.solutions.size()
                          << tr(options.ascii, " 条解", " solution(s)");
            }
            if (result.truncated) {
                std::cout << tr(options.ascii, "（达到上限 ",
                                " (limit reached: ")
                          << options.maxSolutions
                          << tr(options.ascii, "，可能还有更多）",
                                "; there may be more)");
            }
            if (result.limited) {
                std::cout << tr(options.ascii,
                                "（搜索上限内结果可能不完整）",
                                " (results may be incomplete within limits)");
            }
            std::cout << "\n";
            for (const std::string &moves : result.solutions) {
                if (mode == CollectMode::Under) {
                    std::cout << moves.size()
                              << tr(options.ascii, "步: ", " steps: ");
                }
                if (moves.empty()) {
                    std::cout << tr(options.ascii, "（空路径）\n",
                                    "(empty path)\n");
                } else {
                    std::cout << encodeMoves(moves, options.notation,
                                             options.ascii)
                              << "\n";
                }
            }
            return 0;
        }

        int runPlay(const std::string &path, Options options) {
            if (!options.notationExplicit)
                options.notation = Notation::Wasd;
            const LevelData level = loadLevelFile(path);
            const RuleSet rules = RuleSet::fromLevel(level);
            GameSession session(rules);
            Solver solver(rules);

            SearchOptions hintOptions;
            hintOptions.astar = true;
            hintOptions.safeHeuristic = !options.astar || options.astarSafe;
            hintOptions.reopen = options.astarReopen;
            hintOptions.weight = options.weight;
            // 交互提示不跟随批量求解的预算：5s 硬超时，避免玩家一直等。
            hintOptions.maxDepth = 60;
            hintOptions.maxStates = 1000000;
            hintOptions.timeoutSeconds = 5.0;

            // :next 只需要一条能走通的解，不要求最短；用 fast A* 换响应速度。
            SearchOptions nextOptions = hintOptions;
            nextOptions.safeHeuristic = false;
            nextOptions.reopen = false;
            nextOptions.weight = 1.0;
            nextOptions.maxStates = 300000;

            SearchResult analysis;
            bool hasAnalysis = false;
            SearchResult nextAnalysis;
            bool hasNextAnalysis = false;
            bool loopLocked = false;
            const auto invalidate = [&]() {
                hasAnalysis = false;
                hasNextAnalysis = false;
            };
            const auto analyze = [&]() -> const SearchResult & {
                if (!hasAnalysis) {
                    hintOptions.looped = session.looped();
                    analysis = solver.solveFrom(session.world(), hintOptions);
                    hasAnalysis = true;
                }
                return analysis;
            };
            const auto analyzeNext = [&]() -> const SearchResult & {
                if (!hasNextAnalysis) {
                    nextOptions.looped = session.looped();
                    nextAnalysis =
                        solver.solveFrom(session.world(), nextOptions);
                    hasNextAnalysis = true;
                }
                return nextAnalysis;
            };
            const auto printAnalysis = [ascii = options.ascii](
                                           const SearchResult &result) {
                if (result.solved) {
                    std::cout << tr(ascii, "当前状态可通关，最少剩余 ",
                                    "current state is solvable; at least ")
                              << result.length
                              << tr(ascii, " 步", " steps remain") << "\n";
                } else if (result.timedOut) {
                    std::cout << tr(ascii,
                                    "搜索超时（--timeout），未找到解",
                                    "search timed out (--timeout); no "
                                    "solution found")
                              << "\n";
                } else if (result.cancelled) {
                    std::cout << tr(ascii, "搜索已取消，未找到解",
                                    "search cancelled; no solution found")
                              << "\n";
                } else if (result.limited) {
                    std::cout << tr(ascii,
                                    "当前状态在搜索上限内未找到解"
                                    "（max-depth/max-states）",
                                    "no solution within limits "
                                    "(max-depth/max-states)")
                              << "\n";
                } else {
                    std::cout << tr(ascii, "当前状态无解",
                                    "current state is unsolvable")
                              << "\n";
                }
            };

            const bool interactive = stdinIsTty();

            printState(rules, session.world(), options,
                       tr(options.ascii, "初始状态", "initial state"));
            if (session.solved()) {
                printVictory(session, options.ascii);
            }
            printPlayHelp(options);

            std::string line;
            while (true) {
                if (interactive)
                    std::cout << "> " << std::flush;
                if (!std::getline(std::cin, line))
                    break;

                while (!line.empty() &&
                       (line.back() == '\r' || line.back() == ' ' ||
                        line.back() == '\t')) {
                    line.pop_back();
                }
                size_t start = 0;
                while (start < line.size() &&
                       (line[start] == ' ' || line[start] == '\t')) {
                    ++start;
                }
                line = line.substr(start);
                if (line.empty())
                    continue;

                if (line[0] == ':') {
                    const std::string command = trimText(line.substr(1));
                    const size_t space = command.find_first_of(" \t");
                    const std::string name = command.substr(0, space);
                    const std::string argument =
                        space == std::string::npos
                            ? ""
                            : trimText(command.substr(space + 1));
                    if (name == "q" || name == "quit")
                        break;
                    if (name == "check") {
                        if (!argument.empty()) {
                            std::cout
                                << tr(options.ascii, "未知命令：",
                                      "unknown command: ")
                                << line << "\n";
                            continue;
                        }
                        if (session.solved()) {
                            std::cout << tr(options.ascii, "当前状态已经通关",
                                            "current state is already solved")
                                      << "\n";
                        } else {
                            printAnalysis(analyze());
                        }
                        continue;
                    }
                    if (name == "next") {
                        bool wantAll = false;
                        int wantSteps = 1;
                        if (!argument.empty()) {
                            if (argument == "all") {
                                wantAll = true;
                            } else {
                                try {
                                    size_t used = 0;
                                    const int parsed =
                                        std::stoi(argument, &used);
                                    if (used != argument.size() || parsed < 1)
                                        throw std::invalid_argument("count");
                                    wantSteps = parsed;
                                } catch (const std::exception &) {
                                    std::cout << tr(options.ascii,
                                                    "用法：:next [n|all]\n",
                                                    "usage: :next [n|all]\n");
                                    continue;
                                }
                            }
                        }
                        if (session.solved()) {
                            std::cout
                                << tr(options.ascii,
                                      "当前状态已经通关，没有下一步\n",
                                      "current state is already solved; no "
                                      "next move\n");
                            continue;
                        }
                        const SearchResult &result = analyzeNext();
                        if (!result.solved) {
                            printAnalysis(result);
                            continue;
                        }
                        const std::vector<Direction> remaining =
                            canonicalMoves(result.moves);
                        if (remaining.empty()) {
                            std::cout
                                << tr(options.ascii,
                                      "当前状态已经通关，没有下一步\n",
                                      "current state is already solved; no "
                                      "next move\n");
                            continue;
                        }
                        const size_t take =
                            wantAll
                                ? remaining.size()
                                : std::min<size_t>(
                                      static_cast<size_t>(wantSteps),
                                      remaining.size());
                        const std::string path = encodeMoves(
                            canonicalFromDirections(
                                std::vector<Direction>(
                                    remaining.begin(),
                                    remaining.begin() +
                                        static_cast<std::ptrdiff_t>(take))),
                            options.notation, options.ascii);
                        if (wantAll) {
                            std::cout << tr(options.ascii, "完整剩余路径：",
                                            "full remaining path: ")
                                      << path
                                      << tr(options.ascii, "（", " (")
                                      << remaining.size()
                                      << tr(options.ascii, " 步）", " steps)")
                                      << "\n";
                        } else if (take == 1) {
                            std::cout << tr(options.ascii, "建议下一步：",
                                            "next move: ")
                                      << path
                                      << tr(options.ascii, "（剩余 ", " (")
                                      << result.length
                                      << tr(options.ascii, " 步）", " steps left)")
                                      << "\n";
                        } else {
                            std::cout << tr(options.ascii, "建议接下来 ",
                                            "next ")
                                      << take
                                      << tr(options.ascii, " 步：", " moves: ")
                                      << path
                                      << tr(options.ascii, "（剩余 ", " (")
                                      << result.length
                                      << tr(options.ascii, " 步）", " steps left)")
                                      << "\n";
                        }
                        continue;
                    }
                    if (name == "u" || name == "undo") {
                        int steps = 1;
                        if (!argument.empty()) {
                            try {
                                size_t used = 0;
                                const int parsed =
                                    std::stoi(argument, &used);
                                if (used != argument.size() || parsed < 1)
                                    throw std::invalid_argument("count");
                                steps = parsed;
                            } catch (const std::exception &) {
                                std::cout
                                    << tr(options.ascii,
                                          "撤销步数必须是正整数：",
                                          "undo count must be a positive "
                                          "integer: ")
                                    << argument << "\n";
                                continue;
                            }
                        }
                        int undone = 0;
                        for (int i = 0; i < steps && session.undo(); ++i)
                            ++undone;
                        if (undone == 0) {
                            std::cout << tr(options.ascii, "没有可撤销的步",
                                            "nothing to undo")
                                      << "\n";
                            continue;
                        }
                        loopLocked = false;
                        invalidate();
                        printState(rules, session.world(), options,
                                   std::string(tr(options.ascii, "撤销 ",
                                                  "undo ")) +
                                       std::to_string(undone) +
                                       tr(options.ascii, " 步", " steps"));
                        continue;
                    }
                    if (name == "map") {
                        bool modeSpecified = false;
                        bool useWide = options.wide;
                        std::string mapId;
                        std::istringstream tokens(argument);
                        std::string token;
                        bool valid = true;
                        while (tokens >> token) {
                            if (token == "wide" || token == "compact") {
                                if (modeSpecified) {
                                    valid = false;
                                    break;
                                }
                                modeSpecified = true;
                                useWide = token == "wide";
                            } else if (mapId.empty()) {
                                mapId = token;
                            } else {
                                valid = false;
                                break;
                            }
                        }
                        if (!valid) {
                            std::cout
                                << tr(options.ascii,
                                      "用法：:map [wide|compact] [地图 id]\n",
                                      "usage: :map [wide|compact] [map id]\n");
                            continue;
                        }
                        int filter = -1;
                        if (!mapId.empty()) {
                            auto it = rules.mapIndexById.find(mapId);
                            if (it == rules.mapIndexById.end()) {
                                std::cout
                                    << tr(options.ascii, "未知地图：",
                                          "unknown map: ")
                                    << mapId
                                    << tr(options.ascii, "\n可用地图：",
                                          "\navailable maps: ");
                                for (size_t i = 0; i < rules.maps.size(); ++i) {
                                    if (i > 0)
                                        std::cout << ", ";
                                    std::cout << rules.maps[i].id;
                                }
                                std::cout << "\n";
                                continue;
                            }
                            filter = it->second;
                        }
                        RenderOptions render =
                            renderOptions(options, useColor(options.color),
                                          false, filter);
                        render.showMap = true;
                        render.legend = false;
                        render.hash = false;
                        render.cellWidth = useWide ? 5 : 1;
                        render.cellHeight = useWide ? 3 : 1;
                        std::cout << renderWorld(rules, session.world(), render)
                                  << "\n";
                        continue;
                    }
                    if (name == "detail") {
                        if (!argument.empty()) {
                            std::cout
                                << tr(options.ascii, "未知命令：",
                                      "unknown command: ")
                                << line << "\n";
                            continue;
                        }
                        RenderOptions render =
                            renderOptions(options, useColor(options.color),
                                          true, -1);
                        render.showMap = false;
                        render.legend = true;
                        render.hash = options.hash;
                        render.conveyorDetails = true;
                        std::cout << renderWorld(rules, session.world(), render)
                                  << "\n";
                        continue;
                    }
                    if (name == "r" || name == "reset") {
                        session.reset();
                        loopLocked = false;
                        invalidate();
                        printState(rules, session.world(), options,
                                   tr(options.ascii, "重置", "reset"));
                        continue;
                    }
                    if (name == "help" || name == "h" || name == "?") {
                        printPlayHelp(options);
                        continue;
                    }
                    std::cout << tr(options.ascii, "未知命令：", "unknown command: ")
                              << line << "\n";
                    continue;
                }

                std::vector<Direction> moves;
                std::string error;
                if (session.solved() || loopLocked) {
                    std::cout
                        << (session.solved()
                                ? tr(options.ascii,
                                     "已通关，不能继续移动（:u 可撤销）",
                                     "already solved; movement disabled "
                                     "(:u to undo)")
                                : tr(options.ascii,
                                     "已进入无限循环，不能继续移动"
                                     "（:u 可撤销）",
                                     "in an infinite loop; movement disabled "
                                     "(:u to undo)"))
                        << "\n";
                    continue;
                }
                if (!decodeMoves(line, options.notation, moves, error,
                                 options.ascii)) {
                    std::cout << error << "\n";
                    continue;
                }
                invalidate();
                for (Direction direction : moves) {
                    std::vector<World> frames;
                    FrameObserver observer = [&frames](const World &frame) {
                        frames.push_back(frame);
                    };
                    const TurnResult turn =
                        session.apply(direction, &observer);
                    const std::string stepHeader =
                        std::string(tr(options.ascii, "第 ", "step ")) +
                        std::to_string(session.steps()) +
                        tr(options.ascii, " 步: ", ": ") +
                        encodeMove(direction, options.notation, options.ascii);
                    const int cycleLength =
                        turn.loopFrom >= 0 ? turn.frames - turn.loopFrom : 0;
                    if (turn.frames == 0) {
                        std::cout
                            << stepHeader
                            << tr(options.ascii, "（无移动）",
                                  " (no movement)")
                            << "\n";
                        continue;
                    }
                    if (hasRealCycle(turn)) {
                        for (size_t i = 0; i < frames.size(); ++i) {
                            const bool last = i + 1 == frames.size();
                            RenderOptions render = renderOptions(
                                options, useColor(options.color), last, -1);
                            render.conveyorDetails = false;
                            std::cout
                                << stepHeader
                                << tr(options.ascii, " 帧 ", " frame ")
                                << i + 1 << "/" << frames.size() << "\n"
                                << renderWorld(rules, frames[i], render)
                                << "\n";
                        }
                        std::cout
                            << stepHeader
                            << tr(options.ascii,
                                  "（进入无限循环：环长 ",
                                  " (entered an infinite loop: cycle ")
                            << cycleLength
                            << tr(options.ascii, "，:u 可撤销）",
                                  ", :u to undo)")
                            << "\n";
                        loopLocked = true;
                    } else {
                        printState(rules, session.world(), options,
                                   stepHeader);
                    }
                    if (session.solved()) {
                        printVictory(session, options.ascii);
                        break;
                    }
                }
            }
            return 0;
        }

        std::unordered_map<std::string, std::string> loadWitnessMap(
            const std::string &path, bool ascii) {
            std::unordered_map<std::string, std::string> map;
            const std::string content = readTextFile(path, ascii);
            std::istringstream in(content);
            std::string line;
            while (std::getline(in, line)) {
                const std::string trimmed = trimText(line);
                if (trimmed.empty() || trimmed[0] == '#')
                    continue;
                const size_t colon = trimmed.find(':');
                if (colon == std::string::npos)
                    continue;
                const std::string name = trimText(trimmed.substr(0, colon));
                const std::string moves = trimText(trimmed.substr(colon + 1));
                if (!name.empty() && !moves.empty())
                    map[name] = moves;
            }
            return map;
        }

        void printAnalyzeJsonItem(const std::string &levelName,
                                  const LevelAnalysis &a) {
            std::cout << "{\"level\":";
            printJsonString(levelName);
            std::cout << ",\"ok\":" << (a.ok ? "true" : "false");
            if (!a.ok) {
                std::cout << ",\"error\":";
                printJsonString(a.error);
                std::cout << "}";
                return;
            }
            std::cout << ",\"source\":";
            printJsonString(a.source);
            std::cout << ",\"optimalKnown\":"
                      << (a.optimalKnown ? "true" : "false");
            std::cout << ",\"length\":" << a.length;
            std::cout << ",\"bfsVisited\":" << a.bfsVisited;
            std::cout << ",\"solveSeconds\":" << std::fixed
                      << std::setprecision(4) << a.solveSeconds;
            std::cout << ",\"totalSeconds\":" << std::fixed
                      << std::setprecision(4) << a.totalSeconds;
            std::cout << ",\"score\":{\"total\":" << std::fixed
                      << std::setprecision(1) << a.score.total
                      << ",\"density\":" << a.score.density
                      << ",\"bottleneck\":" << a.score.bottleneck
                      << ",\"endgame\":" << a.score.endgame
                      << ",\"depthReuse\":" << a.score.depthReuse
                      << ",\"cleanliness\":" << a.score.cleanliness << "}";
            std::cout << ",\"dag\":{\"known\":"
                      << (a.dagKnown ? "true" : "false")
                      << ",\"solutions\":" << a.solutionCount
                      << ",\"truncated\":"
                      << (a.solutionsTruncated ? "true" : "false")
                      << ",\"chokePoints\":" << a.chokePoints
                      << ",\"chokeRatio\":" << std::setprecision(3)
                      << a.chokeRatio << ",\"avgWidth\":" << a.avgDagWidth
                      << ",\"maxWidth\":" << a.maxDagWidth << "}";
            std::cout << ",\"reverseFunnel\":{\"depthReached\":"
                      << a.reverseDepthReached
                      << ",\"skippedMapCut\":"
                      << (a.funnelSkippedMapCut ? "true" : "false")
                      << ",\"fromPreLoop\":"
                      << (a.funnelFromPreLoop ? "true" : "false")
                      << ",\"truncated\":"
                      << (a.funnelTruncated ? "true" : "false")
                      << ",\"predecessors1\":" << a.predecessors1
                      << ",\"totalStates\":" << a.reverseTotalStates
                      << ",\"forcedTailSteps\":" << a.forcedTailSteps
                      << ",\"branching\":" << std::setprecision(3)
                      << a.reverseBranching;
            if (a.funnelFromPreLoop) {
                std::cout << ",\"loopCycleLength\":" << a.loopCycleLength
                          << ",\"loopBasinPredecessors1\":"
                          << a.loopBasinPredecessors1
                          << ",\"loopIgnitionPlayers\":"
                          << a.loopIgnitionPlayers;
            }
            std::cout << ",\"layers\":[";
            for (size_t i = 0; i < a.reverseLayerCounts.size(); ++i) {
                if (i > 0)
                    std::cout << ",";
                std::cout << a.reverseLayerCounts[i];
            }
            std::cout << "]}";
            std::cout << ",\"space\":{\"declaredMaps\":" << a.declaredMaps
                      << ",\"floorCells\":" << a.floorCells
                      << ",\"visitedFloorCells\":" << a.visitedFloorCells
                      << ",\"breathingCells\":" << a.breathingCells
                      << ",\"deadPocketCells\":" << a.deadPocketCells
                      << ",\"deadPocketCount\":" << a.deadPocketCount
                      << ",\"spatialCoverage\":" << std::setprecision(3)
                      << a.spatialCoverage
                      << ",\"whitespaceIndex\":" << a.whitespaceIndex
                      << ",\"deadPocketRatio\":" << a.deadPocketRatio
                      << ",\"dynamicEntities\":" << a.dynamicEntities
                      << ",\"stepsPerFloor\":" << a.stepsPerFloor
                      << ",\"stepsPerEntity\":" << a.stepsPerEntity
                      << ",\"usedMechanisms\":" << a.usedMechanisms
                      << ",\"totalMechanisms\":" << a.totalMechanisms
                      << ",\"mechanismUtilization\":"
                      << a.mechanismUtilization << "}";
            std::cout << ",\"depth\":{\"pushSteps\":" << a.pushSteps
                      << ",\"pushRatio\":" << std::setprecision(3)
                      << a.pushRatio << ",\"goalDetours\":" << a.goalDetours
                      << ",\"flagVacates\":" << a.flagVacates
                      << ",\"portalCrossings\":" << a.portalCrossings
                      << ",\"containerTransfers\":" << a.containerTransfers
                      << ",\"switchToggles\":" << a.switchToggles
                      << ",\"doorTransitions\":" << a.doorTransitions
                      << ",\"conveyorFrames\":" << a.conveyorFrames
                      << ",\"cutEvents\":" << a.cutEvents
                      << ",\"loopTriggered\":"
                      << (a.loopTriggered ? "true" : "false")
                      << ",\"multiRoleEntities\":" << a.multiRoleEntities
                      << ",\"extraEntityRoles\":" << a.extraEntityRoles << "}";
            std::cout << ",\"tedium\":{\"straightRunSteps\":"
                      << a.straightRunSteps
                      << ",\"maxStraightRun\":" << a.maxStraightRun
                      << ",\"tediousWalkSteps\":" << a.tediousWalkSteps
                      << ",\"phaseShiftWalkSteps\":" << a.phaseShiftWalkSteps
                      << ",\"maxUnisonRun\":" << a.maxUnisonRun
                      << ",\"noOpSteps\":" << a.noOpSteps
                      << ",\"tediumRatio\":" << std::setprecision(3)
                      << a.tediumRatio << "}";
            if (a.ablationRan) {
                std::cout << ",\"ablation\":{\"mode\":";
                printJsonString(a.ablationMode);
                std::cout << ",\"tested\":" << a.ablationTested
                          << ",\"redundantCount\":" << a.redundantCount
                          << ",\"redundantRatio\":" << std::setprecision(3)
                          << a.redundantRatio << ",\"redundantCells\":[";
                for (size_t i = 0; i < a.redundantCells.size(); ++i) {
                    if (i > 0)
                        std::cout << ",";
                    printJsonString(a.redundantCells[i]);
                }
                std::cout << "]}";
            }
            if (a.misdirection.analyzed) {
                const MisdirectionAnalysis &m = a.misdirection;
                std::cout << ",\"misdirection\":{\"score\":" << std::fixed
                          << std::setprecision(1) << m.score
                          << ",\"avgChoices\":" << std::setprecision(3)
                          << m.avgChoices << ",\"counterIntuitiveStart\":"
                          << (m.counterIntuitiveStart ? "true" : "false")
                          << ",\"earlyTemptingSteps\":" << m.earlyTemptingSteps
                          << ",\"temptingMoves\":" << m.temptingMoves
                          << ",\"temptingRatio\":" << m.temptingRatio
                          << ",\"greedySolved\":"
                          << (m.greedySolved ? "true" : "false")
                          << ",\"greedyLureDepth\":" << m.greedyLureDepth
                          << ",\"deadCliffs\":" << m.deadCliffs
                          << ",\"delayedCliffs\":" << m.delayedCliffs
                          << ",\"highRegretBranches\":" << m.highRegretBranches
                          << ",\"maxBranchRegret\":" << m.maxBranchRegret
                          << ",\"nearMissDeadEnds\":" << m.nearMissDeadEnds
                          << ",\"nearMissFarCount\":" << m.nearMissFarCount
                          << ",\"earliestNearMissDepth\":"
                          << m.earliestNearMissDepth << ",\"tags\":[";
                for (size_t i = 0; i < m.tags.size(); ++i) {
                    if (i > 0)
                        std::cout << ",";
                    printJsonString(m.tags[i].code);
                }
                std::cout << "]}";
            }
            if (a.stateGraph.attempted) {
                const StateGraphAnalysis &sg = a.stateGraph;
                std::cout << ",\"stateGraph\":{\"complete\":"
                          << (sg.complete ? "true" : "false")
                          << ",\"truncated\":"
                          << (sg.truncated ? "true" : "false")
                          << ",\"totalStates\":" << sg.totalStates;
                if (sg.complete) {
                    std::cout << ",\"liveStates\":" << sg.liveStates
                              << ",\"deadStates\":" << sg.deadStates
                              << ",\"winStates\":" << sg.winStates
                              << ",\"liveRatio\":" << std::setprecision(3)
                              << sg.liveRatio
                              << ",\"liveEdges\":" << sg.liveEdges
                              << ",\"cliffEdges\":" << sg.cliffEdges
                              << ",\"cliffEdgeRatio\":" << sg.cliffEdgeRatio
                              << ",\"cliffEntries\":" << sg.cliffEntries
                              << ",\"maxDelayedDeadlockDepth\":"
                              << sg.maxDelayedDeadlockDepth
                              << ",\"avgDelayedDeadlockDepth\":"
                              << std::setprecision(2)
                              << sg.avgDelayedDeadlockDepth
                              << ",\"liveSccCount\":" << sg.liveSccCount
                              << ",\"maxLiveSccSize\":" << sg.maxLiveSccSize
                              << ",\"optimalPhaseCount\":"
                              << sg.optimalPhaseCount
                              << ",\"mandatoryPhases\":" << sg.mandatoryPhases
                              << ",\"hasPhaseBypass\":"
                              << (sg.hasPhaseBypass ? "true" : "false");
                }
                std::cout << "}";

                const PlayerExploreAnalysis &pe = a.playerExplore;
                std::cout << ",\"playerExplore\":{\"analyzed\":"
                          << (pe.analyzed ? "true" : "false");
                if (pe.analyzed) {
                    std::cout << ",\"expanded\":" << pe.expanded
                              << ",\"exploreRatio\":" << std::setprecision(3)
                              << pe.exploreRatio
                              << ",\"winLength\":" << pe.winLength
                              << ",\"winShortestDist\":" << pe.winShortestDist
                              << ",\"deadExpanded\":" << pe.deadExpanded
                              << ",\"deadRatio\":" << pe.deadRatio
                              << ",\"intuitionBarrier\":" << pe.intuitionBarrier
                              << ",\"maxVisitedSccSize\":"
                              << pe.maxVisitedSccSize
                              << ",\"intuitivePass\":"
                              << (pe.intuitivePass ? "true" : "false");
                }
                std::cout << "}";

                const CheeseAuditAnalysis &ca = a.cheeseAudit;
                std::cout << ",\"cheeseAudit\":{\"analyzed\":"
                          << (ca.analyzed ? "true" : "false");
                if (ca.analyzed) {
                    std::cout << ",\"auditedItems\":" << ca.auditedItems
                              << ",\"hardRequiredItems\":"
                              << ca.hardRequiredItems
                              << ",\"lowCostBypassCount\":"
                              << ca.lowCostBypassCount
                              << ",\"minBypassDelta\":" << ca.minBypassDelta
                              << ",\"slackMargin\":" << ca.slackMargin
                              << ",\"slackBandStates\":" << ca.slackBandStates
                              << ",\"slackBaseChokes\":" << ca.slackBaseChokes
                              << ",\"slackChokePoints\":" << ca.slackChokePoints
                              << ",\"slackChokeRetention\":"
                              << std::setprecision(3) << ca.slackChokeRetention
                              << ",\"bypasses\":[";
                    for (size_t i = 0; i < ca.bypasses.size(); ++i) {
                        if (i > 0)
                            std::cout << ",";
                        const BypassItem &bi = ca.bypasses[i];
                        std::cout << "{\"id\":";
                        printJsonString(bi.id);
                        std::cout << ",\"kind\":";
                        printJsonString(bi.kind);
                        std::cout << ",\"bypassLength\":" << bi.bypassLength
                                  << ",\"delta\":" << bi.delta << "}";
                    }
                    std::cout << "]";
                }
                std::cout << "}";
            }
            if (a.simulation.ran) {
                const SimulationAnalysis &sim = a.simulation;
                std::cout << ",\"simulation\":{\"ran\":true,\"fromFullGraph\":"
                          << (sim.fromFullGraph ? "true" : "false")
                          << ",\"runs\":" << sim.runs
                          << ",\"solvedRuns\":" << sim.solvedRuns
                          << ",\"solveRate\":" << std::setprecision(3)
                          << sim.solveRate
                          << ",\"expectedRestarts\":" << std::setprecision(2)
                          << sim.expectedRestarts
                          << ",\"medianWinSteps\":" << sim.medianWinSteps
                          << ",\"deadStepRatio\":" << std::setprecision(3)
                          << sim.deadStepRatio << "}";
            }
            std::cout << ",\"warnings\":[";
            for (size_t i = 0; i < a.warnings.size(); ++i) {
                if (i > 0)
                    std::cout << ",";
                printJsonString(a.warnings[i].code);
            }
            std::cout << "],\"highlights\":[";
            for (size_t i = 0; i < a.highlights.size(); ++i) {
                if (i > 0)
                    std::cout << ",";
                printJsonString(a.highlights[i].code);
            }
            std::cout << "]}";
        }

        struct BoxChars {
            const char *tl;
            const char *tr;
            const char *bl;
            const char *br;
            const char *h;
            const char *v;
            const char *tm;
            const char *bm;
            const char *lm;
            const char *rm;
            const char *cross;
        };

        BoxChars boxCharsFor(bool ascii) {
            if (ascii) {
                return {"+", "+", "+", "+", "-", "|",
                        "+", "+", "+", "+", "+"};
            }
            return {"┌", "┐", "└", "┘", "─", "│",
                    "┬", "┴", "├", "┤", "┼"};
        }

        std::string repeatStr(std::string_view unit, int count) {
            std::string out;
            if (count <= 0)
                return out;
            out.reserve(unit.size() * static_cast<size_t>(count));
            for (int i = 0; i < count; ++i)
                out.append(unit);
            return out;
        }

        std::string tint(bool color, const char *ansiCode,
                         const std::string &text) {
            if (!color || text.empty())
                return text;
            return std::string(ansiCode) + text + "\x1b[0m";
        }

        std::string padCell(const std::string &text, int width,
                            bool rightAlign) {
            const int w = tui::displayWidth(text);
            if (w >= width)
                return text;
            const std::string pad(static_cast<size_t>(width - w), ' ');
            return rightAlign ? (pad + text) : (text + pad);
        }

        std::string fmtFixed(double v, int prec) {
            std::ostringstream oss;
            oss << std::fixed << std::setprecision(prec) << v;
            return oss.str();
        }

        std::string makeScoreBar(double value, double maxVal, int width,
                                 bool ascii, bool color) {
            const double ratio =
                maxVal > 0.0
                    ? std::max(0.0, std::min(1.0, value / maxVal))
                    : 0.0;
            const int filled = static_cast<int>(std::round(ratio * width));
            const std::string full =
                repeatStr(ascii ? "#" : "█", filled);
            const std::string empty =
                repeatStr(ascii ? "-" : "░", width - filled);
            const char *barColor = ratio >= 0.80   ? "\x1b[32m"
                                   : ratio >= 0.60 ? "\x1b[36m"
                                   : ratio >= 0.40 ? "\x1b[33m"
                                                   : "\x1b[31m";
            return tint(color, barColor, full) + tint(color, "\x1b[2m", empty);
        }

        /** 按自然章节编号排序关卡文件名（如 1-4 < 2-1 < 10-1 < ex1-1 < ex2-10） */
        bool naturalLevelLess(const std::string &a, const std::string &b) {
            size_t i = 0;
            size_t j = 0;
            while (i < a.size() && j < b.size()) {
                const bool da = std::isdigit(static_cast<unsigned char>(a[i]));
                const bool db = std::isdigit(static_cast<unsigned char>(b[j]));
                if (da && db) {
                    size_t ni = i;
                    while (ni < a.size() &&
                           std::isdigit(static_cast<unsigned char>(a[ni]))) {
                        ++ni;
                    }
                    size_t nj = j;
                    while (nj < b.size() &&
                           std::isdigit(static_cast<unsigned char>(b[nj]))) {
                        ++nj;
                    }
                    const long long va =
                        std::stoll(a.substr(i, ni - i));
                    const long long vb =
                        std::stoll(b.substr(j, nj - j));
                    if (va != vb)
                        return va < vb;
                    i = ni;
                    j = nj;
                    continue;
                }
                if (a[i] != b[j])
                    return a[i] < b[j];
                ++i;
                ++j;
            }
            return a.size() < b.size();
        }

        /** 批量表格用的简明可读标签名 */
        std::string shortTagLabel(const std::string &code, bool ascii) {
            if (code == "DEAD_SPACE")
                return tr(ascii, "废格", "dead");
            if (code == "UNUSED_MECHANISM")
                return tr(ascii, "闲机关", "unused");
            if (code == "HIGH_TEDIUM")
                return tr(ascii, "赶路多", "tedium");
            if (code == "LOOSE_ENDGAME")
                return tr(ascii, "终局松", "loose");
            if (code == "SUBOPTIMAL_CHEESE")
                return tr(ascii, "逃课", "cheese");
            if (code == "WIDE_SOLUTIONS")
                return tr(ascii, "解过宽", "wide");
            if (code == "LOW_DENSITY")
                return tr(ascii, "密度低", "sparse");
            if (code == "SOLVER_FALLBACK")
                return tr(ascii, "回退", "fallback");
            if (code == "RAZOR_CHOKE")
                return tr(ascii, "咽喉", "choke");
            if (code == "TIGHT_ENDGAME")
                return tr(ascii, "紧终局", "tight");
            if (code == "HIGH_DENSITY")
                return tr(ascii, "高密", "dense");
            if (code == "HIGH_REUSE")
                return tr(ascii, "高复", "reuse");
            if (code == "COUNTER_INTUITIVE")
                return tr(ascii, "回撤", "detour");
            if (code == "SPECTACLE_LOOP")
                return tr(ascii, "真循环", "loop");
            if (code == "TEMPTING_TRAP")
                return tr(ascii, "诱饵", "trap");
            if (code == "DELAYED_CLIFF")
                return tr(ascii, "悬崖", "cliff");
            if (code == "NEAR_MISS_TRAP")
                return tr(ascii, "近赢", "near");
            if (code == "GREEDY_SOLVABLE")
                return tr(ascii, "贪心通", "greedy");
            if (code == "LINEAR_TUBE")
                return tr(ascii, "窄管", "tube");
            return code;
        }

        /** 对齐良好的 Unicode / ASCII 线框表格渲染器 */
        struct BoxTable {
            std::string title;
            std::vector<std::string> headers;
            std::vector<bool> rightAlign;
            struct Row {
                bool divider = false;
                std::vector<std::string> cells;
            };
            std::vector<Row> rows;
            std::vector<std::string> footers;

            void addRow(std::vector<std::string> cells) {
                rows.push_back(Row{false, std::move(cells)});
            }
            void addDivider() { rows.push_back(Row{true, {}}); }
            void addFooter(std::string line) {
                footers.push_back(std::move(line));
            }

            void print(std::ostream &os, bool ascii, bool color) const {
                const BoxChars b = boxCharsFor(ascii);
                const size_t cols = headers.size();
                if (cols == 0)
                    return;

                std::vector<int> widths(cols, 0);
                for (size_t c = 0; c < cols; ++c)
                    widths[c] = tui::displayWidth(headers[c]);
                for (const Row &r : rows) {
                    if (r.divider)
                        continue;
                    for (size_t c = 0; c < cols && c < r.cells.size(); ++c) {
                        widths[c] =
                            std::max(widths[c], tui::displayWidth(r.cells[c]));
                    }
                }

                // 若通栏标题或脚注比列宽总和更宽，自动扩宽最后一列保齐整
                auto innerWidth = [&]() {
                    int total = 0;
                    for (size_t c = 0; c < cols; ++c)
                        total += widths[c] + 2;
                    total += static_cast<int>(cols) - 1;
                    return total;
                };
                int minSpan = 0;
                if (!title.empty())
                    minSpan = std::max(minSpan, tui::displayWidth(title) + 2);
                for (const std::string &f : footers)
                    minSpan = std::max(minSpan, tui::displayWidth(f) + 2);
                const int curSpan = innerWidth();
                if (minSpan > curSpan)
                    widths[cols - 1] += minSpan - curSpan;
                const int fullSpan = innerWidth();

                const auto border = [&](const std::string &s) {
                    return tint(color, "\x1b[2m", s);
                };
                const auto hRule = [&](const char *left, const char *mid,
                                       const char *right) {
                    std::string line = left;
                    for (size_t c = 0; c < cols; ++c) {
                        if (c > 0)
                            line += mid;
                        line += repeatStr(b.h, widths[c] + 2);
                    }
                    line += right;
                    os << border(line) << "\n";
                };
                const auto spanRule = [&](const char *left, const char *right) {
                    os << border(std::string(left) + repeatStr(b.h, fullSpan) +
                                 right)
                       << "\n";
                };
                const auto spanLine = [&](const std::string &text) {
                    os << border(b.v) << " "
                       << padCell(text, fullSpan - 2, false) << " "
                       << border(b.v) << "\n";
                };

                if (!title.empty()) {
                    spanRule(b.tl, b.tr);
                    spanLine(tint(color, "\x1b[1m", title));
                    hRule(b.lm, b.tm, b.rm);
                } else {
                    hRule(b.tl, b.tm, b.tr);
                }

                os << border(b.v);
                for (size_t c = 0; c < cols; ++c) {
                    const bool ra = c < rightAlign.size() && rightAlign[c];
                    const std::string cell =
                        tint(color, "\x1b[1m",
                             padCell(headers[c], widths[c], ra));
                    os << " " << cell << " " << border(b.v);
                }
                os << "\n";
                hRule(b.lm, b.cross, b.rm);

                for (const Row &r : rows) {
                    if (r.divider) {
                        hRule(b.lm, b.cross, b.rm);
                        continue;
                    }
                    os << border(b.v);
                    for (size_t c = 0; c < cols; ++c) {
                        const bool ra = c < rightAlign.size() && rightAlign[c];
                        const std::string val =
                            c < r.cells.size() ? r.cells[c] : std::string{};
                        os << " " << padCell(val, widths[c], ra) << " "
                           << border(b.v);
                    }
                    os << "\n";
                }

                if (!footers.empty()) {
                    hRule(b.lm, b.bm, b.rm);
                    for (const std::string &f : footers)
                        spanLine(f);
                    spanRule(b.bl, b.br);
                } else {
                    hRule(b.bl, b.bm, b.br);
                }
            }
        };

        void printAnalyzeSingleText(const std::string &levelName,
                                    const LevelAnalysis &a, bool ascii,
                                    bool color) {
            if (!a.ok) {
                std::cout << levelName << ": "
                          << tr(ascii, "分析失败：", "analysis failed: ")
                          << a.error << "\n";
                return;
            }

            const std::string srcLabel =
                a.source == "bfs"
                    ? tr(ascii, "精确 BFS", "exact BFS")
                    : (a.source == "witness" ? tr(ascii, "解表回退", "witness")
                                             : tr(ascii, "给定路径", "verify"));

            BoxTable table;
            table.title =
                std::string(tr(ascii, "关卡分析 · ", "Level Analysis - ")) +
                levelName + "   " + std::to_string(a.length) +
                tr(ascii, " 步（", " steps (") + srcLabel +
                tr(ascii, "，", ", ") + fmtFixed(a.totalSeconds, 2) +
                tr(ascii, "s）", "s)");
            table.headers = {
                tr(ascii, "维度", "Dimension"),
                tr(ascii, "得分", "Score"),
                tr(ascii, "分布条", "Meter"),
                tr(ascii, "关键数据", "Details"),
            };
            table.rightAlign = {false, true, false, false};

            // 1. 结构总分与五维明细
            table.addRow({
                tint(color, "\x1b[1m", tr(ascii, "结构总分", "Total Score")),
                tint(color, "\x1b[1m", fmtFixed(a.score.total, 1) + " / 100"),
                makeScoreBar(a.score.total, 100.0, 10, ascii, color),
                tr(ascii, "五维结构综合（不含误导副分）",
                   "5-axis structural total (excl. misdirection)"),
            });

            table.addRow({
                tr(ascii, "空间密度", "Density"),
                fmtFixed(a.score.density, 1) + " /  20",
                makeScoreBar(a.score.density, 20.0, 10, ascii, color),
                std::to_string(a.visitedFloorCells) + "/" +
                    std::to_string(a.floorCells) +
                    tr(ascii, " 格 (活跃 ", " tiles (") +
                    std::to_string(static_cast<int>(
                        std::round(a.spatialCoverage * 100.0))) +
                    tr(ascii, "%), 留白 ", "%), breath ") +
                    std::to_string(static_cast<int>(
                        std::round(a.whitespaceIndex * 100.0))) +
                    "% (" + std::to_string(a.breathingCells) +
                    tr(ascii, "), 废区 ", "), deadZone ") +
                    std::to_string(static_cast<int>(
                        std::round(a.deadPocketRatio * 100.0))) +
                    "% (" + std::to_string(a.deadPocketCells) +
                    tr(ascii, "), 机关 ", "), mechs ") +
                    std::to_string(a.usedMechanisms) + "/" +
                    std::to_string(a.totalMechanisms),
            });

            std::string dagDesc = tr(ascii, "未展开全解骨架", "DAG unavailable");
            if (a.dagKnown) {
                dagDesc =
                    std::to_string(a.solutionCount) +
                    (a.solutionsTruncated ? "+" : "") +
                    tr(ascii, " 条最短解, 必经点 ", " opt sols, chokes ") +
                    std::to_string(a.chokePoints) + " (" +
                    std::to_string(
                        static_cast<int>(std::round(a.chokeRatio * 100.0))) +
                    tr(ascii, "%), 均宽 ", "%), avgW ") +
                    fmtFixed(a.avgDagWidth, 2) +
                    tr(ascii, ", 最大 ", ", max ") +
                    std::to_string(a.maxDagWidth);
            }
            table.addRow({
                tr(ascii, "咽喉约束", "Bottleneck"),
                fmtFixed(a.score.bottleneck, 1) + " /  20",
                makeScoreBar(a.score.bottleneck, 20.0, 10, ascii, color),
                dagDesc,
            });

            std::string endDesc = tr(ascii, "未开启反图漏斗", "funnel off");
            if (a.funnelSkippedMapCut) {
                endDesc = tr(ascii, "末步为 map-cut（不跨切图反推）",
                             "skipped (map-cut finale)");
            } else if (a.reverseDepthReached > 0) {
                if (a.funnelFromPreLoop) {
                    endDesc =
                        tr(ascii, "真循环环长 ", "loop cyc ") +
                        std::to_string(a.loopCycleLength) +
                        tr(ascii, ", 点火位 ", ", ignition ") +
                        std::to_string(a.loopIgnitionPlayers) +
                        tr(ascii, " (吸引域 ", " (basin ") +
                        std::to_string(a.loopBasinPredecessors1) +
                        tr(ascii, "), 分支 ", "), br ") +
                        fmtFixed(a.reverseBranching, 2);
                } else {
                    endDesc =
                        tr(ascii, "1 步前驱 ", "pred1 ") +
                        std::to_string(a.predecessors1) +
                        tr(ascii, ", 分支 ", ", br ") +
                        fmtFixed(a.reverseBranching, 2) +
                        tr(ascii, ", 唯一尾链 ", ", forcedTail ") +
                        std::to_string(a.forcedTailSteps) +
                        (a.funnelTruncated
                             ? tr(ascii, " (截断)", " (trunc)")
                             : "");
                }
            }
            table.addRow({
                tr(ascii, "终局收口", "Endgame"),
                fmtFixed(a.score.endgame, 1) + " /  20",
                makeScoreBar(a.score.endgame, 20.0, 10, ascii, color),
                endDesc,
            });

            table.addRow({
                tr(ascii, "深度复用", "Depth/Reuse"),
                fmtFixed(a.score.depthReuse, 1) + " /  20",
                makeScoreBar(a.score.depthReuse, 20.0, 10, ascii, color),
                tr(ascii, "推箱 ", "push ") +
                    std::to_string(
                        static_cast<int>(std::round(a.pushRatio * 100.0))) +
                    tr(ascii, "%, 回撤 ", "%, detours ") +
                    std::to_string(a.goalDetours) +
                    tr(ascii, ", 离旗 ", ", vacates ") +
                    std::to_string(a.flagVacates) +
                    tr(ascii, ", 复用体 ", ", multiRole ") +
                    std::to_string(a.multiRoleEntities),
            });

            std::string cleanDesc =
                tr(ascii, "无效赶路 ", "tedium ") +
                std::to_string(
                    static_cast<int>(std::round(a.tediumRatio * 100.0))) +
                tr(ascii, "% (齐步连走 ", "% (unisonRun ") +
                std::to_string(a.maxUnisonRun) +
                tr(ascii, ", 错位停拍 ", ", phaseShift ") +
                std::to_string(a.phaseShiftWalkSteps) +
                tr(ascii, "步)", ")");
            if (a.ablationRan) {
                cleanDesc +=
                    tr(ascii, ", 废格 ", ", dead ") +
                    std::to_string(a.redundantCount) + "/" +
                    std::to_string(a.ablationTested) + " (" +
                    std::to_string(static_cast<int>(
                        std::round(a.redundantRatio * 100.0))) +
                    "%, " + a.ablationMode + ")";
            } else {
                cleanDesc +=
                    tr(ascii, ", 未跑消融 (加 --ablate)", ", no ablation");
            }
            table.addRow({
                tr(ascii, "干净程度", "Cleanliness"),
                fmtFixed(a.score.cleanliness, 1) + " /  20",
                makeScoreBar(a.score.cleanliness, 20.0, 10, ascii, color),
                cleanDesc,
            });

            // 2. 独立误导副分（双轴分离）
            if (a.misdirection.analyzed) {
                const MisdirectionAnalysis &m = a.misdirection;
                table.addDivider();
                table.addRow({
                    tint(color, "\x1b[1m",
                         tr(ascii, "误导副分", "Misdirection")),
                    tint(color, "\x1b[1m", fmtFixed(m.score, 1) + " /  20"),
                    makeScoreBar(m.score, 20.0, 10, ascii, color),
                    tr(ascii, "均选 ", "choices ") + fmtFixed(m.avgChoices, 2) +
                        tr(ascii, ", 首步反直觉 ", ", ciStart ") +
                        (m.counterIntuitiveStart ? tr(ascii, "是", "yes")
                                                 : tr(ascii, "否", "no")) +
                        tr(ascii, ", 诱饵深 ", ", lure ") +
                        std::to_string(m.greedyLureDepth) +
                        tr(ascii, ", 贪心直通 ", ", greedyWin ") +
                        (m.greedySolved ? tr(ascii, "是", "yes")
                                        : tr(ascii, "否", "no")),
                });
                table.addRow({
                    tr(ascii, "陷阱明细", "Trap Details"),
                    std::to_string(static_cast<int>(
                        std::round(m.temptingRatio * 100.0))) +
                        tr(ascii, "% 错步", "% tempt"),
                    tr(ascii, "悬崖 ", "cliff ") +
                        std::to_string(m.delayedCliffs) + "/" +
                        std::to_string(m.deadCliffs),
                    tr(ascii, "高代价旁支 ", "highRegret ") +
                        std::to_string(m.highRegretBranches) +
                        tr(ascii, ", 近赢死局 ", ", nearDead ") +
                        std::to_string(m.nearMissDeadEnds) +
                        tr(ascii, ", 近赢假峰 ", ", nearFar ") +
                        std::to_string(m.nearMissFarCount),
                });
            }

            // 2.5 全状态图与活态 SCC 不可逆阶段
            if (a.stateGraph.attempted) {
                const StateGraphAnalysis &sg = a.stateGraph;
                table.addDivider();
                if (sg.complete) {
                    const int livePct =
                        static_cast<int>(std::round(sg.liveRatio * 100.0));
                    const int cliffPct =
                        static_cast<int>(std::round(sg.cliffEdgeRatio * 100.0));
                    table.addRow({
                        tint(color, "\x1b[1m",
                             tr(ascii, "全局状态图", "State Graph")),
                        tr(ascii, "活态 ", "live ") + std::to_string(livePct) +
                            "%",
                        makeScoreBar(sg.liveRatio, 1.0, 10, ascii, color),
                        tr(ascii, "总态 ", "total ") +
                            std::to_string(sg.totalStates) +
                            tr(ascii, " (活 ", " (live ") +
                            std::to_string(sg.liveStates) +
                            tr(ascii, " / 死 ", " / dead ") +
                            std::to_string(sg.deadStates) +
                            tr(ascii, " / 胜 ", " / win ") +
                            std::to_string(sg.winStates) +
                            tr(ascii, "), 悬崖边 ", "), cliffs ") +
                            std::to_string(cliffPct) + "%",
                    });
                    table.addRow({
                        tr(ascii, "不可逆阶段", "SCC Phases"),
                        tr(ascii, "必经 ", "req ") +
                            std::to_string(sg.mandatoryPhases) + "/" +
                            std::to_string(sg.optimalPhaseCount),
                        tr(ascii, "死深 max ", "deadD ") +
                            std::to_string(sg.maxDelayedDeadlockDepth),
                        tr(ascii, "活态 SCC ", "liveSCC ") +
                            std::to_string(sg.liveSccCount) +
                            (sg.maxLiveSccSize > 1
                                 ? (tr(ascii, " (最大泥潭 ", " (maxSCC ") +
                                    std::to_string(sg.maxLiveSccSize) + ")")
                                 : std::string()) +
                            tr(ascii, ", 均死深 ", ", avgDeadD ") +
                            fmtFixed(sg.avgDelayedDeadlockDepth, 1) +
                            tr(ascii, ", ", ", ") +
                            (sg.hasPhaseBypass
                                 ? tint(color, "\x1b[33m",
                                        tr(ascii, "存在绕段路线",
                                           "has phase bypass"))
                                 : tr(ascii, "无全局绕段", "no phase bypass")),
                    });
                } else {
                    table.addRow({
                        tr(ascii, "全局状态图", "State Graph"),
                        tr(ascii, "已跳过", "skipped"),
                        tr(ascii, "超 100k 态", "> 100k"),
                        tr(ascii, "完整可达态超过上限, 已回退有界探测",
                           "reachable graph exceeded cap; used bounded probes"),
                    });
                }
            }

            // 2.6 非最优解玩家探索、次优逃课审计与可选拟人试玩模拟
            if (a.playerExplore.analyzed || a.cheeseAudit.analyzed ||
                (a.stateGraph.attempted && !a.stateGraph.complete) ||
                a.simulation.ran) {
                table.addDivider();
                if (a.playerExplore.analyzed) {
                    const PlayerExploreAnalysis &pe = a.playerExplore;
                    const std::string ratioText =
                        pe.exploreRatio < 100.0
                            ? fmtFixed(pe.exploreRatio, 1) + "x"
                            : fmtFixed(pe.exploreRatio, 0) + "x";
                    const int deadPct =
                        static_cast<int>(std::round(pe.deadRatio * 100.0));
                    std::string detail =
                        tr(ascii, "展开 ", "exp ") +
                        std::to_string(pe.expanded) +
                        tr(ascii, " 态 (死 ", " (dead ") +
                        std::to_string(pe.deadExpanded) +
                        tr(ascii, "), 首通 ", "), win ") +
                        std::to_string(pe.winLength) +
                        tr(ascii, " 步", "st");
                    if (pe.winShortestDist != pe.winLength) {
                        detail += tr(ascii, " (最短 ", " (min ") +
                                  std::to_string(pe.winShortestDist) + ")";
                    }
                    detail += tr(ascii, ", 爬坡 +", ", barrier +") +
                              std::to_string(pe.intuitionBarrier) +
                              tr(ascii, ", 泥潭 ", ", scc ") +
                              std::to_string(pe.maxVisitedSccSize);
                    if (pe.intuitivePass) {
                        detail += tr(ascii, ", 直觉直通", ", intuitive");
                    }
                    table.addRow({
                        tint(color, "\x1b[1m",
                             tr(ascii, "玩家探索", "Explore")),
                        tr(ascii, "试错 ", "try ") + ratioText,
                        tr(ascii, "死区 ", "dead ") + std::to_string(deadPct) +
                            "%",
                        detail,
                    });
                }
                if (a.cheeseAudit.analyzed) {
                    const CheeseAuditAnalysis &ca = a.cheeseAudit;
                    const int retPct = static_cast<int>(
                        std::round(ca.slackChokeRetention * 100.0));
                    std::string statusCell;
                    std::string detail;
                    if (ca.lowCostBypassCount > 0) {
                        statusCell = tint(
                            color, "\x1b[33m",
                            std::to_string(ca.lowCostBypassCount) +
                                tr(ascii, " 项绕过", " bypass"));
                        const size_t lowCount = std::min(
                            static_cast<size_t>(ca.lowCostBypassCount),
                            ca.bypasses.size());
                        std::vector<const BypassItem *> ordered;
                        ordered.reserve(lowCount);
                        for (size_t i = 0; i < lowCount; ++i) {
                            if (ca.bypasses[i].kind != "door")
                                ordered.push_back(&ca.bypasses[i]);
                        }
                        for (size_t i = 0; i < lowCount; ++i) {
                            if (ca.bypasses[i].kind == "door")
                                ordered.push_back(&ca.bypasses[i]);
                        }
                        detail = tr(ascii, "可绕过: ", "bypass: ");
                        const size_t show = std::min<size_t>(ordered.size(), 3);
                        for (size_t i = 0; i < show; ++i) {
                            if (i > 0)
                                detail += ", ";
                            detail += ordered[i]->id + "(+" +
                                      std::to_string(ordered[i]->delta) + ")";
                        }
                        detail += tr(ascii, " | 审计 ", " | audited ") +
                                  std::to_string(ca.auditedItems) +
                                  tr(ascii, " 项 (硬必经 ", " (strict ") +
                                  std::to_string(ca.hardRequiredItems) +
                                  tr(ascii, "), +", "), +") +
                                  std::to_string(ca.slackMargin) +
                                  tr(ascii, " 容忍带 ", " band ") +
                                  std::to_string(ca.slackBandStates) +
                                  tr(ascii, " 态 (", " (") +
                                  std::to_string(retPct) + "%)";
                    } else {
                        const bool allStrict =
                            ca.auditedItems == 0 ||
                            ca.hardRequiredItems == ca.auditedItems;
                        statusCell = allStrict
                                         ? tint(color, "\x1b[32m",
                                                tr(ascii, "全硬必经",
                                                   "all strict"))
                                         : tr(ascii, "无低代价绕过",
                                              "no low bypass");
                        detail = tr(ascii, "审计 ", "audited ") +
                                 std::to_string(ca.auditedItems) +
                                 tr(ascii, " 项 (硬必经 ", " (strict ") +
                                 std::to_string(ca.hardRequiredItems) +
                                 tr(ascii, "), +", "), +") +
                                 std::to_string(ca.slackMargin) +
                                 tr(ascii, " 容忍带 ", " band ") +
                                 std::to_string(ca.slackBandStates) +
                                 tr(ascii, " 态 (保留 ", " (keep ") +
                                 std::to_string(retPct) + "%)";
                    }
                    table.addRow({
                        tr(ascii, "逃课审计", "Cheese Audit"),
                        tr(ascii, "稳健 ", "rob ") +
                            std::to_string(ca.slackChokePoints) + "/" +
                            std::to_string(ca.slackBaseChokes),
                        statusCell,
                        detail,
                    });
                } else if (a.stateGraph.attempted && !a.stateGraph.complete) {
                    table.addRow({
                        tr(ascii, "玩家探索", "Explore"),
                        tr(ascii, "已跳过", "skipped"),
                        tr(ascii, "超 100k 态", "> 100k"),
                        a.simulation.ran
                            ? tr(ascii, "全图超上限, 探索与逃课审计跳过",
                                 "graph capped; explore & cheese skipped")
                            : tr(ascii,
                                 "全图超上限, 探索与逃课审计跳过 (可加 --simulate)",
                                 "graph capped; explore & cheese skipped (use --simulate)"),
                    });
                }
                if (a.simulation.ran) {
                    const SimulationAnalysis &sim = a.simulation;
                    const int winPct =
                        static_cast<int>(std::round(sim.solveRate * 100.0));
                    const std::string rstCell =
                        sim.expectedRestarts >= 0.0
                            ? (tr(ascii, "重开 ", "rst ") +
                               fmtFixed(sim.expectedRestarts, 1) +
                               tr(ascii, " 次", "x"))
                            : (tr(ascii, "重开 >", "rst >") +
                               std::to_string(sim.runs));
                    std::string simDesc =
                        std::to_string(sim.runs) +
                        tr(ascii, " 局 (", " runs (") +
                        (sim.fromFullGraph
                             ? tr(ascii, "全图", "graph")
                             : tr(ascii, "实时采样", "live")) +
                        tr(ascii, "), ", "), ");
                    if (sim.solvedRuns > 0) {
                        simDesc += tr(ascii, "胜局中位 ", "medWin ") +
                                   std::to_string(sim.medianWinSteps) +
                                   tr(ascii, " 步", "st");
                    } else {
                        simDesc += tr(ascii, "无通关局", "0 wins");
                    }
                    if (sim.deadStepRatio >= 0.0) {
                        const int deadStepPct = static_cast<int>(
                            std::round(sim.deadStepRatio * 100.0));
                        simDesc += tr(ascii, ", 死区耗步 ", ", deadSteps ") +
                                   std::to_string(deadStepPct) + "%";
                    }
                    table.addRow({
                        tr(ascii, "试玩模拟", "Play Sim"),
                        tr(ascii, "首通 ", "win ") + std::to_string(winPct) +
                            "%",
                        rstCell,
                        simDesc,
                    });
                }
            }

            // 3. 底部通栏：各层前驱、废格明细、亮点/误导/告警标签
            if (!a.reverseLayerCounts.empty()) {
                std::string layers = "[";
                for (size_t i = 0; i < a.reverseLayerCounts.size(); ++i) {
                    if (i > 0)
                        layers += ", ";
                    layers += std::to_string(a.reverseLayerCounts[i]);
                }
                layers += "]";
                table.addFooter(
                    std::string(tr(ascii, "详情  终局各层前驱 ",
                                   "Info  Reverse layers ")) +
                    layers + tr(ascii, " · 步/体 ", " | steps/obj ") +
                    fmtFixed(a.stepsPerEntity, 2));
            }
            if (a.ablationRan && !a.redundantCells.empty()) {
                std::string cells;
                const size_t show =
                    std::min<size_t>(a.redundantCells.size(), 12);
                for (size_t i = 0; i < show; ++i) {
                    if (i > 0)
                        cells += ", ";
                    cells += a.redundantCells[i];
                }
                if (a.redundantCells.size() > show)
                    cells += ", ...";
                table.addFooter(
                    tint(color, "\x1b[33m",
                         std::string(tr(ascii, "废格  ", "Dead  ")) + cells));
            }
            if (!a.highlights.empty()) {
                std::string line = tr(ascii, "亮点  ", "Good  ");
                for (size_t i = 0; i < a.highlights.size(); ++i) {
                    if (i > 0)
                        line += "  ";
                    line += tint(color, "\x1b[32m",
                                 std::string("+ ") +
                                     (ascii ? a.highlights[i].en
                                            : a.highlights[i].zh));
                }
                table.addFooter(line);
            }
            if (a.misdirection.analyzed && !a.misdirection.tags.empty()) {
                std::string line = tr(ascii, "误导  ", "Trap  ");
                for (size_t i = 0; i < a.misdirection.tags.size(); ++i) {
                    if (i > 0)
                        line += "  ";
                    line += tint(color, "\x1b[35m",
                                 std::string("~ ") +
                                     (ascii ? a.misdirection.tags[i].en
                                            : a.misdirection.tags[i].zh));
                }
                table.addFooter(line);
            }
            if (!a.warnings.empty()) {
                std::string line = tr(ascii, "告警  ", "Warn  ");
                for (size_t i = 0; i < a.warnings.size(); ++i) {
                    if (i > 0)
                        line += "  ";
                    line += tint(color, "\x1b[31m",
                                 std::string("! ") +
                                     (ascii ? a.warnings[i].en
                                            : a.warnings[i].zh));
                }
                table.addFooter(line);
            }

            table.print(std::cout, ascii, color);
        }

        int runAnalyze(const std::vector<std::string> &files,
                       const Options &options) {
            std::unordered_map<std::string, std::string> witnessMap;
            if (!options.witnessFile.empty()) {
                witnessMap = loadWitnessMap(options.witnessFile, options.ascii);
            }

            std::string verifiedCanonical;
            if (!options.verifyMoves.empty()) {
                requireSingleFile(files, "--verify", "--verify", options.ascii);
                std::vector<Direction> decoded;
                std::string error;
                if (!decodeMoves(options.verifyMoves, options.notation, decoded,
                                 error, options.ascii)) {
                    throw std::runtime_error(
                        std::string(tr(options.ascii, "解路径解析失败：",
                                       "cannot parse moves: ")) +
                        error);
                }
                verifiedCanonical = canonicalFromDirections(decoded);
            }

            struct Entry {
                std::string name;
                LevelAnalysis analysis;
            };
            std::vector<Entry> results(files.size());
            std::atomic<bool> anyError{false};

            const size_t requestedWorkers =
                options.threads > 0
                    ? static_cast<size_t>(options.threads)
                    : static_cast<size_t>(
                          std::max(1u, std::thread::hardware_concurrency()));
            const size_t workers =
                files.size() > 1
                    ? std::max<size_t>(
                          1, std::min<size_t>(files.size(), requestedWorkers))
                    : size_t{1};
            // 批量并发时单关内部固定单线程，避免外层与内层线程嵌套过订阅
            const int perLevelThreads = workers > 1 ? 1 : options.threads;

            const auto analyzeIndex = [&](size_t idx) {
                const std::string &path = files[idx];
                const std::string name =
                    std::filesystem::path(path).filename().string();
                LevelAnalysis analysis;
                try {
                    const LevelData level = loadLevelFile(path);
                    const RuleSet rules = RuleSet::fromLevel(level);
                    AnalyzeOptions aopt;
                    aopt.maxDepth = options.maxDepth;
                    aopt.maxStates = options.maxStates;
                    aopt.threads = perLevelThreads;
                    aopt.timeoutSeconds = options.timeoutSeconds;
                    aopt.reverseDepth = options.reverseDepth;
                    aopt.ablate = options.ablate;
                    aopt.simulate = options.simulate;
                    aopt.simRuns = options.simRuns;
                    if (!verifiedCanonical.empty()) {
                        aopt.givenMoves = verifiedCanonical;
                        aopt.forceGivenMoves = true;
                    } else {
                        auto it = witnessMap.find(name);
                        if (it != witnessMap.end())
                            aopt.givenMoves = it->second;
                    }
                    analysis = analyzeLevel(level, rules, aopt);
                } catch (const std::exception &e) {
                    analysis.ok = false;
                    analysis.error = e.what();
                }
                if (!analysis.ok)
                    anyError.store(true, std::memory_order_relaxed);
                results[idx] = Entry{name, std::move(analysis)};
            };

            if (workers == 1) {
                for (size_t i = 0; i < files.size(); ++i)
                    analyzeIndex(i);
            } else {
                // 按文件体积降序派发，优先启动复杂大关以减少并行尾部拖尾
                std::vector<std::pair<uintmax_t, size_t>> sized;
                sized.reserve(files.size());
                for (size_t i = 0; i < files.size(); ++i) {
                    std::error_code ec;
                    const uintmax_t sz =
                        std::filesystem::file_size(files[i], ec);
                    sized.emplace_back(ec ? 0 : sz, i);
                }
                std::stable_sort(sized.begin(), sized.end(),
                                 [](const auto &a, const auto &b) {
                                     return a.first > b.first;
                                 });

                std::atomic<size_t> nextWork{0};
                const auto runWorker = [&]() {
                    while (true) {
                        const size_t pos =
                            nextWork.fetch_add(1, std::memory_order_relaxed);
                        if (pos >= sized.size())
                            break;
                        analyzeIndex(sized[pos].second);
                    }
                };

                std::vector<std::thread> pool;
                pool.reserve(workers - 1);
                for (size_t w = 1; w < workers; ++w)
                    pool.emplace_back(runWorker);
                runWorker();
                for (std::thread &th : pool)
                    th.join();
            }

            const bool hadError = anyError.load(std::memory_order_relaxed);

            if (options.json) {
                if (results.size() == 1) {
                    printAnalyzeJsonItem(results[0].name, results[0].analysis);
                    std::cout << "\n";
                } else {
                    std::cout << "[\n";
                    for (size_t i = 0; i < results.size(); ++i) {
                        if (i > 0)
                            std::cout << ",\n";
                        std::cout << "  ";
                        printAnalyzeJsonItem(results[i].name,
                                             results[i].analysis);
                    }
                    std::cout << "\n]\n";
                }
                return hadError ? 2 : 0;
            }

            const bool color = useColor(options.color);
            if (results.size() == 1) {
                printAnalyzeSingleText(results[0].name, results[0].analysis,
                                       options.ascii, color);
                return hadError ? 2 : 0;
            }

            // 批量文本展示按自然章号排序，避免 10-1 排在 2-1 前面
            std::vector<size_t> displayOrder(results.size());
            for (size_t i = 0; i < results.size(); ++i)
                displayOrder[i] = i;
            std::stable_sort(displayOrder.begin(), displayOrder.end(),
                             [&](size_t ia, size_t ib) {
                                 return naturalLevelLess(results[ia].name,
                                                         results[ib].name);
                             });

            BoxTable mainTable;
            mainTable.headers = {
                tr(options.ascii, "关卡", "Level"),
                tr(options.ascii, "结构分", "Score"),
                tr(options.ascii, "误导分", "Misdir"),
                tr(options.ascii, "步数", "Steps"),
                tr(options.ascii, "来源", "Src"),
                tr(options.ascii, "密/咽/终/复/净", "D/B/E/R/C"),
                tr(options.ascii, "最短解数", "OptSols"),
                tr(options.ascii, "必经点", "Chokes"),
                tr(options.ascii, "终局前驱/分支", "EndPred/Br"),
                tr(options.ascii, "覆盖率", "Cov"),
                tr(options.ascii, "留白/废区", "Breath/Dead"),
                tr(options.ascii, "赶路率", "Tedium"),
                tr(options.ascii, "活态", "Live"),
                tr(options.ascii, "死深", "DeadD"),
                tr(options.ascii, "阶段", "Phase"),
                tr(options.ascii, "试错", "Try"),
                tr(options.ascii, "逃课", "Cheese"),
            };
            mainTable.rightAlign = {false, true, true, true, false, true,
                                    true,  true, true, true, true,  true,
                                    true,  true, true, true, true};
            if (options.simulate) {
                mainTable.headers.push_back(tr(options.ascii, "首通", "Win%"));
                mainTable.rightAlign.push_back(true);
            }
            if (options.ablate) {
                mainTable.headers.push_back(tr(options.ascii, "废格", "Dead"));
                mainTable.rightAlign.push_back(true);
            }
            mainTable.headers.push_back(tr(options.ascii, "标签", "Tags"));
            mainTable.rightAlign.push_back(false);

            double sumScore = 0.0;
            double sumMis = 0.0;
            double sumSimWin = 0.0;
            size_t okCount = 0;
            size_t bfsCount = 0;
            size_t sgCompleteCount = 0;
            size_t cheeseLevelCount = 0;
            size_t simCount = 0;
            size_t warnCount = 0;
            size_t deadSum = 0;

            for (size_t idx : displayOrder) {
                const Entry &e = results[idx];
                const LevelAnalysis &a = e.analysis;
                if (!a.ok) {
                    std::vector<std::string> errRow(mainTable.headers.size(),
                                                    "-");
                    errRow[0] = e.name;
                    errRow.back() =
                        tint(color, "\x1b[31m",
                             std::string(tr(options.ascii, "失败：", "ERR: ")) +
                                 a.error);
                    mainTable.addRow(std::move(errRow));
                    continue;
                }

                ++okCount;
                sumScore += a.score.total;
                sumMis += a.misdirection.score;
                if (a.source == "bfs")
                    ++bfsCount;
                if (a.stateGraph.complete)
                    ++sgCompleteCount;
                if (a.cheeseAudit.analyzed &&
                    a.cheeseAudit.lowCostBypassCount > 0) {
                    ++cheeseLevelCount;
                }
                if (a.simulation.ran) {
                    ++simCount;
                    sumSimWin += a.simulation.solveRate;
                }
                warnCount += a.warnings.size();
                if (options.ablate)
                    deadSum += static_cast<size_t>(a.redundantCount);

                const std::string sub =
                    fmtFixed(a.score.density, 0) + "/" +
                    fmtFixed(a.score.bottleneck, 0) + "/" +
                    fmtFixed(a.score.endgame, 0) + "/" +
                    fmtFixed(a.score.depthReuse, 0) + "/" +
                    fmtFixed(a.score.cleanliness, 0);

                std::string rev;
                if (a.funnelSkippedMapCut) {
                    rev = tr(options.ascii, "切图", "mapcut");
                } else if (a.funnelFromPreLoop) {
                    rev = std::string(tr(options.ascii, "环", "L")) +
                          std::to_string(a.loopIgnitionPlayers) + "/" +
                          fmtFixed(a.reverseBranching, 1);
                } else {
                    rev = std::to_string(a.predecessors1) + "/" +
                          fmtFixed(a.reverseBranching, 1);
                }

                const std::string sols =
                    a.dagKnown
                        ? (std::to_string(a.solutionCount) +
                           (a.solutionsTruncated ? "+" : ""))
                        : "-";
                const std::string chokes =
                    a.dagKnown ? std::to_string(a.chokePoints) : "-";
                const std::string srcTag =
                    a.source == "bfs"
                        ? "BFS"
                        : (a.source == "witness"
                               ? tr(options.ascii, "解表", "wit")
                               : tr(options.ascii, "校验", "ver"));

                std::string tags;
                const auto appendTag = [&](const std::string &token) {
                    if (!tags.empty())
                        tags += " ";
                    tags += token;
                };
                for (const AnalyzeTag &w : a.warnings) {
                    appendTag(tint(color, "\x1b[31m",
                                   "!" + shortTagLabel(w.code, options.ascii)));
                }
                for (const AnalyzeTag &h : a.highlights) {
                    appendTag(tint(color, "\x1b[32m",
                                   "+" + shortTagLabel(h.code, options.ascii)));
                }
                for (const AnalyzeTag &mt : a.misdirection.tags) {
                    appendTag(
                        tint(color, "\x1b[35m",
                             "~" + shortTagLabel(mt.code, options.ascii)));
                }

                const std::string scoreStr = fmtFixed(a.score.total, 1);
                const std::string misStr = fmtFixed(a.misdirection.score, 1);
                const char *scColor = a.score.total >= 85.0   ? "\x1b[32m"
                                      : a.score.total >= 75.0 ? "\x1b[36m"
                                                              : "\x1b[33m";
                const char *msColor = a.misdirection.score >= 14.0 ? "\x1b[35m"
                                      : a.misdirection.score >= 8.0 ? "\x1b[36m"
                                                                    : "\x1b[2m";

                std::string liveCell = "-";
                std::string deadDCell = "-";
                std::string phaseCell = "-";
                if (a.stateGraph.complete) {
                    const int livePct = static_cast<int>(
                        std::round(a.stateGraph.liveRatio * 100.0));
                    liveCell = std::to_string(livePct) + "%";
                    deadDCell =
                        std::to_string(a.stateGraph.maxDelayedDeadlockDepth);
                    phaseCell =
                        std::to_string(a.stateGraph.mandatoryPhases) + "/" +
                        std::to_string(a.stateGraph.optimalPhaseCount) +
                        (a.stateGraph.hasPhaseBypass ? "*" : "");
                    if (a.stateGraph.hasPhaseBypass)
                        phaseCell = tint(color, "\x1b[33m", phaseCell);
                }

                std::string tryCell = "-";
                if (a.playerExplore.analyzed) {
                    const double r = a.playerExplore.exploreRatio;
                    const std::string rStr =
                        r < 10.0 ? (fmtFixed(r, 1) + "x")
                                 : (fmtFixed(r, 0) + "x");
                    const char *tColor = r <= 2.0    ? "\x1b[32m"
                                         : r <= 15.0 ? "\x1b[36m"
                                                     : "\x1b[35m";
                    tryCell = tint(color, tColor, rStr);
                }

                std::string cheeseCell = "-";
                if (a.cheeseAudit.analyzed) {
                    if (a.cheeseAudit.lowCostBypassCount > 0) {
                        cheeseCell = tint(
                            color, "\x1b[33m",
                            "+" + std::to_string(a.cheeseAudit.minBypassDelta));
                    } else if (a.cheeseAudit.auditedItems == 0 ||
                               a.cheeseAudit.hardRequiredItems ==
                                   a.cheeseAudit.auditedItems) {
                        cheeseCell = tint(color, "\x1b[32m",
                                          tr(options.ascii, "严", "strict"));
                    } else {
                        cheeseCell = tr(options.ascii, "无", "none");
                    }
                }

                const int breathPct = static_cast<int>(
                    std::round(a.whitespaceIndex * 100.0));
                const int deadPct = static_cast<int>(
                    std::round(a.deadPocketRatio * 100.0));
                std::string wsCell = std::to_string(breathPct) + "/" +
                                     std::to_string(deadPct) + "%";
                if (a.deadPocketRatio >= 0.25 && a.deadPocketCells >= 5) {
                    wsCell = tint(color, "\x1b[31m", wsCell);
                } else if (a.deadPocketRatio >= 0.15) {
                    wsCell = tint(color, "\x1b[33m", wsCell);
                } else if (a.whitespaceIndex >= 0.15) {
                    wsCell = tint(color, "\x1b[36m", wsCell);
                }

                std::vector<std::string> row = {
                    e.name,
                    tint(color, scColor, scoreStr),
                    tint(color, msColor, misStr),
                    std::to_string(a.length),
                    srcTag,
                    sub,
                    sols,
                    chokes,
                    rev,
                    std::to_string(
                        static_cast<int>(std::round(a.spatialCoverage * 100.0))) +
                        "%",
                    wsCell,
                    std::to_string(
                        static_cast<int>(std::round(a.tediumRatio * 100.0))) +
                        "%",
                    liveCell,
                    deadDCell,
                    phaseCell,
                    tryCell,
                    cheeseCell,
                };
                if (options.simulate) {
                    row.push_back(
                        a.simulation.ran
                            ? (std::to_string(static_cast<int>(std::round(
                                   a.simulation.solveRate * 100.0))) +
                               "%")
                            : "-");
                }
                if (options.ablate) {
                    const std::string dStr = std::to_string(a.redundantCount);
                    row.push_back(a.redundantCount > 0
                                      ? tint(color, "\x1b[33m", dStr)
                                      : dStr);
                }
                row.push_back(tags);
                mainTable.addRow(std::move(row));
            }

            if (okCount > 0) {
                std::string summary =
                    std::string(tr(options.ascii, "汇总  共 ", "Summary  ")) +
                    std::to_string(okCount) +
                    tr(options.ascii, " 关（精确 BFS ", " levels (exact BFS ") +
                    std::to_string(bfsCount) + "/" + std::to_string(okCount) +
                    tr(options.ascii, "） · 结构均分 ", ") | avg Score ") +
                    fmtFixed(sumScore / static_cast<double>(okCount), 2) +
                    tr(options.ascii, " · 误导均分 ", " | avg Misdir ") +
                    fmtFixed(sumMis / static_cast<double>(okCount), 2) +
                    tr(options.ascii, " · 告警 ", " | warnings ") +
                    std::to_string(warnCount) +
                    tr(options.ascii, " · 全图 ", " | fullGraph ") +
                    std::to_string(sgCompleteCount) + "/" +
                    std::to_string(okCount) +
                    tr(options.ascii, " · 低代价绕过 ", " | cheese ") +
                    std::to_string(cheeseLevelCount) +
                    tr(options.ascii, " 关", "");
                if (options.simulate && simCount > 0) {
                    summary +=
                        tr(options.ascii, " · 均首通 ", " | avgWin ") +
                        std::to_string(static_cast<int>(std::round(
                            (sumSimWin / static_cast<double>(simCount)) *
                            100.0))) +
                        "%";
                }
                if (options.ablate) {
                    summary += tr(options.ascii, " · 废格合计 ", " | dead ") +
                               std::to_string(deadSum);
                }
                mainTable.addFooter(summary);
            }
            mainTable.addFooter(tr(
                options.ascii,
                "图例  ! 告警  + 结构亮点  ~ 误导 · 留白/废区 = 健康留白%/孤立废区% · 赶路 = 无效长直走 · 阶段「必经/经过」(* = 有绕段) · 逃课「严/无/+Δ」",
                "Legend  ! warn  + good  ~ trap | Breath/Dead = breath%/deadZone% | Tedium = excess straight walk | Phase 'req/opt' (* = bypass) | Cheese 'strict/none/+d'"));
            mainTable.print(std::cout, options.ascii, color);

            // 三栏合并排名表：结构分 Top 10 / 误导分 Top 10 / 结构分 Bottom 10
            std::vector<size_t> byScore;
            for (size_t i = 0; i < results.size(); ++i) {
                if (results[i].analysis.ok)
                    byScore.push_back(i);
            }
            if (!byScore.empty()) {
                std::vector<size_t> byMis = byScore;
                std::sort(byScore.begin(), byScore.end(),
                          [&](size_t a, size_t b) {
                              if (results[a].analysis.score.total !=
                                  results[b].analysis.score.total) {
                                  return results[a].analysis.score.total >
                                         results[b].analysis.score.total;
                              }
                              return naturalLevelLess(results[a].name,
                                                      results[b].name);
                          });
                std::sort(byMis.begin(), byMis.end(),
                          [&](size_t a, size_t b) {
                              if (results[a].analysis.misdirection.score !=
                                  results[b].analysis.misdirection.score) {
                                  return results[a].analysis.misdirection.score >
                                         results[b].analysis.misdirection.score;
                              }
                              return results[a].analysis.score.total >
                                     results[b].analysis.score.total;
                          });

                const size_t topN = std::min<size_t>(10, byScore.size());
                const auto fmtRankCell = [&](const Entry &e, double val,
                                             const char *valColor) {
                    return padCell(e.name, 11, false) + " " +
                           tint(color, valColor,
                                padCell(fmtFixed(val, 1), 4, true)) +
                           " (" + padCell(std::to_string(e.analysis.length), 2,
                                          true) +
                           tr(options.ascii, "步)", "st)");
                };

                BoxTable rankTable;
                rankTable.headers = {
                    tr(options.ascii, "名次", "#"),
                    tr(options.ascii, "结构分 Top 10", "Score Top 10"),
                    tr(options.ascii, "误导分 Top 10", "Misdir Top 10"),
                    tr(options.ascii, "结构分 Bottom 10", "Score Bottom 10"),
                };
                rankTable.rightAlign = {true, false, false, false};

                for (size_t i = 0; i < topN; ++i) {
                    const Entry &topS = results[byScore[i]];
                    const Entry &topM = results[byMis[i]];
                    const Entry &botS =
                        results[byScore[byScore.size() - 1 - i]];
                    rankTable.addRow({
                        std::to_string(i + 1),
                        fmtRankCell(topS, topS.analysis.score.total,
                                    "\x1b[32m"),
                        fmtRankCell(topM, topM.analysis.misdirection.score,
                                    "\x1b[35m"),
                        fmtRankCell(botS, botS.analysis.score.total,
                                    "\x1b[33m"),
                    });
                }
                std::cout << "\n";
                rankTable.print(std::cout, options.ascii, color);
            }
            return hadError ? 2 : 0;
        }

        int runExportGraph(const std::string &path, const Options &options) {
            std::ifstream input(path, std::ios::binary);
            if (!input) {
                throw std::runtime_error(
                    tr(options.ascii, "无法读取关卡文件：",
                       "cannot read level file: ") +
                    path);
            }
            std::ostringstream buffer;
            buffer << input.rdbuf();
            const std::string rawJson = buffer.str();

            const LevelData level = parseLevel(parseJson(rawJson));
            const RuleSet rules = RuleSet::fromLevel(level);

            GraphExportOptions opt;
            opt.maxStates = options.maxGraphStates;
            opt.deadDepth = options.deadDepth;
            opt.computeLayout = !options.noLayout;
            opt.threads = options.threads;
            opt.levelPath = path;
            opt.levelJson = rawJson;

            const ExportedStateGraph graph =
                buildExportedStateGraph(level, rules, opt);
            const std::vector<uint8_t> bin = serializePsgV1(graph);

            if (!options.outPath.empty()) {
                std::ofstream out(options.outPath,
                                  std::ios::binary | std::ios::trunc);
                if (!out) {
                    throw std::runtime_error(
                        tr(options.ascii, "无法写入输出文件：",
                           "cannot write output file: ") +
                        options.outPath);
                }
                out.write(reinterpret_cast<const char *>(bin.data()),
                          static_cast<std::streamsize>(bin.size()));
                if (!out) {
                    throw std::runtime_error(
                        tr(options.ascii, "写入输出文件失败：",
                           "failed writing output file: ") +
                        options.outPath);
                }
                return 0;
            }

#ifdef _WIN32
            _setmode(_fileno(stdout), _O_BINARY);
#endif
            std::cout.write(reinterpret_cast<const char *>(bin.data()),
                            static_cast<std::streamsize>(bin.size()));
            std::cout.flush();
            return 0;
        }

    } // namespace

    int runCli(int argc, char **argv) {
        if (argc <= 1) {
            printUsage(true, argv[0]);
            return 0;
        }
        const bool ascii = hasFlag(argc, argv, "--ascii");
        try {
            prepareTerminal();
            const Options options = parseArgs(argc, argv, ascii);
            if (!options.viaPath.empty()) {
                std::error_code error;
                const bool directory =
                    options.paths.size() == 1 &&
                    std::filesystem::is_directory(options.paths.front(),
                                                  error);
                if (options.paths.size() != 1 || directory) {
                    throw std::runtime_error(
                        tr(options.ascii,
                           "--via 只支持单个关卡文件（不支持目录或多个文件）",
                           "--via only supports a single level file "
                           "(directories and multiple files are not "
                           "supported)"));
                }
            }
            const std::vector<std::string> files =
                collectLevelFiles(options.paths, options.ascii);

            if (!options.viaPath.empty())
                requireSingleFile(files, "--via", "--via", options.ascii);

            if (options.state)
                requireSingleFile(files, "--state", "--state", options.ascii);

            if (options.exportGraph) {
                requireSingleFile(files, "--export-graph", "--export-graph",
                                  options.ascii);
                return runExportGraph(files.front(), options);
            }

            if (options.analyze)
                return runAnalyze(files, options);

            if (options.allSolutions || options.solutionAt >= 0 ||
                options.solutionUnder >= 0) {
                requireSingleFile(files, "解收集模式", "solution collection mode",
                                  options.ascii);
                return runAllSolutions(files.front(), options);
            }

            if (options.tui) {
                requireSingleFile(files, "TUI", "TUI", options.ascii);
                const LevelData level = loadLevelFile(files.front());
                const RuleSet rules = RuleSet::fromLevel(level);
                tui::AppOptions app;
                app.levelName =
                    std::filesystem::path(files.front()).filename().string();
                app.notation = options.notationExplicit ? options.notation
                                                        : Notation::Wasd;
                app.ascii = options.ascii;
                app.color = useColor(options.color);
                app.wide = options.wide;
                app.maxDepth = options.maxDepth;
                app.maxStates = options.maxStates;
                app.timeoutSeconds = options.timeoutSeconds;
                app.replay = options.replay;
                app.step = options.step;
                app.astar = options.astar;
                app.astarSafe = options.astarSafe;
                app.weight = options.weight;
                return tui::runTui(rules, app);
            }

            if (options.play) {
                requireSingleFile(files, "--play", "--play", options.ascii);
                return runPlay(files.front(), options);
            }

            if (!options.verifyMoves.empty()) {
                requireSingleFile(files, "--verify", "--verify", options.ascii);
                return runVerify(files.front(), options);
            }

            if (options.replay)
                requireSingleFile(files, "--replay", "--replay", options.ascii);
            if (!options.outPath.empty())
                requireSingleFile(files, "--out", "--out", options.ascii);
            if (options.repeat > 1)
                requireSingleFile(files, "--repeat", "--repeat", options.ascii);

            if (files.size() == 1)
                return runSingle(files.front(), options);
            return runMany(files, options);
        } catch (const std::exception &error) {
            std::cerr << tr(ascii, "错误：", "error: ") << error.what() << "\n";
            return 1;
        }
    }

} // namespace parallel
