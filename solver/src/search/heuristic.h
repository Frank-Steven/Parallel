// SPDX-License-Identifier: MIT

#pragma once

#include "engine/rules.h"
#include "engine/world.h"
#include "search/deadlock.h"

#include <vector>

namespace parallel {

    /**
     * A* 的静态启发式
     * @description 在关卡静态数据上建一张「单次输入可完成的移动」导航图。
     * `match` 以 flag 为根，新条件以 oracle 地图、目标地图、灯信号源、切割来源、
     * 传送带/传送门为根做多根 0-1 BFS。Fast 模式把传送带整链、传送门、parabox
     * 进出与神谕都算成 1 步捷径并用 sum 合并；Safe 模式用 max 合并，容器不进静态图
     * （parabox 会移动），跨容器距离在 estimate() 里按当前父箱位置动态计算下界，
     * 保证可采纳。箱子 match 额外建反向拉箱推箱距离场：Safe 在没有容器和传送带时
     * 取推箱距离与静态距离的较大者，有免费移动箱子时取较小者保可采纳；没有容器的
     * 关卡还用含传送带/传送门的反向可达场剪掉永远推不到目标的箱子状态。
     */
    class Heuristic {
    public:
        enum class Mode {
            Fast,
            Safe,
        };

        Heuristic(const RuleSet &rules, Mode mode);

        /** 当前世界到全部条件的剩余步数估计 */
        int estimate(const World &world) const;

        /** 无死锁短路的视觉剩余步数估计（供玩家直觉探索与拟人模拟使用） */
        int estimateVisual(const World &world) const;

        /** 任一条件的 subject 或 flag 不可见时，状态永远无法通关 */
        bool dead(const World &world) const;

    private:
        const RuleSet &rules_;
        Mode mode_;
        /** 每个条件一张「格 → 条件相关格」距离表；-1 表示不可达 */
        std::vector<std::vector<int>> distances_;
        /** 箱子 match 条件：反向拉箱推箱距离场
         * @description 箱子在 p 时，反向从 p-d 拉来、推手在 p-2d；四方向、同图。
         * 传送门按静态图的 1 步边计入；传送带不建模，交给静态距离取 min。
         */
        std::vector<std::vector<int>> pushDistances_;
        /** 完备死锁剪枝器（与并行 BFS / 全解枚举共享同一套判据） */
        DeadlockPruner pruner_;
        /** Safe 模式：每格到所在图最近边界的距离；容器动态下界用 */
        std::vector<int> boundaryDistances_;
        /** lamps 条件：每盏灯一张「格 → 该灯来源」距离表 */
        std::vector<std::vector<std::vector<int>>> lampFields_;
        /** Fast 模式的跨图回退距离 */
        std::vector<std::vector<int>> mapDistances_;

        /** 距离场在最近玩家格上的最小值；没有玩家时回退到任意动态实体 */
        int nearestMoverDistance(const std::vector<int> &field,
                                 const World &world) const;

        /** estimate 与 estimateVisual 的共享实现 */
        int estimateInternal(const World &world, bool skipDeadCheck,
                             bool penalizeInvisible) const;
    };

} // namespace parallel
