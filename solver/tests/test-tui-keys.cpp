#include "cli/tui/keys.h"

#include "harness.h"

#include <string>
#include <vector>

using namespace parallel::tui;

TEST(tui_按键解码可打印字符) {
    const std::vector<KeyEvent> events = decodeKeys("az:? 1");
    EXPECT_EQ(events.size(), size_t{6});
    EXPECT_TRUE(events[0].kind == KeyKind::Char);
    EXPECT_TRUE(events[0].ch == 'a');
    EXPECT_TRUE(events[1].kind == KeyKind::Char);
    EXPECT_TRUE(events[1].ch == 'z');
    EXPECT_TRUE(events[2].ch == ':');
    EXPECT_TRUE(events[3].ch == '?');
    EXPECT_TRUE(events[4].ch == ' ');
    EXPECT_TRUE(events[5].ch == '1');
}

TEST(tui_按键解码控制键) {
    const std::vector<KeyEvent> events = decodeKeys("\t\r\x7f\x03\x12");
    EXPECT_EQ(events.size(), size_t{5});
    EXPECT_TRUE(events[0].kind == KeyKind::Tab);
    EXPECT_TRUE(events[1].kind == KeyKind::Enter);
    EXPECT_TRUE(events[2].kind == KeyKind::Backspace);
    EXPECT_TRUE(events[3].kind == KeyKind::Ctrl);
    EXPECT_TRUE(events[3].ch == 'c');
    EXPECT_TRUE(events[4].kind == KeyKind::Ctrl);
    EXPECT_TRUE(events[4].ch == 'r');
}

TEST(tui_按键解码Emacs控制键) {
    const std::vector<KeyEvent> events = decodeKeys("\x10\x0e\x02\x06\x07\x18\x1f");
    EXPECT_EQ(events.size(), size_t{7});
    EXPECT_TRUE(events[0].kind == KeyKind::Ctrl && events[0].ch == 'p');
    EXPECT_TRUE(events[1].kind == KeyKind::Ctrl && events[1].ch == 'n');
    EXPECT_TRUE(events[2].kind == KeyKind::Ctrl && events[2].ch == 'b');
    EXPECT_TRUE(events[3].kind == KeyKind::Ctrl && events[3].ch == 'f');
    EXPECT_TRUE(events[4].kind == KeyKind::Ctrl && events[4].ch == 'g');
    EXPECT_TRUE(events[5].kind == KeyKind::Ctrl && events[5].ch == 'x');
    EXPECT_TRUE(events[6].kind == KeyKind::Ctrl && events[6].ch == '/');
}

TEST(tui_按键解码方向键与ShiftTab) {
    const std::vector<KeyEvent> csi = decodeKeys("\x1b[A\x1b[B\x1b[C\x1b[D");
    EXPECT_EQ(csi.size(), size_t{4});
    EXPECT_TRUE(csi[0].kind == KeyKind::ArrowUp);
    EXPECT_TRUE(csi[1].kind == KeyKind::ArrowDown);
    EXPECT_TRUE(csi[2].kind == KeyKind::ArrowRight);
    EXPECT_TRUE(csi[3].kind == KeyKind::ArrowLeft);

    const std::vector<KeyEvent> ss3 = decodeKeys("\x1bOA\x1bOD");
    EXPECT_EQ(ss3.size(), size_t{2});
    EXPECT_TRUE(ss3[0].kind == KeyKind::ArrowUp);
    EXPECT_TRUE(ss3[1].kind == KeyKind::ArrowLeft);

    const std::vector<KeyEvent> backTab = decodeKeys("\x1b[Z");
    EXPECT_EQ(backTab.size(), size_t{1});
    EXPECT_TRUE(backTab[0].kind == KeyKind::BackTab);
}

TEST(tui_按键解码Esc与未知序列) {
    const std::vector<KeyEvent> escape = decodeKeys("\x1b");
    EXPECT_EQ(escape.size(), size_t{1});
    EXPECT_TRUE(escape[0].kind == KeyKind::Escape);

    const std::vector<KeyEvent> modified = decodeKeys("\x1b[1;5A");
    EXPECT_EQ(modified.size(), size_t{1});
    EXPECT_TRUE(modified[0].kind == KeyKind::Unknown);

    const std::vector<KeyEvent> incomplete = decodeKeys("\x1b[");
    EXPECT_EQ(incomplete.size(), size_t{1});
    EXPECT_TRUE(incomplete[0].kind == KeyKind::Unknown);

    const std::vector<KeyEvent> nonAscii = decodeKeys("\xe4\xbd\xa0");
    EXPECT_EQ(nonAscii.size(), size_t{3});
    EXPECT_TRUE(nonAscii[0].kind == KeyKind::Unknown);
}
