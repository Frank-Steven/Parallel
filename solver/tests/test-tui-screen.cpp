// SPDX-License-Identifier: MIT

#include "cli/tui/screen.h"

#include "harness.h"

#include <string>
#include <vector>

using namespace parallel::tui;

namespace {

    bool has(const std::string &text, const std::string &needle) {
        return text.find(needle) != std::string::npos;
    }

} // namespace

TEST(tui_首帧整屏写出) {
    const std::vector<std::string> frame{"abc", "def"};
    const std::string update = buildFrameUpdate(nullptr, frame);
    EXPECT_TRUE(has(update, "\x1b[1;1Habc"));
    EXPECT_TRUE(has(update, "\x1b[2;1Hdef"));
    EXPECT_TRUE(has(update, "\x1b[?2026h"));
    EXPECT_TRUE(has(update, "\x1b[?2026l"));
    EXPECT_TRUE(update.find('\n') == std::string::npos);
}

TEST(tui_差量刷新只写变化行) {
    const std::vector<std::string> previous{"abc", "def", "ghi"};
    const std::vector<std::string> next{"abc", "dez", "ghi"};
    const std::string update = buildFrameUpdate(&previous, next);
    EXPECT_TRUE(has(update, "\x1b[2;1Hdez"));
    EXPECT_FALSE(has(update, "\x1b[1;1H"));
    EXPECT_FALSE(has(update, "\x1b[3;1H"));

    const std::vector<std::string> same{"abc", "def", "ghi"};
    EXPECT_TRUE(buildFrameUpdate(&previous, same).empty());
}

TEST(tui_帧校验拒绝非法行) {
    EXPECT_TRUE(validFrameLines({"abc", "def"}, 2));
    EXPECT_TRUE(validFrameLines({"abc"}, 2));
    EXPECT_FALSE(validFrameLines({"abc", "def"}, 1));
    EXPECT_FALSE(validFrameLines({"ab\nc"}, 2));
    EXPECT_FALSE(validFrameLines({"ab\rc"}, 2));
    EXPECT_FALSE(validFrameLines({""}, 1));
    EXPECT_FALSE(validFrameLines({"abc"}, -1));
}

TEST(tui_进入与退出序列) {
    const std::string enter(enterSequence());
    EXPECT_TRUE(has(enter, "\x1b[?1049h"));
    EXPECT_TRUE(has(enter, "\x1b[?7l"));
    EXPECT_TRUE(has(enter, "\x1b[?25l"));
    EXPECT_TRUE(has(enter, "\x1b[?1007l"));
    EXPECT_TRUE(has(enter, "\x1b[2J"));

    const std::string leave(leaveSequence());
    EXPECT_TRUE(has(leave, "\x1b[?1049l"));
    EXPECT_TRUE(has(leave, "\x1b[?7h"));
    EXPECT_TRUE(has(leave, "\x1b[?25h"));
    EXPECT_TRUE(has(leave, "\x1b[1G"));
    EXPECT_TRUE(leave.rfind("\x1b[1G", 0) == 0);
    EXPECT_FALSE(has(leave, "\x1b[3J"));
}
