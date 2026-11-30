// SPDX-License-Identifier: MIT

#pragma once

#include <string_view>

namespace parallel {

    enum class ColorMode {
        Auto,
        Always,
        Never,
    };

    bool parseColorMode(std::string_view name, ColorMode &out);

    bool stdoutIsTty();
    bool stdinIsTty();
    /** auto 只在 stdout 是 TTY 时启用颜色 */
    bool useColor(ColorMode mode);

    /** Windows 下尝试开启 ANSI 虚拟终端处理；POSIX 无操作 */
    void prepareTerminal();

} // namespace parallel
