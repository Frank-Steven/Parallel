// SPDX-License-Identifier: MIT

#pragma once

#include <string>
#include <string_view>
#include <vector>

namespace parallel::tui {

    /** 输入按键的语义；命令输入只用 ASCII 可打印字符 */
    enum class KeyKind {
        Char,
        Ctrl,
        Tab,
        BackTab,
        Enter,
        Escape,
        Backspace,
        ArrowUp,
        ArrowDown,
        ArrowLeft,
        ArrowRight,
        Unknown,
    };

    struct KeyEvent {
        KeyKind kind = KeyKind::Unknown;
        /** `Char`：可打印 ASCII；`Ctrl`：被按下的字母或 '/' */
        char ch = 0;
    };

    /**
     * 把终端字符码映射成一个按键事件
     * @description 覆盖 POSIX 原始字节与 Windows 控制台 `UnicodeChar` 共有的
     *              可映射码位：0x01-0x1a 为 Ctrl+A..Z，0x1f 为 Ctrl+/，
     *              0x7f 与 0x08 为退格，0x20-0x7e 为可打印字符。
     *              0x09、0x0a 与 0x0d 也落在 Ctrl 区间内，需要区分 Tab 与 Enter
     *              的调用方必须先自行判断。
     * @param code 终端字符码
     * @param event 成功时写入按键事件；失败时不修改
     * @returns 是否映射成功
     */
    bool decodeCharCode(unsigned code, KeyEvent &event);

    /**
     * 把一段终端原始字节解码成按键事件
     * @description 支持可打印 ASCII、Tab/Shift-Tab、Enter、Backspace、Esc、
     *              方向键（CSI 与 SS3 两种形式）与 Ctrl 组合键；其它转义序列
     *              折叠成一个 `Unknown`，不会被误当成移动键。
     */
    std::vector<KeyEvent> decodeKeys(std::string_view bytes);

} // namespace parallel::tui
