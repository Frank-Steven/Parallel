// SPDX-License-Identifier: MIT

#pragma once

#include "engine/rules.h"
#include "engine/world.h"

#include <string>
#include <vector>

namespace parallel {

    struct RenderOptions {
        bool color = false;
        /** 是否输出英文纯 ASCII 文案 */
        bool ascii = false;
        bool legend = true;
        /** 是否输出图例顶部的符号说明行；仅在 legend 开启时生效 */
        bool legendKey = true;
        bool hash = false;
        /** 是否输出地图本体 */
        bool showMap = true;
        /** 是否在图例下方列出传送带实例 */
        bool conveyorDetails = true;
        /** -1 表示全部地图；>= 0 时只渲染该 map index */
        int mapFilter = -1;
        /** 每个格子的字符宽度/行数；默认 1×1，--wide 为 5×3 */
        int cellWidth = 1;
        int cellHeight = 1;
    };

    /** 把一帧渲染成 ASCII 棋盘（可带 ANSI 颜色与图例） */
    std::string renderWorld(const RuleSet &rules, const World &world,
                            const RenderOptions &options = {});

    /** 每个实体槽位的配色；空表示不着色。TUI 侧栏/条件复用同一套颜色 */
    std::vector<std::string_view> entityColors(const RuleSet &rules);

} // namespace parallel
