// SPDX-License-Identifier: MIT

#pragma once

#include "engine/rules.h"
#include "engine/world.h"

#include <cstdint>
#include <vector>

namespace parallel {

    /**
     * 完备死锁剪枝器（只读、线程安全、零堆分配查询）
     * @description
     * 所有判定均为严格必要条件（绝不误杀可解态），可直接用于并行 BFS、全解枚举与 A*：
     * 1. 条件主体/目标可见性、静态不可达（含传送门与传送带反向可达表）及不可能条件；
     * 2. 无限推力不动点冻结剥离：在无容器且无传送带的关卡中，对全部非门格固体箱子/未锁钥匙做
     *    最大不动点剥离，精准识别靠墙死链与风车互锁而不误杀 Parallel 合法多箱连推。
     */
    class DeadlockPruner {
    public:
        explicit DeadlockPruner(const RuleSet &rules);

        /** 是否存在可判死规则；false 时搜索热循环可直接跳过 */
        bool active() const { return active_; }

        /** 是否启用了无限推力冻结剥离 */
        bool freezeEnabled() const { return freezeEnabled_; }

        /** 判定给定世界状态是否 100% 必然无法通关 */
        bool isDead(const World &world) const;

        /** 判定无容器关卡中单箱 Match 主体是否落入静态不可达死格（不涉及多箱冻结） */
        bool isStaticBoxDead(int subjectSlot, int flagSlot, int cellId) const;

    private:
        struct BoxMatchEntry {
            int subjectSlot = -1;
            int flagSlot = -1;
            Cell flagCell;
            std::vector<uint8_t> reachable;
        };

        const RuleSet &rules_;
        bool active_ = false;
        bool hasVisibilityChecks_ = false;
        bool freezeEnabled_ = false;
        /** 静态即已判定不可能的关卡（如无信号源的灭灯或无触发门的 map-cut） */
        bool staticallyDead_ = false;

        /** 无容器关卡中非玩家 Match 箱子的静态反向可达表 */
        std::vector<BoxMatchEntry> boxMatches_;
        /** 需检查可见性的所有条件引用槽位 */
        std::vector<int> requiredVisibleSlots_;
        /** MapCut 条件列表：(mapIndex, hasTrigger) */
        std::vector<std::pair<int, uint8_t>> mapCutChecks_;
        /** EnterOracle 条件列表（仅在无容器时需要检查是否已落入目标神谕图） */
        std::vector<std::pair<int, int>> oracleNoContainerChecks_;

        /** 冻结剥离参与对象：全部可移动非玩家固体（box 与 key）的槽位 */
        std::vector<int> freezeCandidateSlots_;
        /** 目标箱掩码（相对于 freezeCandidateSlots_ 下标）：需匹配特定旗子的候选箱 */
        std::vector<Cell> freezeMatchTarget_;
        std::vector<uint8_t> freezeHasMatchTarget_;
        /** 每格 4 方向硬墙掩码（bit d = 1 表示沿方向 d 一步撞入不可动硬墙且无传送门） */
        std::vector<uint8_t> hardWallMask_;
        /** 每格是否存在门（站门格的箱子可能被关门切掉，不计入永久冻结） */
        std::vector<uint8_t> isDoorCell_;

        bool hasFrozenMatchBox(const World &world) const;
    };

} // namespace parallel
