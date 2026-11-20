#include "level.h"
#include "rules.h"
#include "search.h"
#include "world.h"

#include <algorithm>
#include <cstdlib>
#include <filesystem>
#include <iomanip>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

    struct Options {
        std::string levelPath;
        std::string allDir;
        bool astar = false;
        bool json = false;
        bool bench = false;
        bool emitHash = false;
        int maxDepth = 40;
        size_t maxStates = 2000000;
    };

    void printUsage() {
        std::cout
            << "用法：\n"
            << "  parallel_solver <level.json> [选项]\n"
            << "  parallel_solver --all <levels目录> [选项]\n"
            << "\n"
            << "选项：\n"
            << "  --astar             A* 加速模式（启发式不可采纳，可能非最短解）\n"
            << "  --max-depth N       最大步数（默认 40）\n"
            << "  --max-states N      最大状态数（默认 2000000）\n"
            << "  --json              以 JSON 输出结果\n"
            << "  --bench             输出每一关的统计与总计\n"
            << "  --emit-hash         输出初始状态的调试哈希\n"
            << "  --help              显示本帮助\n";
    }

    Options parseArgs(int argc, char **argv) {
        Options options;
        for (int i = 1; i < argc; ++i) {
            const std::string arg = argv[i];
            if (arg == "--help" || arg == "-h") {
                printUsage();
                std::exit(0);
            } else if (arg == "--astar") {
                options.astar = true;
            } else if (arg == "--json") {
                options.json = true;
            } else if (arg == "--bench") {
                options.bench = true;
            } else if (arg == "--emit-hash") {
                options.emitHash = true;
            } else if (arg == "--max-depth" && i + 1 < argc) {
                options.maxDepth = std::stoi(argv[++i]);
            } else if (arg == "--max-states" && i + 1 < argc) {
                options.maxStates =
                    static_cast<size_t>(std::stoull(argv[++i]));
            } else if (arg == "--all" && i + 1 < argc) {
                options.allDir = argv[++i];
            } else if (!arg.empty() && arg[0] == '-') {
                throw std::runtime_error("未知选项：" + arg);
            } else {
                options.levelPath = arg;
            }
        }
        if (options.levelPath.empty() && options.allDir.empty()) {
            throw std::runtime_error("缺少关卡文件或 --all 目录");
        }
        return options;
    }

    void printJsonString(const std::string &value) {
        std::cout << '"';
        for (char c : value) {
            if (c == '"' || c == '\\') {
                std::cout << '\\' << c;
            } else if (c == '\n') {
                std::cout << "\\n";
            } else {
                std::cout << c;
            }
        }
        std::cout << '"';
    }

    struct RunOutcome {
        bool solved = false;
        int length = 0;
        size_t expanded = 0;
        size_t visited = 0;
        double seconds = 0;
    };

    RunOutcome runOne(const std::string &path, const Options &options,
                      size_t index, bool last, bool listMode) {
        const parallel::LevelData level = parallel::loadLevelFile(path);
        const parallel::RuleSet rules = parallel::RuleSet::fromLevel(level);

        if (options.emitHash && !options.json) {
            parallel::Solver probe(rules);
            std::cout << "hash: " << probe.initialStateHash() << "\n";
        }

        parallel::Solver solver(rules);
        parallel::SearchOptions searchOptions;
        searchOptions.astar = options.astar;
        searchOptions.maxDepth = options.maxDepth;
        searchOptions.maxStates = options.maxStates;
        const parallel::SearchResult result = solver.solve(searchOptions);

        const std::string name = std::filesystem::path(path).filename().string();
        if (options.json) {
            std::cout << "{";
            std::cout << "\"level\":";
            printJsonString(name);
            std::cout << ",\"solved\":" << (result.solved ? "true" : "false");
            std::cout << ",\"length\":" << result.length;
            std::cout << ",\"moves\":";
            printJsonString(result.moves);
            std::cout << ",\"expanded\":" << result.expanded;
            std::cout << ",\"visited\":" << result.visited;
            std::cout << ",\"seconds\":" << std::fixed << std::setprecision(6)
                      << result.seconds;
            std::cout << "}";
            if (!listMode || !last)
                std::cout << "\n";
        } else {
            std::cout << name << ": ";
            if (result.solved) {
                std::cout << result.length << " 步 " << result.moves;
            } else if (result.limited) {
                std::cout << "未找到解（达到搜索上限）";
            } else {
                std::cout << "无解";
            }
            if (options.bench) {
                std::cout << "  [expanded " << result.expanded << ", visited "
                          << result.visited << ", " << std::fixed
                          << std::setprecision(3) << result.seconds << "s]";
            }
            std::cout << "\n";
        }
        (void)index;

        return RunOutcome{result.solved, result.length, result.expanded,
                          result.visited, result.seconds};
    }

} // namespace

int main(int argc, char **argv) {
    try {
        const Options options = parseArgs(argc, argv);

        if (!options.allDir.empty()) {
            std::vector<std::string> files;
            for (const auto &entry :
                 std::filesystem::directory_iterator(options.allDir)) {
                if (!entry.is_regular_file())
                    continue;
                if (entry.path().extension() != ".json")
                    continue;
                if (entry.path().filename() == "index.json")
                    continue;
                files.push_back(entry.path().string());
            }
            std::sort(files.begin(), files.end());
            if (files.empty()) {
                std::cerr << "目录中没有关卡文件：" << options.allDir << "\n";
                return 1;
            }

            size_t solvedCount = 0;
            size_t totalExpanded = 0;
            size_t totalVisited = 0;
            double totalSeconds = 0;
            if (options.json)
                std::cout << "[";
            for (size_t i = 0; i < files.size(); ++i) {
                if (options.json && i > 0)
                    std::cout << ",";
                const RunOutcome outcome = runOne(
                    files[i], options, i, i + 1 == files.size(), true);
                if (outcome.solved)
                    ++solvedCount;
                totalExpanded += outcome.expanded;
                totalVisited += outcome.visited;
                totalSeconds += outcome.seconds;
            }
            if (options.json) {
                std::cout << "]\n";
            }
            if (options.bench && !options.json) {
                std::cout << "总计：" << solvedCount << "/" << files.size()
                          << " 关有解，expanded " << totalExpanded
                          << "，visited " << totalVisited << "，"
                          << std::fixed << std::setprecision(3)
                          << totalSeconds << "s\n";
            }
            return solvedCount == files.size() ? 0 : 2;
        }

        const RunOutcome outcome =
            runOne(options.levelPath, options, 0, true, false);
        return outcome.solved ? 0 : 2;
    } catch (const std::exception &error) {
        std::cerr << "错误：" << error.what() << "\n";
        return 1;
    }
}
