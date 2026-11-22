#include "cli/tui/keys.h"

namespace parallel::tui {

    namespace {

        KeyEvent makeArrow(char final) {
            KeyEvent event;
            switch (final) {
            case 'A':
                event.kind = KeyKind::ArrowUp;
                break;
            case 'B':
                event.kind = KeyKind::ArrowDown;
                break;
            case 'C':
                event.kind = KeyKind::ArrowRight;
                break;
            case 'D':
                event.kind = KeyKind::ArrowLeft;
                break;
            default:
                event.kind = KeyKind::Unknown;
                break;
            }
            return event;
        }

        /** 跳过 CSI/SS3 序列，返回下一个待处理位置；未知序列折叠成一个事件 */
        size_t skipSequence(std::string_view bytes, size_t start) {
            size_t position = start;
            while (position < bytes.size()) {
                const unsigned char byte =
                    static_cast<unsigned char>(bytes[position]);
                if (byte >= 0x40 && byte <= 0x7e)
                    return position + 1;
                ++position;
            }
            return bytes.size();
        }

    } // namespace

    std::vector<KeyEvent> decodeKeys(std::string_view bytes) {
        std::vector<KeyEvent> events;
        size_t position = 0;
        while (position < bytes.size()) {
            const unsigned char byte =
                static_cast<unsigned char>(bytes[position]);
            if (byte == 0x1b) {
                if (position + 1 < bytes.size() &&
                    (bytes[position + 1] == '[' ||
                     bytes[position + 1] == 'O')) {
                    const size_t prefix = position + 2;
                    if (prefix < bytes.size() &&
                        bytes[prefix] >= 0x40 && bytes[prefix] <= 0x7e) {
                        const char final = bytes[prefix];
                        if (final == 'Z') {
                            events.push_back(KeyEvent{KeyKind::BackTab, 0});
                        } else {
                            events.push_back(makeArrow(final));
                        }
                        position = prefix + 1;
                        continue;
                    }
                    events.push_back(KeyEvent{KeyKind::Unknown, 0});
                    position = skipSequence(bytes, prefix);
                    continue;
                }
                events.push_back(KeyEvent{KeyKind::Escape, 0});
                ++position;
                continue;
            }
            if (byte == 0x09) {
                events.push_back(KeyEvent{KeyKind::Tab, 0});
            } else if (byte == 0x0d || byte == 0x0a) {
                events.push_back(KeyEvent{KeyKind::Enter, 0});
            } else if (byte == 0x7f || byte == 0x08) {
                events.push_back(KeyEvent{KeyKind::Backspace, 0});
            } else if (byte >= 0x01 && byte <= 0x1a) {
                events.push_back(
                    KeyEvent{KeyKind::Ctrl,
                             static_cast<char>('a' + byte - 1)});
            } else if (byte == 0x1f) {
                events.push_back(KeyEvent{KeyKind::Ctrl, '/'});
            } else if (byte >= 0x20 && byte <= 0x7e) {
                events.push_back(KeyEvent{KeyKind::Char,
                                          static_cast<char>(byte)});
            } else {
                events.push_back(KeyEvent{KeyKind::Unknown, 0});
            }
            ++position;
        }
        return events;
    }

} // namespace parallel::tui
