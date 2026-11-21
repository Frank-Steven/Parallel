#pragma once

#include <string>
#include <string_view>
#include <vector>

namespace parallel::tui {

    /** 输入按键的语义；命令输入只用 ASCII 可打印字符 */
    enum class KeyKind {
        Char,
        Tab,
        BackTab,
        Enter,
        Escape,
        Backspace,
        ArrowUp,
        ArrowDown,
        ArrowLeft,
        ArrowRight,
        CtrlC,
        CtrlR,
        Unknown,
    };

    struct KeyEvent {
        KeyKind kind = KeyKind::Unknown;
        /** 仅 `Char` 有效：可打印 ASCII 字符 */
        char ch = 0;
    };

    /**
     * 把一段终端原始字节解码成按键事件
     * @description 支持可打印 ASCII、Tab/Shift-Tab、Enter、Backspace、Esc、
     *              方向键（CSI 与 SS3 两种形式）与 Ctrl-C；其它转义序列折叠成
     *              一个 `Unknown`，不会被误当成移动键。
     */
    std::vector<KeyEvent> decodeKeys(std::string_view bytes);

} // namespace parallel::tui
