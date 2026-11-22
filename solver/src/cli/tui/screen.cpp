#include "cli/tui/screen.h"

#include "cli/terminal.h"

#include <cstdlib>
#include <iostream>

#ifdef _WIN32
#include <windows.h>
#else
#include <poll.h>
#include <signal.h>
#include <sys/ioctl.h>
#include <termios.h>
#include <unistd.h>
#endif

namespace parallel::tui {

    namespace {

        constexpr std::string_view kEnterSequence =
            "\x1b[?1049h" // 备用屏
            "\x1b[?7l"    // 关自动换行
            "\x1b[?25l"   // 隐藏光标
            "\x1b[?1007l" // 关 alternate scroll
            "\x1b[H\x1b[2J";

        constexpr std::string_view kLeaveSequence =
            "\x1b[1G"     // 先回到行首，兼容不恢复光标位置的终端
            "\x1b[0m"     // 清掉遗留颜色
            "\x1b[?1049l" // 回到正常屏
            "\x1b[?25h"   // 恢复光标
            "\x1b[?7h";   // 在正常屏上恢复自动换行

#ifndef _WIN32
        /** 末尾是否是可能还没收完的转义序列 */
        bool maybeIncomplete(std::string_view bytes) {
            if (bytes.empty())
                return false;
            if (bytes.back() == '\x1b')
                return true;
            const size_t escape = bytes.rfind('\x1b');
            if (escape == std::string_view::npos)
                return false;
            if (escape + 1 >= bytes.size())
                return true;
            if (bytes[escape + 1] != '[' && bytes[escape + 1] != 'O')
                return false;
            for (size_t i = escape + 2; i < bytes.size(); ++i) {
                const unsigned char byte =
                    static_cast<unsigned char>(bytes[i]);
                if (byte >= 0x40 && byte <= 0x7e)
                    return false;
            }
            return true;
        }

        volatile sig_atomic_t gResize = 0;
        volatile sig_atomic_t gInterrupt = 0;

        void handleResize(int) { gResize = 1; }
        void handleInterrupt(int) { gInterrupt = 1; }
#endif

    } // namespace

    std::string_view enterSequence() { return kEnterSequence; }

    std::string_view leaveSequence() { return kLeaveSequence; }

    std::string buildFrameUpdate(const std::vector<std::string> *previous,
                                 const std::vector<std::string> &next) {
        std::string out;
        for (size_t row = 0; row < next.size(); ++row) {
            if (previous != nullptr && row < previous->size() &&
                (*previous)[row] == next[row]) {
                continue;
            }
            out += "\x1b[";
            out += std::to_string(row + 1);
            out += ";1H";
            out += next[row];
        }
        if (out.empty())
            return out;
        return "\x1b[?2026h" + out + "\x1b[?2026l";
    }

    bool validFrameLines(const std::vector<std::string> &lines, int rows) {
        if (rows < 0 || static_cast<int>(lines.size()) > rows)
            return false;
        for (const std::string &line : lines) {
            if (line.empty())
                return false;
            if (line.find('\n') != std::string::npos ||
                line.find('\r') != std::string::npos) {
                return false;
            }
        }
        return true;
    }

    struct Screen::PlatformState {
#ifdef _WIN32
        HANDLE input = INVALID_HANDLE_VALUE;
        DWORD savedInputMode = 0;
        bool modeSaved = false;
#else
        termios savedTermios{};
        bool modeSaved = false;
        struct sigaction oldWinch{};
        struct sigaction oldInterrupt{};
        struct sigaction oldTerminate{};
        bool handlersSaved = false;
#endif
    };

    namespace {

#ifdef _WIN32

        bool translateKey(const KEY_EVENT_RECORD &record, KeyEvent &event) {
            if (!record.bKeyDown)
                return false;
            switch (record.wVirtualKeyCode) {
            case VK_UP:
                event = KeyEvent{KeyKind::ArrowUp, 0};
                return true;
            case VK_DOWN:
                event = KeyEvent{KeyKind::ArrowDown, 0};
                return true;
            case VK_LEFT:
                event = KeyEvent{KeyKind::ArrowLeft, 0};
                return true;
            case VK_RIGHT:
                event = KeyEvent{KeyKind::ArrowRight, 0};
                return true;
            case VK_TAB:
                event = KeyEvent{
                    (record.dwControlKeyState & SHIFT_PRESSED) != 0
                        ? KeyKind::BackTab
                        : KeyKind::Tab,
                    0};
                return true;
            case VK_BACK:
                event = KeyEvent{KeyKind::Backspace, 0};
                return true;
            case VK_RETURN:
                event = KeyEvent{KeyKind::Enter, 0};
                return true;
            case VK_ESCAPE:
                event = KeyEvent{KeyKind::Escape, 0};
                return true;
            default:
                break;
            }
            const wchar_t character = record.uChar.UnicodeChar;
            if (character == 3) {
                event = KeyEvent{KeyKind::Ctrl, 'c'};
                return true;
            }
            if (character >= 32 && character <= 126) {
                event = KeyEvent{KeyKind::Char,
                                 static_cast<char>(character)};
                return true;
            }
            return false;
        }

#endif

    } // namespace

    Screen::Screen() = default;

    Screen::~Screen() { leave(); }

    bool Screen::supported() {
        if (!stdinIsTty() || !stdoutIsTty())
            return false;
        const char *term = std::getenv("TERM");
        if (term != nullptr && std::string_view(term) == "dumb")
            return false;
        return true;
    }

    bool Screen::enter() {
        if (active_)
            return true;
        if (!supported())
            return false;
        prepareTerminal();
        platform_ = std::make_unique<PlatformState>();

#ifdef _WIN32
        platform_->input = GetStdHandle(STD_INPUT_HANDLE);
        if (platform_->input == INVALID_HANDLE_VALUE) {
            platform_.reset();
            return false;
        }
        if (!GetConsoleMode(platform_->input, &platform_->savedInputMode)) {
            platform_.reset();
            return false;
        }
        DWORD mode = platform_->savedInputMode;
        mode &= ~(ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT |
                  ENABLE_PROCESSED_INPUT | ENABLE_QUICK_EDIT_MODE);
        mode |= ENABLE_EXTENDED_FLAGS | ENABLE_WINDOW_INPUT;
        platform_->modeSaved = true;
        if (!SetConsoleMode(platform_->input, mode)) {
            platform_.reset();
            return false;
        }
#else
        if (tcgetattr(STDIN_FILENO, &platform_->savedTermios) != 0) {
            platform_.reset();
            return false;
        }
        termios raw = platform_->savedTermios;
        raw.c_lflag &= ~(ICANON | ECHO | ISIG | IEXTEN);
        raw.c_iflag &= ~(IXON | ICRNL | BRKINT | INPCK | ISTRIP);
        raw.c_cc[VMIN] = 1;
        raw.c_cc[VTIME] = 0;
        if (tcsetattr(STDIN_FILENO, TCSAFLUSH, &raw) != 0) {
            platform_.reset();
            return false;
        }
        platform_->modeSaved = true;

        struct sigaction action{};
        action.sa_handler = handleResize;
        sigemptyset(&action.sa_mask);
        action.sa_flags = 0;
        sigaction(SIGWINCH, &action, &platform_->oldWinch);
        action.sa_handler = handleInterrupt;
        sigaction(SIGINT, &action, &platform_->oldInterrupt);
        sigaction(SIGTERM, &action, &platform_->oldTerminate);
        platform_->handlersSaved = true;
#endif

        std::cout << enterSequence();
        std::cout.flush();
        previous_.clear();
        keyQueue_.clear();
        pendingBytes_.clear();
        resizePending_ = false;
        active_ = true;
        return true;
    }

    void Screen::leave() {
        if (!active_)
            return;
        std::cout << leaveSequence();
        std::cout.flush();
        if (platform_) {
#ifdef _WIN32
            if (platform_->modeSaved)
                SetConsoleMode(platform_->input,
                               platform_->savedInputMode);
#else
            if (platform_->modeSaved)
                tcsetattr(STDIN_FILENO, TCSAFLUSH,
                          &platform_->savedTermios);
            if (platform_->handlersSaved) {
                sigaction(SIGWINCH, &platform_->oldWinch, nullptr);
                sigaction(SIGINT, &platform_->oldInterrupt, nullptr);
                sigaction(SIGTERM, &platform_->oldTerminate, nullptr);
            }
#endif
        }
        platform_.reset();
        previous_.clear();
        keyQueue_.clear();
        pendingBytes_.clear();
        active_ = false;
    }

    Size Screen::size() const {
#ifdef _WIN32
        CONSOLE_SCREEN_BUFFER_INFO info{};
        if (GetConsoleScreenBufferInfo(GetStdHandle(STD_OUTPUT_HANDLE),
                                       &info)) {
            return Size{info.srWindow.Right - info.srWindow.Left + 1,
                        info.srWindow.Bottom - info.srWindow.Top + 1};
        }
#else
        winsize window{};
        if (ioctl(STDOUT_FILENO, TIOCGWINSZ, &window) == 0 &&
            window.ws_col > 0 && window.ws_row > 0) {
            return Size{window.ws_col, window.ws_row};
        }
#endif
        return Size{80, 24};
    }

    void Screen::draw(const std::vector<std::string> &lines) {
        if (!active_ || !validFrameLines(lines, size().rows))
            return;
        std::string update = buildFrameUpdate(
            previous_.empty() ? nullptr : &previous_, lines);
        previous_ = lines;
        if (update.empty())
            return;
        std::cout.write(update.data(),
                        static_cast<std::streamsize>(update.size()));
        std::cout.flush();
    }

    void Screen::clear() {
        previous_.clear();
        if (!active_)
            return;
        std::cout << "\x1b[H\x1b[2J";
        std::cout.flush();
    }

    void Screen::showCursor(int row, int col) {
        if (!active_)
            return;
        std::cout << "\x1b[" << row << ';' << col << "H\x1b[?25h";
        std::cout.flush();
    }

    void Screen::hideCursor() {
        if (!active_)
            return;
        std::cout << "\x1b[?25l";
        std::cout.flush();
    }

    bool Screen::interrupted() {
#ifndef _WIN32
        return gInterrupt != 0;
#else
        return false;
#endif
    }

    bool Screen::resizePending() {
#ifndef _WIN32
        if (gResize != 0) {
            gResize = 0;
            resizePending_ = true;
        }
#endif
        return resizePending_;
    }

    std::optional<KeyEvent> Screen::readKey(int timeoutMs) {
        if (!active_ || !platform_)
            return std::nullopt;

        const auto readAvailable = [&](int waitMs) -> bool {
#ifdef _WIN32
            const DWORD wait = WaitForSingleObject(
                platform_->input,
                waitMs < 0 ? INFINITE : static_cast<DWORD>(waitMs));
            if (wait != WAIT_OBJECT_0)
                return false;
            DWORD available = 0;
            if (!GetNumberOfConsoleInputEvents(platform_->input,
                                               &available) ||
                available == 0) {
                return false;
            }
            INPUT_RECORD records[32];
            DWORD readCount = 0;
            const DWORD request =
                available < 32 ? available : static_cast<DWORD>(32);
            if (!ReadConsoleInputW(platform_->input, records, request,
                                   &readCount)) {
                return false;
            }
            for (DWORD i = 0; i < readCount; ++i) {
                if (records[i].EventType == WINDOW_BUFFER_SIZE_EVENT) {
                    resizePending_ = true;
                    continue;
                }
                if (records[i].EventType != KEY_EVENT)
                    continue;
                KeyEvent event;
                if (translateKey(records[i].Event.KeyEvent, event))
                    keyQueue_.push_back(event);
            }
            return true;
#else
            pollfd descriptor{STDIN_FILENO, POLLIN, 0};
            const int ready = poll(&descriptor, 1, waitMs);
            if (ready <= 0)
                return false;
            char buffer[64];
            const ssize_t count = read(STDIN_FILENO, buffer, sizeof buffer);
            if (count <= 0)
                return false;
            pendingBytes_.append(buffer, static_cast<size_t>(count));
            return true;
#endif
        };

        if (!keyQueue_.empty()) {
            const KeyEvent event = keyQueue_.front();
            keyQueue_.erase(keyQueue_.begin());
            return event;
        }

        if (!readAvailable(timeoutMs))
            return std::nullopt;

#ifndef _WIN32
        for (int extra = 0; extra < 3 && maybeIncomplete(pendingBytes_);
             ++extra) {
            if (!readAvailable(5))
                break;
        }
        const std::vector<KeyEvent> events = decodeKeys(pendingBytes_);
        pendingBytes_.clear();
        keyQueue_.insert(keyQueue_.end(), events.begin(), events.end());
#endif

        if (keyQueue_.empty())
            return std::nullopt;
        const KeyEvent event = keyQueue_.front();
        keyQueue_.erase(keyQueue_.begin());
        return event;
    }

} // namespace parallel::tui
