// SPDX-License-Identifier: MIT

#include "engine/momentum.h"

namespace parallel {

    // MoveType 的优先级与比较逻辑都在头文件中以 constexpr 形式实现；
    // 这里保留编译单元，便于后续把动量表操作移出热路径时集中修改。

} // namespace parallel
