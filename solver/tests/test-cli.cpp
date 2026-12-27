// SPDX-License-Identifier: MIT

#include "cli/cli.h"
#include "harness.h"
#include "test-util.h"
#include "util/json.h"

#include <chrono>
#include <filesystem>
#include <fstream>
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
        return repoPath("solver/tests/fixtures/legacy-levels/1-1.json");
    }

    /** 测试用临时目录；析构时递归删除，失败路径也不留垃圾 */
    class TempDir {
    public:
        TempDir() {
            const auto unique =
                std::to_string(std::chrono::steady_clock::now()
                                   .time_since_epoch()
                                   .count());
            path_ = std::filesystem::temp_directory_path() /
                    ("parallel-cli-" + unique);
            std::filesystem::create_directories(path_);
        }

        ~TempDir() {
            std::error_code error;
            std::filesystem::remove_all(path_, error);
        }

        const std::filesystem::path &path() const { return path_; }

    private:
        std::filesystem::path path_;
    };

} // namespace

TEST(cli_等号形式指定max_depth可求解) {
    const CliResult result = invokeSolver({levelPath(), "--max-depth=80"});
    EXPECT_EQ(result.code, 0);
    EXPECT_TRUE(result.err.empty());
}

TEST(cli_max_depth拒绝尾随字符) {
    const CliResult result =
        invokeSolver({levelPath(), "--max-depth", "80x"});
    EXPECT_EQ(result.code, 1);
    EXPECT_NE(result.err.find("--max-depth"), std::string::npos);
}

TEST(cli_max_states拒绝负数) {
    const CliResult result =
        invokeSolver({levelPath(), "--max-states", "-1"});
    EXPECT_EQ(result.code, 1);
    EXPECT_NE(result.err.find("--max-states"), std::string::npos);
}

TEST(cli_weight拒绝nan) {
    const CliResult result = invokeSolver({levelPath(), "--weight", "nan"});
    EXPECT_EQ(result.code, 1);
    EXPECT_NE(result.err.find("--weight"), std::string::npos);
}

TEST(cli_缺值报错) {
    const CliResult result = invokeSolver({levelPath(), "--max-depth"});
    EXPECT_EQ(result.code, 1);
    EXPECT_NE(result.err.find("--max-depth"), std::string::npos);
}

TEST(cli_双横线之后全部当路径) {
    const CliResult result = invokeSolver({"--", levelPath()});
    EXPECT_EQ(result.code, 0);
    EXPECT_TRUE(result.err.empty());
}

TEST(cli_timeout在1_1上求解成功) {
    const CliResult text = invokeSolver({levelPath(), "--timeout", "1"});
    EXPECT_EQ(text.code, 0);
    EXPECT_NE(text.out.find("1-1.json"), std::string::npos);
    EXPECT_TRUE(text.err.empty());

    const CliResult json =
        invokeSolver({levelPath(), "--timeout", "1", "--json"});
    EXPECT_EQ(json.code, 0);
    const Json root = parseJson(json.out);
    EXPECT_TRUE(root.at("solved").boolean);
    EXPECT_FALSE(root.at("timedOut").boolean);
    EXPECT_FALSE(root.at("cancelled").boolean);
}

TEST(cli_timeout零表示不限) {
    const CliResult result = invokeSolver({levelPath(), "--timeout", "0"});
    EXPECT_EQ(result.code, 0);
    EXPECT_TRUE(result.err.empty());

    const CliResult negative =
        invokeSolver({levelPath(), "--timeout", "-1"});
    EXPECT_EQ(negative.code, 1);
    EXPECT_NE(negative.err.find("--timeout"), std::string::npos);
}

TEST(cli_批量json遇坏文件仍输出闭合数组) {
    TempDir dir;
    std::filesystem::copy_file(levelPath(), dir.path() / "good.json");
    {
        std::ofstream bad(dir.path() / "bad.json");
        bad << "{\"maps\": [";
    }

    const CliResult result = invokeSolver({dir.path().string(), "--json"});
    EXPECT_EQ(result.code, 1);
    EXPECT_EQ(result.err, std::string());

    const Json root = parseJson(result.out);
    EXPECT_EQ(static_cast<int>(root.type),
              static_cast<int>(Json::Type::Array));
    EXPECT_EQ(root.array.size(), static_cast<size_t>(2));

    bool foundError = false;
    bool foundSolved = false;
    for (const Json &entry : root.array) {
        EXPECT_EQ(static_cast<int>(entry.type),
                  static_cast<int>(Json::Type::Object));
        const Json *error = entry.find("error");
        if (error == nullptr) {
            EXPECT_TRUE(entry.at("solved").boolean);
            foundSolved = true;
            continue;
        }
        foundError = true;
        EXPECT_FALSE(error->string.empty());
        EXPECT_EQ(entry.at("level").string, std::string("bad.json"));
        EXPECT_FALSE(entry.at("solved").boolean);
    }
    EXPECT_TRUE(foundError);
    EXPECT_TRUE(foundSolved);
}

TEST(cli_threads选项解析与校验) {
    const CliResult single =
        invokeSolver({levelPath(), "--threads", "1", "--json"});
    EXPECT_EQ(single.code, 0);
    EXPECT_TRUE(single.err.empty());
    EXPECT_TRUE(parseJson(single.out).at("solved").boolean);

    const CliResult multi =
        invokeSolver({levelPath(), "--threads=4", "--json"});
    EXPECT_EQ(multi.code, 0);
    EXPECT_TRUE(multi.err.empty());
    EXPECT_TRUE(parseJson(multi.out).at("solved").boolean);

    const CliResult bad = invokeSolver({levelPath(), "--threads", "-1"});
    EXPECT_EQ(bad.code, 1);
    EXPECT_NE(bad.err.find("--threads"), std::string::npos);
}

TEST(cli_analyze选项与json输出) {
    const CliResult ok = invokeSolver(
        {levelPath(), "--analyze", "--ablate", "--reverse-depth", "3",
         "--json"});
    EXPECT_EQ(ok.code, 0);
    EXPECT_TRUE(ok.err.empty());
    const Json root = parseJson(ok.out);
    EXPECT_TRUE(root.at("ok").boolean);
    EXPECT_EQ(root.at("source").string, std::string("bfs"));
    EXPECT_TRUE(root.at("score").at("total").number > 0.0);
    EXPECT_TRUE(root.at("ablation").find("redundantCount") != nullptr);

    const CliResult badAblate = invokeSolver({levelPath(), "--ablate"});
    EXPECT_EQ(badAblate.code, 1);
    EXPECT_NE(badAblate.err.find("--ablate"), std::string::npos);

    const CliResult badDepth =
        invokeSolver({levelPath(), "--analyze", "--reverse-depth", "99"});
    EXPECT_EQ(badDepth.code, 1);
    EXPECT_NE(badDepth.err.find("--reverse-depth"), std::string::npos);
}

TEST(cli_analyze表格输出与无旧分隔符) {
    const CliResult single = invokeSolver({levelPath(), "--analyze"});
    EXPECT_EQ(single.code, 0);
    EXPECT_NE(single.out.find("┌"), std::string::npos);
    EXPECT_NE(single.out.find("结构总分"), std::string::npos);
    EXPECT_NE(single.out.find("误导副分"), std::string::npos);
    EXPECT_NE(single.out.find("全局状态图"), std::string::npos);
    EXPECT_NE(single.out.find("不可逆阶段"), std::string::npos);
    EXPECT_EQ(single.out.find("==="), std::string::npos);
    EXPECT_EQ(single.out.find("---"), std::string::npos);

    const CliResult batch = invokeSolver(
        {repoPath("levels/1-1.json"), repoPath("levels/1-2.json"),
         "--analyze"});
    EXPECT_EQ(batch.code, 0);
    EXPECT_NE(batch.out.find("最短解数"), std::string::npos);
    EXPECT_NE(batch.out.find("必经点"), std::string::npos);
    EXPECT_NE(batch.out.find("活态"), std::string::npos);
    EXPECT_NE(batch.out.find("死深"), std::string::npos);
    EXPECT_NE(batch.out.find("阶段"), std::string::npos);
    EXPECT_NE(batch.out.find("结构分 Top 10"), std::string::npos);
    EXPECT_EQ(batch.out.find("---"), std::string::npos);
    EXPECT_EQ(batch.out.find("SOLS"), std::string::npos);

    const CliResult jsonSingle =
        invokeSolver({levelPath(), "--analyze", "--json"});
    EXPECT_EQ(jsonSingle.code, 0);
    const Json root = parseJson(jsonSingle.out);
    EXPECT_TRUE(root.at("stateGraph").at("complete").boolean);

    const CliResult asciiSingle =
        invokeSolver({levelPath(), "--analyze", "--ascii"});
    EXPECT_EQ(asciiSingle.code, 0);
    EXPECT_NE(asciiSingle.out.find("Total Score"), std::string::npos);
    EXPECT_NE(asciiSingle.out.find("Misdirection"), std::string::npos);
    EXPECT_NE(asciiSingle.out.find("State Graph"), std::string::npos);
    for (unsigned char ch : asciiSingle.out) {
        EXPECT_TRUE(ch < 0x80);
    }

    const CliResult bidirOk = invokeSolver({levelPath(), "--bidir", "--json"});
    EXPECT_EQ(bidirOk.code, 0);
    const Json bidirJson = parseJson(bidirOk.out);
    EXPECT_TRUE(bidirJson.at("solved").boolean);
    EXPECT_TRUE(bidirJson.at("bidirectional").boolean);

    const CliResult bidirBad =
        invokeSolver({levelPath(), "--bidir", "--astar"});
    EXPECT_EQ(bidirBad.code, 1);
    EXPECT_NE(bidirBad.err.find("--bidir"), std::string::npos);
}
