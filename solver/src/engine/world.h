// SPDX-License-Identifier: MIT

#pragma once

#include "engine/rules.h"

#include <cstdint>
#include <cstring>
#include <string>

namespace parallel {

    /** 打包后的本源状态；宽度由 KeyLayout 决定（最多 4×64 位状态 + 1 位循环标记） */
    struct Key {
        uint64_t words[5] = {};

        bool operator==(const Key &other) const {
            return words[0] == other.words[0] && words[1] == other.words[1] &&
                   words[2] == other.words[2] && words[3] == other.words[3] &&
                   words[4] == other.words[4];
        }
    };

    /**
     * 一帧的可变状态
     * @description 实体位置/朝向、锁存开关、被切地图与派生锁存钥匙；
     * 固定容量使其可平凡复制。静态实体的位置保持不变。
     * 新增字段时先判断本源/派生，并同步 packKey、unpackKey 与 tests/test-key.cpp。
     */
    struct World {
        Cell cell[kMaxEntities];
        uint8_t orient[kMaxEntities] = {};
        /** 每实体槽一位；静态实体恒为 1 */
        uint64_t alive = 0;
        /** 每开关槽一位 */
        uint64_t latch = 0;
        /** 每张地图一位 */
        uint32_t cut = 0;
        /** 已锁存钥匙：每钥匙槽一位（派生，不入 key） */
        uint64_t latchedKeys = 0;

        /** 从关卡初始状态构建世界 */
        static World initial(const RuleSet &rules);
        /** 重算派生锁存钥匙；实体/地图被切后必须调用 */
        void syncLatchedKeys(const RuleSet &rules);
        /** 实体当前是否可见：存活且所在地图未被切掉 */
        bool visible(const RuleSet &rules, int slot) const;
        /** 当前开着的门：每门槽一位（关联状态，不入 key） */
        uint64_t openDoors(const RuleSet &rules) const;
        /** 当前亮着的灯：每灯槽一位（关联状态，不入 key） */
        uint64_t litLamps(const RuleSet &rules) const;
        /** 某钥匙孔是否激活 */
        bool keyholeActive(const RuleSet &rules, int keyholeSlot) const;
    };

    /** 打包 / 解包本源状态 */
    Key packKey(const RuleSet &rules, const World &world);
    void unpackKey(const RuleSet &rules, const Key &key, World &world);
    /** 向已初始化静态槽位的 World 覆写动态字段（跳过静态实体复制） */
    void unpackKeyInto(const RuleSet &rules, const Key &key, World &world);

    /** 只复制实际存在的 entityCount 个槽位，避开 480B 整结构拷贝 */
    inline void copyWorld(const RuleSet &rules, World &dst, const World &src) {
        const size_t n = static_cast<size_t>(rules.entityCount);
        std::memcpy(dst.cell, src.cell, n * sizeof(Cell));
        std::memcpy(dst.orient, src.orient, n * sizeof(uint8_t));
        dst.alive = src.alive;
        dst.latch = src.latch;
        dst.cut = src.cut;
        dst.latchedKeys = src.latchedKeys;
    }

    /** 64 位双射混合函数（SplitMix64 终结器），避免线性探查聚集 */
    inline uint64_t mix64(uint64_t x) {
        x ^= x >> 30;
        x *= 0xbf58476d1ce4e5b9ull;
        x ^= x >> 27;
        x *= 0x94d049bb133111ebull;
        x ^= x >> 31;
        return x;
    }

    /**
     * 把可互换箱子按 (存活, 格 id) 规范化到固定槽位
     * @description 只重排 `boxSymmetrySlots` 内的 cell 与 alive 位；箱子的朝向不入 key。
     * 组内箱子未被通关条件引用，重排不改变胜负与最短步数，只让对称状态共享同一个 key。
     */
    void canonicalizeBoxSymmetry(const RuleSet &rules, World &world);

    uint64_t hashKey(const Key &key, int wordCount);
    /** 只比较实际使用的 words（热路径，内联） */
    inline bool keyEquals(const Key &a, const Key &b, int wordCount) {
        for (int i = 0; i < wordCount; ++i) {
            if (a.words[i] != b.words[i])
                return false;
        }
        return true;
    }

    /** 复刻 core 的 `stateHash`：只含本源状态，排序后拼接 */
    std::string debugStateHash(const RuleSet &rules, const World &world);

    /** 返回落在 `cell` 上的可见实体槽位（按实体顺序） */
    int entitiesAt(const RuleSet &rules, const World &world, const Cell &cell,
                   int *out, int capacity);

    bool canMove(const RuleSet &rules, const World &world, int slot);
    bool acceptsMomentum(const RuleSet &rules, const World &world, int slot);
    bool blocksCell(const RuleSet &rules, const World &world, int slot);
    bool isParaboxLike(const RuleSet &rules, const World &world, int slot);
    bool blocksTerrain(const RuleSet &rules, const World &world,
                       const Cell &cell);

    /** 实体所在空间的父箱槽位；没有或父箱已退化时返回 -1 */
    int containerParent(const RuleSet &rules, const World &world, int slot);
    /** 落在 `cell` 上的第一个传送带槽位 */
    int conveyorAt(const RuleSet &rules, const World &world, const Cell &cell);

    /** 格沿方向走一步 */
    Cell stepCell(const Cell &cell, Direction direction);

    /** 进入容器的落点；不可用时返回 false */
    bool entryLanding(const RuleSet &rules, const World &world, int boxSlot,
                      Direction moveDirection, Cell &out);
    /** 离开容器的落点；不可用时返回 false */
    bool exitLanding(const RuleSet &rules, const World &world, int boxSlot,
                     Direction outwardDirection, Cell &out);
    /** 离开者在父箱外侧的出口方向 */
    Direction exitSide(const RuleSet &rules, const World &world, int boxSlot,
                       Direction outwardDirection);
    /** 进入者在目标空间内的运动方向 */
    Direction enterDirection(const RuleSet &rules, int boxSlot,
                             Direction moveDirection);
    /** Oracle map 中的 spawn 格（5×5 模板）；epsilon 在运动方向反侧，infinity 沿运动方向 */
    Cell oracleSpawn(bool epsilon, Direction direction);

    /** 解析玩家的朝向组合 */
    Orientation enterOrientation(Orientation player, const RuleSet &rules,
                                 int boxSlot);
    Orientation exitOrientation(Orientation player, const RuleSet &rules,
                                int boxSlot);

    /** 单条通关条件的判定结果；lamps 等可给出完成进度 */
    struct ConditionStatus {
        bool met = false;
        int satisfied = 0;
        int total = 1;
    };

    /** 判定单条通关条件；`looped` 只影响 loop 条件 */
    ConditionStatus evaluateCondition(const RuleSet &rules, const World &world,
                                      const RuleSet::Condition &condition,
                                      bool looped = false);

    /** 是否满足全部通关条件；loop 条件需要本回合是否形成真循环 */
    bool isSolved(const RuleSet &rules, const World &world,
                  bool looped = false);
    /** 是否满足除 loop 外的全部通关条件（循环帧胜利判定用） */
    bool isSolvedExceptLoop(const RuleSet &rules, const World &world);

} // namespace parallel
