// SPDX-License-Identifier: MIT

#include "cli/tui/frame.h"

#include "cli/render.h"
#include "cli/text.h"

#include <algorithm>
#include <string>
#include <string_view>
#include <vector>

namespace parallel::tui {

    namespace {

        constexpr int kMinCols = 60;
        constexpr int kMinRows = 20;
        constexpr int kSidebarMinCols = 110;
        /** 侧栏默认宽度的下限；宽格挤占时可继续收窄到 0 */
        constexpr int kSidebarMinWidth = 26;
        constexpr int kSidebarMaxWidth = 34;
        /** 地图区与侧栏之间的 ` | ` 分隔宽度 */
        constexpr int kSidebarGap = 3;

        struct Codepoint {
            char32_t value = 0;
            size_t length = 1;
        };

        bool isContinuation(unsigned char byte) {
            return (byte & 0xc0) == 0x80;
        }

        Codepoint decodeUtf8(std::string_view text, size_t start) {
            const unsigned char lead =
                static_cast<unsigned char>(text[start]);
            Codepoint result{lead, 1};
            if (lead < 0x80)
                return result;
            int extra = 0;
            char32_t value = 0;
            if ((lead & 0xe0) == 0xc0) {
                extra = 1;
                value = lead & 0x1f;
            } else if ((lead & 0xf0) == 0xe0) {
                extra = 2;
                value = lead & 0x0f;
            } else if ((lead & 0xf8) == 0xf0) {
                extra = 3;
                value = lead & 0x07;
            } else {
                return result;
            }
            if (start + static_cast<size_t>(extra) >= text.size())
                return result;
            for (int i = 1; i <= extra; ++i) {
                const unsigned char byte =
                    static_cast<unsigned char>(text[start + i]);
                if (!isContinuation(byte))
                    return result;
                value = (value << 6) | (byte & 0x3f);
            }
            result.value = value;
            result.length = static_cast<size_t>(extra + 1);
            return result;
        }

        int codepointWidth(char32_t cp) {
            if (cp < 32 || (cp >= 0x7f && cp < 0xa0))
                return 0;
            if ((cp >= 0x0300 && cp <= 0x036f) ||
                (cp >= 0x200b && cp <= 0x200f) ||
                (cp >= 0xfe00 && cp <= 0xfe0f)) {
                return 0;
            }
            if ((cp >= 0x1100 && cp <= 0x115f) || cp == 0x2329 ||
                cp == 0x232a ||
                (cp >= 0x2e80 && cp <= 0xa4cf && cp != 0x303f) ||
                (cp >= 0xac00 && cp <= 0xd7a3) ||
                (cp >= 0xf900 && cp <= 0xfaff) ||
                (cp >= 0xfe10 && cp <= 0xfe19) ||
                (cp >= 0xfe30 && cp <= 0xfe6f) ||
                (cp >= 0xff00 && cp <= 0xff60) ||
                (cp >= 0xffe0 && cp <= 0xffe6) ||
                (cp >= 0x1f300 && cp <= 0x1faff) ||
                (cp >= 0x20000 && cp <= 0x3fffd)) {
                return 2;
            }
            return 1;
        }

        /** ESC 序列的结束位置（不含）；只处理 CSI 与 OSC */
        size_t ansiEnd(std::string_view text, size_t start) {
            if (start + 1 >= text.size())
                return text.size();
            if (text[start + 1] == '[') {
                size_t position = start + 2;
                while (position < text.size()) {
                    const unsigned char byte =
                        static_cast<unsigned char>(text[position]);
                    ++position;
                    if (byte >= 0x40 && byte <= 0x7e)
                        break;
                }
                return position;
            }
            if (text[start + 1] == ']') {
                size_t position = start + 2;
                while (position < text.size()) {
                    if (text[position] == '\a')
                        return position + 1;
                    if (text[position] == '\x1b' &&
                        position + 1 < text.size() &&
                        text[position + 1] == '\\') {
                        return position + 2;
                    }
                    ++position;
                }
                return text.size();
            }
            return std::min(text.size(), start + 2);
        }

        std::vector<std::string> splitLines(std::string_view text) {
            std::vector<std::string> lines;
            size_t start = 0;
            while (start < text.size()) {
                const size_t end = text.find('\n', start);
                if (end == std::string_view::npos) {
                    lines.emplace_back(text.substr(start));
                    break;
                }
                lines.emplace_back(text.substr(start, end - start));
                start = end + 1;
            }
            while (!lines.empty() && lines.back().empty())
                lines.pop_back();
            return lines;
        }

    } // namespace

    std::vector<int> visibleMapIndices(const RuleSet &rules,
                                       const World &world) {
        std::vector<bool> printed(rules.maps.size(), false);
        for (int map = 0; map < rules.declaredMapCount; ++map)
            printed[static_cast<size_t>(map)] = true;
        for (int slot = 0; slot < rules.entityCount; ++slot) {
            if (!world.visible(rules, slot))
                continue;
            const int map = world.cell[slot].map;
            if (map >= 0 && map < static_cast<int>(printed.size()))
                printed[static_cast<size_t>(map)] = true;
        }
        std::vector<int> result;
        for (int map = 0; map < static_cast<int>(printed.size()); ++map) {
            if (printed[static_cast<size_t>(map)])
                result.push_back(map);
        }
        return result;
    }

    std::vector<std::string> conditionLines(const RuleSet &rules,
                                            const World &world,
                                            const RuleSet::Condition &condition,
                                            bool ascii, bool looped,
                                            bool color) {
        const std::vector<std::string_view> palette = entityColors(rules);
        const auto entityId = [&](int slot) -> std::string {
            if (slot < 0)
                return "?";
            const std::string &id =
                rules.entities[static_cast<size_t>(slot)].id;
            if (!color || slot >= static_cast<int>(palette.size()) ||
                palette[static_cast<size_t>(slot)].empty()) {
                return id;
            }
            std::string out;
            out += palette[static_cast<size_t>(slot)];
            out += id;
            out += "\x1b[0m";
            return out;
        };

        if (condition.kind == WinConditionType::Lamps) {
            const uint64_t lamps = world.litLamps(rules);
            std::vector<std::string> lines;
            lines.reserve(condition.lampStates.size());
            for (const auto &[slot, wanted] : condition.lampStates) {
                const bool visible = world.visible(rules, slot);
                const bool actual =
                    ((lamps >> static_cast<uint64_t>(slot)) & 1) != 0;
                const bool met = visible && actual == wanted;
                lines.push_back(
                    std::string(met ? "[x] " : "[ ] ") + entityId(slot) +
                    (wanted ? tr(ascii, " 亮", " on")
                            : tr(ascii, " 灭", " off")));
            }
            return lines;
        }

        const ConditionStatus status =
            evaluateCondition(rules, world, condition, looped);
        std::string line = status.met ? "[x] " : "[ ] ";
        switch (condition.kind) {
        case WinConditionType::Match:
            line += entityId(condition.subjectSlot) + " -> " +
                    entityId(condition.flagSlot);
            break;
        case WinConditionType::EnterOracle:
            line += entityId(condition.subjectSlot) + " -> oracle:" +
                    rules.maps[static_cast<size_t>(condition.mapIndex)]
                        .id +
                    (condition.oracleEpsilon ? ":epsilon" : ":infinity");
            break;
        case WinConditionType::Lamps:
            break;
        case WinConditionType::MapCut:
            line += tr(ascii, "切地图 ", "cut map ") +
                    rules.maps[static_cast<size_t>(condition.mapIndex)]
                        .id;
            break;
        case WinConditionType::EntityCut:
            line += entityId(condition.subjectSlot) +
                    tr(ascii, " 被切", " cut");
            break;
        case WinConditionType::SelfContain:
            line += entityId(condition.subjectSlot) +
                    tr(ascii, " 在自己空间", " self-contained");
            break;
        case WinConditionType::Loop:
            line += tr(ascii, "构造循环", "loop");
            break;
        }
        return {line};
    }

    std::vector<std::string> detailLines(const RuleSet &rules,
                                         const World &world, bool ascii,
                                         bool looped, bool color,
                                         bool conveyorDetails,
                                         bool legendKey) {
        RenderOptions options;
        options.color = color;
        options.ascii = ascii;
        options.showMap = false;
        options.legend = true;
        options.legendKey = legendKey;
        options.conveyorDetails = conveyorDetails;
        std::vector<std::string> lines =
            splitLines(renderWorld(rules, world, options));
        if (!rules.conditions.empty()) {
            lines.emplace_back();
            lines.push_back(tr(ascii, "条件", "conditions"));
            for (const RuleSet::Condition &condition : rules.conditions) {
                const std::vector<std::string> conditionText =
                    conditionLines(rules, world, condition, ascii, looped,
                                   color);
                lines.insert(lines.end(), conditionText.begin(),
                             conditionText.end());
            }
        }
        return lines;
    }

    std::vector<std::string> victoryLines(const RuleSet &rules,
                                          const World &world, bool ascii,
                                          bool looped, bool color) {
        std::vector<std::string> lines;
        lines.push_back(
            tr(ascii, "胜利条件（全部满足）", "victory conditions (all)"));
        if (rules.conditions.empty()) {
            lines.push_back(tr(ascii, "（无）", "(none)"));
            return lines;
        }
        for (const RuleSet::Condition &condition : rules.conditions) {
            const std::vector<std::string> text =
                conditionLines(rules, world, condition, ascii, looped, color);
            lines.insert(lines.end(), text.begin(), text.end());
        }
        return lines;
    }

    namespace {

        int blockWidth(const std::vector<std::string> &lines) {
            int width = 0;
            for (const std::string &line : lines)
                width = std::max(width, displayWidth(line));
            return width;
        }

        struct MapBlock {
            int mapIndex = -1;
            std::vector<std::string> lines;
            int width = 0;
            int height = 0;
        };

        std::vector<std::string> mapLines(const RuleSet &rules,
                                          const World &world, int mapIndex,
                                          const ViewState &state,
                                          int cellWidth, int cellHeight) {
            RenderOptions options;
            options.color = state.color;
            options.ascii = state.ascii;
            options.legend = false;
            options.showMap = true;
            options.cellWidth = cellWidth;
            options.cellHeight = cellHeight;
            options.mapFilter = mapIndex;
            return splitLines(renderWorld(rules, world, options));
        }

        std::vector<MapBlock> buildBlocks(const RuleSet &rules,
                                          const World &world,
                                          const std::vector<int> &maps,
                                          const ViewState &state,
                                          bool wide) {
            std::vector<MapBlock> blocks;
            blocks.reserve(maps.size());
            for (int map : maps) {
                MapBlock block;
                block.mapIndex = map;
                block.lines = mapLines(rules, world, map, state,
                                       wide ? 5 : 1, wide ? 3 : 1);
                block.width = std::max(1, blockWidth(block.lines));
                block.height = static_cast<int>(block.lines.size());
                if (block.height > 0)
                    blocks.push_back(std::move(block));
            }
            return blocks;
        }

        struct Placement {
            size_t block = 0;
            int x = 0;
            int y = 0;
        };

        struct PackResult {
            std::vector<Placement> placements;
            bool allPlaced = true;
            int usedHeight = 0;
        };

        PackResult pack(const std::vector<MapBlock> &blocks, int areaWidth,
                        int areaHeight, bool stopWhenFull) {
            PackResult result;
            int x = 0;
            int y = 0;
            int rowHeight = 0;
            for (size_t i = 0; i < blocks.size(); ++i) {
                const MapBlock &block = blocks[i];
                const int width = std::min(block.width, areaWidth);
                int placeX = x;
                if (x > 0) {
                    if (x + 2 + width > areaWidth) {
                        y += rowHeight;
                        x = 0;
                        rowHeight = 0;
                        placeX = 0;
                    } else {
                        placeX = x + 2;
                    }
                }
                if (y + block.height > areaHeight) {
                    result.allPlaced = false;
                    if (stopWhenFull)
                        break;
                    result.placements.clear();
                    return result;
                }
                result.placements.push_back(Placement{i, placeX, y});
                x = placeX + width;
                rowHeight = std::max(rowHeight, block.height);
                result.usedHeight = y + rowHeight;
            }
            return result;
        }

        std::vector<int> partialOrder(const std::vector<MapBlock> &blocks,
                                      int focusMap) {
            std::vector<int> order;
            order.reserve(blocks.size());
            if (focusMap >= 0) {
                for (size_t i = 0; i < blocks.size(); ++i) {
                    if (blocks[i].mapIndex == focusMap)
                        order.push_back(static_cast<int>(i));
                }
            }
            for (size_t i = 0; i < blocks.size(); ++i) {
                if (focusMap >= 0 && blocks[i].mapIndex == focusMap)
                    continue;
                order.push_back(static_cast<int>(i));
            }
            return order;
        }

        std::vector<MapBlock> reorder(const std::vector<MapBlock> &blocks,
                                      const std::vector<int> &order) {
            std::vector<MapBlock> result;
            result.reserve(order.size());
            for (int index : order)
                result.push_back(blocks[static_cast<size_t>(index)]);
            return result;
        }

        std::vector<std::string> composeBody(const std::vector<MapBlock> &blocks,
                                             const PackResult &packed,
                                             int areaWidth, int areaHeight) {
            std::vector<std::string> body(
                static_cast<size_t>(std::max(areaHeight, 0)));
            std::vector<int> used(body.size(), 0);
            for (const Placement &placement : packed.placements) {
                const MapBlock &block =
                    blocks[placement.block];
                const int width =
                    std::min(block.width, areaWidth - placement.x);
                if (width <= 0)
                    continue;
                for (int row = 0;
                     row < block.height && placement.y + row < areaHeight;
                     ++row) {
                    std::string &line =
                        body[static_cast<size_t>(placement.y + row)];
                    int &current = used[static_cast<size_t>(placement.y + row)];
                    if (placement.x > current)
                        line.append(
                            static_cast<size_t>(placement.x - current), ' ');
                    line += fitLine(
                        block.lines[static_cast<size_t>(row)], width);
                    current = placement.x + width;
                }
            }
            for (std::string &line : body)
                line = fitLine(line, areaWidth);
            return body;
        }

        std::vector<std::string> sidebarLines(const RuleSet &rules,
                                              const World &world,
                                              const ViewState &state,
                                              int width) {
            const std::vector<std::string> details =
                detailLines(rules, world, state.ascii, state.looped,
                            state.color, false);
            std::vector<std::string> lines;
            lines.push_back(tr(state.ascii, "详情", "details"));
            for (const std::string &raw : details) {
                if (raw.empty()) {
                    lines.emplace_back();
                    continue;
                }
                const std::vector<std::string> wrapped =
                    wrapText(raw, std::max(1, width));
                lines.insert(lines.end(), wrapped.begin(), wrapped.end());
            }
            return lines;
        }

        std::vector<std::string> renderOverlay(
            const std::string &title, const std::vector<std::string> &content,
            int areaWidth, int areaHeight) {
            std::vector<std::string> body(
                static_cast<size_t>(std::max(areaHeight, 0)));
            if (areaWidth <= 4 || areaHeight <= 2)
                return body;
            const int boxWidth = std::min(areaWidth, 90);
            const int contentWidth = std::max(1, boxWidth - 4);
            std::vector<std::string> wrapped;
            for (const std::string &line : content) {
                if (line.empty()) {
                    wrapped.emplace_back();
                    continue;
                }
                const std::vector<std::string> parts =
                    wrapText(line, contentWidth);
                wrapped.insert(wrapped.end(), parts.begin(), parts.end());
            }
            const int contentRows = std::min(
                static_cast<int>(wrapped.size()),
                std::max(0, areaHeight - 2));
            const int boxHeight = contentRows + 2;
            const int x0 = std::max(0, (areaWidth - boxWidth) / 2);
            const int y0 = std::max(0, (areaHeight - boxHeight) / 2);

            std::string top = "+ " + title + " ";
            const int topWidth = displayWidth(top);
            if (topWidth < boxWidth - 1)
                top.append(static_cast<size_t>(boxWidth - 1 - topWidth), '-');
            top += '+';

            std::vector<std::string> box;
            box.push_back(fitLine(top, boxWidth));
            for (int row = 0; row < contentRows; ++row) {
                const std::string &text =
                    wrapped[static_cast<size_t>(row)];
                box.push_back("| " + fitLine(text, contentWidth) + " |");
            }
            box.push_back("+" + std::string(static_cast<size_t>(boxWidth - 2), '-') +
                          "+");

            for (size_t row = 0; row < box.size(); ++row) {
                const int target = y0 + static_cast<int>(row);
                if (target >= areaHeight)
                    break;
                body[static_cast<size_t>(target)] =
                    fitLine(std::string(static_cast<size_t>(x0), ' ') +
                                box[row],
                            areaWidth);
            }
            for (std::string &line : body)
                line = fitLine(line, areaWidth);
            return body;
        }

        std::string buildHeader(const ViewState &state, bool wide) {
            std::string line = " parallel  " + state.levelName;
            line += tr(state.ascii, "  步 ", "  step ") +
                    std::to_string(state.steps);
            line += tr(state.ascii, "  撤销 ", "  undo ") +
                    std::to_string(state.undoCount);
            line += tr(state.ascii, "  提示: ", "  hint: ") + state.hint;
            line += wide ? tr(state.ascii, "  [宽格]", "  [wide]")
                         : tr(state.ascii, "  [紧凑]", "  [compact]");
            if (!state.mapLabel.empty())
                line += tr(state.ascii, "  地图: ", "  map: ") +
                        state.mapLabel;
            if (state.solved)
                line += tr(state.ascii, "  [已通关]", "  [solved]");
            return line;
        }

        Frame tooSmallFrame(const ViewState &state, int cols, int rows) {
            Frame frame;
            const std::string message =
                tr(state.ascii, "终端太小（至少 60x20）",
                   "terminal too small (need 60x20)");
            const int width = std::min(cols, displayWidth(message));
            const int left = std::max(0, (cols - width) / 2);
            frame.lines.assign(static_cast<size_t>(rows),
                               std::string(static_cast<size_t>(cols), ' '));
            const int row = rows / 2;
            frame.lines[static_cast<size_t>(row)] =
                fitLine(std::string(static_cast<size_t>(left), ' ') + message,
                        cols);
            return frame;
        }

    } // namespace

    int displayWidth(std::string_view text) {
        int width = 0;
        size_t position = 0;
        while (position < text.size()) {
            if (text[position] == '\x1b') {
                position = ansiEnd(text, position);
                continue;
            }
            const Codepoint cp = decodeUtf8(text, position);
            width += codepointWidth(cp.value);
            position += cp.length;
        }
        return width;
    }

    std::string fitLine(std::string_view text, int width) {
        if (width <= 0)
            return {};
        std::string out;
        out.reserve(static_cast<size_t>(width));
        int used = 0;
        bool sawEscape = false;
        size_t position = 0;
        while (position < text.size()) {
            if (text[position] == '\x1b') {
                const size_t end = ansiEnd(text, position);
                out.append(text.substr(position, end - position));
                sawEscape = true;
                position = end;
                continue;
            }
            const Codepoint cp = decodeUtf8(text, position);
            const int widthOf = codepointWidth(cp.value);
            if (used + widthOf > width)
                break;
            out.append(text.substr(position, cp.length));
            used += widthOf;
            position += cp.length;
        }
        if (sawEscape)
            out += "\x1b[0m";
        if (used < width)
            out.append(static_cast<size_t>(width - used), ' ');
        return out;
    }

    std::vector<std::string> wrapText(std::string_view text, int width) {
        std::vector<std::string> lines;
        if (width <= 0) {
            lines.emplace_back(text);
            return lines;
        }

        struct Token {
            std::string bytes;
            int width = 0;
            bool ansi = false;
            bool space = false;
        };
        std::vector<Token> tokens;
        size_t position = 0;
        while (position < text.size()) {
            if (text[position] == '\x1b') {
                const size_t end = ansiEnd(text, position);
                Token token;
                token.bytes.assign(text.substr(position, end - position));
                token.ansi = true;
                tokens.push_back(std::move(token));
                position = end;
                continue;
            }
            const Codepoint cp = decodeUtf8(text, position);
            Token token;
            token.bytes.assign(text.substr(position, cp.length));
            token.width = codepointWidth(cp.value);
            token.space = cp.value == ' ';
            tokens.push_back(std::move(token));
            position += cp.length;
        }

        // 每个 token 之前生效的 SGR 状态；折行时用它续色
        std::vector<std::string> styleBefore(tokens.size());
        std::string active;
        for (size_t i = 0; i < tokens.size(); ++i) {
            styleBefore[i] = active;
            const Token &token = tokens[i];
            if (!token.ansi || token.bytes.size() < 3 ||
                token.bytes[1] != '[' || token.bytes.back() != 'm') {
                continue;
            }
            const std::string_view params(
                token.bytes.data() + 2, token.bytes.size() - 3);
            bool hasZero = params.empty();
            bool hasNonZero = false;
            size_t start = 0;
            while (start <= params.size()) {
                const size_t end = params.find(';', start);
                const std::string_view part =
                    params.substr(start, end == std::string_view::npos
                                             ? std::string_view::npos
                                             : end - start);
                if (!part.empty()) {
                    int value = 0;
                    bool numeric = true;
                    for (char c : part) {
                        if (c < '0' || c > '9') {
                            numeric = false;
                            break;
                        }
                        value = value * 10 + (c - '0');
                    }
                    if (numeric && value == 0)
                        hasZero = true;
                    else
                        hasNonZero = true;
                }
                if (end == std::string_view::npos)
                    break;
                start = end + 1;
            }
            if (hasZero)
                active.clear();
            if (hasZero && !hasNonZero)
                continue;
            active += token.bytes;
        }

        const size_t count = tokens.size();
        size_t lineStart = 0;
        size_t cursor = 0;
        size_t lastSpace = std::string::npos;
        int used = 0;
        const auto emit = [&](size_t start, size_t end) {
            std::string content;
            bool sawAnsi = !styleBefore[start].empty();
            for (size_t i = start; i < end; ++i) {
                content += tokens[i].bytes;
                if (tokens[i].ansi)
                    sawAnsi = true;
            }
            while (!content.empty() && content.back() == ' ')
                content.pop_back();
            std::string line = styleBefore[start];
            line += content;
            if (sawAnsi)
                line += "\x1b[0m";
            lines.push_back(std::move(line));
        };

        while (cursor < count) {
            if (used == 0) {
                while (cursor < count && tokens[cursor].space)
                    ++cursor;
                lineStart = cursor;
                if (cursor >= count)
                    break;
            }
            const Token &token = tokens[cursor];
            if (used + token.width > width && used > 0) {
                const bool atSpace =
                    lastSpace != std::string::npos && lastSpace > lineStart;
                const size_t breakPos = atSpace ? lastSpace : cursor;
                emit(lineStart, breakPos);
                lineStart = atSpace ? breakPos + 1 : breakPos;
                cursor = lineStart;
                used = 0;
                lastSpace = std::string::npos;
                continue;
            }
            if (token.space && used > 0)
                lastSpace = cursor;
            used += token.width;
            ++cursor;
        }
        if (lineStart < count)
            emit(lineStart, count);
        if (lines.empty())
            lines.emplace_back();
        return lines;
    }

    Frame composeFrame(const RuleSet &rules, const World &world,
                       const ViewState &state, int cols, int rows) {
        Frame frame;
        if (cols <= 0 || rows <= 0)
            return frame;
        if (cols < kMinCols || rows < kMinRows)
            return tooSmallFrame(state, cols, rows);

        const bool overlay = state.showDetails || state.showHelp ||
                             state.showLog || state.showConditions;
        const bool sidebarEligible = !overlay && cols >= kSidebarMinCols;
        const int preferredSidebarWidth =
            sidebarEligible
                ? std::clamp(cols / 3, kSidebarMinWidth, kSidebarMaxWidth)
                : 0;
        const int bodyHeight = rows - 3;

        int sidebarWidth = preferredSidebarWidth;
        int mapWidth = cols - (sidebarWidth > 0 ? sidebarWidth + kSidebarGap
                                                : 0);
        bool effectiveWide = state.wide;
        int hidden = 0;
        std::vector<std::string> body;
        if (overlay) {
            const std::string title =
                state.showDetails
                    ? tr(state.ascii, "详情", "details")
                : state.showConditions
                    ? tr(state.ascii, "条件", "conditions")
                : state.showLog ? tr(state.ascii, "历史", "history")
                                : tr(state.ascii, "帮助", "help");
            body = renderOverlay(title, state.overlayLines, cols, bodyHeight);
        } else {
            std::vector<int> maps = visibleMapIndices(rules, world);
            std::vector<MapBlock> blocks =
                buildBlocks(rules, world, maps, state, state.wide);
            PackResult packed = pack(blocks, mapWidth, bodyHeight, false);
            if (!packed.allPlaced && state.wide) {
                // 宽格放不下时先挤占详情栏：从默认宽度逐列收窄，
                // 取能放下的最宽侧栏
                for (int candidate = sidebarWidth - 1; candidate >= 0;
                     --candidate) {
                    const int candidateWidth =
                        cols - (candidate > 0 ? candidate + kSidebarGap : 0);
                    PackResult trial =
                        pack(blocks, candidateWidth, bodyHeight, false);
                    if (!trial.allPlaced)
                        continue;
                    sidebarWidth = candidate;
                    mapWidth = candidateWidth;
                    packed = trial;
                    break;
                }
                if (!packed.allPlaced) {
                    // 详情栏挤到消失仍放不下：退回紧凑模式并恢复详情栏
                    sidebarWidth = preferredSidebarWidth;
                    mapWidth =
                        cols - (sidebarWidth > 0
                                    ? sidebarWidth + kSidebarGap
                                    : 0);
                    effectiveWide = false;
                    blocks = buildBlocks(rules, world, maps, state, false);
                    packed = pack(blocks, mapWidth, bodyHeight, false);
                }
            }
            if (!packed.allPlaced) {
                const std::vector<int> order =
                    partialOrder(blocks, state.focusMap);
                blocks = reorder(blocks, order);
                packed = pack(blocks, mapWidth, bodyHeight, true);
                hidden = static_cast<int>(blocks.size()) -
                         static_cast<int>(packed.placements.size());
            }
            body = composeBody(blocks, packed, mapWidth, bodyHeight);
            if (sidebarWidth > 0) {
                const std::vector<std::string> side =
                    sidebarLines(rules, world, state, sidebarWidth);
                for (int row = 0; row < bodyHeight; ++row) {
                    const std::string right =
                        row < static_cast<int>(side.size())
                            ? side[static_cast<size_t>(row)]
                            : "";
                    body[static_cast<size_t>(row)] =
                        fitLine(body[static_cast<size_t>(row)], mapWidth) +
                        " | " + fitLine(right, sidebarWidth);
                }
            }
        }

        std::string hintLine = state.hintLine;
        if (hidden > 0) {
            if (!hintLine.empty())
                hintLine += "  ";
            hintLine += "+" + std::to_string(hidden) +
                        tr(state.ascii, " 张地图", " more maps");
        }
        if (!state.keyHelp.empty()) {
            if (!hintLine.empty())
                hintLine += "   ";
            hintLine += state.keyHelp;
        }

        std::string commandLine;
        if (state.promptActive) {
            commandLine = ":" + state.command;
        } else {
            if (!state.message.empty())
                commandLine = " " + state.message;
            if (state.wide && !effectiveWide) {
                // 宽格请求失败：明确告诉玩家已退回紧凑模式
                if (!commandLine.empty())
                    commandLine += "   ";
                else
                    commandLine = " ";
                commandLine +=
                    tr(state.ascii, "宽格放不下，已退回紧凑",
                       "wide doesn't fit; showing compact");
            }
        }

        frame.lines.reserve(static_cast<size_t>(rows));
        frame.lines.push_back(
            fitLine(buildHeader(state, effectiveWide), cols));
        for (const std::string &line : body) {
            if (static_cast<int>(frame.lines.size()) >= rows - 2)
                break;
            frame.lines.push_back(line);
        }
        while (static_cast<int>(frame.lines.size()) < rows - 2)
            frame.lines.push_back(std::string(static_cast<size_t>(cols), ' '));
        frame.lines.push_back(fitLine(hintLine, cols));
        frame.lines.push_back(fitLine(commandLine, cols));

        if (state.promptActive) {
            frame.cursorRow = rows;
            const int column = 2 + displayWidth(state.command);
            frame.cursorCol = std::clamp(column, 1, cols);
        }
        return frame;
    }

} // namespace parallel::tui
