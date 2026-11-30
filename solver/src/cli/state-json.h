// SPDX-License-Identifier: MIT

#pragma once

#include "engine/level.h"
#include "engine/rules.h"
#include "engine/world.h"

#include <string>

namespace parallel {

    struct StateJsonResult {
        std::string text;
    };

    /**
     * 把当前世界状态导出成可直接作为关卡文件打开的 JSON
     * @description 地图、静态装置与通关条件沿用原关卡；动态实体输出当前位置、
     *              朝向、开关锁存、切图、实体 cut 与 looped。
     */
    StateJsonResult levelStateJson(const LevelData &level,
                                   const RuleSet &rules, const World &world,
                                   bool looped);

} // namespace parallel
