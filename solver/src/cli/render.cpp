#include "cli/render.h"

#include <cctype>
#include <set>
#include <string>
#include <string_view>
#include <vector>

namespace parallel {

    namespace {

        constexpr std::string_view kSlotPalette[] = {
            "\x1b[31m",
            "\x1b[32m",
            "\x1b[33m",
            "\x1b[34m",
            "\x1b[35m",
            "\x1b[36m",
            "\x1b[91m",
            "\x1b[94m",
            "\x1b[95m",
            "\x1b[96m",
        };

        /** 按 player/flag、key/keyhole、parabox/clone 配对分配颜色 */
        std::vector<std::string_view> assignSlotColors(const RuleSet &rules) {
            std::vector<std::string_view> colors(
                static_cast<size_t>(rules.entityCount));
            std::vector<int> groups(static_cast<size_t>(rules.entityCount), -1);
            int nextGroup = 0;
            const auto link = [&](int a, int b) {
                if (a < 0 || b < 0)
                    return;
                if (groups[static_cast<size_t>(a)] >= 0 &&
                    groups[static_cast<size_t>(b)] >= 0) {
                    return;
                }
                if (groups[static_cast<size_t>(a)] >= 0) {
                    groups[static_cast<size_t>(b)] =
                        groups[static_cast<size_t>(a)];
                } else if (groups[static_cast<size_t>(b)] >= 0) {
                    groups[static_cast<size_t>(a)] =
                        groups[static_cast<size_t>(b)];
                } else {
                    groups[static_cast<size_t>(a)] = nextGroup;
                    groups[static_cast<size_t>(b)] = nextGroup;
                    ++nextGroup;
                }
            };

            for (const RuleSet::Condition &condition : rules.conditions) {
                link(condition.subjectSlot, condition.flagSlot);
            }
            for (int keyholeSlot : rules.keyholeSlots) {
                const EntityDef &keyhole =
                    rules.entities[static_cast<size_t>(keyholeSlot)];
                link(keyhole.keySlot, keyholeSlot);
            }
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                const EntityDef &def =
                    rules.entities[static_cast<size_t>(slot)];
                if (def.isClone)
                    link(slot, def.parentSlot);
            }

            constexpr size_t paletteSize =
                sizeof(kSlotPalette) / sizeof(kSlotPalette[0]);
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                const int group = groups[static_cast<size_t>(slot)];
                if (group >= 0) {
                    colors[static_cast<size_t>(slot)] =
                        kSlotPalette[static_cast<size_t>(group) % paletteSize];
                }
            }
            return colors;
        }

        int priorityForSlot(const EntityDef &def) {
            if (def.isPlayer)
                return 20;
            if (def.isParabox || def.isClone)
                return 12;
            if (def.isKey)
                return 11;
            if (def.isBox)
                return 10;
            if (def.isDoor)
                return 9;
            if (def.isSwitch)
                return 8;
            if (def.isLamp)
                return 7;
            if (def.isFlag)
                return 6;
            if (def.isConveyor)
                return 5;
            if (def.isKeyhole)
                return 4;
            if (def.isPlate)
                return 3;
            return 1;
        }

        bool movableAt(const RuleSet &rules, const World &world,
                       const Cell &cell) {
            int occupants[kMaxEntities];
            const int count =
                entitiesAt(rules, world, cell, occupants, kMaxEntities);
            for (int i = 0; i < count; ++i) {
                if (canMove(rules, world, occupants[i]))
                    return true;
            }
            return false;
        }

        char conveyorGlyph(Direction exit) {
            switch (exit) {
            case Direction::North:
                return '^';
            case Direction::South:
                return 'v';
            case Direction::West:
                return '<';
            case Direction::East:
                return '>';
            }
            return '?';
        }

        /** 角色/parabox/克隆需要可区分的字形；其余按类型固定 */
        std::vector<char> assignDynamicGlyphs(const RuleSet &rules) {
            std::vector<char> glyphs(static_cast<size_t>(rules.entityCount),
                                     '?');
            bool usedPlayer[26] = {};
            int nextPlayer = 0;

            const auto reserved = [](char c) {
                return c == 'O' || c == 'P' || c == 'D' || c == 'S' ||
                       c == 'H' || c == 'L';
            };

            for (int slot : rules.playerSlots) {
                const EntityDef &def =
                    rules.entities[static_cast<size_t>(slot)];
                char candidate = 0;
                if (!def.id.empty() &&
                    std::isalpha(static_cast<unsigned char>(def.id[0]))) {
                    candidate = static_cast<char>(std::toupper(
                        static_cast<unsigned char>(def.id[0])));
                }
                if (candidate != 0 && !reserved(candidate) &&
                    !usedPlayer[candidate - 'A']) {
                    usedPlayer[candidate - 'A'] = true;
                    glyphs[static_cast<size_t>(slot)] = candidate;
                    continue;
                }
                while (nextPlayer < 26 && usedPlayer[nextPlayer])
                    ++nextPlayer;
                if (nextPlayer < 26) {
                    const char c = static_cast<char>('A' + nextPlayer);
                    usedPlayer[nextPlayer++] = true;
                    glyphs[static_cast<size_t>(slot)] = c;
                } else {
                    glyphs[static_cast<size_t>(slot)] = '@';
                }
            }

            int nextParabox = 0;
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                const EntityDef &def =
                    rules.entities[static_cast<size_t>(slot)];
                if (!def.isParabox)
                    continue;
                glyphs[static_cast<size_t>(slot)] =
                    nextParabox < 9 ? static_cast<char>('1' + nextParabox++)
                                    : 'P';
            }

            int nextClone = 0;
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                const EntityDef &def =
                    rules.entities[static_cast<size_t>(slot)];
                if (!def.isClone)
                    continue;
                glyphs[static_cast<size_t>(slot)] =
                    nextClone < 26 ? static_cast<char>('a' + nextClone++)
                                   : 'c';
            }

            return glyphs;
        }

        char glyphForSlot(const RuleSet &rules, const World &world,
                          uint64_t doors, uint64_t lamps,
                          const std::vector<char> &dynamicGlyphs, int slot) {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if (def.isPlayer || def.isParabox || def.isClone) {
                return dynamicGlyphs[static_cast<size_t>(slot)];
            }
            if (def.isBox)
                return 'O';
            if (def.isKey)
                return 'k';
            if (def.isFlag)
                return 'x';
            if (def.isConveyor)
                return conveyorGlyph(def.exit);
            if (def.isDoor)
                return ((doors >> slot) & 1) != 0 ? 'd' : 'D';
            if (def.isPlate)
                return movableAt(rules, world, world.cell[slot]) ? '=' : '_';
            if (def.isSwitch)
                return ((world.latch >> slot) & 1) != 0 ? 'S' : 's';
            if (def.isKeyhole)
                return world.keyholeActive(rules, slot) ? 'H' : 'h';
            if (def.isLamp)
                return ((lamps >> slot) & 1) != 0 ? 'L' : 'l';
            return '?';
        }

        std::string_view facingName(Orientation orientation) {
            const Direction facing =
                applyOrientation(orientation, Direction::North);
            switch (facing) {
            case Direction::North:
                return "北";
            case Direction::South:
                return "南";
            case Direction::West:
                return "西";
            case Direction::East:
                return "东";
            }
            return "北";
        }

        std::string mapHeader(const RuleSet &rules, const World &world,
                              int mapIndex) {
            const MapInfo &map = rules.maps[static_cast<size_t>(mapIndex)];
            std::string header;
            if (map.oracle) {
                const std::string &source =
                    rules.maps[static_cast<size_t>(map.sourceMap)].id;
                header = "[oracle " + source + ":" +
                         (map.oracleEpsilon ? "epsilon" : "infinity") + " " +
                         std::to_string(map.width) + "×" +
                         std::to_string(map.height) + "]";
                return header;
            }
            header = "[map " + map.id + " " + std::to_string(map.width) + "×" +
                     std::to_string(map.height);
            const int parent = rules.parentOfMap(mapIndex);
            if (parent >= 0) {
                header += " parent:" +
                          rules.entities[static_cast<size_t>(parent)].id;
            }
            if (((world.cut >> mapIndex) & 1) != 0)
                header += " (cut)";
            header += "]";
            return header;
        }

        std::string entityLegendLine(const RuleSet &rules, const World &world,
                                     uint64_t doors, uint64_t lamps,
                                     const std::vector<char> &dynamicGlyphs,
                                     int slot) {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            const Cell &cell = world.cell[slot];
            std::string line;
            line += glyphForSlot(rules, world, doors, lamps, dynamicGlyphs,
                                 slot);
            line += ' ';
            if (def.isPlayer)
                line += "玩家 ";
            else if (def.isBox)
                line += "箱子 ";
            else if (def.isKey)
                line += "钥匙 ";
            else if (def.isParabox)
                line += "parabox ";
            else if (def.isClone)
                line += "克隆 ";
            else if (def.isFlag)
                line += "目标 ";
            else if (def.isDoor)
                line += "门 ";
            else if (def.isPlate)
                line += "压力板 ";
            else if (def.isSwitch)
                line += "开关 ";
            else if (def.isKeyhole)
                line += "钥匙孔 ";
            else if (def.isLamp)
                line += "灯 ";
            else if (def.isConveyor)
                line += "传送带 ";
            else
                return {};
            line += def.id;
            if (cell.map >= 0 && cell.map < static_cast<int>(rules.maps.size())) {
                line += " @ " + rules.maps[static_cast<size_t>(cell.map)].id +
                        "(" + std::to_string(cell.x) + "," +
                        std::to_string(cell.y) + ")";
            }
            if (def.isPlayer) {
                line += " 朝";
                line += facingName(Orientation{world.orient[slot]});
            } else if (def.isParabox) {
                if (def.targetMap >= 0) {
                    line += " -> " +
                            rules.maps[static_cast<size_t>(def.targetMap)].id;
                }
            } else if (def.isClone) {
                if (def.parentSlot >= 0) {
                    line += " of " +
                            rules.entities[static_cast<size_t>(def.parentSlot)]
                                .id;
                }
                if (def.targetMap >= 0) {
                    line += " -> " +
                            rules.maps[static_cast<size_t>(def.targetMap)].id;
                }
            } else if (def.isDoor) {
                line += ((doors >> slot) & 1) != 0 ? "（开）" : "（关）";
            } else if (def.isPlate) {
                line += movableAt(rules, world, cell) ? "（已压）" : "（未压）";
            } else if (def.isSwitch) {
                line += ((world.latch >> slot) & 1) != 0 ? "（开）" : "（关）";
            } else if (def.isKeyhole) {
                line += world.keyholeActive(rules, slot) ? "（已激活）"
                                                         : "（未激活）";
            } else if (def.isLamp) {
                line += ((lamps >> slot) & 1) != 0 ? "（亮）" : "（灭）";
            } else if (def.isKey) {
                if (((world.latchedKeys >> slot) & 1) != 0)
                    line += "（已锁存）";
            }
            return line;
        }

        std::string signalSourceNames(const RuleSet &rules,
                                      const EntityDef &def) {
            std::string names;
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                if (((def.signalMask >> slot) & 1) == 0)
                    continue;
                if (!names.empty())
                    names += ", ";
                names += rules.entities[static_cast<size_t>(slot)].id;
            }
            return names;
        }

        std::vector<std::string> relationshipLines(const RuleSet &rules,
                                                   const World &world,
                                                   uint64_t doors,
                                                   uint64_t lamps) {
            std::vector<std::string> lines;

            for (int keyholeSlot : rules.keyholeSlots) {
                const EntityDef &keyhole =
                    rules.entities[static_cast<size_t>(keyholeSlot)];
                const std::string keyId =
                    keyhole.keySlot >= 0
                        ? rules.entities[static_cast<size_t>(keyhole.keySlot)].id
                        : "?";
                lines.push_back(
                    "钥匙 " + keyId + " -> 钥匙孔 " + keyhole.id +
                    (world.keyholeActive(rules, keyholeSlot) ? "（已激活）"
                                                             : "（未激活）"));
            }
            for (int keySlot : rules.keySlots) {
                const EntityDef &key =
                    rules.entities[static_cast<size_t>(keySlot)];
                if (key.keyholeSlot < 0)
                    lines.push_back("钥匙 " + key.id + " -> 无钥匙孔");
            }

            for (int slot : rules.doorSlots) {
                const EntityDef &door =
                    rules.entities[static_cast<size_t>(slot)];
                std::string line = "门 " + door.id + " <- ";
                if (!door.hasSignals) {
                    line += "常开";
                } else {
                    line += signalSourceNames(rules, door);
                    line += door.signalAll ? "（全部，当前" : "（任一，当前";
                    line += ((doors >> slot) & 1) != 0 ? "开）" : "关）";
                }
                lines.push_back(std::move(line));
            }

            for (int slot : rules.lampSlots) {
                const EntityDef &lamp =
                    rules.entities[static_cast<size_t>(slot)];
                std::string line = "灯 " + lamp.id + " <- ";
                if (!lamp.hasSignals) {
                    line += "常亮";
                } else {
                    line += signalSourceNames(rules, lamp);
                    line += lamp.signalAll ? "（全部，当前" : "（任一，当前";
                    line += ((lamps >> slot) & 1) != 0 ? "亮）" : "灭）";
                }
                lines.push_back(std::move(line));
            }

            std::set<std::string> seenPortals;
            for (const PortalLink &link : rules.portalLinks) {
                if (!seenPortals.insert(link.id).second)
                    continue;
                if (link.fromMap < 0 || link.toMap < 0)
                    continue;
                const auto endText = [&](int map, int x, int y,
                                         Direction direction) {
                    return rules.maps[static_cast<size_t>(map)].id + "(" +
                           std::to_string(x) + "," + std::to_string(y) + ") " +
                           std::string(directionName(direction));
                };
                lines.push_back(
                    "传送门 " + link.id + ": " +
                    endText(link.fromMap, link.fromX, link.fromY,
                            link.fromNormal) +
                    " <-> " +
                    endText(link.toMap, link.toX, link.toY, link.toNormal));
            }

            if (!rules.conditions.empty()) {
                std::string line = "条件: ";
                for (size_t i = 0; i < rules.conditions.size(); ++i) {
                    if (i > 0)
                        line += ", ";
                    const RuleSet::Condition &condition = rules.conditions[i];
                    line += rules.entities[static_cast<size_t>(
                                               condition.subjectSlot)]
                                .id +
                            " -> " +
                            rules.entities[static_cast<size_t>(
                                               condition.flagSlot)]
                                .id;
                }
                lines.push_back(std::move(line));
            }

            return lines;
        }

    } // namespace

    std::string renderWorld(const RuleSet &rules, const World &world,
                            const RenderOptions &options) {
        const uint64_t doors = world.openDoors(rules);
        const uint64_t lamps = world.litLamps(rules);
        const std::vector<char> dynamicGlyphs = assignDynamicGlyphs(rules);
        const std::vector<std::string_view> slotColors =
            assignSlotColors(rules);

        std::vector<bool> printed(rules.maps.size(), false);
        for (int map = 0; map < rules.declaredMapCount; ++map)
            printed[static_cast<size_t>(map)] = true;
        for (int slot = 0; slot < rules.entityCount; ++slot) {
            if (!world.visible(rules, slot))
                continue;
            const int map = world.cell[slot].map;
            if (map >= 0 && map < static_cast<int>(printed.size()))
                printed[static_cast<size_t>(map)] = true;
        }

        std::string out;
        bool firstMap = true;
        for (int mapIndex = 0; mapIndex < static_cast<int>(rules.maps.size());
             ++mapIndex) {
            if (options.mapFilter >= 0) {
                if (mapIndex != options.mapFilter)
                    continue;
            } else if (!printed[static_cast<size_t>(mapIndex)]) {
                continue;
            }
            const MapInfo &map = rules.maps[static_cast<size_t>(mapIndex)];
            if (!firstMap)
                out += '\n';
            firstMap = false;
            out += mapHeader(rules, world, mapIndex);
            out += '\n';

            const size_t cellCount =
                static_cast<size_t>(map.width) * static_cast<size_t>(map.height);
            std::vector<char> cells(cellCount, '.');
            std::vector<int> owner(cellCount, -1);
            std::vector<int> priorities(cellCount, 0);
            for (size_t i = 0; i < cellCount; ++i) {
                if (map.blocked[i] != 0)
                    cells[i] = '#';
            }

            for (int slot = 0; slot < rules.entityCount; ++slot) {
                if (!world.visible(rules, slot))
                    continue;
                const Cell &cell = world.cell[slot];
                if (cell.map != mapIndex)
                    continue;
                if (cell.x < 0 || cell.y < 0 || cell.x >= map.width ||
                    cell.y >= map.height) {
                    continue;
                }
                const size_t local = static_cast<size_t>(cell.y) *
                                         static_cast<size_t>(map.width) +
                                     static_cast<size_t>(cell.x);
                const int priority =
                    priorityForSlot(rules.entities[static_cast<size_t>(slot)]);
                if (priority < priorities[local])
                    continue;
                priorities[local] = priority;
                cells[local] = glyphForSlot(rules, world, doors, lamps,
                                            dynamicGlyphs, slot);
                owner[local] = slot;
            }

            for (int y = 0; y < map.height; ++y) {
                for (int x = 0; x < map.width; ++x) {
                    const size_t local =
                        static_cast<size_t>(y) * static_cast<size_t>(map.width) +
                        static_cast<size_t>(x);
                    const int slot = owner[local];
                    const std::string_view color =
                        slot >= 0 ? slotColors[static_cast<size_t>(slot)]
                                  : std::string_view{};
                    if (options.color && !color.empty()) {
                        out += color;
                        out += cells[local];
                        out += "\x1b[0m";
                    } else {
                        out += cells[local];
                    }
                }
                out += '\n';
            }
        }

        if (options.legend) {
            out += "图例: # 墙  . 空地  O 箱子  k 钥匙  x 目标  ^>v< 传送带  "
                   "D/d 门  _/= 压力板  s/S 开关  h/H 钥匙孔  l/L 灯\n";
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                if (!world.visible(rules, slot))
                    continue;
                if (options.mapFilter >= 0 &&
                    world.cell[slot].map != options.mapFilter) {
                    continue;
                }
                const std::string line = entityLegendLine(
                    rules, world, doors, lamps, dynamicGlyphs, slot);
                if (!line.empty()) {
                    const std::string_view color =
                        slotColors[static_cast<size_t>(slot)];
                    if (options.color && !color.empty()) {
                        out += color;
                        out += line[0];
                        out += "\x1b[0m";
                        out += line.substr(1);
                    } else {
                        out += line;
                    }
                    out += '\n';
                }
            }
            const std::vector<std::string> relations =
                relationshipLines(rules, world, doors, lamps);
            if (!relations.empty()) {
                out += "关联:\n";
                for (const std::string &line : relations) {
                    out += "  ";
                    out += line;
                    out += '\n';
                }
            }
        }

        if (options.hash) {
            out += "hash: ";
            out += debugStateHash(rules, world);
            out += '\n';
        }
        return out;
    }

} // namespace parallel
