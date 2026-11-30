// SPDX-License-Identifier: MIT

#pragma once

#include "engine/direction.h"
#include "util/json.h"

#include <array>
#include <string>
#include <vector>

namespace parallel {

    /** 关卡对象的类型；`portal` 不产生实体 */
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

    /** 一对双向传送门：从任一表面进去，从另一个表面出来 */
    struct PortalPairData {
        std::string id;
        PortalEnd a;
        PortalEnd b;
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

        /** 状态快照中标记该实体已被切掉（仅可移动实体） */
        bool cut = false;
        /** 状态快照中开关的锁存态 */
        bool active = false;

        std::string key;
        std::string target;
        std::string of;

        /** `portal` 的两个端点 */
        PortalEnd a;
        PortalEnd b;
    };

    /** 字符画里的墙字符 */
    constexpr bool isWallChar(char c) { return c == 'W' || c == '#'; }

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

    /** 通关条件类型 */
    enum class WinConditionType {
        Match,
        EnterOracle,
        Lamps,
        MapCut,
        EntityCut,
        SelfContain,
        Loop,
    };

    struct WinCondition {
        WinConditionType type = WinConditionType::Match;
        std::string player;
        std::string flag;
        /** enter-oracle 的源地图 id */
        std::string source;
        /** enter-oracle 的 kind：true = epsilon */
        bool oracleEpsilon = false;
        /** map-cut 的目标地图 id */
        std::string map;
        /** lamps 必须亮/灭的灯 */
        std::vector<std::string> on;
        std::vector<std::string> off;
    };

    /** 解析后的关卡数据 */
    struct LevelData {
        std::vector<MapData> maps;
        std::vector<LevelObject> objects;
        std::vector<WinCondition> conditions;
        std::vector<PortalPairData> portalPairs;
        /** 状态快照：已被切掉的地图 id（可包含运行时 Oracle map） */
        std::vector<std::string> cutMaps;
        /** 状态快照：当前状态是否由真循环产生 */
        bool looped = false;
    };

    /** 运行时 Oracle map 的 id */
    std::string oracleMapId(const std::string &sourceMapId, bool epsilon);

    /** 生成一张源地图对应的 5×5 Oracle map */
    MapData makeOracleMap(const std::string &sourceMapId, bool epsilon);

    /**
     * 校验并规范化关卡 JSON
     * @param root - JSON 根值
     * @returns 关卡数据（含归一化后的传送门对）
     * @throws std::runtime_error 结构或引用错误
     */
    LevelData parseLevel(const Json &root);

    /** 从文件读取并解析关卡 */
    LevelData loadLevelFile(const std::string &path);

} // namespace parallel
