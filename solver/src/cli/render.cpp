// SPDX-License-Identifier: MIT

#include "cli/render.h"

#include "cli/text.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <map>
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

        constexpr size_t kPaletteSize =
            sizeof(kSlotPalette) / sizeof(kSlotPalette[0]);

        /** 无目标的箱子统一用中性灰，不占归属色（与 GUI 的 BOX_COLOR 对应） */
        constexpr std::string_view kNeutralColor = "\x1b[90m";

        // 槽位配色允许多余装置撞色；多于 palette 时循环。
        // 颜色表示身份，状态交给字形（L/l、D/d、_/= 等）。

        std::string portalLabel(int index) {
            if (index >= 1 && index <= 9)
                return std::string(1, static_cast<char>('0' + index));
            if (index >= 10 && index <= 35)
                return std::string(1, static_cast<char>('A' + index - 10));
            return "?";
        }

        std::string_view portalColor(int index) {
            return kSlotPalette[static_cast<size_t>(index - 1) % kPaletteSize];
        }

        struct CellArt {
            std::array<std::string, 3> rows;
            std::array<std::string_view, 3> rowColors;
            std::array<std::array<std::string_view, 5>, 3> charColors;
        };

        CellArt floorArt() {
            CellArt art;
            art.rows = {".   .", "     ", ".   ."};
            return art;
        }

        CellArt wallArt(const std::array<std::string_view, 4> &edges,
                        std::string_view baseColor) {
            CellArt art;
            art.rows = {"#####", "#####", "#####"};
            art.rowColors = {baseColor, baseColor, baseColor};
            const auto paint = [&](int row, int column, char glyph,
                                   std::string_view color) {
                art.rows[static_cast<size_t>(row)][static_cast<size_t>(column)] =
                    glyph;
                art.charColors[static_cast<size_t>(row)]
                              [static_cast<size_t>(column)] = color;
            };
            if (!edges[static_cast<size_t>(Direction::North)].empty()) {
                art.rows[0][0] = '+';
                art.rows[0][4] = '+';
                for (int x = 1; x <= 3; ++x)
                    paint(0, x, '-',
                          edges[static_cast<size_t>(Direction::North)]);
            }
            if (!edges[static_cast<size_t>(Direction::South)].empty()) {
                art.rows[2][0] = '+';
                art.rows[2][4] = '+';
                for (int x = 1; x <= 3; ++x)
                    paint(2, x, '-',
                          edges[static_cast<size_t>(Direction::South)]);
            }
            if (!edges[static_cast<size_t>(Direction::West)].empty()) {
                art.rows[0][0] = '+';
                art.rows[2][0] = '+';
                paint(1, 0, '|',
                      edges[static_cast<size_t>(Direction::West)]);
            }
            if (!edges[static_cast<size_t>(Direction::East)].empty()) {
                art.rows[0][4] = '+';
                art.rows[2][4] = '+';
                paint(1, 4, '|',
                      edges[static_cast<size_t>(Direction::East)]);
            }
            return art;
        }

        /** Oracle 中央墙：wide 下标出空间类型与所属 parabox 编号 */
        CellArt oracleCenterArt(bool epsilon, char glyph,
                                std::string_view color) {
            CellArt art;
            art.rows = {"#" + std::string(epsilon ? "eps" : "inf") + "#",
                        "#[" + std::string(1, glyph) + "]#", "#####"};
            art.rowColors = {color, color, color};
            return art;
        }

        CellArt entityArt(const RuleSet &rules, const World &world, int slot,
                          char glyph, std::string_view color) {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            CellArt art;
            art.rowColors = {color, color, color};
            const auto solidBlock = [&](const std::string &top,
                                        const std::string &middle,
                                        const std::string &bottom) {
                art.rows = {top, middle, bottom};
            };

            if (def.isPlayer || def.isParabox || def.isClone) {
                std::string top = "+---+";
                std::string middle =
                    "|[" + std::string(1, glyph) + "]|";
                std::string bottom = "+---+";
                const Direction facing = applyOrientation(
                    Orientation{world.orient[slot]}, Direction::North);
                switch (facing) {
                case Direction::North:
                    top[2] = '^';
                    break;
                case Direction::South:
                    bottom[2] = 'v';
                    break;
                case Direction::East:
                    middle[4] = '>';
                    break;
                case Direction::West:
                    middle[0] = '<';
                    break;
                }
                if (orientationMirrored(Orientation{world.orient[slot]}))
                    top[3] = 'm';
                if (def.isClone)
                    top[1] = 'c';
                solidBlock(top, middle, bottom);
                art.rowColors = {color, color, color};
                return art;
            }
            if (def.isBox) {
                solidBlock("+---+", "|///|", "+---+");
                return art;
            }
            if (def.isKey) {
                solidBlock("+   +", "  k  ", "+   +");
                art.rowColors = {color, color, color};
                return art;
            }
            if (def.isDoor) {
                if (glyph == 'd') {
                    solidBlock("+   +", "  d  ", "+   +");
                } else {
                    solidBlock("+---+", "| D |", "+---+");
                }
                return art;
            }
            if (def.isKeyhole) {
                const std::string middle =
                    world.keyholeActive(rules, slot) ? "|[H]|" : "| h |";
                solidBlock("+---+", middle, "+---+");
                art.rowColors = {color, color, color};
                return art;
            }
            if (def.isFlag) {
                solidBlock("+---+", "| x |", "+---+");
                art.rowColors = {color, color, color};
                return art;
            }
            if (def.isPlate) {
                solidBlock("+---+", "| " + std::string(1, glyph) + " |",
                           glyph == '=' ? "+===+" : "+___+");
                return art;
            }
            if (def.isConveyor) {
                std::string top = "+---+";
                std::string middle = "|   |";
                std::string bottom = "+---+";
                const auto setEntrance = [&](Direction side) {
                    switch (side) {
                    case Direction::North:
                        top[2] = 'v';
                        break;
                    case Direction::South:
                        bottom[2] = '^';
                        break;
                    case Direction::West:
                        middle[0] = '>';
                        break;
                    case Direction::East:
                        middle[4] = '<';
                        break;
                    }
                };
                const auto setExit = [&](Direction side) {
                    switch (side) {
                    case Direction::North:
                        top[2] = '^';
                        break;
                    case Direction::South:
                        bottom[2] = 'v';
                        break;
                    case Direction::West:
                        middle[0] = '<';
                        break;
                    case Direction::East:
                        middle[4] = '>';
                        break;
                    }
                };
                setEntrance(def.entrance);
                setExit(def.exit);

                char center = '?';
                if (def.exit == opposite(def.entrance)) {
                    switch (def.exit) {
                    case Direction::North:
                        center = '^';
                        break;
                    case Direction::South:
                        center = 'v';
                        break;
                    case Direction::West:
                        center = '<';
                        break;
                    case Direction::East:
                        center = '>';
                        break;
                    }
                } else {
                    const bool slash =
                        (def.entrance == Direction::North &&
                         def.exit == Direction::West) ||
                        (def.entrance == Direction::South &&
                         def.exit == Direction::East) ||
                        (def.entrance == Direction::West &&
                         def.exit == Direction::North) ||
                        (def.entrance == Direction::East &&
                         def.exit == Direction::South);
                    center = slash ? '/' : '\\';
                }
                middle[2] = center;
                solidBlock(top, middle, bottom);
                return art;
            }
            solidBlock("+---+", "| " + std::string(1, glyph) + " |", "+---+");
            return art;
        }

        void markPlatePressed(CellArt &art) {
            for (char &c : art.rows[2]) {
                if (c == '-' || c == ' ')
                    c = '=';
            }
        }

        /** 把底部边框的横线换成空心底线，用于压力板/传送带的地面层 */
        void underscoreBottom(CellArt &art) {
            for (char &c : art.rows[2]) {
                if (c == '-')
                    c = '_';
            }
        }

        /** 只给压力板表面（_ / =）着色，保留 + 和方向箭头的上层颜色 */
        void paintPlateSurface(CellArt &art, std::string_view color) {
            for (size_t c = 0; c < art.rows[2].size(); ++c) {
                const char glyph = art.rows[2][c];
                if (glyph == '_' || glyph == '=')
                    art.charColors[2][c] = color;
            }
        }

        /** 按归属分组分配颜色：玩家与箱子共用一套归属色，实体与其目标同色；
         *  没有目标的箱子统一用中性色，不占配色槽。 */
        std::vector<std::string_view> assignSlotColors(const RuleSet &rules) {
            const int count = rules.entityCount;
            std::vector<std::string_view> colors(static_cast<size_t>(count));
            std::vector<int> parent(static_cast<size_t>(count));
            // 参与 match 的主体在开局就有目标（flag），需要归属色；
            // 其余箱子没有目标，统一中性色
            std::vector<bool> matched(static_cast<size_t>(count), false);
            for (int slot = 0; slot < count; ++slot) {
                parent[static_cast<size_t>(slot)] = slot;
            }

            const auto find = [&](int slot) {
                while (parent[static_cast<size_t>(slot)] != slot) {
                    const int next =
                        parent[static_cast<size_t>(slot)];
                    parent[static_cast<size_t>(slot)] =
                        parent[static_cast<size_t>(next)];
                    slot = next;
                }
                return slot;
            };
            // 以较小槽位为根：同一归属分组的根稳定，配对关系不随条件顺序变化
            const auto unite = [&](int a, int b) {
                if (a < 0 || b < 0) {
                    return;
                }
                const int rootA = find(a);
                const int rootB = find(b);
                if (rootA == rootB) {
                    return;
                }
                if (rootA < rootB) {
                    parent[static_cast<size_t>(rootB)] = rootA;
                } else {
                    parent[static_cast<size_t>(rootA)] = rootB;
                }
            };

            for (const RuleSet::Condition &condition : rules.conditions) {
                if (condition.kind != WinConditionType::Match)
                    continue;
                unite(condition.subjectSlot, condition.flagSlot);
                if (condition.subjectSlot >= 0) {
                    matched[static_cast<size_t>(condition.subjectSlot)] =
                        true;
                }
            }
            for (int keyholeSlot : rules.keyholeSlots) {
                const EntityDef &keyhole =
                    rules.entities[static_cast<size_t>(keyholeSlot)];
                unite(keyhole.keySlot, keyholeSlot);
            }
            for (int slot = 0; slot < count; ++slot) {
                const EntityDef &def =
                    rules.entities[static_cast<size_t>(slot)];
                if (def.isClone)
                    unite(slot, def.parentSlot);
            }

            // 颜色顺序：玩家 → 有目标的箱子 → parabox/克隆 → 钥匙/钥匙孔、
            // 灯/门/压力板/开关等装置。玩家、箱子和 parabox 共用同一归属池。
            std::vector<int> groupOf(static_cast<size_t>(count), -1);
            int nextGroup = 0;
            const auto assignGroup = [&](int slot) {
                if (slot < 0)
                    return;
                const int root = find(slot);
                if (groupOf[static_cast<size_t>(root)] < 0) {
                    groupOf[static_cast<size_t>(root)] = nextGroup;
                    ++nextGroup;
                }
            };
            for (int slot : rules.playerSlots)
                assignGroup(slot);
            for (int slot = 0; slot < count; ++slot) {
                const EntityDef &def =
                    rules.entities[static_cast<size_t>(slot)];
                if (def.isBox && matched[static_cast<size_t>(slot)])
                    assignGroup(slot);
            }
            // parabox 也要有归属色：它的目标地图按父箱着色；克隆随父箱
            for (int slot = 0; slot < count; ++slot) {
                const EntityDef &def =
                    rules.entities[static_cast<size_t>(slot)];
                if (def.isParabox || def.isClone)
                    assignGroup(slot);
            }
            // 每盏灯、每扇门、每块压力板、每个开关独立配色：
            // 颜色区分身份，亮灭/开关/压住等状态由字形区分；传送带保持不上色
            for (int slot = 0; slot < count; ++slot) {
                const EntityDef &def =
                    rules.entities[static_cast<size_t>(slot)];
                if (def.isPlayer || def.isBox || def.isParabox || def.isClone)
                    continue;
                if (def.isKeyhole || def.isKey || def.isLamp || def.isDoor ||
                    def.isPlate || def.isSwitch) {
                    assignGroup(slot);
                }
            }

            constexpr size_t paletteSize = kPaletteSize;
            for (int slot = 0; slot < count; ++slot) {
                const EntityDef &def =
                    rules.entities[static_cast<size_t>(slot)];
                if (def.isBox && !matched[static_cast<size_t>(slot)]) {
                    colors[static_cast<size_t>(slot)] = kNeutralColor;
                    continue;
                }
                const int group =
                    groupOf[static_cast<size_t>(find(slot))];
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

        std::string_view facingName(Orientation orientation, bool ascii) {
            const Direction facing =
                applyOrientation(orientation, Direction::North);
            switch (facing) {
            case Direction::North:
                return tr(ascii, "北", "N");
            case Direction::South:
                return tr(ascii, "南", "S");
            case Direction::West:
                return tr(ascii, "西", "W");
            case Direction::East:
                return tr(ascii, "东", "E");
            }
            return tr(ascii, "北", "N");
        }

        /** 地图所属父箱：Oracle 看它的源地图 */
        int mapOwnerSlot(const RuleSet &rules, int mapIndex) {
            const MapInfo &map = rules.maps[static_cast<size_t>(mapIndex)];
            const int source = map.oracle ? map.sourceMap : mapIndex;
            return rules.parentOfMap(source);
        }

        std::string mapHeader(const RuleSet &rules, const World &world,
                              int mapIndex,
                              const std::vector<char> &dynamicGlyphs,
                              const std::vector<std::string_view> &slotColors,
                              bool color, bool ascii) {
            const MapInfo &map = rules.maps[static_cast<size_t>(mapIndex)];
            std::string header;
            if (map.oracle) {
                const std::string &source =
                    rules.maps[static_cast<size_t>(map.sourceMap)].id;
                header = "[oracle " + source + ":" +
                         (map.oracleEpsilon ? "epsilon" : "infinity") + " " +
                         std::to_string(map.width) + tr(ascii, "×", "x") +
                         std::to_string(map.height) + "]";
                return header;
            }
            header = "[map " + map.id + " " + std::to_string(map.width) +
                     tr(ascii, "×", "x") + std::to_string(map.height);
            const int parent = rules.parentOfMap(mapIndex);
            if (parent >= 0) {
                header += " parent:";
                const std::string_view parentColor =
                    slotColors[static_cast<size_t>(parent)];
                if (color && !parentColor.empty()) {
                    header += parentColor;
                    header += rules.entities[static_cast<size_t>(parent)].id;
                    header += "\x1b[0m";
                } else {
                    header += rules.entities[static_cast<size_t>(parent)].id;
                }
                if (parent < static_cast<int>(dynamicGlyphs.size())) {
                    header += ' ';
                    if (color && !parentColor.empty()) {
                        header += parentColor;
                        header += '[';
                        header += dynamicGlyphs[static_cast<size_t>(parent)];
                        header += ']';
                        header += "\x1b[0m";
                    } else {
                        header += '[';
                        header += dynamicGlyphs[static_cast<size_t>(parent)];
                        header += ']';
                    }
                }
            }
            if (((world.cut >> mapIndex) & 1) != 0)
                header += " (cut)";
            header += "]";
            return header;
        }

        std::string entityLegendLine(const RuleSet &rules, const World &world,
                                     uint64_t doors, uint64_t lamps,
                                     const std::vector<char> &dynamicGlyphs,
                                     int slot, bool ascii,
                                     std::string_view color = {}) {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            const Cell &cell = world.cell[slot];
            std::string line;
            if (!color.empty()) {
                line += color;
                line += glyphForSlot(rules, world, doors, lamps,
                                     dynamicGlyphs, slot);
                line += "\x1b[0m";
            } else {
                line += glyphForSlot(rules, world, doors, lamps,
                                     dynamicGlyphs, slot);
            }
            line += ' ';
            if (def.isPlayer)
                line += tr(ascii, "玩家 ", "player ");
            else if (def.isBox)
                line += tr(ascii, "箱子 ", "box ");
            else if (def.isKey)
                line += tr(ascii, "钥匙 ", "key ");
            else if (def.isParabox)
                line += "parabox ";
            else if (def.isClone)
                line += tr(ascii, "克隆 ", "clone ");
            else if (def.isFlag)
                line += tr(ascii, "目标 ", "target ");
            else if (def.isDoor)
                line += tr(ascii, "门 ", "door ");
            else if (def.isPlate)
                line += tr(ascii, "压力板 ", "plate ");
            else if (def.isSwitch)
                line += tr(ascii, "开关 ", "switch ");
            else if (def.isKeyhole)
                line += tr(ascii, "钥匙孔 ", "keyhole ");
            else if (def.isLamp)
                line += tr(ascii, "灯 ", "lamp ");
            else if (def.isConveyor)
                line += tr(ascii, "传送带 ", "conveyor ");
            else
                return {};
            if (!color.empty()) {
                line += color;
                line += def.id;
                line += "\x1b[0m";
            } else {
                line += def.id;
            }
            if (cell.map >= 0 && cell.map < static_cast<int>(rules.maps.size())) {
                line += " @ " + rules.maps[static_cast<size_t>(cell.map)].id +
                        "(" + std::to_string(cell.x) + "," +
                        std::to_string(cell.y) + ")";
            }
            if (def.isPlayer) {
                line += tr(ascii, " 朝", " facing ");
                line += facingName(Orientation{world.orient[slot]}, ascii);
                if (orientationMirrored(Orientation{world.orient[slot]}))
                    line += tr(ascii, " 镜像", " mirrored");
            } else if (def.isParabox) {
                if (def.targetMap >= 0) {
                    line += " -> " +
                            rules.maps[static_cast<size_t>(def.targetMap)].id;
                }
                line += tr(ascii, " 朝", " facing ");
                line += facingName(Orientation{world.orient[slot]}, ascii);
                if (orientationMirrored(Orientation{world.orient[slot]}))
                    line += tr(ascii, " 镜像", " mirrored");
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
                line += tr(ascii, " 朝", " facing ");
                line += facingName(Orientation{world.orient[slot]}, ascii);
                if (orientationMirrored(Orientation{world.orient[slot]}))
                    line += tr(ascii, " 镜像", " mirrored");
            } else if (def.isDoor) {
                line += ((doors >> slot) & 1) != 0
                            ? tr(ascii, "（开）", " (open)")
                            : tr(ascii, "（关）", " (closed)");
            } else if (def.isPlate) {
                line += movableAt(rules, world, cell)
                            ? tr(ascii, "（已压）", " (pressed)")
                            : tr(ascii, "（未压）", " (unpressed)");
            } else if (def.isSwitch) {
                line += ((world.latch >> slot) & 1) != 0
                            ? tr(ascii, "（开）", " (on)")
                            : tr(ascii, "（关）", " (off)");
            } else if (def.isKeyhole) {
                line += world.keyholeActive(rules, slot)
                            ? tr(ascii, "（已激活）", " (active)")
                            : tr(ascii, "（未激活）", " (inactive)");
            } else if (def.isLamp) {
                line += ((lamps >> slot) & 1) != 0
                            ? tr(ascii, "（亮）", " (lit)")
                            : tr(ascii, "（灭）", " (off)");
            } else if (def.isConveyor) {
                line += tr(ascii, "（入口 ", " (in: ");
                line += std::string(directionName(def.entrance));
                line += tr(ascii, " → 出口 ", " -> out: ");
                line += std::string(directionName(def.exit));
                line += tr(ascii, "）", ")");
            } else if (def.isKey) {
                if (((world.latchedKeys >> slot) & 1) != 0)
                    line += tr(ascii, "（已锁存）", " (latched)");
            }
            return line;
        }

        std::vector<std::string> relationshipLines(
            const RuleSet &rules, const World &world, uint64_t doors,
            uint64_t lamps,
            const std::map<std::string, int> &portalIndices,
            const std::vector<std::string_view> &slotColors, bool color,
            bool ascii) {
            std::vector<std::string> lines;

            const auto entityName = [&](int slot) -> std::string {
                if (slot < 0)
                    return "?";
                const std::string &id =
                    rules.entities[static_cast<size_t>(slot)].id;
                if (!color)
                    return id;
                const std::string_view slotColor =
                    slotColors[static_cast<size_t>(slot)];
                if (slotColor.empty())
                    return id;
                std::string out;
                out.reserve(slotColor.size() + id.size() + 4);
                out += slotColor;
                out += id;
                out += "\x1b[0m";
                return out;
            };
            const auto signalSourceNames = [&](const EntityDef &def) {
                std::string names;
                for (int slot = 0; slot < rules.entityCount; ++slot) {
                    if (((def.signalMask >> static_cast<uint64_t>(slot)) & 1) ==
                        0) {
                        continue;
                    }
                    if (!names.empty())
                        names += ", ";
                    names += entityName(slot);
                }
                return names;
            };

            for (int keyholeSlot : rules.keyholeSlots) {
                const EntityDef &keyhole =
                    rules.entities[static_cast<size_t>(keyholeSlot)];
                lines.push_back(
                    tr(ascii, "钥匙 ", "key ") +
                    entityName(keyhole.keySlot) +
                    tr(ascii, " -> 钥匙孔 ", " -> keyhole ") +
                    entityName(keyholeSlot) +
                    (world.keyholeActive(rules, keyholeSlot)
                         ? tr(ascii, "（已激活）", " (active)")
                         : tr(ascii, "（未激活）", " (inactive)")));
            }
            for (int keySlot : rules.keySlots) {
                const EntityDef &key =
                    rules.entities[static_cast<size_t>(keySlot)];
                if (key.keyholeSlot < 0)
                    lines.push_back(tr(ascii, "钥匙 ", "key ") +
                                    entityName(keySlot) +
                                    tr(ascii, " -> 无钥匙孔", " -> no keyhole"));
            }

            for (int slot : rules.doorSlots) {
                const EntityDef &door =
                    rules.entities[static_cast<size_t>(slot)];
                std::string line =
                    tr(ascii, "门 ", "door ") + entityName(slot) + " <- ";
                if (!door.hasSignals) {
                    line += tr(ascii, "常开", "always open");
                } else {
                    line += signalSourceNames(door);
                    line += door.signalAll ? tr(ascii, "（全部，当前", " (all, now ")
                                           : tr(ascii, "（任一，当前", " (any, now ");
                    line += ((doors >> slot) & 1) != 0
                                ? tr(ascii, "开）", "open)")
                                : tr(ascii, "关）", "closed)");
                }
                lines.push_back(std::move(line));
            }

            for (int slot : rules.lampSlots) {
                const EntityDef &lamp =
                    rules.entities[static_cast<size_t>(slot)];
                std::string line =
                    tr(ascii, "灯 ", "lamp ") + entityName(slot) + " <- ";
                if (!lamp.hasSignals) {
                    line += tr(ascii, "常亮", "always lit");
                } else {
                    line += signalSourceNames(lamp);
                    line += lamp.signalAll ? tr(ascii, "（全部，当前", " (all, now ")
                                           : tr(ascii, "（任一，当前", " (any, now ");
                    line += ((lamps >> slot) & 1) != 0
                                ? tr(ascii, "亮）", "lit)")
                                : tr(ascii, "灭）", "off)");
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
                const auto indexIt = portalIndices.find(link.id);
                const std::string label =
                    indexIt == portalIndices.end()
                        ? "?"
                        : portalLabel(indexIt->second);
                std::string portalId = link.id;
                if (color && indexIt != portalIndices.end()) {
                    portalId = std::string(portalColor(indexIt->second)) +
                               link.id + "\x1b[0m";
                }
                lines.push_back(
                    tr(ascii, "传送门 ", "portal ") + portalId + " (" + label +
                    "): " +
                    endText(link.fromMap, link.fromX, link.fromY,
                            link.fromNormal) +
                    " <-> " +
                    endText(link.toMap, link.toX, link.toY, link.toNormal));
            }

            if (!rules.conditions.empty()) {
                std::string line = tr(ascii, "条件: ", "conditions: ");
                for (size_t i = 0; i < rules.conditions.size(); ++i) {
                    if (i > 0)
                        line += ", ";
                    const RuleSet::Condition &condition = rules.conditions[i];
                    switch (condition.kind) {
                    case WinConditionType::Match:
                        line += entityName(condition.subjectSlot) +
                                " -> " + entityName(condition.flagSlot);
                        break;
                    case WinConditionType::EnterOracle:
                        line += entityName(condition.subjectSlot) +
                                " -> oracle:" +
                                rules.maps[static_cast<size_t>(
                                               condition.mapIndex)]
                                    .id +
                                (condition.oracleEpsilon ? ":epsilon"
                                                         : ":infinity");
                        break;
                    case WinConditionType::Lamps:
                        for (size_t lamp = 0;
                             lamp < condition.lampStates.size(); ++lamp) {
                            if (lamp > 0)
                                line += ", ";
                            line += tr(ascii, "灯 ", "lamp ");
                            line += entityName(
                                condition.lampStates[lamp].first);
                            line += condition.lampStates[lamp].second
                                        ? tr(ascii, " 亮", " on")
                                        : tr(ascii, " 灭", " off");
                        }
                        break;
                    case WinConditionType::MapCut:
                        line += tr(ascii, "切地图 ", "cut map ") +
                                rules.maps[static_cast<size_t>(
                                               condition.mapIndex)]
                                    .id;
                        break;
                    case WinConditionType::EntityCut:
                        line += entityName(condition.subjectSlot) +
                                tr(ascii, " 被切", " cut");
                        break;
                    case WinConditionType::SelfContain:
                        line += entityName(condition.subjectSlot) +
                                tr(ascii, " 在自己空间", " self-contained");
                        break;
                    case WinConditionType::Loop:
                        line += tr(ascii, "构造循环", "loop");
                        break;
                    }
                }
                lines.push_back(std::move(line));
            }

            return lines;
        }

    } // namespace

    std::vector<std::string_view> entityColors(const RuleSet &rules) {
        return assignSlotColors(rules);
    }

    std::string renderWorld(const RuleSet &rules, const World &world,
                            const RenderOptions &options) {
        const uint64_t doors = world.openDoors(rules);
        const uint64_t lamps = world.litLamps(rules);
        const std::vector<char> dynamicGlyphs = assignDynamicGlyphs(rules);
        const std::vector<std::string_view> slotColors =
            assignSlotColors(rules);

        std::map<std::string, int> portalIndices;
        std::vector<std::array<std::string_view, 4>> portalEdges(
            static_cast<size_t>(rules.totalCells));
        std::vector<std::vector<int>> portalCellIndices(
            static_cast<size_t>(rules.totalCells));
        std::vector<std::string_view> portalCellColors(
            static_cast<size_t>(rules.totalCells));
        for (const PortalLink &link : rules.portalLinks) {
            auto inserted = portalIndices.emplace(
                link.id, static_cast<int>(portalIndices.size()) + 1);
            const int index = inserted.first->second;
            const std::string_view color = portalColor(index);
            const auto addEndpoint = [&](int map, int x, int y,
                                         Direction normal) {
                const int cellId = rules.cellId(
                    Cell{static_cast<int16_t>(map), static_cast<int16_t>(x),
                         static_cast<int16_t>(y)});
                if (cellId < 0)
                    return;
                portalEdges[static_cast<size_t>(cellId)]
                           [static_cast<size_t>(normal)] = color;
                std::vector<int> &indices =
                    portalCellIndices[static_cast<size_t>(cellId)];
                if (std::find(indices.begin(), indices.end(), index) ==
                    indices.end()) {
                    indices.push_back(index);
                }
            };
            addEndpoint(link.fromMap, link.fromX, link.fromY,
                        link.fromNormal);
            addEndpoint(link.toMap, link.toX, link.toY, link.toNormal);
        }
        for (size_t cell = 0; cell < portalCellIndices.size(); ++cell) {
            const std::vector<int> &indices = portalCellIndices[cell];
            if (indices.size() == 1) {
                portalCellColors[cell] = portalColor(indices[0]);
            } else if (indices.size() > 1) {
                portalCellColors[cell] = "\x1b[97m";
            }
        }

        std::vector<int> plateAtCell(
            static_cast<size_t>(rules.totalCells), -1);
        for (int slot : rules.plateSlots) {
            const int cellId = rules.cellId(
                rules.entities[static_cast<size_t>(slot)].home);
            if (cellId >= 0)
                plateAtCell[static_cast<size_t>(cellId)] = slot;
        }
        std::vector<int> keyholeAtCell(
            static_cast<size_t>(rules.totalCells), -1);
        for (int slot : rules.keyholeSlots) {
            const int cellId = rules.cellId(
                rules.entities[static_cast<size_t>(slot)].home);
            if (cellId >= 0)
                keyholeAtCell[static_cast<size_t>(cellId)] = slot;
        }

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
        if (options.showMap) {
            for (int mapIndex = 0;
                 mapIndex < static_cast<int>(rules.maps.size()); ++mapIndex) {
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
                out += mapHeader(rules, world, mapIndex, dynamicGlyphs,
                                 slotColors, options.color, options.ascii);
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

                // 钥匙在孔里时让钥匙孔盖住钥匙，显示 H/[H]
                for (size_t local = 0; local < cellCount; ++local) {
                    const int global = map.offset + static_cast<int>(local);
                    const int keyhole =
                        keyholeAtCell[static_cast<size_t>(global)];
                    if (keyhole < 0 ||
                        !world.keyholeActive(rules, keyhole)) {
                        continue;
                    }
                    if (owner[local] >= 0 &&
                        !rules.entities[static_cast<size_t>(owner[local])]
                             .isKey) {
                        continue;
                    }
                    owner[local] = keyhole;
                    cells[local] = glyphForSlot(rules, world, doors, lamps,
                                                dynamicGlyphs, keyhole);
                }

                const bool wide =
                    options.cellWidth > 1 || options.cellHeight > 1;
                const int wallOwner = mapOwnerSlot(rules, mapIndex);
                const std::string_view wallBase =
                    wallOwner >= 0
                        ? slotColors[static_cast<size_t>(wallOwner)]
                        : std::string_view{};
                if (!wide) {
                    for (int y = 0; y < map.height; ++y) {
                        for (int x = 0; x < map.width; ++x) {
                            const size_t local =
                                static_cast<size_t>(y) *
                                    static_cast<size_t>(map.width) +
                                static_cast<size_t>(x);
                            const int slot = owner[local];
                            const int global =
                                map.offset + static_cast<int>(local);
                            std::string_view color =
                                slot >= 0 ? slotColors[static_cast<size_t>(slot)]
                                          : std::string_view{};
                            char glyph = cells[local];
                            if (glyph == '#') {
                                if (global >= 0 &&
                                    global < static_cast<int>(
                                                 portalCellColors.size()) &&
                                    !portalCellColors[static_cast<size_t>(global)]
                                         .empty()) {
                                    color = portalCellColors[static_cast<size_t>(
                                        global)];
                                    glyph = '@';
                                } else if (color.empty()) {
                                    color = wallBase;
                                }
                            }
                            if (options.color && !color.empty()) {
                                out += color;
                                out += glyph;
                                out += "\x1b[0m";
                            } else {
                                out += glyph;
                            }
                        }
                        out += '\n';
                    }
                } else {
                    std::vector<CellArt> art(cellCount);
                    for (size_t local = 0; local < cellCount; ++local) {
                        const int global =
                            map.offset + static_cast<int>(local);
                        const char glyph = cells[local];
                        if (glyph == '#') {
                            const bool oracleCenter =
                                map.oracle &&
                                local ==
                                    static_cast<size_t>(
                                        (map.height / 2) * map.width +
                                        map.width / 2);
                            if (oracleCenter && wallOwner >= 0) {
                                art[local] = oracleCenterArt(
                                    map.oracleEpsilon,
                                    dynamicGlyphs[static_cast<size_t>(wallOwner)],
                                    wallBase);
                            } else {
                                art[local] = wallArt(
                                    portalEdges[static_cast<size_t>(global)],
                                    wallBase);
                            }
                            continue;
                        }
                        if (glyph == '.') {
                            art[local] = floorArt();
                            continue;
                        }
                        const int slot = owner[local];
                        if (slot < 0) {
                            art[local] = floorArt();
                            continue;
                        }
                        const EntityDef &def =
                            rules.entities[static_cast<size_t>(slot)];
                        char artGlyph = glyph;
                        if (def.isClone && def.parentSlot >= 0) {
                            artGlyph = glyphForSlot(
                                rules, world, doors, lamps, dynamicGlyphs,
                                def.parentSlot);
                        }
                        art[local] =
                            entityArt(rules, world, slot, artGlyph,
                                      slotColors[static_cast<size_t>(slot)]);
                        const int plateSlot =
                            plateAtCell[static_cast<size_t>(global)];
                        const bool plateVisible =
                            plateSlot >= 0 && world.visible(rules, plateSlot);
                        const bool pressed =
                            plateVisible &&
                            movableAt(rules, world, world.cell[slot]);
                        // 压力板底面也用它自己的身份色，压住状态由 _ / = 与
                        // 底框区分；与单独显示时的颜色保持一致
                        const std::string_view plateColor =
                            plateVisible
                                ? slotColors[static_cast<size_t>(plateSlot)]
                                : std::string_view{};

                        int conveyorSlot = -1;
                        if (global >= 0 &&
                            global < static_cast<int>(
                                         rules.conveyorAtCell.size())) {
                            conveyorSlot =
                                rules.conveyorAtCell[static_cast<size_t>(
                                    global)];
                            if (conveyorSlot >= 0 &&
                                !world.visible(rules, conveyorSlot)) {
                                conveyorSlot = -1;
                            }
                        }
                        const bool flagOnConveyor =
                            def.isFlag && conveyorSlot >= 0;
                        if (flagOnConveyor) {
                            const EntityDef &conveyor =
                                rules.entities[static_cast<size_t>(
                                    conveyorSlot)];
                            // flag + conveyor：底行保留传送带的出口箭头，
                            // 在左起第二格标出 flag，而不是压力板的底面
                            art[local] = entityArt(
                                rules, world, conveyorSlot,
                                conveyorGlyph(conveyor.exit),
                                slotColors[static_cast<size_t>(conveyorSlot)]);
                            art[local].rows[2][1] = glyph;
                            art[local].charColors[2][1] =
                                slotColors[static_cast<size_t>(slot)];
                        }

                        if (plateVisible && !pressed && !flagOnConveyor) {
                            if (def.isConveyor) {
                                underscoreBottom(art[local]);
                            } else {
                                art[local].rows[2] = "+___+";
                            }
                            if (!def.isPlate) {
                                paintPlateSurface(art[local], plateColor);
                            }
                        }
                        if (pressed && !flagOnConveyor) {
                            markPlatePressed(art[local]);
                            paintPlateSurface(art[local], plateColor);
                        }

                        int occupants[kMaxEntities];
                        const int occupantCount = entitiesAt(
                            rules, world, world.cell[slot], occupants,
                            kMaxEntities);
                        int badgeSlot = -1;
                        int badgePriority = -1;
                        for (int i = 0; i < occupantCount; ++i) {
                            const int other = occupants[i];
                            if (other == slot)
                                continue;
                            const EntityDef &otherDef =
                                rules.entities[static_cast<size_t>(other)];
                            if (otherDef.isConveyor || otherDef.isPlate)
                                continue;
                            const int priority = priorityForSlot(otherDef);
                            if (priority > badgePriority) {
                                badgePriority = priority;
                                badgeSlot = other;
                            }
                        }
                        if (badgeSlot >= 0) {
                            art[local].rows[2][1] = glyphForSlot(
                                rules, world, doors, lamps, dynamicGlyphs,
                                badgeSlot);
                            art[local].charColors[2][1] =
                                slotColors[static_cast<size_t>(badgeSlot)];
                        }
                        if (conveyorSlot >= 0 && !def.isConveyor &&
                            !flagOnConveyor) {
                            art[local].rows[2][3] = '~';
                            art[local].charColors[2][3] = std::string_view{};
                        }
                    }

                    for (int y = 0; y < map.height; ++y) {
                        for (int sub = 0; sub < options.cellHeight; ++sub) {
                            for (int x = 0; x < map.width; ++x) {
                                const size_t local =
                                    static_cast<size_t>(y) *
                                        static_cast<size_t>(map.width) +
                                    static_cast<size_t>(x);
                                const CellArt &cell = art[local];
                                bool hasCharColor = false;
                                for (int c = 0; c < options.cellWidth; ++c) {
                                    if (!cell.charColors[static_cast<size_t>(sub)]
                                                        [static_cast<size_t>(c)]
                                                            .empty()) {
                                        hasCharColor = true;
                                        break;
                                    }
                                }
                                if (options.color && hasCharColor) {
                                    const std::string_view rowColor =
                                        cell.rowColors[static_cast<size_t>(sub)];
                                    for (int c = 0; c < options.cellWidth; ++c) {
                                        const std::string_view color =
                                            cell.charColors[static_cast<size_t>(sub)]
                                                           [static_cast<size_t>(c)];
                                        const char glyph =
                                            cell.rows[static_cast<size_t>(sub)]
                                                     [static_cast<size_t>(c)];
                                        if (!color.empty()) {
                                            out += color;
                                            out += glyph;
                                            out += "\x1b[0m";
                                        } else if (!rowColor.empty()) {
                                            out += rowColor;
                                            out += glyph;
                                            out += "\x1b[0m";
                                        } else {
                                            out += glyph;
                                        }
                                    }
                                } else if (options.color &&
                                           !cell.rowColors[static_cast<size_t>(sub)]
                                                .empty()) {
                                    out += cell.rowColors[static_cast<size_t>(sub)];
                                    out += cell.rows[static_cast<size_t>(sub)];
                                    out += "\x1b[0m";
                                } else {
                                    out += cell.rows[static_cast<size_t>(sub)];
                                }
                            }
                            out += '\n';
                        }
                    }
                }
            }
        }

        if (options.legend) {
            if (options.legendKey) {
                out += tr(options.ascii,
                          "图例: # 墙  @ 传送门(墙)  . 空地  O 箱子  k 钥匙  x 目标  "
                          "^>v< 传送带  ~ 传送带(重叠)  D/d 门  _/= 压力板  "
                          "s/S 开关  h/H 钥匙孔  l/L 灯\n",
                          "legend: # wall  @ portal(wall)  . floor  O box  k key  "
                          "x target  ^>v< conveyor  ~ conveyor(overlap)  D/d door  "
                          "_/= plate  s/S switch  h/H keyhole  l/L lamp\n");
            }
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                if (!world.visible(rules, slot))
                    continue;
                const EntityDef &def =
                    rules.entities[static_cast<size_t>(slot)];
                if (def.isConveyor && !options.conveyorDetails)
                    continue;
                if (options.mapFilter >= 0 &&
                    world.cell[slot].map != options.mapFilter) {
                    continue;
                }
                const std::string_view color =
                    options.color
                        ? slotColors[static_cast<size_t>(slot)]
                        : std::string_view{};
                const std::string line = entityLegendLine(
                    rules, world, doors, lamps, dynamicGlyphs, slot,
                    options.ascii, color);
                if (!line.empty()) {
                    out += line;
                    out += '\n';
                }
            }
            const std::vector<std::string> relations = relationshipLines(
                rules, world, doors, lamps, portalIndices, slotColors,
                options.color, options.ascii);
            if (!relations.empty()) {
                out += tr(options.ascii, "关联:\n", "relations:\n");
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
