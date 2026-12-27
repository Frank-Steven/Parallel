// SPDX-License-Identifier: MIT

#include "cli/cli.h"

#include "cli/notation.h"
#include "cli/render.h"
#include "cli/session.h"
#include "cli/state-json.h"
#include "cli/terminal.h"
#include "cli/text.h"
#include "cli/tui/app.h"
#include "analysis/metrics.h"
#include "engine/level.h"
#include "engine/rules.h"
#include "engine/world.h"
#include "search/search.h"

#include <algorithm>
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
            bool ablate = false;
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
                    << "  --reverse-depth N   with --analyze, reverse funnel "
                       "BFS depth (default 5)\n"
                    << "  --witness-file <f>  with --analyze, fallback "
                       "filename:MOVES witness file\n"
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
                << "  --reverse-depth N   配合 --analyze，终局反图漏斗搜索深度（默认 5）\n"
                << "  --witness-file <f>  配合 --analyze，指定 filename:MOVES 回退解表\n"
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
                } else if (name == "--reverse-depth") {
                    options.reverseDepth = static_cast<int>(takeInteger(0, 12));
                    options.reverseDepthExplicit = true;
                } else if (name == "--witness-file") {
                    options.witnessFile = takeValue();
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
                if (options.astar || options.astarSafe) {
                    throw std::runtime_error(
                        tr(ascii,
                           "--all-solution/--solution-at/--solution-under "
                           "只支持 BFS，不能与 --astar/--astar-safe 同时使用",
                           "--all-solution/--solution-at/--solution-under only "
                           "support BFS and cannot be combined with "
                           "--astar/--astar-safe"));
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
                        if (it->path().extension() != ".json")
                            continue;
                        if (it->path().filename() == "index.json")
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
                      << ",\"spatialCoverage\":" << std::setprecision(3)
                      << a.spatialCoverage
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

        void printAnalyzeSingleText(const std::string &levelName,
                                    const LevelAnalysis &a, bool ascii) {
            if (!a.ok) {
                std::cout << levelName << ": "
                          << tr(ascii, "分析失败：", "analysis failed: ")
                          << a.error << "\n";
                return;
            }
            std::cout << "=== " << levelName << " ===\n";
            std::cout << tr(ascii, "总分：", "Total score: ") << std::fixed
                      << std::setprecision(1) << a.score.total << " / 100"
                      << "  [密度 " << a.score.density << " | 咽喉 "
                      << a.score.bottleneck << " | 终局 " << a.score.endgame
                      << " | 复用 " << a.score.depthReuse << " | 干净 "
                      << a.score.cleanliness << "]\n";
            std::cout << tr(ascii, "路径：", "Path: ") << a.length
                      << tr(ascii, " 步（来源：", " steps (source: ") << a.source
                      << tr(ascii, "，耗时 ", ", time ") << std::setprecision(2)
                      << a.totalSeconds << "s"
                      << tr(ascii, "）\n", ")\n");
            if (a.dagKnown) {
                std::cout << tr(ascii, "最优解骨架：", "Shortest DAG: ")
                          << a.solutionCount
                          << (a.solutionsTruncated ? "+" : "")
                          << tr(ascii, " 条解，咽喉点 ", " sols, chokes ")
                          << a.chokePoints << " ("
                          << static_cast<int>(std::round(a.chokeRatio * 100.0))
                          << "%)"
                          << tr(ascii, "，均宽 ", ", avgW ")
                          << std::setprecision(2) << a.avgDagWidth
                          << tr(ascii, "，最大宽 ", ", maxW ") << a.maxDagWidth
                          << "\n";
            }
            if (a.funnelSkippedMapCut) {
                std::cout
                    << tr(ascii, "终局反图：末步为 map-cut（跳过跨切图反推）\n",
                          "Reverse funnel: skipped (map-cut finale)\n");
            } else if (a.reverseDepthReached > 0) {
                if (a.funnelFromPreLoop) {
                    std::cout
                        << tr(ascii, "终局反图（点火前单帧，环长 ",
                              "Reverse funnel (pre-loop, cyc=")
                        << a.loopCycleLength
                        << tr(ascii, "）：点火位 ", "): ign=")
                        << a.loopIgnitionPlayers
                        << tr(ascii, "（吸引域 ", " (basin=")
                        << a.loopBasinPredecessors1
                        << tr(ascii, "），分支 ", "), br=")
                        << std::setprecision(2) << a.reverseBranching
                        << tr(ascii, "，各层 [", ", layers=[");
                } else {
                    std::cout << tr(ascii, "终局反图（深 ", "Reverse funnel (d=")
                              << a.reverseDepthReached
                              << tr(ascii, "）：1 步前驱 ", "): pred1=")
                              << a.predecessors1
                              << tr(ascii, "，分支 ", ", br=")
                              << std::setprecision(2) << a.reverseBranching
                              << tr(ascii, "，唯一尾链 ", ", forcedTail=")
                              << a.forcedTailSteps
                              << tr(ascii, "，各层 [", ", layers=[");
                }
                for (size_t i = 0; i < a.reverseLayerCounts.size(); ++i) {
                    if (i > 0)
                        std::cout << ",";
                    std::cout << a.reverseLayerCounts[i];
                }
                std::cout << "]"
                          << (a.funnelTruncated
                                  ? tr(ascii, "（截断）", " (truncated)")
                                  : "")
                          << "\n";
            }
            std::cout << tr(ascii, "空间密度：", "Space: ")
                      << a.visitedFloorCells << "/" << a.floorCells
                      << tr(ascii, " 格（", " tiles (")
                      << static_cast<int>(std::round(a.spatialCoverage * 100.0))
                      << "%），" << std::setprecision(2) << a.stepsPerFloor
                      << tr(ascii, " 步/格，", " steps/tile, ")
                      << a.stepsPerEntity
                      << tr(ascii, " 步/体，机关 ", " steps/obj, mechs ")
                      << a.usedMechanisms << "/" << a.totalMechanisms << "\n";
            std::cout << tr(ascii, "互动深度：", "Depth: ")
                      << tr(ascii, "推箱占比 ", "push=")
                      << static_cast<int>(std::round(a.pushRatio * 100.0))
                      << "%"
                      << tr(ascii, "，回撤 ", ", detours=") << a.goalDetours
                      << tr(ascii, "，离旗 ", ", flagVacates=") << a.flagVacates
                      << tr(ascii, "，多角色体 ", ", multiRole=")
                      << a.multiRoleEntities
                      << tr(ascii, "，赶路占比 ", ", tedium=")
                      << static_cast<int>(std::round(a.tediumRatio * 100.0))
                      << "% (maxRun=" << a.maxStraightRun << ")\n";
            if (a.misdirection.analyzed) {
                const MisdirectionAnalysis &m = a.misdirection;
                std::cout << tr(ascii, "误导副分：", "Misdirection: ")
                          << std::fixed << std::setprecision(1) << m.score
                          << " / 20"
                          << tr(ascii, "  [均选 ", "  [choices=")
                          << std::setprecision(2) << m.avgChoices
                          << tr(ascii, " | 首步反直觉 ", " | ciStart=")
                          << (m.counterIntuitiveStart
                                  ? tr(ascii, "是", "yes")
                                  : tr(ascii, "否", "no"))
                          << tr(ascii, " | 诱饵深 ", " | lure=")
                          << m.greedyLureDepth
                          << tr(ascii, " | 延迟悬崖 ", " | dCliff=")
                          << m.delayedCliffs << "/" << m.deadCliffs
                          << tr(ascii, " | 近赢陷阱 ", " | nearMiss=")
                          << m.nearMissDeadEnds << "+" << m.nearMissFarCount
                          << tr(ascii, " | 贪心直通 ", " | greedyWin=")
                          << (m.greedySolved ? tr(ascii, "是", "yes")
                                             : tr(ascii, "否", "no"))
                          << "]";
                if (!m.tags.empty()) {
                    std::cout << " ";
                    for (size_t i = 0; i < m.tags.size(); ++i) {
                        if (i > 0)
                            std::cout << " / ";
                        std::cout << "[" << m.tags[i].code << "]";
                    }
                }
                std::cout << "\n";
            }
            if (a.ablationRan) {
                std::cout << tr(ascii, "废格消融（", "Ablation (")
                          << a.ablationMode << tr(ascii, "）：测 ", "): tested ")
                          << a.ablationTested
                          << tr(ascii, " 格，冗余 ", ", redundant ")
                          << a.redundantCount << " ("
                          << static_cast<int>(
                                 std::round(a.redundantRatio * 100.0))
                          << "%)";
                if (!a.redundantCells.empty()) {
                    std::cout << " [";
                    const size_t show =
                        std::min<size_t>(a.redundantCells.size(), 12);
                    for (size_t i = 0; i < show; ++i) {
                        if (i > 0)
                            std::cout << ", ";
                        std::cout << a.redundantCells[i];
                    }
                    if (a.redundantCells.size() > show)
                        std::cout << ", ...";
                    std::cout << "]";
                }
                std::cout << "\n";
            }
            if (!a.highlights.empty()) {
                std::cout << tr(ascii, "亮点：", "Highlights: ");
                for (size_t i = 0; i < a.highlights.size(); ++i) {
                    if (i > 0)
                        std::cout << " / ";
                    std::cout << (ascii ? a.highlights[i].en
                                        : a.highlights[i].zh);
                }
                std::cout << "\n";
            }
            if (!a.warnings.empty()) {
                std::cout << tr(ascii, "告警：", "Warnings: ");
                for (size_t i = 0; i < a.warnings.size(); ++i) {
                    if (i > 0)
                        std::cout << " / ";
                    std::cout << "[" << a.warnings[i].code << "] "
                              << (ascii ? a.warnings[i].en : a.warnings[i].zh);
                }
                std::cout << "\n";
            }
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
            std::vector<Entry> results;
            results.reserve(files.size());
            bool anyError = false;

            for (const std::string &path : files) {
                const std::string name =
                    std::filesystem::path(path).filename().string();
                LevelAnalysis analysis;
                try {
                    const LevelData level = loadLevelFile(path);
                    const RuleSet rules = RuleSet::fromLevel(level);
                    AnalyzeOptions aopt;
                    aopt.maxDepth = options.maxDepth;
                    aopt.maxStates = options.maxStates;
                    aopt.threads = options.threads;
                    aopt.timeoutSeconds = options.timeoutSeconds;
                    aopt.reverseDepth = options.reverseDepth;
                    aopt.ablate = options.ablate;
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
                    anyError = true;
                results.push_back(Entry{name, std::move(analysis)});
            }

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
                return anyError ? 2 : 0;
            }

            if (results.size() == 1) {
                printAnalyzeSingleText(results[0].name, results[0].analysis,
                                       options.ascii);
                return anyError ? 2 : 0;
            }

            // 批量文本模式：逐关表格 + Top/Bottom 排名 + 告警汇总
            std::cout << std::left << std::setw(12) << "LEVEL" << std::right
                      << std::setw(6) << "SCORE" << std::setw(5) << "MIS"
                      << std::setw(5) << "LEN" << std::setw(5) << "SRC"
                      << std::setw(24) << "D/B/E/R/C" << std::setw(7) << "SOLS"
                      << std::setw(5) << "CHK" << std::setw(10) << "REV1/BR"
                      << std::setw(6) << "COV%" << std::setw(6) << "TED%";
            if (options.ablate)
                std::cout << std::setw(7) << "DEAD";
            std::cout << "  TAGS\n";

            for (const Entry &e : results) {
                const LevelAnalysis &a = e.analysis;
                if (!a.ok) {
                    std::cout << std::left << std::setw(12) << e.name
                              << "  ERROR: " << a.error << "\n";
                    continue;
                }
                std::ostringstream sub;
                sub << std::fixed << std::setprecision(0) << a.score.density
                    << "/" << a.score.bottleneck << "/" << a.score.endgame
                    << "/" << a.score.depthReuse << "/" << a.score.cleanliness;
                std::ostringstream rev;
                if (a.funnelSkippedMapCut) {
                    rev << "mapcut";
                } else if (a.funnelFromPreLoop) {
                    rev << "L" << a.loopIgnitionPlayers << "/" << std::fixed
                        << std::setprecision(1) << a.reverseBranching;
                } else {
                    rev << a.predecessors1 << "/" << std::fixed
                        << std::setprecision(1) << a.reverseBranching;
                }
                std::string sols = "-";
                if (a.dagKnown) {
                    sols = std::to_string(a.solutionCount) +
                           (a.solutionsTruncated ? "+" : "");
                }
                std::string srcTag =
                    a.source == "bfs" ? "bfs"
                                      : (a.source == "witness" ? "wit" : "ver");
                std::cout << std::left << std::setw(12) << e.name << std::right
                          << std::setw(6) << std::fixed << std::setprecision(1)
                          << a.score.total << std::setw(5)
                          << a.misdirection.score << std::setw(5) << a.length
                          << std::setw(5) << srcTag << std::setw(24)
                          << sub.str() << std::setw(7) << sols << std::setw(5)
                          << (a.dagKnown ? std::to_string(a.chokePoints) : "-")
                          << std::setw(10) << rev.str() << std::setw(6)
                          << static_cast<int>(
                                 std::round(a.spatialCoverage * 100.0))
                          << std::setw(6)
                          << static_cast<int>(std::round(a.tediumRatio * 100.0));
                if (options.ablate)
                    std::cout << std::setw(7) << a.redundantCount;
                std::cout << "  ";
                bool firstTag = true;
                for (const AnalyzeTag &w : a.warnings) {
                    if (!firstTag)
                        std::cout << ",";
                    std::cout << "!" << w.code;
                    firstTag = false;
                }
                for (const AnalyzeTag &h : a.highlights) {
                    if (!firstTag)
                        std::cout << ",";
                    std::cout << "+" << h.code;
                    firstTag = false;
                }
                std::cout << "\n";
            }

            std::vector<size_t> order;
            for (size_t i = 0; i < results.size(); ++i) {
                if (results[i].analysis.ok)
                    order.push_back(i);
            }
            std::sort(order.begin(), order.end(), [&](size_t a, size_t b) {
                return results[a].analysis.score.total >
                       results[b].analysis.score.total;
            });

            if (!order.empty()) {
                const size_t topN = std::min<size_t>(10, order.size());
                std::cout << "\n"
                          << tr(options.ascii, "--- Top 10 综合参考分 ---\n",
                                "--- Top 10 Scores ---\n");
                for (size_t i = 0; i < topN; ++i) {
                    const Entry &e = results[order[i]];
                    std::cout << std::setw(2) << (i + 1) << ". " << std::left
                              << std::setw(12) << e.name << std::right
                              << std::fixed << std::setprecision(1)
                              << e.analysis.score.total << " ("
                              << e.analysis.length << " steps)\n";
                }
                std::cout << "\n"
                          << tr(options.ascii, "--- Bottom 10 综合参考分 ---\n",
                                "--- Bottom 10 Scores ---\n");
                for (size_t i = 0; i < topN; ++i) {
                    const Entry &e = results[order[order.size() - 1 - i]];
                    std::cout << std::setw(2) << (i + 1) << ". " << std::left
                              << std::setw(12) << e.name << std::right
                              << std::fixed << std::setprecision(1)
                              << e.analysis.score.total << " ("
                              << e.analysis.length << " steps)\n";
                }
            }
            return anyError ? 2 : 0;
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
