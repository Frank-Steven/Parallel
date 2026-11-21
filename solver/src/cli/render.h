#pragma once

#include "engine/rules.h"
#include "engine/world.h"

#include <string>

namespace parallel {

    struct RenderOptions {
        bool color = false;
        bool legend = true;
        bool hash = false;
        /** -1 表示全部地图；>= 0 时只渲染该 map index */
        int mapFilter = -1;
    };

    /** 把一帧渲染成 ASCII 棋盘（可带 ANSI 颜色与图例） */
    std::string renderWorld(const RuleSet &rules, const World &world,
                            const RenderOptions &options = {});

} // namespace parallel
