// SPDX-License-Identifier: MIT

#include "cli/tui/hint.h"

#include "harness.h"
#include "test-util.h"

#include <chrono>
#include <string>
#include <thread>

using namespace parallel;
using namespace parallel::tui;

namespace {

    HintService::Snapshot waitForResult(HintService &hint) {
        HintService::Snapshot snapshot;
        for (int attempt = 0; attempt < 2000; ++attempt) {
            snapshot = hint.snapshot();
            if (snapshot.state != HintService::State::Thinking)
                break;
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
        return snapshot;
    }

} // namespace

TEST(tui_后台提示服务) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-5.json");
    const World world = World::initial(rules);
    HintService hint(rules, 40, 200000);
    hint.request(world, debugStateHash(rules, world));

    const HintService::Snapshot snapshot = waitForResult(hint);
    EXPECT_TRUE(snapshot.state == HintService::State::Solved);
    EXPECT_EQ(snapshot.length, 3);
    EXPECT_FALSE(snapshot.moves.empty());
    EXPECT_EQ(snapshot.hash, debugStateHash(rules, world));
    hint.stop();
}

TEST(tui_后台提示取最新请求) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-5.json");
    const World world = World::initial(rules);
    HintService hint(rules, 40, 200000);
    hint.request(world, "stale");
    hint.request(world, "latest");

    const HintService::Snapshot snapshot = waitForResult(hint);
    EXPECT_TRUE(snapshot.state == HintService::State::Solved);
    EXPECT_EQ(snapshot.hash, std::string("latest"));
    hint.stop();
}

TEST(tui_后台提示命中缓存) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/5-5.json");
    const World world = World::initial(rules);
    const std::string hash = debugStateHash(rules, world);
    HintService hint(rules, 40, 200000);
    hint.request(world, hash);
    const HintService::Snapshot first = waitForResult(hint);
    EXPECT_TRUE(first.state == HintService::State::Solved);
    EXPECT_FALSE(first.moves.empty());

    hint.request(world, hash);
    const HintService::Snapshot cached = hint.snapshot();
    EXPECT_TRUE(cached.state == HintService::State::Solved);
    EXPECT_EQ(cached.length, first.length);
    EXPECT_EQ(cached.moves, first.moves);
    EXPECT_EQ(cached.hash, hash);
    hint.stop();
}

TEST(tui_后台提示超时映射为受限) {
    const RuleSet rules = loadRepoRules("solver/tests/fixtures/legacy-levels/1-1.json");
    const World world = World::initial(rules);
    const std::string hash = debugStateHash(rules, world);
    HintService hint(rules, 40, 200000, 1e-12);
    hint.request(world, hash);

    const HintService::Snapshot snapshot = waitForResult(hint);
    EXPECT_TRUE(snapshot.state == HintService::State::Limited);
    EXPECT_EQ(snapshot.hash, hash);
    hint.stop();
}
