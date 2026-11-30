// SPDX-License-Identifier: MIT

#include "engine/level.h"

#include <cmath>
#include <fstream>
#include <limits>
#include <sstream>
#include <stdexcept>
#include <unordered_map>
#include <unordered_set>
#include <utility>

namespace parallel {

    namespace {

        [[noreturn]] void fail(const std::string &message) {
            throw std::runtime_error("关卡解析失败：" + message);
        }

        const Json &requireMember(const Json &object, const char *key,
                                  const std::string &where) {
            const Json *value = object.find(key);
            if (value == nullptr)
                fail(where + " 缺少字段 " + key);
            return *value;
        }

        std::string requireString(const Json &value, const std::string &where) {
            if (value.type != Json::Type::String || value.string.empty()) {
                fail(where + " 必须是非空字符串");
            }
            return value.string;
        }

        bool requireBool(const Json &value, const std::string &where) {
            if (value.type != Json::Type::Bool)
                fail(where + " 必须是布尔值");
            return value.boolean;
        }

        int requireInt(const Json &value, const std::string &where) {
            if (value.type != Json::Type::Number)
                fail(where + " 必须是数字");
            const double number = value.number;
            if (!std::isfinite(number) || std::floor(number) != number ||
                number < static_cast<double>(std::numeric_limits<int>::min()) ||
                number > static_cast<double>(std::numeric_limits<int>::max())) {
                fail(where + " 必须是整数");
            }
            return static_cast<int>(number);
        }

        struct Position {
            int x = 0;
            int y = 0;
        };

        Position requirePosition(const Json &value, const std::string &where) {
            if (value.type != Json::Type::Object) {
                fail(where + ".position 必须是 { x, y }");
            }
            return Position{requireInt(requireMember(value, "x", where + ".position"),
                                       where + ".position.x"),
                            requireInt(requireMember(value, "y", where + ".position"),
                                       where + ".position.y")};
        }

        Direction requireDirection(const Json &value, const std::string &where) {
            if (value.type != Json::Type::String) {
                fail(where + " 必须是方向名");
            }
            Direction direction = Direction::North;
            if (!parseDirectionName(value.string, direction)) {
                fail(where + " 必须是 north / south / east / west");
            }
            return direction;
        }

        Orientation parseOrientation(const Json *value, const std::string &where) {
            if (value == nullptr)
                return kIdentityOrientation;
            if (value->type != Json::Type::Object) {
                fail(where + ".orientation 必须是对象");
            }
            int rotation = 0;
            if (const Json *field = value->find("rotation")) {
                rotation = requireInt(*field, where + ".orientation.rotation");
                if (rotation < 0 || rotation > 3) {
                    fail(where + ".orientation.rotation 必须是 0–3 的整数");
                }
            }
            bool mirrored = false;
            if (const Json *field = value->find("mirrored")) {
                if (field->type != Json::Type::Bool) {
                    fail(where + ".orientation.mirrored 必须是布尔值");
                }
                mirrored = field->boolean;
            }
            return makeOrientation(rotation, mirrored);
        }

        std::vector<std::string> requireSignals(const Json &value,
                                                const std::string &where) {
            if (value.type != Json::Type::Array || value.array.empty()) {
                fail(where + ".signals 必须是非空数组");
            }
            std::vector<std::string> signals;
            signals.reserve(value.array.size());
            for (size_t i = 0; i < value.array.size(); ++i) {
                signals.push_back(requireString(value.array[i],
                                                where + ".signals[" +
                                                    std::to_string(i) + "]"));
            }
            return signals;
        }

        bool parseSignalAll(const Json *value) {
            if (value == nullptr)
                return false;
            if (value->type != Json::Type::String) {
                fail(".signalMode 必须是 \"any\" 或 \"all\"");
            }
            if (value->string == "all")
                return true;
            if (value->string == "any")
                return false;
            fail(".signalMode 必须是 \"any\" 或 \"all\"");
        }

        PortalEnd parsePortalEnd(const Json &value, const std::string &where,
                                 const std::string &defaultMap) {
            if (value.type != Json::Type::Object) {
                fail(where + " 必须是 { mapId, position, direction }");
            }
            PortalEnd end;
            end.mapId = defaultMap;
            if (const Json *map = value.find("mapId")) {
                end.mapId = requireString(*map, where + ".mapId");
            }
            const Position position =
                requirePosition(requireMember(value, "position", where), where);
            end.x = position.x;
            end.y = position.y;
            end.direction =
                requireDirection(requireMember(value, "direction", where),
                                 where + ".direction");
            return end;
        }

        MapData parseMap(const Json &raw, size_t index) {
            const std::string where = "maps[" + std::to_string(index) + "]";
            if (raw.type != Json::Type::Object)
                fail(where + " 必须是对象");

            MapData map;
            map.id = requireString(requireMember(raw, "id", where), where + ".id");
            const Json &tiles = requireMember(raw, "tiles", where);
            if (tiles.type != Json::Type::Array || tiles.array.empty()) {
                fail("地图 " + map.id + " 缺少 tiles");
            }
            map.tiles.reserve(tiles.array.size());
            for (size_t row = 0; row < tiles.array.size(); ++row) {
                map.tiles.push_back(requireString(
                    tiles.array[row], "地图 " + map.id + " 的 tiles[" +
                                          std::to_string(row) + "]"));
            }
            map.width = static_cast<int>(map.tiles[0].size());
            map.height = static_cast<int>(map.tiles.size());
            for (const std::string &row : map.tiles) {
                if (static_cast<int>(row.size()) != map.width) {
                    fail("地图 " + map.id + " 的 tiles 不是等宽字符画");
                }
            }
            if (map.width % 2 == 0 || map.height % 2 == 0) {
                fail("地图 " + map.id + " 的宽高必须是奇数：宽 " +
                     std::to_string(map.width) + " 高 " + std::to_string(map.height));
            }
            return map;
        }

        LevelObject parseObject(const Json &raw, size_t index,
                                const std::string &defaultMap) {
            const std::string where = "objects[" + std::to_string(index) + "]";
            if (raw.type != Json::Type::Object)
                fail(where + " 必须是对象");

            LevelObject object;
            object.id =
                requireString(requireMember(raw, "id", where), where + ".id");
            const std::string type =
                requireString(requireMember(raw, "type", where), where + ".type");

            // 传送门由两端的表面定位，自己不占格，所以没有 position / map 字段
            if (type == "portal") {
                if (raw.find("cut") != nullptr)
                    fail(where + " 是传送门，不能有 cut");
                object.type = ObjectType::Portal;
                object.a = parsePortalEnd(requireMember(raw, "a", where),
                                          where + ".a", defaultMap);
                object.b = parsePortalEnd(requireMember(raw, "b", where),
                                          where + ".b", defaultMap);
                return object;
            }

            if (const Json *map = raw.find("map")) {
                object.mapId = requireString(*map, where + ".map");
            }
            const Position position = requirePosition(
                requireMember(raw, "position", where), where); // 读取 raw.position
            object.x = position.x;
            object.y = position.y;
            object.orientation = parseOrientation(raw.find("orientation"), where);
            if (const Json *cut = raw.find("cut")) {
                object.cut = requireBool(*cut, where + ".cut");
            }

            if (type == "player") {
                object.type = ObjectType::Player;
            } else if (type == "box") {
                object.type = ObjectType::Box;
            } else if (type == "flag") {
                object.type = ObjectType::Flag;
            } else if (type == "conveyor") {
                object.type = ObjectType::Conveyor;
                object.entrance =
                    requireDirection(requireMember(raw, "entrance", where),
                                     where + ".entrance");
                object.exit = requireDirection(requireMember(raw, "exit", where),
                                               where + ".exit");
            } else if (type == "door") {
                object.type = ObjectType::Door;
                object.signals = requireSignals(requireMember(raw, "signals", where),
                                                where);
                object.signalAll = parseSignalAll(raw.find("signalMode"));
            } else if (type == "plate") {
                object.type = ObjectType::Plate;
            } else if (type == "switch") {
                object.type = ObjectType::Switch;
                if (const Json *active = raw.find("active")) {
                    object.active =
                        requireBool(*active, where + ".active");
                }
            } else if (type == "key") {
                object.type = ObjectType::Key;
            } else if (type == "keyhole") {
                object.type = ObjectType::Keyhole;
                object.key = requireString(requireMember(raw, "key", where),
                                           where + ".key");
            } else if (type == "lamp") {
                object.type = ObjectType::Lamp;
                object.signals = requireSignals(requireMember(raw, "signals", where),
                                                where);
                object.signalAll = parseSignalAll(raw.find("signalMode"));
            } else if (type == "parabox") {
                object.type = ObjectType::Parabox;
                object.target = requireString(requireMember(raw, "target", where),
                                              where + ".target");
            } else if (type == "clone") {
                object.type = ObjectType::Clone;
                if (raw.find("target") != nullptr) {
                    fail(where + " 是克隆，不能有 target");
                }
                object.of = requireString(requireMember(raw, "of", where),
                                          where + ".of");
            } else {
                fail(where + ".type 未知：" + type);
            }
            return object;
        }

        WinCondition parseCondition(const Json &raw, size_t index) {
            const std::string where = "conditions[" + std::to_string(index) + "]";
            if (raw.type != Json::Type::Object)
                fail(where + " 必须是对象");
            const std::string type =
                requireString(requireMember(raw, "type", where), where + ".type");
            WinCondition condition;
            const auto parseList = [&](const char *key) {
                std::vector<std::string> list;
                const Json *value = raw.find(key);
                if (value == nullptr)
                    return list;
                if (value->type != Json::Type::Array)
                    fail(where + "." + key + " 必须是字符串数组");
                for (size_t i = 0; i < value->array.size(); ++i) {
                    list.push_back(requireString(
                        value->array[i],
                        where + "." + key + "[" + std::to_string(i) + "]"));
                }
                return list;
            };

            if (type == "match") {
                condition.type = WinConditionType::Match;
                condition.player =
                    requireString(requireMember(raw, "player", where),
                                  where + ".player");
                condition.flag =
                    requireString(requireMember(raw, "flag", where),
                                  where + ".flag");
            } else if (type == "enter-oracle") {
                condition.type = WinConditionType::EnterOracle;
                condition.player =
                    requireString(requireMember(raw, "player", where),
                                  where + ".player");
                condition.source =
                    requireString(requireMember(raw, "source", where),
                                  where + ".source");
                const std::string kind =
                    requireString(requireMember(raw, "kind", where),
                                  where + ".kind");
                if (kind == "epsilon") {
                    condition.oracleEpsilon = true;
                } else if (kind == "infinity") {
                    condition.oracleEpsilon = false;
                } else {
                    fail(where + ".kind 必须是 epsilon 或 infinity");
                }
            } else if (type == "lamps") {
                condition.type = WinConditionType::Lamps;
                condition.on = parseList("on");
                condition.off = parseList("off");
            } else if (type == "map-cut") {
                condition.type = WinConditionType::MapCut;
                condition.map =
                    requireString(requireMember(raw, "map", where),
                                  where + ".map");
            } else if (type == "entity-cut") {
                condition.type = WinConditionType::EntityCut;
                condition.player =
                    requireString(requireMember(raw, "player", where),
                                  where + ".player");
            } else if (type == "self-contain") {
                condition.type = WinConditionType::SelfContain;
                condition.player =
                    requireString(requireMember(raw, "player", where),
                                  where + ".player");
            } else if (type == "loop") {
                condition.type = WinConditionType::Loop;
            } else {
                fail(where + ".type 未知：" + type);
            }
            return condition;
        }

    } // namespace

    bool isMovableType(ObjectType type) {
        switch (type) {
        case ObjectType::Player:
        case ObjectType::Box:
        case ObjectType::Key:
        case ObjectType::Parabox:
        case ObjectType::Clone:
            return true;
        default:
            return false;
        }
    }

    bool isStaticType(ObjectType type) { return !isMovableType(type); }

    std::string oracleMapId(const std::string &sourceMapId, bool epsilon) {
        return "oracle:" + sourceMapId + ":" + (epsilon ? "epsilon" : "infinity");
    }

    MapData makeOracleMap(const std::string &sourceMapId, bool epsilon) {
        MapData map;
        map.id = oracleMapId(sourceMapId, epsilon);
        map.tiles = {".....", ".....", "..W..", ".....", "....."};
        map.width = 5;
        map.height = 5;
        map.oracle = true;
        map.oracleEpsilon = epsilon;
        map.sourceMapId = sourceMapId;
        return map;
    }

    LevelData parseLevel(const Json &root) {
        if (root.type != Json::Type::Object)
            fail("关卡必须是对象");

        const Json &rawMaps = requireMember(root, "maps", "关卡");
        if (rawMaps.type != Json::Type::Array || rawMaps.array.empty()) {
            fail("关卡缺少 maps");
        }
        LevelData level;
        for (size_t i = 0; i < rawMaps.array.size(); ++i) {
            level.maps.push_back(parseMap(rawMaps.array[i], i));
        }
        {
            std::unordered_set<std::string> mapIds;
            for (const MapData &map : level.maps) {
                if (!mapIds.insert(map.id).second) {
                    fail("地图 id 重复：" + map.id);
                }
            }
        }

        const Json &rawObjects = requireMember(root, "objects", "关卡");
        if (rawObjects.type != Json::Type::Array)
            fail("关卡缺少 objects");
        const std::string defaultMap = level.maps[0].id;
        for (size_t i = 0; i < rawObjects.array.size(); ++i) {
            level.objects.push_back(
                parseObject(rawObjects.array[i], i, defaultMap));
        }

        std::unordered_map<std::string, size_t> byId;
        for (size_t i = 0; i < level.objects.size(); ++i) {
            if (!byId.emplace(level.objects[i].id, i).second) {
                fail("对象 id 重复：" + level.objects[i].id);
            }
        }

        for (const LevelObject &object : level.objects) {
            if (object.cut && !isMovableType(object.type)) {
                fail("对象 " + object.id + " 不是可移动实体，不能单独 cut");
            }
        }

        // 门格只允许空地、钥匙孔、flag 和可移动物体；静态机关不能与门重合。
        for (size_t i = 0; i < level.objects.size(); ++i) {
            const LevelObject &door = level.objects[i];
            if (door.type != ObjectType::Door)
                continue;
            const std::string doorMap =
                door.mapId.empty() ? defaultMap : door.mapId;
            for (size_t j = 0; j < level.objects.size(); ++j) {
                if (j == i)
                    continue;
                const LevelObject &other = level.objects[j];
                if (other.type == ObjectType::Portal)
                    continue;
                const std::string otherMap =
                    other.mapId.empty() ? defaultMap : other.mapId;
                if (otherMap != doorMap || other.x != door.x ||
                    other.y != door.y) {
                    continue;
                }
                if (isMovableType(other.type))
                    continue;
                if (other.type == ObjectType::Flag ||
                    other.type == ObjectType::Keyhole) {
                    continue;
                }
                fail("门 " + door.id + " 的格子里不能放置静态机关 " +
                     other.id + "；只允许空地、钥匙孔、flag 和可移动物体");
            }
        }

        // 同一格最多一个占格对象；非占格装置和门格可以有一个占格对象。
        // cut 的实体和已锁存的钥匙不在状态里，跳过。
        std::unordered_map<std::string, const LevelObject *> keyholeByKey;
        for (const LevelObject &object : level.objects) {
            if (object.type == ObjectType::Keyhole)
                keyholeByKey[object.key] = &object;
        }
        std::unordered_map<std::string, std::string> occupiedCells;
        for (const LevelObject &object : level.objects) {
            if (object.type == ObjectType::Portal || object.cut)
                continue;
            if (!isMovableType(object.type) &&
                object.type != ObjectType::Switch &&
                object.type != ObjectType::Lamp) {
                continue;
            }
            const std::string mapId =
                object.mapId.empty() ? defaultMap : object.mapId;
            if (object.type == ObjectType::Key) {
                auto keyholeIt = keyholeByKey.find(object.id);
                if (keyholeIt != keyholeByKey.end()) {
                    const LevelObject &keyhole = *keyholeIt->second;
                    const std::string keyholeMap =
                        keyhole.mapId.empty() ? defaultMap : keyhole.mapId;
                    if (keyholeMap == mapId && keyhole.x == object.x &&
                        keyhole.y == object.y) {
                        continue;
                    }
                }
            }
            const std::string key = mapId + "|" + std::to_string(object.x) +
                                    "," + std::to_string(object.y);
            auto [it, inserted] = occupiedCells.emplace(key, object.id);
            if (!inserted) {
                fail("占格对象 " + it->second + " 与 " + object.id +
                     " 不能在同一格：" + mapId + " (" +
                     std::to_string(object.x) + ", " +
                     std::to_string(object.y) + ")");
            }
        }

        std::unordered_set<std::string> placeableMaps;
        std::unordered_set<std::string> declaredMaps;
        for (const MapData &map : level.maps) {
            placeableMaps.insert(map.id);
            declaredMaps.insert(map.id);
        }
        std::vector<MapData> placeable;
        placeable.reserve(level.maps.size() * 3);
        for (const MapData &map : level.maps) {
            placeable.push_back(map);
            placeableMaps.insert(oracleMapId(map.id, true));
            placeableMaps.insert(oracleMapId(map.id, false));
            placeable.push_back(makeOracleMap(map.id, true));
            placeable.push_back(makeOracleMap(map.id, false));
        }
        if (const Json *looped = root.find("looped")) {
            level.looped = requireBool(*looped, "looped");
        }
        if (const Json *cutMaps = root.find("cutMaps")) {
            if (cutMaps->type != Json::Type::Array)
                fail("cutMaps 必须是字符串数组");
            std::unordered_set<std::string> seen;
            for (size_t i = 0; i < cutMaps->array.size(); ++i) {
                const std::string id = requireString(
                    cutMaps->array[i],
                    "cutMaps[" + std::to_string(i) + "]");
                if (!seen.insert(id).second)
                    fail("cutMaps 重复引用地图：" + id);
                if (placeableMaps.find(id) == placeableMaps.end())
                    fail("cutMaps 引用了不存在的地图：" + id);
                level.cutMaps.push_back(id);
            }
        }
        for (const LevelObject &object : level.objects) {
            if (object.type == ObjectType::Portal)
                continue;
            if (!object.mapId.empty() &&
                placeableMaps.find(object.mapId) == placeableMaps.end()) {
                fail("对象 " + object.id + " 引用了不存在的地图：" + object.mapId);
            }
        }

        std::unordered_map<std::string, std::string> parentByMap;
        for (const LevelObject &object : level.objects) {
            if (object.type != ObjectType::Parabox)
                continue;
            if (declaredMaps.find(object.target) == declaredMaps.end()) {
                fail("parabox " + object.id + " 的 target 不是已存在的地图：" +
                     object.target);
            }
            auto [it, inserted] = parentByMap.emplace(object.target, object.id);
            if (!inserted) {
                fail("地图 " + object.target + " 有多个父箱：" + it->second +
                     " 和 " + object.id);
            }
        }

        for (const LevelObject &object : level.objects) {
            if (object.type != ObjectType::Clone)
                continue;
            auto it = byId.find(object.of);
            if (it == byId.end() ||
                level.objects[it->second].type != ObjectType::Parabox) {
                fail("克隆 " + object.id + " 的 of 不是 parabox：" + object.of);
            }
        }

        auto placeableMapById = [&](const std::string &id) -> const MapData * {
            for (const MapData &map : placeable) {
                if (map.id == id)
                    return &map;
            }
            return nullptr;
        };
        auto placeableMapOf = [&](const LevelObject &object) -> const MapData * {
            return placeableMapById(object.mapId.empty() ? defaultMap
                                                         : object.mapId);
        };

        for (const LevelObject &object : level.objects) {
            if (object.type == ObjectType::Portal)
                continue;
            const MapData *map = placeableMapOf(object);
            if (map == nullptr)
                continue;
            if (object.x < 0 || object.y < 0 || object.x >= map->width ||
                object.y >= map->height) {
                fail("对象 " + object.id + " 的位置超出地图 " + map->id);
            }
            if (isWallChar(map->tiles[static_cast<size_t>(object.y)]
                                     [static_cast<size_t>(object.x)])) {
                fail("对象 " + object.id + " 不能放在墙上");
            }
        }

        std::unordered_set<std::string> keyholeKeys;
        for (const LevelObject &object : level.objects) {
            if (object.type != ObjectType::Keyhole)
                continue;
            auto it = byId.find(object.key);
            if (it == byId.end() ||
                level.objects[it->second].type != ObjectType::Key) {
                fail("钥匙孔 " + object.id + " 引用的不是钥匙：" + object.key);
            }
            if (!keyholeKeys.insert(object.key).second) {
                fail("钥匙 " + object.key + " 被多个钥匙孔引用");
            }
        }

        const Json &rawConditions = requireMember(root, "conditions", "关卡");
        if (rawConditions.type != Json::Type::Array)
            fail("关卡缺少 conditions");
        for (size_t i = 0; i < rawConditions.array.size(); ++i) {
            level.conditions.push_back(
                parseCondition(rawConditions.array[i], i));
        }
        for (const WinCondition &condition : level.conditions) {
            switch (condition.type) {
            case WinConditionType::Match: {
                auto player = byId.find(condition.player);
                if (player == byId.end()) {
                    fail("通关条件引用了不存在的实体：" + condition.player);
                }
                auto flag = byId.find(condition.flag);
                if (flag == byId.end() ||
                    level.objects[flag->second].type != ObjectType::Flag) {
                    fail("通关条件的 flag 不是目标点：" + condition.flag);
                }
                break;
            }
            case WinConditionType::EnterOracle: {
                auto player = byId.find(condition.player);
                if (player == byId.end()) {
                    fail("通关条件引用了不存在的实体：" + condition.player);
                }
                bool declared = false;
                for (const MapData &map : level.maps) {
                    if (map.id == condition.source) {
                        declared = true;
                        break;
                    }
                }
                if (!declared) {
                    fail("通关条件的 source 不是声明地图：" +
                         condition.source);
                }
                break;
            }
            case WinConditionType::Lamps: {
                if (condition.on.empty() && condition.off.empty()) {
                    fail("通关条件 lamps 至少需要一盏灯");
                }
                std::unordered_set<std::string> lamps;
                for (const std::vector<std::string> *list :
                     {&condition.on, &condition.off}) {
                    for (const std::string &id : *list) {
                        if (!lamps.insert(id).second) {
                            fail("通关条件 lamps 重复引用了灯：" + id);
                        }
                        auto lamp = byId.find(id);
                        if (lamp == byId.end() ||
                            level.objects[lamp->second].type !=
                                ObjectType::Lamp) {
                            fail("通关条件 lamps 引用的不是灯：" + id);
                        }
                    }
                }
                break;
            }
            case WinConditionType::MapCut: {
                if (placeableMaps.find(condition.map) ==
                    placeableMaps.end()) {
                    fail("通关条件 map-cut 引用了不存在的地图：" +
                         condition.map);
                }
                break;
            }
            case WinConditionType::EntityCut: {
                if (byId.find(condition.player) == byId.end()) {
                    fail("通关条件引用了不存在的实体：" + condition.player);
                }
                break;
            }
            case WinConditionType::SelfContain: {
                auto player = byId.find(condition.player);
                if (player == byId.end() ||
                    level.objects[player->second].type !=
                        ObjectType::Parabox) {
                    fail("通关条件 self-contain 引用的不是 parabox：" +
                         condition.player);
                }
                break;
            }
            case WinConditionType::Loop:
                break;
            }
        }

        // 传送门对：归一化两端，并校验一个表面最多属于一对传送门
        auto surfaceKeyOf = [](const PortalEnd &end) {
            return end.mapId + "|" + std::to_string(end.x) + "," +
                   std::to_string(end.y) + "|" +
                   std::string(directionEnumName(end.direction));
        };
        std::unordered_map<std::string, std::string> surfaces;
        for (const LevelObject &object : level.objects) {
            if (object.type != ObjectType::Portal)
                continue;

            PortalPairData pair;
            pair.id = object.id;
            pair.a = object.a;
            pair.b = object.b;
            for (const auto &[name, end] :
                 {std::pair{"a", &pair.a}, std::pair{"b", &pair.b}}) {
                const std::string owner =
                    "传送门 " + pair.id + " 的 " + name + " 端";
                auto [it, inserted] =
                    surfaces.emplace(surfaceKeyOf(*end), owner);
                if (!inserted) {
                    fail(owner + "与 " + it->second + " 占用同一表面");
                }
            }
            level.portalPairs.push_back(std::move(pair));
        }
        for (const PortalPairData &pair : level.portalPairs) {
            for (const auto &[name, end] :
                 {std::pair{"a", &pair.a}, std::pair{"b", &pair.b}}) {
                const std::string owner =
                    "传送门 " + pair.id + " 的 " + name + " 端";
                const MapData *map = placeableMapById(end->mapId);
                if (map == nullptr) {
                    fail(owner + "引用了不存在的地图：" + end->mapId);
                }
                if (end->x < 0 || end->y < 0 || end->x >= map->width ||
                    end->y >= map->height) {
                    fail(owner + "超出地图 " + map->id);
                }
                if (!isWallChar(map->tiles[static_cast<size_t>(end->y)]
                                          [static_cast<size_t>(end->x)])) {
                    fail(owner + "必须附着在墙上");
                }
                const Delta d = delta(end->direction);
                const int workX = end->x + d.x;
                const int workY = end->y + d.y;
                if (workX < 0 || workY < 0 || workX >= map->width ||
                    workY >= map->height) {
                    fail(owner + "工作格超出地图 " + map->id);
                }
                if (isWallChar(map->tiles[static_cast<size_t>(workY)]
                                         [static_cast<size_t>(workX)])) {
                    fail(owner + "工作格不能是墙");
                }
            }
        }

        return level;
    }

    LevelData loadLevelFile(const std::string &path) {
        std::ifstream input(path, std::ios::binary);
        if (!input) {
            throw std::runtime_error("无法打开关卡文件：" + path);
        }
        std::ostringstream buffer;
        buffer << input.rdbuf();
        return parseLevel(parseJson(buffer.str()));
    }

} // namespace parallel
