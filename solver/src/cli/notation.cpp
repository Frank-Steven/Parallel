// SPDX-License-Identifier: MIT

#include "cli/notation.h"

#include "cli/text.h"

#include <cctype>
#include <stdexcept>

namespace parallel {

    bool parseNotation(std::string_view name, Notation &out) {
        if (name == "nsew") {
            out = Notation::Nsew;
        } else if (name == "vim") {
            out = Notation::Vim;
        } else if (name == "emacs" || name == "npfb") {
            out = Notation::Emacs;
        } else if (name == "arrows") {
            out = Notation::Arrows;
        } else if (name == "wasd") {
            out = Notation::Wasd;
        } else if (name == "lrud") {
            out = Notation::Lrud;
        } else {
            return false;
        }
        return true;
    }

    std::string_view notationName(Notation notation) {
        switch (notation) {
        case Notation::Nsew:
            return "nsew";
        case Notation::Vim:
            return "vim";
        case Notation::Emacs:
            return "emacs";
        case Notation::Arrows:
            return "arrows";
        case Notation::Wasd:
            return "wasd";
        case Notation::Lrud:
            return "lrud";
        }
        return "nsew";
    }

    std::string encodeMove(Direction direction, Notation notation,
                           bool ascii) {
        switch (notation) {
        case Notation::Nsew:
            switch (direction) {
            case Direction::North:
                return "N";
            case Direction::South:
                return "S";
            case Direction::West:
                return "W";
            case Direction::East:
                return "E";
            }
            break;
        case Notation::Vim:
            switch (direction) {
            case Direction::North:
                return "k";
            case Direction::South:
                return "j";
            case Direction::West:
                return "h";
            case Direction::East:
                return "l";
            }
            break;
        case Notation::Emacs:
            switch (direction) {
            case Direction::North:
                return "p";
            case Direction::South:
                return "n";
            case Direction::West:
                return "b";
            case Direction::East:
                return "f";
            }
            break;
        case Notation::Arrows:
            switch (direction) {
            case Direction::North:
                return tr(ascii, "↑", "^");
            case Direction::South:
                return tr(ascii, "↓", "v");
            case Direction::West:
                return tr(ascii, "←", "<");
            case Direction::East:
                return tr(ascii, "→", ">");
            }
            break;
        case Notation::Wasd:
            switch (direction) {
            case Direction::North:
                return "w";
            case Direction::South:
                return "s";
            case Direction::West:
                return "a";
            case Direction::East:
                return "d";
            }
            break;
        case Notation::Lrud:
            switch (direction) {
            case Direction::North:
                return "u";
            case Direction::South:
                return "d";
            case Direction::West:
                return "l";
            case Direction::East:
                return "r";
            }
            break;
        }
        return "?";
    }

    std::string encodeMoves(std::string_view canonicalNsew, Notation notation,
                            bool ascii) {
        std::string out;
        out.reserve(canonicalNsew.size() * 3);
        for (char c : canonicalNsew) {
            switch (c) {
            case 'N':
            case 'n':
                out += encodeMove(Direction::North, notation, ascii);
                break;
            case 'S':
            case 's':
                out += encodeMove(Direction::South, notation, ascii);
                break;
            case 'W':
            case 'w':
                out += encodeMove(Direction::West, notation, ascii);
                break;
            case 'E':
            case 'e':
                out += encodeMove(Direction::East, notation, ascii);
                break;
            default:
                break;
            }
        }
        return out;
    }

    namespace {

        bool arrowAt(std::string_view text, size_t position, Direction &out,
                     size_t &length, bool ascii) {
            struct Entry {
                std::string_view glyph;
                Direction direction;
            };
            static constexpr Entry kArrows[] = {
                {"↑", Direction::North},
                {"↓", Direction::South},
                {"←", Direction::West},
                {"→", Direction::East},
            };
            for (const Entry &entry : kArrows) {
                if (text.substr(position, entry.glyph.size()) == entry.glyph) {
                    out = entry.direction;
                    length = entry.glyph.size();
                    return true;
                }
            }
            if (!ascii)
                return false;
            switch (text[position]) {
            case '^':
                out = Direction::North;
                break;
            case 'v':
            case 'V':
                out = Direction::South;
                break;
            case '<':
                out = Direction::West;
                break;
            case '>':
                out = Direction::East;
                break;
            default:
                return false;
            }
            length = 1;
            return true;
        }

        bool letterDirection(char letter, Notation notation, Direction &out) {
            const char lower =
                static_cast<char>(std::tolower(static_cast<unsigned char>(letter)));
            switch (notation) {
            case Notation::Nsew:
                switch (lower) {
                case 'n':
                    out = Direction::North;
                    return true;
                case 's':
                    out = Direction::South;
                    return true;
                case 'w':
                    out = Direction::West;
                    return true;
                case 'e':
                    out = Direction::East;
                    return true;
                default:
                    return false;
                }
            case Notation::Vim:
                switch (lower) {
                case 'k':
                    out = Direction::North;
                    return true;
                case 'j':
                    out = Direction::South;
                    return true;
                case 'h':
                    out = Direction::West;
                    return true;
                case 'l':
                    out = Direction::East;
                    return true;
                default:
                    return false;
                }
            case Notation::Emacs:
                switch (lower) {
                case 'p':
                    out = Direction::North;
                    return true;
                case 'n':
                    out = Direction::South;
                    return true;
                case 'b':
                    out = Direction::West;
                    return true;
                case 'f':
                    out = Direction::East;
                    return true;
                default:
                    return false;
                }
            case Notation::Arrows:
                return false;
            case Notation::Wasd:
                switch (lower) {
                case 'w':
                    out = Direction::North;
                    return true;
                case 's':
                    out = Direction::South;
                    return true;
                case 'a':
                    out = Direction::West;
                    return true;
                case 'd':
                    out = Direction::East;
                    return true;
                default:
                    return false;
                }
            case Notation::Lrud:
                switch (lower) {
                case 'u':
                    out = Direction::North;
                    return true;
                case 'd':
                    out = Direction::South;
                    return true;
                case 'l':
                    out = Direction::West;
                    return true;
                case 'r':
                    out = Direction::East;
                    return true;
                default:
                    return false;
                }
            }
            return false;
        }

    } // namespace

    bool decodeMoves(std::string_view text, Notation notation,
                     std::vector<Direction> &out, std::string &error,
                     bool ascii) {
        out.clear();
        size_t position = 0;
        int unit = 0;
        while (position < text.size()) {
            const char c = text[position];
            if (c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == ',') {
                ++position;
                continue;
            }
            ++unit;
            Direction direction = Direction::North;
            if (notation == Notation::Arrows) {
                size_t length = 0;
                if (arrowAt(text, position, direction, length, ascii)) {
                    position += length;
                    out.push_back(direction);
                    continue;
                }
                if (ascii) {
                    error = "position " + std::to_string(unit) +
                            " is not an arrow key (^ v < >)";
                } else {
                    error = "第 " + std::to_string(unit) +
                            " 个字符不是方向键（↑ ↓ ← →）";
                }
                return false;
            }
            if (!letterDirection(c, notation, direction)) {
                if (ascii) {
                    error = "unrecognized key at position " +
                            std::to_string(unit) + ": " + std::string(1, c);
                } else {
                    error = "第 " + std::to_string(unit) +
                            " 个字符无法识别：" + std::string(1, c);
                }
                return false;
            }
            ++position;
            out.push_back(direction);
        }
        return true;
    }

} // namespace parallel
