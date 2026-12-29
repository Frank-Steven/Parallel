// SPDX-License-Identifier: MIT

#pragma once

#include "engine/direction.h"
#include "engine/level.h"

#include <array>
#include <cstdint>
#include <cstring>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace parallel {

    /** 固定容量：关卡规模远小于这些上限，固定数组让状态可平凡复制 */
    constexpr int kMaxEntities = 64;
    constexpr int kMaxMaps = 32;
    constexpr int kMaxCells = 8192;

    /** 地图上的一格；越界的坐标也是合法值（用于走出边界后的地形判定） */
    struct alignas(8) Cell {
        int16_t map = -1;
        int16_t x = 0;
        int16_t y = 0;
        int16_t pad = 0;

        bool operator==(const Cell &other) const {
            return std::memcmp(this, &other, sizeof(Cell)) == 0;
        }
    };

    struct MapInfo {
        std::string id;
        int width = 0;
        int height = 0;
        int offset = 0;
        bool oracle = false;
        bool oracleEpsilon = false;
        int sourceMap = -1;
        std::vector<uint8_t> blocked;
    };

    /** 运行时实体；槽位下标即 `objects` 顺序（跳过传送门） */
    struct EntityDef {
        std::string id;
        ObjectType type = ObjectType::Player;
        Cell home;
        Orientation orientation = kIdentityOrientation;

        bool movable = false;
        bool occupies = false;
        bool isPlayer = false;
        bool isBox = false;
        bool isFlag = false;
        bool isConveyor = false;
        bool isDoor = false;
        bool isPlate = false;
        bool isSwitch = false;
        bool isKey = false;
        bool isKeyhole = false;
        bool isLamp = false;
        bool isParabox = false;
        bool isClone = false;
        bool isSignalSource = false;

        /** parabox：目标 map；clone：从父箱解析出的目标 map */
        int targetMap = -1;
        /** clone 的父箱槽位 */
        int parentSlot = -1;
        /** keyhole 配对的钥匙槽位；key 反向记录钥匙孔槽位 */
        int keySlot = -1;
        int keyholeSlot = -1;

        Direction entrance = Direction::North;
        Direction exit = Direction::North;

        /** door / lamp 绑定的信号源，按实体槽位存位掩码 */
        uint64_t signalMask = 0;
        bool signalAll = false;
        bool hasSignals = false;
        /** 是否绑定了不存在或非信号源的 id（signalAll 模式下恒为不满足，与 core 对齐） */
        bool hasInvalidSignal = false;

        /**
         * 动态实体在 key 中的位宽布局
         * @description 顺序：动态实体的格 id、玩家朝向、开关锁存、被切地图、动态实体存活位
         */
        int dynamicRank = -1;
        int playerRank = -1;
        int switchRank = -1;
    };

    /** 打包 key 的位宽布局；所有字段宽度由关卡规模决定 */
    struct KeyLayout {
        int cellBits = 1;
        int cellBase = 0;
        int orientBase = 0;
        int latchBase = 0;
        int cutBase = 0;
        int aliveBase = 0;
        int totalBits = 0;
        int wordCount = 1;
    };

    /** 传送门单向链接：从 `from` 表面进去，从 `to` 表面出来；一对双向传送门展开成两条 */
    struct PortalLink {
        std::string id;
        int fromMap = -1;
        int toMap = -1;
        int fromX = 0;
        int fromY = 0;
        int toX = 0;
        int toY = 0;
        Direction fromNormal = Direction::North;
        Direction toNormal = Direction::North;
    };

    /**
     * 一关的静态规则
     * @description 地图（含运行时 Oracle）、实体槽位、传送门表面索引、parabox 索引与 key 布局；
     * 所有 GameState 共享同一个实例。
     */
    class RuleSet {
    public:
        /** 地图（声明地图在前，随后是每张源地图的 epsilon/infinity Oracle） */
        std::vector<MapInfo> maps;
        /** 实体槽位：`objects` 顺序（跳过 portal） */
        std::vector<EntityDef> entities;
        /** 动态实体槽位（按对象顺序） */
        std::vector<int> dynamicSlots;
        /** 静态实体槽位（按对象顺序） */
        std::vector<int> staticSlots;
        /**
         * 可互换箱子槽位：普通 box、非 parabox/clone、未被任何通关条件引用。
         * 组内箱子可以跨地图互换，用于搜索状态规范化。
         */
        std::vector<int> boxSymmetrySlots;
        std::vector<int> conveyorSlots;
        std::vector<int> doorSlots;
        std::vector<int> lampSlots;
        std::vector<int> sourceSlots;
        std::vector<int> switchSlots;
        std::vector<int> keyholeSlots;
        std::vector<int> plateSlots;
        std::vector<int> playerSlots;
        std::vector<int> keySlots;

        /** 每格静态实体 CSR：start[cellId]..start[cellId+1] 指向 staticCellSlots */
        std::vector<int> staticCellStart;
        std::vector<int> staticCellSlots;
        /** 每格第一个静态传送带槽位；-1 表示没有 */
        std::vector<int> conveyorAtCell;
        /** 每格开关槽位；-1 表示没有，-2 表示该格有多个开关（回退扫描） */
        std::vector<int> switchAtCell;
        /** 每格门槽位；-1 表示没有，-2 表示该格有多个门 */
        std::vector<int> doorAtCell;
        /** 可占格静态实体槽位（door/switch/lamp），仲裁跳过 flag/plate/conveyor/keyhole */
        std::vector<int> occupyingStaticSlots;
        /** 全局格 id → 格坐标（O(1) 反查） */
        std::vector<Cell> cellById;
        /** 目标地图下标 → 真 parabox 槽位（O(1) 数组，-1 表示无父箱） */
        std::vector<int> parentByMapVec;
        /** 静态实体的常驻存活掩码（unpackKey 直接复用） */
        uint64_t staticAliveMask = 0;

        bool hasDoors = false;
        bool hasSwitches = false;
        bool hasContainers = false;
        bool hasKeys = false;
        bool hasPortals = false;
        bool hasConveyors = false;

        std::unordered_map<std::string, int> slotById;
        std::unordered_map<std::string, int> mapIndexById;
        std::unordered_map<std::string, int> declaredMapIndexById;

        /** 每对双向传送门展开成两个方向的链接 */
        std::vector<PortalLink> portalLinks;
        /** 有效格 × 4 个法线 → 出口链接下标；-1 表示没有 */
        std::vector<int> portalAt;
        /** 越界 / 未知地图上的表面；正常关卡为空 */
        std::unordered_map<std::string, int> portalFallback;

        /** 源地图下标 → {epsilon Oracle 下标, infinity Oracle 下标} */
        std::vector<std::pair<int, int>> oraclesBySource;
        /** 目标地图下标 → 真 parabox 槽位 */
        std::unordered_map<int, int> parentBoxByMap;

        struct Condition {
            WinConditionType kind = WinConditionType::Match;
            int subjectSlot = -1;
            int flagSlot = -1;
            /** enter-oracle 的源地图 / map-cut 的目标地图 */
            int mapIndex = -1;
            /** enter-oracle：true = epsilon */
            bool oracleEpsilon = false;
            /** lamps：槽位 → 是否必须亮 */
            std::vector<std::pair<int, bool>> lampStates;
        };
        std::vector<Condition> conditions;
        /** 是否存在 loop 条件；搜索 key 需要额外保存上一回合的循环位 */
        bool hasLoopCondition = false;

        KeyLayout layout;

        int entityCount = 0;
        int totalCells = 0;
        int declaredMapCount = 0;

        /** 状态快照的初始动态状态 */
        uint64_t initialAlive = 0;
        uint64_t initialLatch = 0;
        uint32_t initialCut = 0;
        bool initialLooped = false;

        /** 从关卡数据构建全部静态索引 */
        static RuleSet fromLevel(const LevelData &level);

        bool validCell(const Cell &cell) const;
        /** 格 → 全局格 id；未知地图或越界返回 -1 */
        int cellId(const Cell &cell) const;
        /** 全局格 id → 格 */
        Cell cellAt(int id) const;
        /** 地形阻挡（越界、未知地图、墙） */
        bool blocked(const Cell &cell) const;
        bool boundaryCell(const Cell &cell, Direction direction) const;
        /** 每张地图的边中心格（floor((size-1)/2)，与 core 一致） */
        Cell centerCell(int map, Direction side) const;
        /** 走进 `cell` 朝 `direction` 时会命中的传送门出口链接；双向，两个表面都能进 */
        int portalExit(const Cell &cell, Direction direction) const;
        int parentOfMap(int map) const;
        int oracleOf(int map, bool epsilon) const;
    };

} // namespace parallel
