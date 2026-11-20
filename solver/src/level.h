#pragma once

#include "direction.h"
#include "json.h"

#include <array>
#include <string>
#include <vector>

namespace parallel {

    /** 关卡对象的类型；`portalUnit` 与 `portal` 不产生实体 */
    enum class ObjectType {
        Player,
        Box,
        Flag,
        Conveyor,
        Door,
        Plate,
        Switch,
        Key,
        Keyhole,
        Lamp,
        Parabox,
        Clone,
        Portal,
        PortalUnit,
    };

    bool isMovableType(ObjectType type);
    bool isStaticType(ObjectType type);

    /** 传送门端点：表面附着的格 + 外法线 */
    struct PortalEnd {
        std::string mapId;
        int x = 0;
        int y = 0;
        Direction direction = Direction::North;
    };

    /** 一条单向传送门通道 */
    struct PortalUnitData {
        std::string id;
        PortalEnd from;
        PortalEnd to;
    };

    /** `portal` 块某个面的出口 */
    struct PortalRoute {
        Direction face = Direction::North;
        std::string block;
        Direction exitFace = Direction::North;
    };

    /** 解析后的关卡对象；用 `type` 判别哪些字段有效 */
    struct LevelObject {
        ObjectType type = ObjectType::Player;
        std::string id;
        int x = 0;
        int y = 0;
        /** 空字符串表示缺省地图（maps[0]） */
        std::string mapId;
        Orientation orientation = kIdentityOrientation;

        Direction entrance = Direction::North;
        Direction exit = Direction::North;

        std::vector<std::string> signals;
        bool signalAll = false;

        std::string key;
        std::string target;
        std::string of;
        std::string pair;
        std::vector<PortalRoute> routes;

        /** `portalUnit` 的两个端点 */
        PortalEnd from;
        PortalEnd to;
    };

    /** 关卡地图；宽高由字符画推导 */
    struct MapData {
        std::string id;
        std::vector<std::string> tiles;
        int width = 0;
        int height = 0;
        bool oracle = false;
        /** Oracle map 的类型与源地图 id；非 Oracle 时为空 */
        bool oracleEpsilon = false;
        std::string sourceMapId;
    };

    struct WinCondition {
        std::string player;
        std::string flag;
    };

    /** 解析后的关卡数据 */
    struct LevelData {
        std::vector<MapData> maps;
        std::vector<LevelObject> objects;
        std::vector<WinCondition> conditions;
        std::vector<PortalUnitData> portalUnits;
    };

    /** 运行时 Oracle map 的 id */
    std::string oracleMapId(const std::string &sourceMapId, bool epsilon);

    /** 生成一张源地图对应的 5×5 Oracle map */
    MapData makeOracleMap(const std::string &sourceMapId, bool epsilon);

    /**
     * 校验并规范化关卡 JSON
     * @param root - JSON 根值
     * @returns 关卡数据（含展开后的传送门单元）
     * @throws std::runtime_error 结构或引用错误
     */
    LevelData parseLevel(const Json &root);

    /** 从文件读取并解析关卡 */
    LevelData loadLevelFile(const std::string &path);

} // namespace parallel
