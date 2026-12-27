// SPDX-License-Identifier: MIT

#include "engine/signals.h"

#include <cstdint>

namespace parallel {

    namespace {

        struct Cutter {
            const RuleSet &rules;
            World &world;
            uint64_t removed = 0;
            uint32_t cut = 0;

            void cutMap(int map) {
                if (map < 0)
                    return;
                if (((cut >> map) & 1) != 0)
                    return;
                cut |= uint32_t{1} << static_cast<uint32_t>(map);

                for (int slot : rules.dynamicSlots) {
                    if (((world.alive >> slot) & 1) == 0)
                        continue;
                    if (world.cell[slot].map == map)
                        cutEntity(slot);
                }

                const int parent = rules.parentOfMap(map);
                if (parent < 0)
                    return;
                // core 用旧状态的合并视图取父箱：刚加入 cutMaps 的地图仍可见
                if (world.visible(rules, parent))
                    cutEntity(parent);
            }

            void cutEntity(int slot) {
                if (((removed >> slot) & 1) != 0)
                    return;
                removed |= uint64_t{1} << static_cast<uint64_t>(slot);
                const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
                if (def.isParabox)
                    cutMap(def.targetMap);
            }
        };

    } // namespace

    bool cutClosedDoors(const RuleSet &rules, World &world,
                        uint64_t *openOut) {
        const uint64_t open = world.openDoors(rules);
        if (openOut != nullptr)
            *openOut = open;

        // 快路径：绝大多数回合没有动态实体站在门格上，直接返回
        bool anyOnDoor = false;
        for (int slot : rules.dynamicSlots) {
            if (!world.visible(rules, slot) || !canMove(rules, world, slot))
                continue;
            const int cid = rules.cellId(world.cell[slot]);
            if (cid >= 0 && rules.doorAtCell[static_cast<size_t>(cid)] != -1) {
                anyOnDoor = true;
                break;
            }
        }
        if (!anyOnDoor)
            return false;

        Cutter cutter{rules, world, 0, world.cut};

        for (int doorSlot : rules.doorSlots) {
            if (((open >> doorSlot) & 1) != 0)
                continue;
            const int doorMap = world.cell[doorSlot].map;
            if (doorMap < 0 || ((cutter.cut >> doorMap) & 1) != 0)
                continue;

            const Cell &doorCell = world.cell[doorSlot];
            for (int slot : rules.dynamicSlots) {
                if (!world.visible(rules, slot) || !canMove(rules, world, slot))
                    continue;
                if (world.cell[slot] == doorCell) {
                    cutter.cutEntity(slot);
                }
            }
        }

        if (cutter.removed == 0 && cutter.cut == world.cut)
            return false;

        world.alive &= ~cutter.removed;
        world.cut = cutter.cut;
        if (rules.hasKeys)
            world.syncLatchedKeys(rules);
        return true;
    }

} // namespace parallel
