// SPDX-License-Identifier: MIT

#pragma once

#include <array>
#include <cstdint>
#include <string_view>

namespace parallel {

    /** 方向；取值顺序只用于搜索与查表，与 core 的字符串枚举一一对应 */
    enum class Direction : uint8_t { North = 0,
                                     South = 1,
                                     East = 2,
                                     West = 3 };

    constexpr int kDirectionCount = 4;

    /** 朝向/镜像：0–7，编码为 rotation * 2 + mirrored，先顺时针旋转再沿竖直轴镜像 */
    struct Orientation {
        uint8_t index = 0;

        bool operator==(const Orientation &other) const {
            return index == other.index;
        }
    };

    constexpr Orientation kIdentityOrientation{0};

    /** 方向表：0=北 1=南 2=东 3=西；相反方向为 d ^ 1 */
    constexpr Direction opposite(Direction direction) {
        return static_cast<Direction>(static_cast<uint8_t>(direction) ^ 1);
    }

    constexpr Direction rotateDirectionCW(Direction direction) {
        constexpr uint8_t table[kDirectionCount] = {2, 3, 1, 0}; // N→E, S→W, E→S, W→N
        return static_cast<Direction>(table[static_cast<uint8_t>(direction)]);
    }

    constexpr Direction rotateDirectionCCW(Direction direction) {
        constexpr uint8_t table[kDirectionCount] = {3, 2, 0, 1}; // N→W, S→E, E→N, W→S
        return static_cast<Direction>(table[static_cast<uint8_t>(direction)]);
    }

    /** 方向对应的格差（屏幕坐标，y 向下） */
    struct Delta {
        int x;
        int y;
    };

    constexpr Delta delta(Direction direction) {
        constexpr Delta table[kDirectionCount] = {{0, -1}, {0, 1}, {1, 0}, {-1, 0}};
        return table[static_cast<uint8_t>(direction)];
    }

    constexpr Orientation makeOrientation(int rotation, bool mirrored) {
        return Orientation{static_cast<uint8_t>(((rotation % 4) + 4) % 4 * 2 +
                                                (mirrored ? 1 : 0))};
    }

    constexpr int orientationRotation(Orientation orientation) {
        return orientation.index / 2;
    }

    constexpr bool orientationMirrored(Orientation orientation) {
        return (orientation.index & 1) != 0;
    }

    namespace detail {

        constexpr std::array<std::array<uint8_t, kDirectionCount>, 8>
        makeApplyTable() {
            std::array<std::array<uint8_t, kDirectionCount>, 8> table{};
            for (int index = 0; index < 8; ++index) {
                const int rotation = index / 2;
                const bool mirrored = (index & 1) != 0;
                for (int d = 0; d < kDirectionCount; ++d) {
                    const Delta base = delta(static_cast<Direction>(d));
                    int x = base.x;
                    int y = base.y;
                    for (int i = 0; i < rotation; ++i) {
                        const int nx = -y;
                        const int ny = x;
                        x = nx;
                        y = ny;
                    }
                    if (mirrored)
                        x = -x;
                    int found = 0;
                    for (int candidate = 0; candidate < kDirectionCount; ++candidate) {
                        const Delta v = delta(static_cast<Direction>(candidate));
                        if (v.x == x && v.y == y) {
                            found = candidate;
                            break;
                        }
                    }
                    table[static_cast<size_t>(index)][static_cast<size_t>(d)] =
                        static_cast<uint8_t>(found);
                }
            }
            return table;
        }

        constexpr std::array<std::array<uint8_t, 8>, 8> makeComposeTable() {
            std::array<std::array<uint8_t, 8>, 8> table{};
            for (int a = 0; a < 8; ++a) {
                for (int b = 0; b < 8; ++b) {
                    const int ar = a / 2;
                    const bool am = (a & 1) != 0;
                    const int br = b / 2;
                    const bool bm = (b & 1) != 0;
                    const int rotation =
                        (((ar + (am ? -br : br)) % 4) + 4) % 4;
                    table[static_cast<size_t>(a)][static_cast<size_t>(b)] =
                        static_cast<uint8_t>(rotation * 2 + (am != bm ? 1 : 0));
                }
            }
            return table;
        }

        constexpr std::array<uint8_t, 8> makeInverseTable() {
            std::array<uint8_t, 8> table{};
            for (int index = 0; index < 8; ++index) {
                const int rotation = index / 2;
                const bool mirrored = (index & 1) != 0;
                const int inverse = mirrored ? rotation : (4 - rotation) % 4;
                table[static_cast<size_t>(index)] =
                    static_cast<uint8_t>(inverse * 2 + (mirrored ? 1 : 0));
            }
            return table;
        }

        inline constexpr auto kApplyTable = makeApplyTable();
        inline constexpr auto kComposeTable = makeComposeTable();
        inline constexpr auto kInverseTable = makeInverseTable();

    } // namespace detail

    /** 把输入方向按朝向变换为实际移动方向 */
    constexpr Direction applyOrientation(Orientation orientation,
                                         Direction direction) {
        return static_cast<Direction>(
            detail::kApplyTable[orientation.index][static_cast<uint8_t>(
                direction)]);
    }

    /** 组合两个朝向：apply(compose(a, b), d) == apply(b, apply(a, d)) */
    constexpr Orientation composeOrientation(Orientation a, Orientation b) {
        return Orientation{
            detail::kComposeTable[a.index][b.index],
        };
    }

    constexpr Orientation inverseOrientation(Orientation orientation) {
        return Orientation{detail::kInverseTable[orientation.index]};
    }

    /** 关卡 JSON 使用的方向名 → 方向 */
    bool parseDirectionName(std::string_view name, Direction &out);

    /** 方向的小写名，用于报错与调试 */
    std::string_view directionName(Direction direction);

    /** core 的 Direction 枚举字符串，用于复刻 chainKey */
    std::string_view directionEnumName(Direction direction);

} // namespace parallel
