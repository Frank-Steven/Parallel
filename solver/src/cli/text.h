// SPDX-License-Identifier: MIT

#pragma once

namespace parallel {

    /** 人类可读文案二选一：`ascii` 为 true 时取英文纯 ASCII 版本 */
    inline const char *tr(bool ascii, const char *zh, const char *en) {
        return ascii ? en : zh;
    }

} // namespace parallel
