// SPDX-License-Identifier: MIT

#pragma once

#include "cli/tui/keys.h"

#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace parallel::tui {

    struct Size {
        int cols = 0;
        int rows = 0;
    };

    /** 进入 TUI 时写出的固定序列（备用屏、关自动换行、隐藏光标、关 alternate scroll） */
    std::string_view enterSequence();
    /** 退出 TUI 时写出的固定序列；不清理用户 scrollback */
    std::string_view leaveSequence();

    /**
     * 计算把终端从 `previous` 更新到 `next` 需要的字节
     * @description 逐行比较，只重写变化行，全部用绝对坐标定位；不输出换行。
     *              `previous` 为空指针时整屏重绘。返回空串表示没有变化。
     */
    std::string buildFrameUpdate(const std::vector<std::string> *previous,
                                 const std::vector<std::string> &next);

    /** 帧是否满足终端层的不变量：行数不超限、每行非空且不含换行 */
    bool validFrameLines(const std::vector<std::string> &lines, int rows);

    /** 终端屏幕与输入；进入后由 RAII 保证恢复 */
    class Screen {
    public:
        Screen();
        ~Screen();
        Screen(const Screen &) = delete;
        Screen &operator=(const Screen &) = delete;

        /** 当前 stdin/stdout 是否适合进入 TUI（TTY 且 TERM 不是 dumb） */
        static bool supported();

        /** 进入备用屏与 raw mode；失败返回 false */
        bool enter();
        /** 恢复终端；可重复调用 */
        void leave();
        bool active() const { return active_; }

        Size size() const;
        bool resizePending();
        void clearResize() { resizePending_ = false; }

        /** 用绝对坐标写出差量帧；行数超限或含换行时忽略本帧 */
        void draw(const std::vector<std::string> &lines);
        /** 清屏并让下一帧整屏重绘，用于 resize */
        void clear();

        void showCursor(int row, int col);
        void hideCursor();

        /** 限时读取一个按键；超时返回 nullopt */
        std::optional<KeyEvent> readKey(int timeoutMs);

        /** 是否收到 SIGTERM/SIGINT 或 Windows 控制台中断 */
        static bool interrupted();

    private:
        struct PlatformState;
        std::unique_ptr<PlatformState> platform_;
        bool active_ = false;
        bool resizePending_ = false;
        std::vector<std::string> previous_;
        std::vector<KeyEvent> keyQueue_;
        std::string pendingBytes_;
    };

} // namespace parallel::tui
