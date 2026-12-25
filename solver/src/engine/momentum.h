// SPDX-License-Identifier: MIT

#pragma once

#include "engine/direction.h"

#include <cstdint>

namespace parallel {

    /**
     * 移动类型（颜色仲裁中的颜色）
     * @description 赢面：blocked > pushed = operated > passive > insert。
     */
    enum class MoveType : uint8_t {
        None = 0,
        Insert = 1,
        Passive = 2,
        Operated = 3,
        Pushed = 4,
        Blocked = 5,
    };

    constexpr int moveTypePriority(MoveType type) {
        switch (type) {
        case MoveType::Blocked:
            return 4;
        case MoveType::Pushed:
        case MoveType::Operated:
            return 3;
        case MoveType::Passive:
            return 2;
        case MoveType::Insert:
            return 1;
        case MoveType::None:
            return 0;
        }
        return 0;
    }

    /** 落点仲裁比较键：先比有无 via（无 via 优先），再比优先级 */
    struct ArrivalKey {
        int via;
        int priority;

        bool operator==(const ArrivalKey &other) const {
            return via == other.via && priority == other.priority;
        }
        bool operator>(const ArrivalKey &other) const {
            return via != other.via ? via > other.via : priority > other.priority;
        }
    };

    constexpr ArrivalKey arrivalKey(MoveType type, bool via) {
        return ArrivalKey{via ? 0 : 1, moveTypePriority(type)};
    }

    /** 单个实体的动量表；`type` 为四方向基色，`viaMask` 标记携带 `via: "parabox"` 的方向 */
    struct Momentum {
        int8_t given = -1;
        uint8_t type[kDirectionCount] = {};
        uint8_t viaMask = 0;

        void reset() {
            given = -1;
            viaMask = 0;
            for (uint8_t &value : type)
                value = 0;
        }

        int count() const {
            int total = 0;
            for (uint8_t value : type) {
                if (value != 0)
                    ++total;
            }
            return total;
        }

        bool has(Direction direction) const {
            return type[static_cast<uint8_t>(direction)] != 0;
        }

        bool hasVia(Direction direction) const {
            return (viaMask & (uint8_t{1} << static_cast<uint8_t>(direction))) != 0;
        }

        MoveType at(Direction direction) const {
            return static_cast<MoveType>(type[static_cast<uint8_t>(direction)]);
        }

        void set(Direction direction, MoveType value, bool via = false) {
            const uint8_t d = static_cast<uint8_t>(direction);
            type[d] = static_cast<uint8_t>(value);
            const uint8_t bit = static_cast<uint8_t>(uint8_t{1} << d);
            if (via)
                viaMask |= bit;
            else
                viaMask &= static_cast<uint8_t>(~bit);
        }

        void remove(Direction direction) {
            const uint8_t d = static_cast<uint8_t>(direction);
            type[d] = 0;
            viaMask &= static_cast<uint8_t>(~(uint8_t{1} << d));
        }

        /** 唯一方向；不是恰好一个方向时返回 -1 */
        int singleDirection() const {
            int found = -1;
            int total = 0;
            for (int d = 0; d < kDirectionCount; ++d) {
                if (type[d] != 0) {
                    ++total;
                    found = d;
                }
            }
            return total == 1 ? found : -1;
        }

        void clear() {
            viaMask = 0;
            for (uint8_t &value : type)
                value = 0;
        }
    };

} // namespace parallel
