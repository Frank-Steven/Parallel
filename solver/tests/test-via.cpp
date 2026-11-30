// SPDX-License-Identifier: MIT

#include "cli/cli.h"
#include "cli/session.h"
#include "engine/level.h"
#include "engine/rules.h"
#include "harness.h"
#include "test-util.h"

#include <chrono>
#include <filesystem>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

using namespace parallel;

namespace {

    struct CliResult {
        int code = 0;
        std::string out;
        std::string err;
    };

    CliResult invokeSolver(std::vector<std::string> args) {
        args.insert(args.begin(), "parallel_solver");
        std::vector<char *> argv;
        argv.reserve(args.size());
        for (std::string &arg : args)
            argv.push_back(arg.data());

        std::ostringstream out;
        std::ostringstream err;
        std::streambuf *oldOut = std::cout.rdbuf(out.rdbuf());
        std::streambuf *oldErr = std::cerr.rdbuf(err.rdbuf());
        int code = 0;
        try {
            code = runCli(static_cast<int>(argv.size()), argv.data());
        } catch (...) {
            std::cout.rdbuf(oldOut);
            std::cerr.rdbuf(oldErr);
            throw;
        }
        std::cout.rdbuf(oldOut);
        std::cerr.rdbuf(oldErr);
        return CliResult{code, out.str(), err.str()};
    }

    std::string levelPath() {
        return repoPath("solver/tests/fixtures/via-level.json");
    }

    std::string subgoalPath() {
        return repoPath("solver/tests/fixtures/via-subgoal.json");
    }

    Direction directionOf(char letter) {
        switch (letter) {
        case 'N':
            return Direction::North;
        case 'S':
            return Direction::South;
        case 'W':
            return Direction::West;
        case 'E':
            return Direction::East;
        default:
            throw std::runtime_error(std::string("未知方向：") + letter);
        }
    }

    /** 测试输出文件；析构时删除，失败路径也不留垃圾 */
    class TempFile {
    public:
        TempFile()
            : path_(std::filesystem::temp_directory_path() /
                    ("parallel-via-" +
                     std::to_string(std::chrono::steady_clock::now()
                                        .time_since_epoch()
                                        .count()) +
                     ".txt")) {}

        ~TempFile() {
            std::error_code error;
            std::filesystem::remove(path_, error);
        }

        const std::filesystem::path &path() const { return path_; }

    private:
        std::filesystem::path path_;
    };

    void expectFailure(const CliResult &result, const std::string &needle) {
        EXPECT_EQ(result.code, 1);
        EXPECT_NE(result.err.find(needle), std::string::npos);
    }

} // namespace

TEST(via_两段解拼接后在完整规则下通关) {
    TempFile out;
    const CliResult result =
        invokeSolver({levelPath(), "--via", subgoalPath(), "--out",
                      out.path().string(), "--json"});
    EXPECT_EQ(result.code, 0);
    EXPECT_TRUE(result.err.empty());

    const Json json = parseJson(result.out);
    EXPECT_TRUE(json.at("solved").boolean);
    EXPECT_EQ(static_cast<int>(json.at("length").number), 8);
    const Json &via = json.at("via");
    EXPECT_EQ(static_cast<int>(via.at("firstLength").number), 3);
    EXPECT_EQ(static_cast<int>(via.at("secondLength").number), 5);

    std::string moves = readTextFile(out.path().string());
    while (!moves.empty() && (moves.back() == '\n' || moves.back() == '\r'))
        moves.pop_back();
    EXPECT_EQ(static_cast<int>(moves.size()), 8);

    const RuleSet rules = RuleSet::fromLevel(loadLevelFile(levelPath()));
    GameSession session(rules);
    for (char letter : moves)
        session.apply(directionOf(letter));
    EXPECT_TRUE(session.solved());
    EXPECT_EQ(session.steps(), 8);
}

TEST(via_子目标文件可为完整关卡JSON) {
    const CliResult result =
        invokeSolver({levelPath(), "--via", levelPath(), "--json"});
    EXPECT_EQ(result.code, 0);
    const Json json = parseJson(result.out);
    EXPECT_TRUE(json.at("solved").boolean);
    EXPECT_EQ(static_cast<int>(json.at("length").number), 8);
    const Json &via = json.at("via");
    EXPECT_EQ(static_cast<int>(via.at("firstLength").number), 8);
    EXPECT_EQ(static_cast<int>(via.at("secondLength").number), 0);
}

TEST(via_多文件报错) {
    const CliResult result =
        invokeSolver({levelPath(), levelPath(), "--via", subgoalPath()});
    expectFailure(result, "--via");
}

TEST(via_目录报错) {
    const CliResult result =
        invokeSolver({repoPath("levels"), "--via", subgoalPath()});
    expectFailure(result, "--via");
}

TEST(via_缺少文件名报错) {
    const CliResult result = invokeSolver({levelPath(), "--via"});
    expectFailure(result, "--via");
}

TEST(via_与repeat组合报错) {
    const CliResult result = invokeSolver(
        {levelPath(), "--via", subgoalPath(), "--repeat", "2"});
    expectFailure(result, "--via");
}

TEST(via_文件缺少conditions报错) {
    const CliResult result =
        invokeSolver({levelPath(), "--via",
                      repoPath("solver/tests/fixtures/via-no-conditions.json")});
    EXPECT_EQ(result.code, 1);
    EXPECT_NE(result.err.find("conditions"), std::string::npos);
}
