// SPDX-License-Identifier: MIT

#include "cli/terminal.h"

#include <cstdio>

#ifdef _WIN32
#include <io.h>
#include <windows.h>
#else
#include <unistd.h>
#endif

namespace parallel {

    bool parseColorMode(std::string_view name, ColorMode &out) {
        if (name == "auto") {
            out = ColorMode::Auto;
        } else if (name == "always") {
            out = ColorMode::Always;
        } else if (name == "never") {
            out = ColorMode::Never;
        } else {
            return false;
        }
        return true;
    }

    bool stdoutIsTty() {
#ifdef _WIN32
        return _isatty(_fileno(stdout)) != 0;
#else
        return isatty(STDOUT_FILENO) != 0;
#endif
    }

    bool stdinIsTty() {
#ifdef _WIN32
        return _isatty(_fileno(stdin)) != 0;
#else
        return isatty(STDIN_FILENO) != 0;
#endif
    }

    bool useColor(ColorMode mode) {
        switch (mode) {
        case ColorMode::Always:
            return true;
        case ColorMode::Never:
            return false;
        case ColorMode::Auto:
            return stdoutIsTty();
        }
        return false;
    }

    void prepareTerminal() {
#ifdef _WIN32
        HANDLE handle = GetStdHandle(STD_OUTPUT_HANDLE);
        if (handle == INVALID_HANDLE_VALUE)
            return;
        DWORD mode = 0;
        if (!GetConsoleMode(handle, &mode))
            return;
        mode |= ENABLE_VIRTUAL_TERMINAL_PROCESSING;
        SetConsoleMode(handle, mode);
#endif
    }

} // namespace parallel
