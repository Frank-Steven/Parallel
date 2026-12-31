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

TEST(cli_analyze非最优解探索逃课与simulate选项) {
    // 1. 默认单关输出包含玩家探索与逃课审计，不含试玩模拟
    const CliResult single = invokeSolver({levelPath(), "--analyze"});
    EXPECT_EQ(single.code, 0);
    EXPECT_NE(single.out.find("玩家探索"), std::string::npos);
    EXPECT_NE(single.out.find("逃课审计"), std::string::npos);
    EXPECT_EQ(single.out.find("试玩模拟"), std::string::npos);

    // 2. 开启 --simulate --sim-runs 32 后单关输出含试玩模拟与首通
    const CliResult singleSim =
        invokeSolver({levelPath(), "--analyze", "--simulate", "--sim-runs", "32"});
    EXPECT_EQ(singleSim.code, 0);
    EXPECT_NE(singleSim.out.find("试玩模拟"), std::string::npos);
    EXPECT_NE(singleSim.out.find("首通"), std::string::npos);

    // 3. 批量表默认含试错与逃课列，开启 --simulate 后追加首通列
    const CliResult batch = invokeSolver(
        {repoPath("levels/1-1.json"), repoPath("levels/1-2.json"), "--analyze"});
    EXPECT_EQ(batch.code, 0);
    EXPECT_NE(batch.out.find("试错"), std::string::npos);
    EXPECT_NE(batch.out.find("逃课"), std::string::npos);
    EXPECT_EQ(batch.out.find("首通"), std::string::npos);

    const CliResult batchSim = invokeSolver(
        {repoPath("levels/1-1.json"), repoPath("levels/1-2.json"), "--analyze",
         "--simulate", "--sim-runs", "16"});
    EXPECT_EQ(batchSim.code, 0);
    EXPECT_NE(batchSim.out.find("首通"), std::string::npos);

    // 4. JSON 协议契约：默认省略 simulation，开启时输出完整 simulation 与 maxLiveSccSize
    const CliResult jsonDef = invokeSolver({levelPath(), "--analyze", "--json"});
    EXPECT_EQ(jsonDef.code, 0);
    const Json rDef = parseJson(jsonDef.out);
    EXPECT_TRUE(rDef.at("stateGraph").find("maxLiveSccSize") != nullptr);
    EXPECT_TRUE(rDef.at("playerExplore").at("analyzed").boolean);
    EXPECT_TRUE(rDef.at("cheeseAudit").at("analyzed").boolean);
    EXPECT_TRUE(rDef.find("simulation") == nullptr);

    const CliResult jsonSim = invokeSolver(
        {levelPath(), "--analyze", "--simulate", "--sim-runs", "16", "--json"});
    EXPECT_EQ(jsonSim.code, 0);
    const Json rSim = parseJson(jsonSim.out);
    EXPECT_TRUE(rSim.find("simulation") != nullptr);
    EXPECT_TRUE(rSim.at("simulation").at("ran").boolean);
    EXPECT_EQ(static_cast<int>(rSim.at("simulation").at("runs").number), 16);

    // 5. 错误参数校验
    const CliResult badSim = invokeSolver({levelPath(), "--simulate"});
    EXPECT_EQ(badSim.code, 1);
    EXPECT_NE(badSim.err.find("--simulate"), std::string::npos);

    const CliResult badSimRunsAlone =
        invokeSolver({levelPath(), "--sim-runs", "32"});
    EXPECT_EQ(badSimRunsAlone.code, 1);
    EXPECT_NE(badSimRunsAlone.err.find("--sim-runs"), std::string::npos);

    const CliResult badZero =
        invokeSolver({levelPath(), "--analyze", "--sim-runs", "0"});
    EXPECT_EQ(badZero.code, 1);
    EXPECT_NE(badZero.err.find("--sim-runs"), std::string::npos);

    const CliResult badLarge =
        invokeSolver({levelPath(), "--analyze", "--sim-runs", "9999"});
    EXPECT_EQ(badLarge.code, 1);
    EXPECT_NE(badLarge.err.find("--sim-runs"), std::string::npos);

    // 6. --ascii 纯 7-bit 检查（单关与批量均含 --simulate）
    const CliResult asciiSingle = invokeSolver(
        {levelPath(), "--analyze", "--simulate", "--sim-runs", "16", "--ascii"});
    EXPECT_EQ(asciiSingle.code, 0);
    for (unsigned char ch : asciiSingle.out)
        EXPECT_TRUE(ch < 0x80);

    const CliResult asciiBatch = invokeSolver(
        {repoPath("levels/1-1.json"), repoPath("levels/1-2.json"), "--analyze",
         "--simulate", "--sim-runs", "16", "--ascii"});
    EXPECT_EQ(asciiBatch.code, 0);
    for (unsigned char ch : asciiBatch.out)
        EXPECT_TRUE(ch < 0x80);
}

TEST(cli_analyze输出留白指数与无效赶路明细) {
    const std::string p11 = repoPath("levels/1-1.json");
    const std::string p12 = repoPath("levels/1-2.json");

    // 1. 单关中文与 ASCII 表格均展示留白/废区与无效赶路
    const CliResult singleCn = invokeSolver({p11, "--analyze"});
    EXPECT_EQ(singleCn.code, 0);
    EXPECT_NE(singleCn.out.find("留白"), std::string::npos);
    EXPECT_NE(singleCn.out.find("废区"), std::string::npos);
    EXPECT_NE(singleCn.out.find("无效赶路"), std::string::npos);

    const CliResult singleAscii = invokeSolver({p11, "--analyze", "--ascii"});
    EXPECT_EQ(singleAscii.code, 0);
    EXPECT_NE(singleAscii.out.find("breath"), std::string::npos);
    EXPECT_NE(singleAscii.out.find("deadZone"), std::string::npos);
    for (unsigned char ch : singleAscii.out)
        EXPECT_TRUE(ch < 0x80);

    // 2. 批量表格展示留白/废区列
    const CliResult batchCn = invokeSolver({p11, p12, "--analyze"});
    EXPECT_EQ(batchCn.code, 0);
    EXPECT_NE(batchCn.out.find("留白/废区"), std::string::npos);

    const CliResult batchAscii =
        invokeSolver({p11, p12, "--analyze", "--ascii"});
    EXPECT_EQ(batchAscii.code, 0);
    EXPECT_NE(batchAscii.out.find("Breath/Dead"), std::string::npos);
    for (unsigned char ch : batchAscii.out)
        EXPECT_TRUE(ch < 0x80);

    // 3. JSON 输出包含留白指数与细化赶路字段
    const CliResult jsonRes = invokeSolver({p11, "--analyze", "--json"});
    EXPECT_EQ(jsonRes.code, 0);
    const Json root = parseJson(jsonRes.out);
    const Json &space = root.at("space");
    EXPECT_TRUE(space.find("breathingCells") != nullptr);
    EXPECT_TRUE(space.find("deadPocketCells") != nullptr);
    EXPECT_TRUE(space.find("deadPocketCount") != nullptr);
    EXPECT_TRUE(space.find("whitespaceIndex") != nullptr);
    EXPECT_TRUE(space.find("deadPocketRatio") != nullptr);
    const Json &ted = root.at("tedium");
    EXPECT_TRUE(ted.find("tediousWalkSteps") != nullptr);
    EXPECT_TRUE(ted.find("phaseShiftWalkSteps") != nullptr);
    EXPECT_TRUE(ted.find("maxUnisonRun") != nullptr);
}

TEST(cli_analyze批量多线程与单线程结果逐项一致) {
    const std::vector<std::string> baseArgs = {
        repoPath("levels/1-1.json"),  repoPath("levels/1-2.json"),
        repoPath("levels/2-1.json"),  repoPath("levels/2-c1.json"),
        repoPath("levels/5-1.json"),  repoPath("levels/9-1.json"),
        "--analyze",                  "--simulate",
        "--sim-runs",                 "32",
        "--json",
    };

    std::vector<std::string> singleArgs = baseArgs;
    singleArgs.push_back("--threads");
    singleArgs.push_back("1");

    std::vector<std::string> multiArgs = baseArgs;
    multiArgs.push_back("--threads");
    multiArgs.push_back("4");

    const CliResult singleRes = invokeSolver(singleArgs);
    const CliResult multiRes = invokeSolver(multiArgs);
    EXPECT_EQ(singleRes.code, 0);
    EXPECT_EQ(multiRes.code, 0);
    EXPECT_TRUE(singleRes.err.empty());
    EXPECT_TRUE(multiRes.err.empty());

    const Json singleArr = parseJson(singleRes.out);
    const Json multiArr = parseJson(multiRes.out);
    EXPECT_EQ(singleArr.array.size(), size_t{6});
    EXPECT_EQ(multiArr.array.size(), size_t{6});

    for (size_t i = 0; i < singleArr.array.size(); ++i) {
        const Json &a = singleArr.array[i];
        const Json &b = multiArr.array[i];
        EXPECT_EQ(a.at("level").string, b.at("level").string);
        EXPECT_EQ(a.at("length").number, b.at("length").number);
        EXPECT_EQ(a.at("bfsVisited").number, b.at("bfsVisited").number);
        EXPECT_EQ(a.at("score").at("total").number,
                  b.at("score").at("total").number);
        EXPECT_EQ(a.at("misdirection").at("score").number,
                  b.at("misdirection").at("score").number);
        EXPECT_EQ(a.at("dag").at("solutions").number,
                  b.at("dag").at("solutions").number);
        EXPECT_EQ(a.at("space").at("whitespaceIndex").number,
                  b.at("space").at("whitespaceIndex").number);
        EXPECT_EQ(a.at("stateGraph").at("totalStates").number,
                  b.at("stateGraph").at("totalStates").number);
        EXPECT_EQ(a.at("playerExplore").at("expanded").number,
                  b.at("playerExplore").at("expanded").number);
        EXPECT_EQ(a.at("simulation").at("solvedRuns").number,
                  b.at("simulation").at("solvedRuns").number);
    }
}

TEST(cli_export_graph写入psg二进制并校验互斥) {
    const std::string outFile =
        (std::filesystem::temp_directory_path() / "parallel_test_1_1.psg")
            .string();
    std::error_code ec;
    std::filesystem::remove(outFile, ec);

    const CliResult ok = invokeSolver({
        repoPath("levels/1-1.json"),
        "--export-graph",
        "--max-graph-states",
        "1000",
        "--dead-depth",
        "1",
        "--no-layout",
        "--out",
        outFile,
    });
    EXPECT_EQ(ok.code, 0);
    EXPECT_TRUE(ok.err.empty());

    const std::string bytes = readTextFile(outFile);
    std::filesystem::remove(outFile, ec);
    EXPECT_TRUE(bytes.size() > 8);
    EXPECT_EQ(bytes.substr(0, 4), std::string("PSG1"));

    const CliResult missingMain = invokeSolver({
        repoPath("levels/1-1.json"),
        "--max-graph-states",
        "10",
    });
    EXPECT_NE(missingMain.code, 0);

    const CliResult conflictAnalyze = invokeSolver({
        repoPath("levels/1-1.json"),
        "--export-graph",
        "--analyze",
    });
    EXPECT_NE(conflictAnalyze.code, 0);

    const CliResult twoFiles = invokeSolver({
        repoPath("levels/1-1.json"),
        repoPath("levels/1-2.json"),
        "--export-graph",
    });
    EXPECT_NE(twoFiles.code, 0);
}
