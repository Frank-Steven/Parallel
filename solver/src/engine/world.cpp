// SPDX-License-Identifier: MIT

#include "engine/world.h"

#include <algorithm>
#include <cassert>
#include <string>
#include <vector>

namespace parallel {

    namespace {

        constexpr uint64_t maskBits(int width) {
            return width >= 64 ? ~uint64_t{0} : ((uint64_t{1} << width) - 1);
        }

        void writeBits(uint64_t *words, int offset, int width, uint64_t value) {
            const int word = offset >> 6;
            const int shift = offset & 63;
            const uint64_t mask = maskBits(width);
            words[word] |= (value & mask) << shift;
            if (shift + width > 64) {
                words[word + 1] |= (value & mask) >> (64 - shift);
            }
        }

        uint64_t readBits(const uint64_t *words, int offset, int width) {
            const int word = offset >> 6;
            const int shift = offset & 63;
            uint64_t value = words[word] >> shift;
            if (shift + width > 64) {
                value |= words[word + 1] << (64 - shift);
            }
            return value & maskBits(width);
        }

    } // namespace

    Cell stepCell(const Cell &cell, Direction direction) {
        const Delta d = delta(direction);
        return Cell{cell.map, static_cast<int16_t>(cell.x + d.x),
                    static_cast<int16_t>(cell.y + d.y)};
    }

    World World::initial(const RuleSet &rules) {
        World world;
        for (int slot = 0; slot < rules.entityCount; ++slot) {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            world.cell[slot] = def.home;
            world.orient[slot] = def.orientation.index;
        }
        world.alive = rules.initialAlive;
        world.latch = rules.initialLatch;
        world.cut = rules.initialCut;
        world.syncLatchedKeys(rules);
        return world;
    }

    bool World::visible(const RuleSet &rules, int slot) const {
        if (slot < 0 || slot >= rules.entityCount)
            return false;
        if (((alive >> slot) & 1) == 0)
            return false;
        const int map = cell[slot].map;
        if (map < 0 || map >= static_cast<int>(rules.maps.size()))
            return false;
        return cut == 0 || ((cut >> map) & 1) == 0;
    }

    void World::syncLatchedKeys(const RuleSet &rules) {
        latchedKeys = 0;
        if (rules.keyholeSlots.empty() || rules.keySlots.empty())
            return;
        for (int keyholeSlot : rules.keyholeSlots) {
            if (!visible(rules, keyholeSlot))
                continue;
            const EntityDef &keyhole =
                rules.entities[static_cast<size_t>(keyholeSlot)];
            const int keySlot = keyhole.keySlot;
            if (keySlot < 0 || !visible(rules, keySlot))
                continue;
            if (cell[keySlot].map == cell[keyholeSlot].map &&
                cell[keySlot].x == cell[keyholeSlot].x &&
                cell[keySlot].y == cell[keyholeSlot].y) {
                latchedKeys |= uint64_t{1} << static_cast<uint64_t>(keySlot);
            }
        }
    }

    bool World::keyholeActive(const RuleSet &rules, int keyholeSlot) const {
        if (!visible(rules, keyholeSlot))
            return false;
        const EntityDef &keyhole =
            rules.entities[static_cast<size_t>(keyholeSlot)];
        const int keySlot = keyhole.keySlot;
        if (keySlot < 0 || !visible(rules, keySlot))
            return false;
        return cell[keySlot].map == cell[keyholeSlot].map &&
               cell[keySlot].x == cell[keyholeSlot].x &&
               cell[keySlot].y == cell[keyholeSlot].y;
    }

    namespace {

        uint64_t activeSignalMask(const RuleSet &rules, const World &world) {
            uint64_t active = 0;
            for (int slot : rules.sourceSlots) {
                if (!world.visible(rules, slot))
                    continue;
                const EntityDef &def =
                    rules.entities[static_cast<size_t>(slot)];
                bool on = false;
                if (def.isSwitch) {
                    on = ((world.latch >> slot) & 1) != 0;
                } else if (def.isKeyhole) {
                    on = world.keyholeActive(rules, slot);
                } else {
                    // 压力板：格上有可移动（未锁存）的实体（先用 64 位 Cell 相等短路，再判可见与可动）
                    const Cell &plateCell = world.cell[slot];
                    for (int dyn : rules.dynamicSlots) {
                        if (!(world.cell[dyn] == plateCell))
                            continue;
                        if (world.visible(rules, dyn) &&
                            canMove(rules, world, dyn)) {
                            on = true;
                            break;
                        }
                    }
                }
                if (on)
                    active |= uint64_t{1} << static_cast<uint64_t>(slot);
            }
            return active;
        }

    } // namespace

    uint64_t World::openDoors(const RuleSet &rules) const {
        const uint64_t active = activeSignalMask(rules, *this);

        uint64_t open = 0;
        for (int slot : rules.doorSlots) {
            if (!visible(rules, slot))
                continue;
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if (!def.hasSignals) {
                open |= uint64_t{1} << static_cast<uint64_t>(slot);
                continue;
            }
            const uint64_t hit = active & def.signalMask;
            const bool on =
                def.signalAll ? (!def.hasInvalidSignal && hit == def.signalMask)
                              : (hit != 0);
            if (on)
                open |= uint64_t{1} << static_cast<uint64_t>(slot);
        }
        return open;
    }

    uint64_t World::litLamps(const RuleSet &rules) const {
        const uint64_t active = activeSignalMask(rules, *this);

        uint64_t lit = 0;
        for (int slot : rules.lampSlots) {
            if (!visible(rules, slot))
                continue;
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if (!def.hasSignals) {
                lit |= uint64_t{1} << static_cast<uint64_t>(slot);
                continue;
            }
            const uint64_t hit = active & def.signalMask;
            const bool on =
                def.signalAll ? (!def.hasInvalidSignal && hit == def.signalMask)
                              : (hit != 0);
            if (on)
                lit |= uint64_t{1} << static_cast<uint64_t>(slot);
        }
        return lit;
    }

    Key packKey(const RuleSet &rules, const World &world) {
        Key key;
        const KeyLayout &layout = rules.layout;
        // 单字关卡直接累加到一个 64 位字，避免 writeBits 的跨字检查
        if (layout.wordCount == 1) {
            uint64_t word = 0;
            uint64_t visibleMask = 0;
            const uint64_t cellMask =
                (uint64_t{1} << layout.cellBits) - 1;
            int offset = layout.cellBase;
            for (int slot : rules.dynamicSlots) {
                const bool visible = world.visible(rules, slot);
                if (visible)
                    visibleMask |= uint64_t{1} << static_cast<uint64_t>(slot);
                const uint64_t value =
                    visible ? static_cast<uint64_t>(rules.cellId(world.cell[slot]))
                            : 0;
                word |= (value & cellMask) << offset;
                offset += layout.cellBits;
            }
            offset = layout.orientBase;
            for (int slot : rules.playerSlots) {
                const bool visible =
                    ((visibleMask >> slot) & 1) != 0;
                word |= (visible ? uint64_t{world.orient[slot]} : 0) << offset;
                offset += 3;
            }
            offset = layout.latchBase;
            for (int slot : rules.switchSlots) {
                const bool visible = world.visible(rules, slot);
                const uint64_t value =
                    visible && ((world.latch >> slot) & 1) != 0 ? 1 : 0;
                word |= value << offset;
                ++offset;
            }
            offset = layout.cutBase;
            for (size_t map = 0; map < rules.maps.size(); ++map) {
                word |= static_cast<uint64_t>(
                            (world.cut >> static_cast<uint32_t>(map)) & 1)
                        << offset;
                ++offset;
            }
            offset = layout.aliveBase;
            for (int slot : rules.dynamicSlots) {
                word |= ((visibleMask >> slot) & 1) << offset;
                ++offset;
            }
            key.words[0] = word;
            return key;
        }
#if defined(__SIZEOF_INT128__)
        if (layout.wordCount == 2) {
            __extension__ using u128 = unsigned __int128;
            u128 bits = 0;
            uint64_t visibleMask = 0;
            const uint64_t cellMask =
                (uint64_t{1} << layout.cellBits) - 1;
            int offset = layout.cellBase;
            for (int slot : rules.dynamicSlots) {
                const bool visible = world.visible(rules, slot);
                if (visible)
                    visibleMask |= uint64_t{1} << static_cast<uint64_t>(slot);
                const uint64_t value =
                    visible ? static_cast<uint64_t>(rules.cellId(world.cell[slot]))
                            : 0;
                bits |= static_cast<u128>(value & cellMask) << offset;
                offset += layout.cellBits;
            }
            offset = layout.orientBase;
            for (int slot : rules.playerSlots) {
                const bool visible = ((visibleMask >> slot) & 1) != 0;
                bits |= static_cast<u128>(
                            visible ? uint64_t{world.orient[slot]} : 0)
                        << offset;
                offset += 3;
            }
            offset = layout.latchBase;
            for (int slot : rules.switchSlots) {
                const bool visible = world.visible(rules, slot);
                const uint64_t value =
                    visible && ((world.latch >> slot) & 1) != 0 ? 1 : 0;
                bits |= static_cast<u128>(value) << offset;
                ++offset;
            }
            offset = layout.cutBase;
            for (size_t map = 0; map < rules.maps.size(); ++map) {
                bits |= static_cast<u128>(
                            (world.cut >> static_cast<uint32_t>(map)) & 1)
                        << offset;
                ++offset;
            }
            offset = layout.aliveBase;
            for (int slot : rules.dynamicSlots) {
                bits |= static_cast<u128>((visibleMask >> slot) & 1) << offset;
                ++offset;
            }
            key.words[0] = static_cast<uint64_t>(bits);
            key.words[1] = static_cast<uint64_t>(bits >> 64);
            return key;
        }
#endif

        int offset = layout.cellBase;
        for (int slot : rules.dynamicSlots) {
            const bool visible = world.visible(rules, slot);
            const uint64_t value =
                visible ? static_cast<uint64_t>(rules.cellId(world.cell[slot]))
                        : 0;
            writeBits(key.words, offset, layout.cellBits, value);
            offset += layout.cellBits;
        }
        offset = layout.orientBase;
        for (int slot : rules.playerSlots) {
            const bool visible = world.visible(rules, slot);
            writeBits(key.words, offset, 3,
                      visible ? world.orient[slot] : uint64_t{0});
            offset += 3;
        }
        offset = layout.latchBase;
        for (int slot : rules.switchSlots) {
            const bool visible = world.visible(rules, slot);
            const uint64_t value =
                visible && ((world.latch >> slot) & 1) != 0 ? 1 : 0;
            writeBits(key.words, offset, 1, value);
            offset += 1;
        }
        offset = layout.cutBase;
        for (size_t map = 0; map < rules.maps.size(); ++map) {
            writeBits(key.words, offset, 1,
                      (world.cut >> static_cast<uint32_t>(map)) & 1);
            offset += 1;
        }
        offset = layout.aliveBase;
        for (int slot : rules.dynamicSlots) {
            writeBits(key.words, offset, 1, world.visible(rules, slot) ? 1 : 0);
            offset += 1;
        }
        return key;
    }

    void unpackKeyInto(const RuleSet &rules, const Key &key, World &world) {
        const KeyLayout &layout = rules.layout;
        uint64_t alive = rules.staticAliveMask;
        if (layout.wordCount == 1) {
            // 单字关卡直接读一个 64 位字，跳过 readBits 的跨字检查
            const uint64_t word = key.words[0];
            int offset = layout.aliveBase;
            for (int slot : rules.dynamicSlots) {
                if (((word >> offset) & 1) != 0)
                    alive |= uint64_t{1} << static_cast<uint64_t>(slot);
                ++offset;
            }
            world.alive = alive;

            const uint64_t cellMask =
                (uint64_t{1} << layout.cellBits) - 1;
            offset = layout.cellBase;
            for (int slot : rules.dynamicSlots) {
                const int id =
                    static_cast<int>((word >> offset) & cellMask);
                offset += layout.cellBits;
                if (((alive >> slot) & 1) != 0)
                    world.cell[slot] = rules.cellAt(id);
                else
                    world.cell[slot] =
                        rules.entities[static_cast<size_t>(slot)].home;
            }

            offset = layout.orientBase;
            for (int slot : rules.playerSlots) {
                world.orient[slot] =
                    static_cast<uint8_t>((word >> offset) & 7);
                offset += 3;
            }

            world.latch = 0;
            offset = layout.latchBase;
            for (int slot : rules.switchSlots) {
                if (((word >> offset) & 1) != 0)
                    world.latch |= uint64_t{1} << static_cast<uint64_t>(slot);
                ++offset;
            }

            world.cut = 0;
            offset = layout.cutBase;
            for (size_t map = 0; map < rules.maps.size(); ++map) {
                if (((word >> offset) & 1) != 0)
                    world.cut |= uint32_t{1} << static_cast<uint32_t>(map);
                ++offset;
            }
            if (rules.hasKeys)
                world.syncLatchedKeys(rules);
            else
                world.latchedKeys = 0;
            return;
        }
#if defined(__SIZEOF_INT128__)
        if (layout.wordCount == 2) {
            __extension__ using u128 = unsigned __int128;
            const u128 bits = static_cast<u128>(key.words[0]) |
                              (static_cast<u128>(key.words[1]) << 64);
            int offset = layout.aliveBase;
            for (int slot : rules.dynamicSlots) {
                if ((static_cast<uint64_t>(bits >> offset) & 1) != 0)
                    alive |= uint64_t{1} << static_cast<uint64_t>(slot);
                ++offset;
            }
            world.alive = alive;

            const uint64_t cellMask =
                (uint64_t{1} << layout.cellBits) - 1;
            offset = layout.cellBase;
            for (int slot : rules.dynamicSlots) {
                const int id = static_cast<int>(
                    static_cast<uint64_t>(bits >> offset) & cellMask);
                offset += layout.cellBits;
                if (((alive >> slot) & 1) != 0)
                    world.cell[slot] = rules.cellAt(id);
                else
                    world.cell[slot] =
                        rules.entities[static_cast<size_t>(slot)].home;
            }

            offset = layout.orientBase;
            for (int slot : rules.playerSlots) {
                world.orient[slot] =
                    static_cast<uint8_t>(static_cast<uint64_t>(bits >> offset) & 7);
                offset += 3;
            }

            world.latch = 0;
            offset = layout.latchBase;
            for (int slot : rules.switchSlots) {
                if ((static_cast<uint64_t>(bits >> offset) & 1) != 0)
                    world.latch |= uint64_t{1} << static_cast<uint64_t>(slot);
                ++offset;
            }

            world.cut = 0;
            offset = layout.cutBase;
            for (size_t map = 0; map < rules.maps.size(); ++map) {
                if ((static_cast<uint64_t>(bits >> offset) & 1) != 0)
                    world.cut |= uint32_t{1} << static_cast<uint32_t>(map);
                ++offset;
            }
            if (rules.hasKeys)
                world.syncLatchedKeys(rules);
            else
                world.latchedKeys = 0;
            return;
        }
#endif

        int offset = layout.aliveBase;
        for (int slot : rules.dynamicSlots) {
            if (readBits(key.words, offset, 1) != 0) {
                alive |= uint64_t{1} << static_cast<uint64_t>(slot);
            }
            offset += 1;
        }
        world.alive = alive;

        offset = layout.cellBase;
        for (int slot : rules.dynamicSlots) {
            const int id = static_cast<int>(
                readBits(key.words, offset, layout.cellBits));
            offset += layout.cellBits;
            if (((alive >> slot) & 1) != 0) {
                world.cell[slot] = rules.cellAt(id);
            } else {
                world.cell[slot] =
                    rules.entities[static_cast<size_t>(slot)].home;
            }
        }

        offset = layout.orientBase;
        for (int slot : rules.playerSlots) {
            world.orient[slot] =
                static_cast<uint8_t>(readBits(key.words, offset, 3));
            offset += 3;
        }

        world.latch = 0;
        offset = layout.latchBase;
        for (int slot : rules.switchSlots) {
            if (readBits(key.words, offset, 1) != 0) {
                world.latch |= uint64_t{1} << static_cast<uint64_t>(slot);
            }
            offset += 1;
        }

        world.cut = 0;
        offset = layout.cutBase;
        for (size_t map = 0; map < rules.maps.size(); ++map) {
            if (readBits(key.words, offset, 1) != 0) {
                world.cut |= uint32_t{1} << static_cast<uint32_t>(map);
            }
            offset += 1;
        }

        if (rules.hasKeys)
            world.syncLatchedKeys(rules);
        else
            world.latchedKeys = 0;
    }

    void unpackKey(const RuleSet &rules, const Key &key, World &world) {
        for (int slot = 0; slot < rules.entityCount; ++slot) {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            world.cell[slot] = def.home;
            world.orient[slot] = def.orientation.index;
        }
        unpackKeyInto(rules, key, world);
    }

    void canonicalizeBoxSymmetry(const RuleSet &rules, World &world) {
        const size_t count = rules.boxSymmetrySlots.size();
        if (count < 2)
            return;

        struct BoxState {
            Cell cell;
            bool alive = false;
        };
        BoxState states[kMaxEntities];

        // 地图按 offset 递增排列，比较 (map, y, x) 等价于比较全局格 id
        const auto before = [](const BoxState &a, const BoxState &b) {
            if (a.alive != b.alive)
                return a.alive;
            if (a.cell.map != b.cell.map)
                return a.cell.map < b.cell.map;
            if (a.cell.y != b.cell.y)
                return a.cell.y < b.cell.y;
            return a.cell.x < b.cell.x;
        };

        bool ordered = true;
        for (size_t i = 0; i < count; ++i) {
            const int slot = rules.boxSymmetrySlots[i];
            const bool alive =
                ((world.alive >> static_cast<uint64_t>(slot)) & 1) != 0;
            states[i] = BoxState{world.cell[slot], alive};
            if (i > 0 && before(states[i], states[i - 1]))
                ordered = false;
        }
        if (ordered)
            return;

        // 组内箱子通常只有 2–4 个，插入排序比 std::sort 更省
        for (size_t i = 1; i < count; ++i) {
            const BoxState key = states[i];
            size_t j = i;
            while (j > 0 && before(key, states[j - 1])) {
                states[j] = states[j - 1];
                --j;
            }
            states[j] = key;
        }
        uint64_t alive = world.alive;
        for (size_t i = 0; i < count; ++i) {
            const int slot = rules.boxSymmetrySlots[i];
            const uint64_t bit = uint64_t{1} << static_cast<uint64_t>(slot);
            world.cell[slot] = states[i].cell;
            if (states[i].alive)
                alive |= bit;
            else
                alive &= ~bit;
        }
        world.alive = alive;
    }

    uint64_t hashKey(const Key &key, int wordCount) {
        uint64_t hash = mix64(key.words[0]);
        for (int i = 1; i < wordCount; ++i) {
            hash = mix64(hash ^ (key.words[i] + 0x9e3779b97f4a7c15ull));
        }
        return hash;
    }

    std::string debugStateHash(const RuleSet &rules, const World &world) {
        std::vector<std::string> parts;
        parts.reserve(static_cast<size_t>(rules.entityCount) * 2 + 4);
        for (int slot : rules.dynamicSlots) {
            if (!world.visible(rules, slot))
                continue;
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            const Cell &cell = world.cell[slot];
            parts.push_back(def.id + "@" +
                            rules.maps[static_cast<size_t>(cell.map)].id + ":" +
                            std::to_string(cell.x) + "," + std::to_string(cell.y));
            if (def.isPlayer) {
                const Orientation orientation{world.orient[slot]};
                parts.push_back(def.id + "@o:" +
                                std::to_string(orientationRotation(orientation)) +
                                (orientationMirrored(orientation) ? "m" : ""));
            }
        }
        for (int slot : rules.switchSlots) {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            const int map = world.cell[slot].map;
            if (map >= 0 && ((world.cut >> map) & 1) != 0)
                continue;
            parts.push_back(def.id + "@latch:" +
                            (((world.latch >> slot) & 1) != 0 ? "1" : "0"));
        }
        for (size_t map = 0; map < rules.maps.size(); ++map) {
            if ((world.cut >> map) & 1) {
                parts.push_back("cut:" + rules.maps[map].id);
            }
        }
        std::sort(parts.begin(), parts.end());
        std::string out;
        for (size_t i = 0; i < parts.size(); ++i) {
            if (i > 0)
                out.push_back('|');
            out += parts[i];
        }
        return out;
    }

    int entitiesAt(const RuleSet &rules, const World &world, const Cell &cell,
                   int *out, int capacity) {
        const int cellId = rules.cellId(cell);
        if (cellId < 0) {
            int count = 0;
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                if (!world.visible(rules, slot))
                    continue;
                const Cell &position = world.cell[slot];
                if (position.map != cell.map || position.x != cell.x ||
                    position.y != cell.y) {
                    continue;
                }
                if (count < capacity)
                    out[count] = slot;
                ++count;
            }
            return count;
        }

        const int dynamicCount = static_cast<int>(rules.dynamicSlots.size());
        // 没有切图时静态实体全部可见，省掉逐槽 visible 检查
        const bool noCut = world.cut == 0;
        size_t staticIndex = static_cast<size_t>(
            rules.staticCellStart[static_cast<size_t>(cellId)]);
        const size_t staticEnd = static_cast<size_t>(
            rules.staticCellStart[static_cast<size_t>(cellId) + 1]);
        int dynamicIndex = 0;
        int count = 0;

        while (true) {
            while (staticIndex < staticEnd &&
                   !noCut &&
                   !world.visible(
                       rules, rules.staticCellSlots[staticIndex])) {
                ++staticIndex;
            }
            while (dynamicIndex < dynamicCount) {
                const int slot =
                    rules.dynamicSlots[static_cast<size_t>(dynamicIndex)];
                const bool alive =
                    noCut ? (((world.alive >> slot) & 1) != 0)
                          : world.visible(rules, slot);
                if (alive && world.cell[slot] == cell)
                    break;
                ++dynamicIndex;
            }

            const bool hasStatic = staticIndex < staticEnd;
            const bool hasDynamic = dynamicIndex < dynamicCount;
            if (!hasStatic && !hasDynamic)
                break;

            int slot;
            if (!hasDynamic ||
                (hasStatic &&
                 rules.staticCellSlots[staticIndex] <
                     rules.dynamicSlots[static_cast<size_t>(dynamicIndex)])) {
                slot = rules.staticCellSlots[staticIndex++];
            } else {
                slot = rules.dynamicSlots[static_cast<size_t>(dynamicIndex++)];
            }
            if (count < capacity)
                out[count] = slot;
            ++count;
        }
        return count;
    }

    bool canMove(const RuleSet &rules, const World &world, int slot) {
        if (slot < 0 || slot >= rules.entityCount)
            return false;
        const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
        if (!def.movable)
            return false;
        if (def.isKey && ((world.latchedKeys >> slot) & 1) != 0)
            return false;
        return true;
    }

    bool acceptsMomentum(const RuleSet &rules, const World &world, int slot) {
        return conveyorAt(rules, world, world.cell[slot]) < 0;
    }

    bool blocksCell(const RuleSet &rules, const World &world, int slot) {
        const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
        if (def.isKey && ((world.latchedKeys >> slot) & 1) != 0)
            return false;
        return def.occupies;
    }

    bool isParaboxLike(const RuleSet &rules, const World &world, int slot) {
        if (slot < 0 || slot >= rules.entityCount)
            return false;
        const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
        if (def.isParabox)
            return true;
        if (!def.isClone)
            return false;
        if (def.parentSlot < 0)
            return false;
        if (!world.visible(rules, def.parentSlot))
            return false;
        return rules.entities[static_cast<size_t>(def.parentSlot)].isParabox;
    }

    bool blocksTerrain(const RuleSet &rules, const World &world,
                       const Cell &cell) {
        if (cell.map < 0 || cell.map >= static_cast<int>(rules.maps.size())) {
            return true;
        }
        if (((world.cut >> cell.map) & 1) != 0)
            return true;
        return rules.blocked(cell);
    }

    int containerParent(const RuleSet &rules, const World &world, int slot) {
        const int parent = rules.parentOfMap(world.cell[slot].map);
        if (parent < 0)
            return -1;
        if (!world.visible(rules, parent))
            return -1;
        return isParaboxLike(rules, world, parent) ? parent : -1;
    }

    int conveyorAt(const RuleSet &rules, const World &world, const Cell &cell) {
        const int cellId = rules.cellId(cell);
        if (cellId >= 0) {
            const int slot = rules.conveyorAtCell[static_cast<size_t>(cellId)];
            if (slot >= 0 && world.visible(rules, slot))
                return slot;
            return -1;
        }
        for (int slot = 0; slot < rules.entityCount; ++slot) {
            if (!world.visible(rules, slot))
                continue;
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if (!def.isConveyor)
                continue;
            const Cell &position = world.cell[slot];
            if (position.map == cell.map && position.x == cell.x &&
                position.y == cell.y) {
                return slot;
            }
        }
        return -1;
    }

    bool entryLanding(const RuleSet &rules, const World &world, int boxSlot,
                      Direction moveDirection, Cell &out) {
        const EntityDef &box = rules.entities[static_cast<size_t>(boxSlot)];
        const int target = box.targetMap;
        if (target < 0)
            return false;
        if (((world.cut >> target) & 1) != 0)
            return false;
        const Direction innerSide =
            applyOrientation(box.orientation, opposite(moveDirection));
        const Cell cell = rules.centerCell(target, innerSide);
        if (rules.blocked(cell))
            return false;
        out = cell;
        return true;
    }

    bool exitLanding(const RuleSet &rules, const World &world, int boxSlot,
                     Direction outwardDirection, Cell &out) {
        const Cell &boxCell = world.cell[boxSlot];
        if (boxCell.map < 0 ||
            ((world.cut >> boxCell.map) & 1) != 0) {
            return false;
        }
        const Direction outerSide =
            exitSide(rules, world, boxSlot, outwardDirection);
        const Cell cell = stepCell(boxCell, outerSide);
        if (rules.blocked(cell))
            return false;
        out = cell;
        return true;
    }

    Direction exitSide(const RuleSet &rules, const World &world, int boxSlot,
                       Direction outwardDirection) {
        (void)world;
        return applyOrientation(
            inverseOrientation(
                rules.entities[static_cast<size_t>(boxSlot)].orientation),
            outwardDirection);
    }

    Direction enterDirection(const RuleSet &rules, int boxSlot,
                             Direction moveDirection) {
        return applyOrientation(
            rules.entities[static_cast<size_t>(boxSlot)].orientation,
            moveDirection);
    }

    Cell oracleSpawn(bool epsilon, Direction direction) {
        constexpr int size = 5;
        constexpr int center = (size - 1) / 2;
        const int distance = epsilon ? center : 1;
        const Direction spawnDirection =
            epsilon ? opposite(direction) : direction;
        Cell cell;
        switch (spawnDirection) {
        case Direction::North:
            cell.x = center;
            cell.y = static_cast<int16_t>(center - distance);
            break;
        case Direction::South:
            cell.x = center;
            cell.y = static_cast<int16_t>(center + distance);
            break;
        case Direction::West:
            cell.x = static_cast<int16_t>(center - distance);
            cell.y = center;
            break;
        case Direction::East:
            cell.x = static_cast<int16_t>(center + distance);
            cell.y = center;
            break;
        }
        return cell;
    }

    Orientation enterOrientation(Orientation player, const RuleSet &rules,
                                 int boxSlot) {
        return composeOrientation(
            player,
            rules.entities[static_cast<size_t>(boxSlot)].orientation);
    }

    Orientation exitOrientation(Orientation player, const RuleSet &rules,
                                int boxSlot) {
        return composeOrientation(
            player, inverseOrientation(
                        rules.entities[static_cast<size_t>(boxSlot)].orientation));
    }

    bool isSolved(const RuleSet &rules, const World &world, bool looped) {
        for (const RuleSet::Condition &condition : rules.conditions) {
            if (!evaluateCondition(rules, world, condition, looped).met)
                return false;
        }
        return true;
    }

    bool isSolvedExceptLoop(const RuleSet &rules, const World &world) {
        for (const RuleSet::Condition &condition : rules.conditions) {
            if (condition.kind == WinConditionType::Loop)
                continue;
            if (!evaluateCondition(rules, world, condition, false).met)
                return false;
        }
        return true;
    }

    ConditionStatus evaluateCondition(const RuleSet &rules, const World &world,
                                      const RuleSet::Condition &condition,
                                      bool looped) {
        ConditionStatus status;
        switch (condition.kind) {
        case WinConditionType::Match: {
            status.total = 1;
            if (!world.visible(rules, condition.subjectSlot))
                return status;
            if (!world.visible(rules, condition.flagSlot))
                return status;
            const Cell &subject = world.cell[condition.subjectSlot];
            const Cell &flag = world.cell[condition.flagSlot];
            status.met = subject.map == flag.map && subject.x == flag.x &&
                         subject.y == flag.y;
            status.satisfied = status.met ? 1 : 0;
            return status;
        }
        case WinConditionType::EnterOracle: {
            status.total = 1;
            if (!world.visible(rules, condition.subjectSlot))
                return status;
            const int oracle =
                rules.oracleOf(condition.mapIndex, condition.oracleEpsilon);
            status.met =
                oracle >= 0 && world.cell[condition.subjectSlot].map == oracle;
            status.satisfied = status.met ? 1 : 0;
            return status;
        }
        case WinConditionType::Lamps: {
            const uint64_t lamps = world.litLamps(rules);
            status.total = static_cast<int>(condition.lampStates.size());
            bool allVisible = true;
            for (const auto &[slot, lit] : condition.lampStates) {
                if (!world.visible(rules, slot)) {
                    allVisible = false;
                    continue;
                }
                const bool actual =
                    ((lamps >> static_cast<uint64_t>(slot)) & 1) != 0;
                if (actual == lit)
                    ++status.satisfied;
            }
            status.met = allVisible && status.satisfied == status.total;
            return status;
        }
        case WinConditionType::MapCut: {
            status.total = 1;
            status.met =
                condition.mapIndex >= 0 &&
                ((world.cut >> static_cast<uint32_t>(condition.mapIndex)) &
                 1) != 0;
            status.satisfied = status.met ? 1 : 0;
            return status;
        }
        case WinConditionType::EntityCut: {
            status.total = 1;
            status.met = !world.visible(rules, condition.subjectSlot);
            status.satisfied = status.met ? 1 : 0;
            return status;
        }
        case WinConditionType::SelfContain: {
            status.total = 1;
            if (!world.visible(rules, condition.subjectSlot))
                return status;
            const EntityDef &def =
                rules.entities[static_cast<size_t>(condition.subjectSlot)];
            status.met =
                def.isParabox &&
                world.cell[condition.subjectSlot].map == def.targetMap;
            status.satisfied = status.met ? 1 : 0;
            return status;
        }
        case WinConditionType::Loop: {
            status.total = 1;
            status.met = looped;
            status.satisfied = status.met ? 1 : 0;
            return status;
        }
        }
        return status;
    }

} // namespace parallel
