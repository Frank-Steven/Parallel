#pragma once

#include "engine/direction.h"

#include <string>
#include <string_view>
#include <vector>

namespace parallel {

    /** 解路径的键位表示 */
    enum class Notation {
        Nsew,
        Vim,
        Emacs,
        Arrows,
        Wasd,
        Lrud,
    };

    /** 解析 `--notation`；`npfb` 是 emacs 的别名 */
    bool parseNotation(std::string_view name, Notation &out);

    /** 规范的 notation 名，用于 JSON 输出 */
    std::string_view notationName(Notation notation);

    /** 单个方向 → 该键位下的字符串（方向键为 UTF-8） */
    std::string encodeMove(Direction direction, Notation notation);

    /** 规范 NSEW 解路径 → 指定键位 */
    std::string encodeMoves(std::string_view canonicalNsew, Notation notation);

    /**
     * 把给定键位下的解路径解码成方向序列
     * @description 字母大小写不敏感，允许空格与逗号作为分隔符。
     * @returns 成功时为 true；失败时 `error` 带字符位置
     */
    bool decodeMoves(std::string_view text, Notation notation,
                     std::vector<Direction> &out, std::string &error);

} // namespace parallel
