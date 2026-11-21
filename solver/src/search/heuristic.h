#pragma once

#include "engine/rules.h"
#include "engine/world.h"

#include <vector>

namespace parallel {

    /**
     * A* 的静态启发式
     * @description 在关卡静态数据上建一张「单次输入可完成的移动」导航图，
     * 对每个条件 flag 做反向 0-1 BFS；Fast 模式把传送带整链、传送门、parabox
     * 进出与神谕都算成 1 步捷径并用 sum 合并；Safe 模式用 max 合并，
     * 并对容器进出使用 0 代价边（一次输入可以连穿多个容器），保证可采纳。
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

        /** 任一条件的 subject 或 flag 不可见时，状态永远无法通关 */
        bool dead(const World &world) const;

    private:
        const RuleSet &rules_;
        Mode mode_;
        /** 每个条件一张「格 → flag」距离表；-1 表示不可达 */
        std::vector<std::vector<int>> distances_;
        /** Fast 模式的跨图回退距离 */
        std::vector<std::vector<int>> mapDistances_;
    };

} // namespace parallel
