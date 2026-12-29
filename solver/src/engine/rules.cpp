// SPDX-License-Identifier: MIT

#include "engine/rules.h"

#include <algorithm>
#include <stdexcept>

namespace parallel {

    namespace {

        [[noreturn]] void fail(const std::string &message) {
            throw std::runtime_error("规则构建失败：" + message);
        }

        std::string surfaceKey(const std::string &mapId, int x, int y,
                               Direction normal) {
            return mapId + "|" + std::to_string(x) + "," + std::to_string(y) + "|" +
                   std::string(directionEnumName(normal));
        }

    } // namespace

    int RuleSet::cellId(const Cell &cell) const {
        if (cell.map < 0 || cell.map >= static_cast<int>(maps.size()))
            return -1;
        const MapInfo &map = maps[static_cast<size_t>(cell.map)];
        if (cell.x < 0 || cell.y < 0 || cell.x >= map.width ||
            cell.y >= map.height) {
            return -1;
        }
        return map.offset + cell.y * map.width + cell.x;
    }

    Cell RuleSet::cellAt(int id) const {
        if (id < 0 || id >= static_cast<int>(cellById.size()))
            return Cell{};
        return cellById[static_cast<size_t>(id)];
    }

    bool RuleSet::validCell(const Cell &cell) const {
        return cellId(cell) >= 0;
    }

    bool RuleSet::blocked(const Cell &cell) const {
        if (cell.map < 0 || cell.map >= static_cast<int>(maps.size()))
            return true;
        const MapInfo &map = maps[static_cast<size_t>(cell.map)];
        if (cell.x < 0 || cell.y < 0 || cell.x >= map.width ||
            cell.y >= map.height) {
            return true;
        }
        return map.blocked[static_cast<size_t>(cell.y * map.width + cell.x)] != 0;
    }

    bool RuleSet::boundaryCell(const Cell &cell, Direction direction) const {
        if (cell.map < 0 || cell.map >= static_cast<int>(maps.size()))
            return false;
        const MapInfo &map = maps[static_cast<size_t>(cell.map)];
        switch (direction) {
        case Direction::North:
            return cell.y == 0;
        case Direction::South:
            return cell.y == map.height - 1;
        case Direction::West:
            return cell.x == 0;
        case Direction::East:
            return cell.x == map.width - 1;
        }
        return false;
    }

    Cell RuleSet::centerCell(int map, Direction side) const {
        const MapInfo &info = maps[static_cast<size_t>(map)];
        const int cx = (info.width - 1) / 2;
        const int cy = (info.height - 1) / 2;
        Cell cell;
        cell.map = static_cast<int16_t>(map);
        switch (side) {
        case Direction::North:
            cell.x = static_cast<int16_t>(cx);
            cell.y = 0;
            break;
        case Direction::South:
            cell.x = static_cast<int16_t>(cx);
            cell.y = static_cast<int16_t>(info.height - 1);
            break;
        case Direction::West:
            cell.x = 0;
            cell.y = static_cast<int16_t>(cy);
            break;
        case Direction::East:
            cell.x = static_cast<int16_t>(info.width - 1);
            cell.y = static_cast<int16_t>(cy);
            break;
        }
        return cell;
    }

    int RuleSet::portalExit(const Cell &cell, Direction direction) const {
        if (cell.map < 0 || cell.map >= static_cast<int>(maps.size()))
            return -1;
        const Direction normal = opposite(direction);
        const int id = cellId(cell);
        if (id >= 0) {
            return portalAt[static_cast<size_t>(id) * 4 +
                            static_cast<uint8_t>(normal)];
        }
        const std::string key = surfaceKey(maps[static_cast<size_t>(cell.map)].id,
                                           cell.x, cell.y, normal);
        auto it = portalFallback.find(key);
        return it == portalFallback.end() ? -1 : it->second;
    }

    int RuleSet::parentOfMap(int map) const {
        if (map < 0 || map >= static_cast<int>(parentByMapVec.size()))
            return -1;
        return parentByMapVec[static_cast<size_t>(map)];
    }

    int RuleSet::oracleOf(int map, bool epsilon) const {
        if (map < 0 || map >= static_cast<int>(oraclesBySource.size()))
            return -1;
        return epsilon ? oraclesBySource[static_cast<size_t>(map)].first
                       : oraclesBySource[static_cast<size_t>(map)].second;
    }

    RuleSet RuleSet::fromLevel(const LevelData &level) {
        RuleSet rules;

        // 1. 地图：声明地图在前；随后每张源地图生成 epsilon / infinity Oracle
        for (const MapData &source : level.maps) {
            MapInfo map;
            map.id = source.id;
            map.width = source.width;
            map.height = source.height;
            map.blocked.resize(static_cast<size_t>(map.width * map.height));
            for (int y = 0; y < map.height; ++y) {
                for (int x = 0; x < map.width; ++x) {
                    map.blocked[static_cast<size_t>(y * map.width + x)] =
                        isWallChar(source.tiles[static_cast<size_t>(y)]
                                               [static_cast<size_t>(x)])
                            ? 1
                            : 0;
                }
            }
            rules.declaredMapIndexById[map.id] =
                static_cast<int>(rules.maps.size());
            rules.mapIndexById[map.id] = static_cast<int>(rules.maps.size());
            rules.maps.push_back(std::move(map));
        }
        rules.declaredMapCount = static_cast<int>(rules.maps.size());
        if (static_cast<int>(rules.maps.size()) > kMaxMaps) {
            fail("地图数量超过上限 " + std::to_string(kMaxMaps));
        }

        rules.oraclesBySource.assign(rules.maps.size(), {-1, -1});
        for (int source = 0; source < rules.declaredMapCount; ++source) {
            const std::string sourceId = rules.maps[static_cast<size_t>(source)].id;
            for (bool epsilon : {true, false}) {
                const MapData generated = makeOracleMap(sourceId, epsilon);
                if (rules.mapIndexById.find(generated.id) !=
                    rules.mapIndexById.end()) {
                    fail("运行时 Oracle map id 与关卡地图冲突：" + generated.id);
                }
                MapInfo map;
                map.id = generated.id;
                map.width = generated.width;
                map.height = generated.height;
                map.oracle = true;
                map.oracleEpsilon = epsilon;
                map.sourceMap = source;
                map.blocked.resize(
                    static_cast<size_t>(map.width * map.height));
                for (int y = 0; y < map.height; ++y) {
                    for (int x = 0; x < map.width; ++x) {
                        map.blocked[static_cast<size_t>(y * map.width + x)] =
                            isWallChar(generated.tiles[static_cast<size_t>(y)]
                                                      [static_cast<size_t>(x)])
                                ? 1
                                : 0;
                    }
                }
                const int index = static_cast<int>(rules.maps.size());
                rules.mapIndexById[map.id] = index;
                rules.maps.push_back(std::move(map));
                if (epsilon) {
                    rules.oraclesBySource[static_cast<size_t>(source)].first =
                        index;
                } else {
                    rules.oraclesBySource[static_cast<size_t>(source)].second =
                        index;
                }
            }
        }
        if (static_cast<int>(rules.maps.size()) > kMaxMaps) {
            fail("地图数量（含 Oracle）超过上限 " + std::to_string(kMaxMaps));
        }

        int offset = 0;
        for (MapInfo &map : rules.maps) {
            map.offset = offset;
            offset += map.width * map.height;
        }
        rules.totalCells = offset;
        if (rules.totalCells > kMaxCells) {
            fail("总格数超过上限 " + std::to_string(kMaxCells));
        }
        rules.cellById.resize(static_cast<size_t>(rules.totalCells));
        for (size_t mapIdx = 0; mapIdx < rules.maps.size(); ++mapIdx) {
            const MapInfo &map = rules.maps[mapIdx];
            for (int y = 0; y < map.height; ++y) {
                for (int x = 0; x < map.width; ++x) {
                    const int id = map.offset + y * map.width + x;
                    rules.cellById[static_cast<size_t>(id)] = Cell{
                        static_cast<int16_t>(mapIdx), static_cast<int16_t>(x),
                        static_cast<int16_t>(y)};
                }
            }
        }
        rules.parentByMapVec.assign(rules.maps.size(), -1);

        // 2. 实体槽位：objects 顺序，跳过 portal
        const std::string defaultMap = level.maps[0].id;
        for (const LevelObject &object : level.objects) {
            if (object.type == ObjectType::Portal)
                continue;
            if (static_cast<int>(rules.entities.size()) >= kMaxEntities) {
                fail("实体数量超过上限 " + std::to_string(kMaxEntities));
            }
            const std::string &mapId =
                object.mapId.empty() ? defaultMap : object.mapId;
            auto mapIt = rules.mapIndexById.find(mapId);
            if (mapIt == rules.mapIndexById.end()) {
                fail("对象 " + object.id + " 引用了不存在的地图：" + mapId);
            }
            if (object.x < -32768 || object.x > 32767 || object.y < -32768 ||
                object.y > 32767) {
                fail("对象 " + object.id + " 的坐标超出 int16 范围");
            }

            EntityDef def;
            def.id = object.id;
            def.type = object.type;
            def.home.map = static_cast<int16_t>(mapIt->second);
            def.home.x = static_cast<int16_t>(object.x);
            def.home.y = static_cast<int16_t>(object.y);
            def.orientation = object.orientation;

            def.movable = isMovableType(object.type);
            switch (object.type) {
            case ObjectType::Player:
                def.isPlayer = true;
                def.occupies = true;
                break;
            case ObjectType::Box:
                def.isBox = true;
                def.occupies = true;
                break;
            case ObjectType::Flag:
                def.isFlag = true;
                break;
            case ObjectType::Conveyor:
                def.isConveyor = true;
                def.entrance = object.entrance;
                def.exit = object.exit;
                break;
            case ObjectType::Door:
                def.isDoor = true;
                def.hasSignals = !object.signals.empty();
                def.signalAll = object.signalAll;
                break;
            case ObjectType::Plate:
                def.isPlate = true;
                def.isSignalSource = true;
                break;
            case ObjectType::Switch:
                def.isSwitch = true;
                def.isSignalSource = true;
                def.occupies = true;
                break;
            case ObjectType::Key:
                def.isKey = true;
                def.occupies = true;
                break;
            case ObjectType::Keyhole:
                def.isKeyhole = true;
                def.isSignalSource = true;
                break;
            case ObjectType::Lamp:
                def.isLamp = true;
                def.occupies = true;
                def.hasSignals = !object.signals.empty();
                def.signalAll = object.signalAll;
                break;
            case ObjectType::Parabox:
                def.isParabox = true;
                def.occupies = true;
                break;
            case ObjectType::Clone:
                def.isClone = true;
                def.occupies = true;
                break;
            case ObjectType::Portal:
                break;
            }

            const int slot = static_cast<int>(rules.entities.size());
            rules.slotById[def.id] = slot;
            if (def.movable) {
                def.dynamicRank = static_cast<int>(rules.dynamicSlots.size());
                rules.dynamicSlots.push_back(slot);
            } else {
                rules.staticSlots.push_back(slot);
            }
            rules.entities.push_back(std::move(def));
        }
        rules.entityCount = static_cast<int>(rules.entities.size());

        // 3. 类型相关引用（需要全部槽位就绪）
        for (size_t index = 0; index < level.objects.size(); ++index) {
            const LevelObject &object = level.objects[index];
            if (object.type == ObjectType::Portal)
                continue;
            EntityDef &def = rules.entities[static_cast<size_t>(
                rules.slotById[object.id])];
            if (object.type == ObjectType::Parabox) {
                auto it = rules.mapIndexById.find(object.target);
                if (it == rules.mapIndexById.end()) {
                    fail("parabox " + def.id + " 的 target 地图不存在");
                }
                def.targetMap = it->second;
                const int boxSlot =
                    static_cast<int>(&def - rules.entities.data());
                rules.parentBoxByMap[def.targetMap] = boxSlot;
                if (def.targetMap >= 0 &&
                    def.targetMap <
                        static_cast<int>(rules.parentByMapVec.size())) {
                    rules.parentByMapVec[static_cast<size_t>(def.targetMap)] =
                        boxSlot;
                }
            } else if (object.type == ObjectType::Clone) {
                auto it = rules.slotById.find(object.of);
                if (it == rules.slotById.end()) {
                    fail("克隆 " + def.id + " 的父箱不存在：" + object.of);
                }
                def.parentSlot = it->second;
                def.targetMap = rules.entities[static_cast<size_t>(it->second)]
                                    .targetMap;
            } else if (object.type == ObjectType::Keyhole) {
                auto it = rules.slotById.find(object.key);
                if (it == rules.slotById.end()) {
                    fail("钥匙孔 " + def.id + " 的钥匙不存在：" + object.key);
                }
                def.keySlot = it->second;
                rules.entities[static_cast<size_t>(it->second)].keyholeSlot =
                    static_cast<int>(&def - rules.entities.data());
            } else if (object.type == ObjectType::Door ||
                       object.type == ObjectType::Lamp) {
                for (const std::string &signal : object.signals) {
                    auto it = rules.slotById.find(signal);
                    if (it == rules.slotById.end() ||
                        !rules.entities[static_cast<size_t>(it->second)]
                             .isSignalSource) {
                        def.hasInvalidSignal = true;
                        continue;
                    }
                    def.signalMask |= uint64_t{1} << static_cast<uint64_t>(
                                          it->second);
                }
            }
        }

        // 4. 分类槽位表（保持对象顺序）
        for (int slot = 0; slot < rules.entityCount; ++slot) {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if (def.isConveyor)
                rules.conveyorSlots.push_back(slot);
            if (def.isDoor)
                rules.doorSlots.push_back(slot);
            if (def.isLamp)
                rules.lampSlots.push_back(slot);
            if (def.isSignalSource)
                rules.sourceSlots.push_back(slot);
            if (def.isSwitch) {
                EntityDef &mutableDef = rules.entities[static_cast<size_t>(slot)];
                mutableDef.switchRank =
                    static_cast<int>(rules.switchSlots.size());
                rules.switchSlots.push_back(slot);
            }
            if (def.isKeyhole)
                rules.keyholeSlots.push_back(slot);
            if (def.isPlate)
                rules.plateSlots.push_back(slot);
            if (def.isPlayer) {
                EntityDef &mutableDef = rules.entities[static_cast<size_t>(slot)];
                mutableDef.playerRank =
                    static_cast<int>(rules.playerSlots.size());
                rules.playerSlots.push_back(slot);
            }
            if (def.isKey)
                rules.keySlots.push_back(slot);
        }

        // 4.1 静态格索引与传送带表
        rules.staticCellStart.assign(
            static_cast<size_t>(rules.totalCells) + 1, 0);
        for (int slot : rules.staticSlots) {
            const int id =
                rules.cellId(rules.entities[static_cast<size_t>(slot)].home);
            if (id >= 0)
                ++rules.staticCellStart[static_cast<size_t>(id) + 1];
        }
        for (int cell = 0; cell < rules.totalCells; ++cell) {
            rules.staticCellStart[static_cast<size_t>(cell) + 1] +=
                rules.staticCellStart[static_cast<size_t>(cell)];
        }
        rules.staticCellSlots.resize(rules.staticSlots.size());
        std::vector<int> cursor(rules.staticCellStart.begin(),
                                rules.staticCellStart.end() - 1);
        for (int slot : rules.staticSlots) {
            const int id =
                rules.cellId(rules.entities[static_cast<size_t>(slot)].home);
            if (id >= 0)
                rules.staticCellSlots[static_cast<size_t>(
                    cursor[static_cast<size_t>(id)]++)] = slot;
        }

        rules.conveyorAtCell.assign(static_cast<size_t>(rules.totalCells), -1);
        for (int slot : rules.conveyorSlots) {
            const int id =
                rules.cellId(rules.entities[static_cast<size_t>(slot)].home);
            if (id >= 0 && rules.conveyorAtCell[static_cast<size_t>(id)] < 0)
                rules.conveyorAtCell[static_cast<size_t>(id)] = slot;
        }

        rules.switchAtCell.assign(static_cast<size_t>(rules.totalCells), -1);
        for (int slot : rules.switchSlots) {
            const int id =
                rules.cellId(rules.entities[static_cast<size_t>(slot)].home);
            if (id < 0)
                continue;
            int &entry = rules.switchAtCell[static_cast<size_t>(id)];
            entry = entry == -1 ? slot : -2;
        }

        rules.doorAtCell.assign(static_cast<size_t>(rules.totalCells), -1);
        for (int slot : rules.doorSlots) {
            const int id =
                rules.cellId(rules.entities[static_cast<size_t>(slot)].home);
            if (id < 0)
                continue;
            int &entry = rules.doorAtCell[static_cast<size_t>(id)];
            entry = entry == -1 ? slot : -2;
        }

        rules.staticAliveMask = 0;
        for (int slot : rules.staticSlots) {
            rules.staticAliveMask |= uint64_t{1} << static_cast<uint64_t>(slot);
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if (def.isDoor || def.occupies)
                rules.occupyingStaticSlots.push_back(slot);
        }

        rules.hasDoors = !rules.doorSlots.empty();
        rules.hasSwitches = !rules.switchSlots.empty();
        rules.hasContainers = !rules.parentBoxByMap.empty();
        rules.hasKeys = !rules.keySlots.empty() || !rules.keyholeSlots.empty();
        rules.hasPortals = !level.portalPairs.empty();
        rules.hasConveyors = !rules.conveyorSlots.empty();

        // 5. 传送门表面索引：每对展开成 a→b 与 b→a 两条链接
        rules.portalAt.assign(static_cast<size_t>(rules.totalCells) * 4, -1);
        auto addLink = [&](const std::string &id, const PortalEnd &from,
                           const PortalEnd &to) {
            PortalLink link;
            link.id = id;
            auto fromIt = rules.mapIndexById.find(from.mapId);
            auto toIt = rules.mapIndexById.find(to.mapId);
            link.fromMap =
                fromIt == rules.mapIndexById.end() ? -1 : fromIt->second;
            link.toMap = toIt == rules.mapIndexById.end() ? -1 : toIt->second;
            link.fromX = from.x;
            link.fromY = from.y;
            link.toX = to.x;
            link.toY = to.y;
            link.fromNormal = from.direction;
            link.toNormal = to.direction;
            const int linkIndex = static_cast<int>(rules.portalLinks.size());
            rules.portalLinks.push_back(link);

            if (link.fromMap < 0)
                return; // 未知地图上的表面永远不会被命中
            const Cell fromCell{static_cast<int16_t>(link.fromMap),
                                static_cast<int16_t>(link.fromX),
                                static_cast<int16_t>(link.fromY)};
            const int cell = rules.cellId(fromCell);
            if (cell >= 0) {
                rules.portalAt[static_cast<size_t>(cell) * 4 +
                               static_cast<uint8_t>(link.fromNormal)] = linkIndex;
            } else {
                rules.portalFallback[surfaceKey(
                    rules.maps[static_cast<size_t>(link.fromMap)].id, link.fromX,
                    link.fromY, link.fromNormal)] = linkIndex;
            }
        };
        for (const PortalPairData &pair : level.portalPairs) {
            addLink(pair.id, pair.a, pair.b);
            addLink(pair.id, pair.b, pair.a);
        }

        // 6. 通关条件
        for (const WinCondition &win : level.conditions) {
            Condition condition;
            condition.kind = win.type;
            const auto subjectSlot = [&](const std::string &id) {
                auto it = rules.slotById.find(id);
                if (it == rules.slotById.end()) {
                    fail("通关条件引用了不存在的实体：" + id);
                }
                return it->second;
            };
            const auto mapIndex = [&](const std::string &id) {
                auto it = rules.mapIndexById.find(id);
                if (it == rules.mapIndexById.end()) {
                    fail("通关条件引用了不存在的地图：" + id);
                }
                return it->second;
            };
            switch (win.type) {
            case WinConditionType::Match:
                condition.subjectSlot = subjectSlot(win.player);
                condition.flagSlot = subjectSlot(win.flag);
                break;
            case WinConditionType::EnterOracle:
                condition.subjectSlot = subjectSlot(win.player);
                condition.mapIndex = mapIndex(win.source);
                condition.oracleEpsilon = win.oracleEpsilon;
                break;
            case WinConditionType::Lamps:
                for (const std::string &id : win.on) {
                    condition.lampStates.emplace_back(subjectSlot(id), true);
                }
                for (const std::string &id : win.off) {
                    condition.lampStates.emplace_back(subjectSlot(id), false);
                }
                break;
            case WinConditionType::MapCut:
                condition.mapIndex = mapIndex(win.map);
                break;
            case WinConditionType::EntityCut:
            case WinConditionType::SelfContain:
                condition.subjectSlot = subjectSlot(win.player);
                break;
            case WinConditionType::Loop:
                rules.hasLoopCondition = true;
                break;
            }
            rules.conditions.push_back(std::move(condition));
        }

        // 6.1 可互换箱子：普通 box 且未被任何通关条件引用
        {
            uint64_t referenced = 0;
            for (const Condition &condition : rules.conditions) {
                if (condition.subjectSlot >= 0) {
                    referenced |= uint64_t{1}
                                  << static_cast<uint64_t>(condition.subjectSlot);
                }
                if (condition.flagSlot >= 0) {
                    referenced |= uint64_t{1}
                                  << static_cast<uint64_t>(condition.flagSlot);
                }
                for (const auto &[slot, on] : condition.lampStates) {
                    (void)on;
                    referenced |= uint64_t{1} << static_cast<uint64_t>(slot);
                }
            }
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
                if (!def.isBox || def.isParabox || def.isClone)
                    continue;
                if (((referenced >> slot) & 1) != 0)
                    continue;
                rules.boxSymmetrySlots.push_back(slot);
            }
        }

        // 7. 状态快照的初始动态状态
        rules.initialAlive =
            rules.entityCount >= 64
                ? ~uint64_t{0}
                : ((uint64_t{1} << rules.entityCount) - 1);
        for (const LevelObject &object : level.objects) {
            if (object.type == ObjectType::Portal)
                continue;
            const auto slotIt = rules.slotById.find(object.id);
            if (slotIt == rules.slotById.end())
                fail("对象未建立实体槽位：" + object.id);
            const uint64_t bit =
                uint64_t{1} << static_cast<uint64_t>(slotIt->second);
            if (object.cut)
                rules.initialAlive &= ~bit;
            if (object.type == ObjectType::Switch && object.active)
                rules.initialLatch |= bit;
        }
        for (const std::string &mapId : level.cutMaps) {
            const auto it = rules.mapIndexById.find(mapId);
            if (it == rules.mapIndexById.end())
                fail("cutMaps 引用了不存在的地图：" + mapId);
            rules.initialCut |=
                uint32_t{1} << static_cast<uint32_t>(it->second);
        }
        rules.initialLooped = level.looped;

        // 8. key 位宽布局
        KeyLayout &layout = rules.layout;
        layout.cellBits = 1;
        while ((1 << layout.cellBits) < rules.totalCells)
            ++layout.cellBits;

        layout.cellBase = 0;
        layout.orientBase =
            layout.cellBase +
            static_cast<int>(rules.dynamicSlots.size()) * layout.cellBits;
        layout.latchBase =
            layout.orientBase + static_cast<int>(rules.playerSlots.size()) * 3;
        layout.cutBase =
            layout.latchBase + static_cast<int>(rules.switchSlots.size());
        layout.aliveBase =
            layout.cutBase + static_cast<int>(rules.maps.size());
        layout.totalBits =
            layout.aliveBase + static_cast<int>(rules.dynamicSlots.size());
        layout.wordCount = (layout.totalBits + 63) / 64;
        if (layout.wordCount > 4) {
            fail("状态 key 超过 256 位，关卡规模过大");
        }

        return rules;
    }

} // namespace parallel
