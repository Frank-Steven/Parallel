// SPDX-License-Identifier: MIT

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
        /** 单次搜索墙钟超时（秒，<= 0 表示不限制） */
        double timeoutSeconds = 0.0;
        /** --replay：进入 TUI 后自动播放解；--step：每步等待 Enter/空格 */
        bool replay = false;
        bool step = false;
        bool astar = false;
        bool astarSafe = false;
        double weight = 1.0;
    };

    /** 进入 TUI 游玩循环；返回进程退出码 */
    int runTui(const RuleSet &rules, const AppOptions &options);

} // namespace parallel::tui
