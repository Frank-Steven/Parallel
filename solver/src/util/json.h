// SPDX-License-Identifier: MIT

#pragma once

#include <cstddef>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace parallel {

    /**
     * 极简 JSON DOM
     * @description 只服务关卡加载：对象保留插入顺序，数字统一存 double，
     * 结构错误在解析期抛出带行列号的异常。
     */
    struct Json {
        enum class Type { Null,
                          Bool,
                          Number,
                          String,
                          Array,
                          Object };

        Type type = Type::Null;
        bool boolean = false;
        double number = 0;
        std::string string;
        std::vector<Json> array;
        std::vector<std::pair<std::string, Json>> object;

        /** 按 key 查找对象成员；不是对象或不存在时返回 nullptr */
        const Json *find(std::string_view key) const;
        /** 按 key 取对象成员；不存在时抛异常 */
        const Json &at(std::string_view key) const;
    };

    /**
     * 解析 JSON 文本
     * @param text - 完整文本
     * @returns 根值
     * @throws std::runtime_error 语法错误，消息带行号与列号
     */
    Json parseJson(std::string_view text);

} // namespace parallel
