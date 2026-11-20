#include "level.h"

#include <cmath>
#include <fstream>
#include <limits>
#include <sstream>
#include <stdexcept>
#include <unordered_map>
#include <unordered_set>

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

        std::vector<PortalRoute> parseRoutes(const Json &value,
                                             const std::string &where) {
            if (value.type != Json::Type::Object) {
                fail(where + " 必须是对象");
            }
            std::vector<PortalRoute> routes;
            for (const auto &[faceName, exit] : value.object) {
                Direction face = Direction::North;
                if (!parseDirectionName(faceName, face)) {
                    fail(where + " 的键必须是 north / south / east / west：" + faceName);
                }
                if (exit.type != Json::Type::Object) {
                    fail(where + "." + faceName + " 必须是 { block, face }");
                }
                PortalRoute route;
                route.face = face;
                route.block = requireString(requireMember(exit, "block",
                                                          where + "." + faceName),
                                            where + "." + faceName + ".block");
                route.exitFace = requireDirection(
                    requireMember(exit, "face", where + "." + faceName),
                    where + "." + faceName + ".face");
                routes.push_back(std::move(route));
            }
            if (routes.empty())
                fail(where + " 至少要指定一个面");
            return routes;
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

            if (type == "portalUnit") {
                object.type = ObjectType::PortalUnit;
                object.from = parsePortalEnd(requireMember(raw, "from", where),
                                             where + ".from", defaultMap);
                object.to = parsePortalEnd(requireMember(raw, "to", where),
                                           where + ".to", defaultMap);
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
            } else if (type == "portal") {
                object.type = ObjectType::Portal;
                const Json *pair = raw.find("pair");
                const Json *routes = raw.find("routes");
                if (pair == nullptr && routes == nullptr) {
                    fail(where + " 必须提供 pair 或 routes");
                }
                if (pair != nullptr && routes != nullptr) {
                    fail(where + " 不能同时提供 pair 和 routes");
                }
                if (pair != nullptr) {
                    object.pair = requireString(*pair, where + ".pair");
                } else {
                    object.routes = parseRoutes(*routes, where + ".routes");
                }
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
            if (type != "match")
                fail(where + ".type 未知：" + type);
            return WinCondition{
                requireString(requireMember(raw, "player", where), where + ".player"),
                requireString(requireMember(raw, "flag", where), where + ".flag"),
            };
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
        for (const LevelObject &object : level.objects) {
            if (object.type == ObjectType::PortalUnit)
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

        auto placeableMapOf = [&](const LevelObject &object) -> const MapData * {
            const std::string &id = object.mapId.empty() ? defaultMap : object.mapId;
            for (const MapData &map : placeable) {
                if (map.id == id)
                    return &map;
            }
            return nullptr;
        };

        for (const LevelObject &object : level.objects) {
            if (!isMovableType(object.type))
                continue;
            const MapData *map = placeableMapOf(object);
            if (map == nullptr)
                continue;
            if (object.x < 0 || object.y < 0 || object.x >= map->width ||
                object.y >= map->height) {
                fail("对象 " + object.id + " 的位置超出地图 " + map->id);
            }
            if (map->tiles[static_cast<size_t>(object.y)]
                          [static_cast<size_t>(object.x)] == 'W') {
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
            auto player = byId.find(condition.player);
            if (player == byId.end()) {
                fail("通关条件引用了不存在的实体：" + condition.player);
            }
            auto flag = byId.find(condition.flag);
            if (flag == byId.end() ||
                level.objects[flag->second].type != ObjectType::Flag) {
                fail("通关条件的 flag 不是目标点：" + condition.flag);
            }
        }

        // 传送门单元：portalUnit 归一化，portal 块按 pair / routes 展开
        std::unordered_set<std::string> unitIds;
        auto addUnit = [&](PortalUnitData unit) {
            if (!unitIds.insert(unit.id).second) {
                fail("传送门单元 id 重复：" + unit.id);
            }
            level.portalUnits.push_back(std::move(unit));
        };
        auto portalBlock = [&](const std::string &id,
                               const std::string &where) -> const LevelObject & {
            auto it = byId.find(id);
            if (it == byId.end()) {
                fail(where + " 引用了不存在的传送门块：" + id);
            }
            const LevelObject &object = level.objects[it->second];
            if (object.type != ObjectType::Portal) {
                fail(where + " 引用的 " + id + " 不是传送门块");
            }
            return object;
        };

        constexpr std::array<Direction, 4> kFaceOrder = {
            Direction::North, Direction::South, Direction::East, Direction::West};

        for (const LevelObject &object : level.objects) {
            if (object.type == ObjectType::PortalUnit) {
                PortalUnitData unit;
                unit.id = object.id;
                unit.from = object.from;
                unit.to = object.to;
                addUnit(std::move(unit));
                continue;
            }
            if (object.type != ObjectType::Portal)
                continue;

            for (Direction face : kFaceOrder) {
                bool hasExit = false;
                PortalRoute route;
                route.face = face;
                if (!object.routes.empty()) {
                    for (const PortalRoute &candidate : object.routes) {
                        if (candidate.face == face) {
                            route = candidate;
                            hasExit = true;
                            break;
                        }
                    }
                } else if (!object.pair.empty()) {
                    route.block = object.pair;
                    route.exitFace = opposite(face);
                    hasExit = true;
                }
                if (!hasExit)
                    continue;

                const LevelObject &block =
                    portalBlock(route.block, "传送门 " + object.id);
                PortalUnitData unit;
                unit.id =
                    object.id + ":" + std::string(directionName(face));
                unit.from = PortalEnd{
                    object.mapId.empty() ? defaultMap : object.mapId,
                    object.x,
                    object.y,
                    face,
                };
                unit.to = PortalEnd{
                    block.mapId.empty() ? defaultMap : block.mapId,
                    block.x,
                    block.y,
                    route.exitFace,
                };
                addUnit(std::move(unit));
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
