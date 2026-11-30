// SPDX-License-Identifier: MIT

#pragma once

#include "engine/rules.h"
#include "engine/world.h"

namespace parallel {

    /**
     * 把落在关门格里的可移动实体切开
     * @description 门的开合按当前本源推导，因此这一步是纯函数；切到真 parabox 会切它的
     * target map，切 map 会删掉该图的动态实体并切父箱。返回是否发生变化。
     */
    bool cutClosedDoors(const RuleSet &rules, World &world,
                        uint64_t *openOut = nullptr);

} // namespace parallel
