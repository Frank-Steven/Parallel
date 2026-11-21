#pragma once

#include "cli/notation.h"
#include "engine/rules.h"

#include <cstddef>
#include <string>

namespace parallel::tui {

    struct AppOptions {
        std::string levelName;
        Notation notation = Notation::Wasd;
        bool ascii = false;
        bool color = false;
        bool wide = false;
        int maxDepth = 40;
        std::size_t maxStates = 2000000;
    };

    /** 进入 TUI 游玩循环；返回进程退出码 */
    int runTui(const RuleSet &rules, const AppOptions &options);

} // namespace parallel::tui
