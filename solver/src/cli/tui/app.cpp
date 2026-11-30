// SPDX-License-Identifier: MIT

#include "cli/tui/app.h"

#include "cli/notation.h"
#include "cli/session.h"
#include "cli/text.h"
#include "cli/tui/frame.h"
#include "cli/tui/hint.h"
#include "cli/tui/screen.h"
#include "engine/turn.h"
#include "search/search.h"

#include <algorithm>
#include <cctype>
#include <deque>
#include <iostream>
#include <optional>
#include <sstream>
#include <string>
#include <string_view>
#include <vector>

#ifndef _WIN32
#include <csignal>
#include <unistd.h>
#endif

namespace parallel::tui {

    namespace {

        // 交互提示的固定预算：5s 硬超时；fast A* 300k，safe A* 1M。
        constexpr int kPromptMaxDepth = 60;
        constexpr std::size_t kHintFastStateBudget = 300000;
        constexpr std::size_t kCheckStateBudget = 1000000;
        constexpr double kPromptTimeoutSeconds = 5.0;

        enum class Overlay {
            None,
            Details,
            Help,
            Log,
            Conditions,
        };

        std::string trimText(const std::string &value) {
            size_t begin = 0;
            while (begin < value.size() &&
                   (value[begin] == ' ' || value[begin] == '\t')) {
                ++begin;
            }
            size_t end = value.size();
            while (end > begin &&
                   (value[end - 1] == ' ' || value[end - 1] == '\t')) {
                --end;
            }
            return value.substr(begin, end - begin);
        }

        bool contains(const std::vector<int> &values, int value) {
            return std::find(values.begin(), values.end(), value) !=
                   values.end();
        }

        int mapWithPlayer(const RuleSet &rules, const World &world, int map) {
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                const EntityDef &def =
                    rules.entities[static_cast<size_t>(slot)];
                if (!def.isPlayer || !world.visible(rules, slot))
                    continue;
                if (world.cell[slot].map == map)
                    return slot;
            }
            return -1;
        }

        int playerMap(const RuleSet &rules, const World &world) {
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                const EntityDef &def =
                    rules.entities[static_cast<size_t>(slot)];
                if (!def.isPlayer || !world.visible(rules, slot))
                    continue;
                return world.cell[slot].map;
            }
            return -1;
        }

        char canonicalOf(Direction direction) {
            switch (direction) {
            case Direction::North:
                return 'N';
            case Direction::South:
                return 'S';
            case Direction::West:
                return 'W';
            case Direction::East:
                return 'E';
            }
            return 'N';
        }

        std::vector<Direction> directionsFromCanonical(std::string_view moves) {
            std::vector<Direction> result;
            result.reserve(moves.size());
            for (char c : moves) {
                switch (c) {
                case 'N':
                    result.push_back(Direction::North);
                    break;
                case 'S':
                    result.push_back(Direction::South);
                    break;
                case 'W':
                    result.push_back(Direction::West);
                    break;
                case 'E':
                    result.push_back(Direction::East);
                    break;
                default:
                    break;
                }
            }
            return result;
        }

        /** 各键位下的全局操作字母；都避开该键位的移动键 */
        struct ActionKeys {
            char undo = 'z';
            std::string undoLabel = "z";
            char reset = 'r';
            char hint = 'h';
            char wide = 'v';
            char details = 'm';
            char conditions = 'o';
            char history = 'g';
            char anim = 'c';
            char quit = 'q';
            std::string quitLabel = "q";
        };

        ActionKeys actionKeysFor(Notation notation) {
            ActionKeys keys;
            switch (notation) {
            case Notation::Vim:
                keys.undo = 'u';
                keys.undoLabel = "u";
                keys.hint = 'i';
                break;
            case Notation::Emacs:
                keys.undo = 0;
                keys.undoLabel = "C-/";
                keys.quit = 0;
                keys.quitLabel = "C-x C-c";
                break;
            case Notation::Lrud:
                keys.reset = 'x';
                break;
            default:
                break;
            }
            return keys;
        }

        std::string keyHelp(bool ascii, const ActionKeys &actions) {
            std::string line;
            const auto add = [&](const std::string &text) {
                if (!line.empty())
                    line += "  ";
                line += text;
            };
            add(tr(ascii, ": 命令", ": commands"));
            add(tr(ascii, "? 帮助", "? help"));
            add(tr(ascii, "Tab:切图", "Tab:map"));
            add(actions.undoLabel + tr(ascii, ":撤销", ":undo"));
            add(tr(ascii, "Ctrl-R:重做", "Ctrl-R:redo"));
            add(std::string(1, actions.reset) + tr(ascii, ":重置", ":reset"));
            add(std::string(1, actions.hint) + tr(ascii, ":提示", ":hint"));
            add(std::string(1, actions.details) +
                tr(ascii, ":详情", ":detail"));
            add(std::string(1, actions.conditions) +
                tr(ascii, ":条件", ":goals"));
            add(std::string(1, actions.wide) + tr(ascii, ":宽格", ":wide"));
            add(actions.quitLabel + tr(ascii, ":退出", ":quit"));
            return line;
        }

        std::vector<std::string> helpLines(bool ascii, Notation notation,
                                           const ActionKeys &keys) {
            const std::string notationText =
                std::string(notationName(notation));
            std::vector<std::string> lines;
            if (ascii) {
                lines.push_back("Moves use the current notation (" +
                                notationText +
                                "); --tui defaults to wasd.");
                lines.push_back(
                    "Tab / Shift-Tab cycle the focused map; 1-9 jump to a "
                    "map.");
                if (notation == Notation::Emacs) {
                    lines.push_back(
                        "Emacs: C-p/C-n/C-b/C-f move; C-/ or C-x u undo; "
                        "C-x C-c quit; C-g cancel.");
                }
                lines.push_back(
                    keys.undoLabel + " undo   " +
                    "Ctrl-R redo   " +
                    std::string(1, keys.reset) + " reset   " +
                    std::string(1, keys.hint) + " hint");
                lines.push_back(
                    std::string(1, keys.details) + " details   " +
                    std::string(1, keys.conditions) + " goals   " +
                    std::string(1, keys.wide) + " wide   " +
                    std::string(1, keys.history) + " history   " +
                    std::string(1, keys.anim) + " animation   " +
                    keys.quitLabel + " quit");
                lines.push_back(
                    "Animation plays multi-frame turns; Space/Esc skips.");
                lines.push_back(
                    "Esc closes overlays; ? opens this help.");
                lines.push_back("");
                lines.push_back("Commands:");
                lines.push_back(
                    "  :map [wide|compact] [id]   :detail   :conditions   :help");
                lines.push_back(
                    "  :check   :next [n|all]   :u [n]   :r   :q");
            } else {
                lines.push_back("移动使用当前键位（" + notationText +
                                "）；--tui 默认 wasd。");
                lines.push_back(
                    "Tab / Shift-Tab 切换焦点地图；1-9 直达某张地图。");
                if (notation == Notation::Emacs) {
                    lines.push_back(
                        "Emacs：C-p/C-n/C-b/C-f 移动；C-/ 或 C-x u 撤销；"
                        "C-x C-c 退出；C-g 取消。");
                }
                lines.push_back(
                    keys.undoLabel + " 撤销   " +
                    "Ctrl-R 重做   " +
                    std::string(1, keys.reset) + " 重置   " +
                    std::string(1, keys.hint) + " 提示");
                lines.push_back(
                    std::string(1, keys.details) + " 详情   " +
                    std::string(1, keys.conditions) + " 条件   " +
                    std::string(1, keys.wide) + " 宽格   " +
                    std::string(1, keys.history) + " 历史   " +
                    std::string(1, keys.anim) + " 动画   " +
                    keys.quitLabel + " 退出");
                lines.push_back("动画会播放多帧回合；空格 / Esc 跳过。");
                lines.push_back("Esc 关闭浮层；? 打开本帮助。");
                lines.push_back("");
                lines.push_back("命令：");
                lines.push_back(
                    "  :map [wide|compact] [id]   :detail   :conditions   :help");
                lines.push_back(
                    "  :check   :next [n|all]   :u [n]   :r   :q");
            }
            return lines;
        }

        std::string pathHint(const SearchResult &result, bool ascii) {
            if (!result.solved) {
                if (result.timedOut)
                    return tr(ascii, "搜索超时，未能在时限内判定",
                              "search timed out before deciding");
                if (result.limited)
                    return tr(ascii,
                              "搜索上限内未找到解（max-depth/max-states）",
                              "no solution within limits "
                              "(max-depth/max-states)");
                return tr(ascii, "当前状态无解", "current state is unsolvable");
            }
            return tr(ascii, "可通关，最少剩余 ", "solvable, at least ") +
                   std::to_string(result.length) +
                   tr(ascii, " 步", " steps remain");
        }

    } // namespace

    int runTui(const RuleSet &rules, const AppOptions &options) {
        if (!Screen::supported()) {
            std::cerr
                << tr(options.ascii,
                      "TUI 需要交互式终端；请在终端里运行，或使用 --play。",
                      "the TUI needs an interactive terminal; run it in a "
                      "terminal or use --play.")
                << "\n";
            return 1;
        }

        GameSession session(rules);
        Solver solver(rules);
        std::vector<Direction> replayMoves;
        if (options.replay) {
            SearchOptions search;
            search.astar = options.astar;
            search.safeHeuristic = options.astarSafe;
            search.weight = options.weight;
            search.maxDepth = options.maxDepth;
            search.maxStates = options.maxStates;
            search.timeoutSeconds = options.timeoutSeconds;
            const SearchResult result = solver.solve(search);
            if (!result.solved) {
                if (result.timedOut)
                    std::cerr << tr(options.ascii, "搜索超时",
                                    "search timed out");
                else if (result.limited)
                    std::cerr << tr(options.ascii, "搜索上限内未找到解",
                                    "no solution within limits");
                else
                    std::cerr << tr(options.ascii, "无解", "unsolvable");
                std::cerr << "\n";
                return 2;
            }
            replayMoves = directionsFromCanonical(result.moves);
        }

        Screen screen;
        if (!screen.enter()) {
            std::cerr
                << tr(options.ascii,
                      "TUI 需要交互式终端；请在终端里运行，或使用 --play。",
                      "the TUI needs an interactive terminal; run it in a "
                      "terminal or use --play.")
                << "\n";
            return 1;
        }

        HintService hint(rules, kPromptMaxDepth, kHintFastStateBudget,
                         kPromptTimeoutSeconds);

        ViewState view;
        view.ascii = options.ascii;
        view.color = options.color;
        view.wide = options.wide;
        view.levelName = options.levelName;
        const ActionKeys actions = actionKeysFor(options.notation);
        view.hint = std::string(tr(options.ascii, "关 (", "off (")) +
                    actions.hint + ")";
        view.keyHelp = keyHelp(options.ascii, actions);

        std::vector<int> maps = visibleMapIndices(rules, session.world());
        int focusMap = playerMap(rules, session.world());
        if (focusMap < 0 && !maps.empty())
            focusMap = maps.front();

        bool running = true;
        bool promptActive = false;
        bool confirmReset = false;
        bool emacsPrefixX = false;
        bool swallowNext = false;
        bool focusPinned = false;
        bool hintEnabled = false;
        bool animate = true;
        int logScroll = 0;
        bool replayActive = options.replay && !replayMoves.empty();
        const bool replayStep = options.step;
        size_t replayIndex = 0;
        bool loopAnimating = false;
        std::vector<World> loopFrames;
        size_t loopIndex = 0;
        std::vector<Direction> appliedMoves;
        std::vector<Direction> redoStack;
        std::deque<KeyEvent> deferred;
        std::string command;
        std::string message;
        Overlay overlay = Overlay::None;
        const auto toggleOverlay = [&](Overlay target) {
            overlay = overlay == target ? Overlay::None : target;
        };

        const auto redraw = [&]() {
            const Size terminal = screen.size();
            maps = visibleMapIndices(rules, session.world());
            if (!focusPinned && focusMap >= 0 && !contains(maps, focusMap)) {
                const int followed = playerMap(rules, session.world());
                focusMap = followed >= 0 ? followed
                                         : (maps.empty() ? -1 : maps.front());
            }
            view.steps = session.steps();
            view.undoCount = session.undoCount();
            view.focusMap = focusMap;
            view.mapLabel =
                focusMap >= 0
                    ? rules.maps[static_cast<size_t>(focusMap)].id
                    : "";
            view.solved = session.solved();
            view.looped = session.looped();
            view.promptActive = promptActive;
            view.command = command;
            view.message = message;
            if (replayActive) {
                view.hintLine =
                    tr(options.ascii, "回放 ", "replay ") +
                    std::to_string(replayIndex) + "/" +
                    std::to_string(replayMoves.size()) +
                    tr(options.ascii, "：Enter/空格 下一步",
                       " : Enter/Space next");
            }
            view.showDetails = overlay == Overlay::Details;
            view.showHelp = overlay == Overlay::Help;
            view.showLog = overlay == Overlay::Log;
            view.showConditions = overlay == Overlay::Conditions;
            view.overlayLines.clear();
            if (overlay == Overlay::Details) {
                view.overlayLines =
                    detailLines(rules, session.world(), options.ascii,
                                session.looped(), options.color, true, false);
            } else if (overlay == Overlay::Conditions) {
                view.overlayLines =
                    victoryLines(rules, session.world(), options.ascii,
                                 session.looped(), options.color);
            } else if (overlay == Overlay::Help) {
                view.overlayLines =
                    helpLines(options.ascii, options.notation, actions);
            } else if (overlay == Overlay::Log) {
                std::vector<std::string> lines;
                lines.push_back(
                    tr(options.ascii, "历史（", "history (") +
                    std::to_string(appliedMoves.size()) +
                    tr(options.ascii, " 步）", " steps)"));
                for (size_t i = 0; i < appliedMoves.size(); ++i) {
                    lines.push_back(
                        std::to_string(i + 1) + "  " +
                        encodeMoves(std::string(1, canonicalOf(
                                                       appliedMoves[i])),
                                    options.notation, options.ascii));
                }
                const int maxRows = std::max(1, terminal.rows - 6);
                const int maxScroll =
                    std::max(0, static_cast<int>(lines.size()) - maxRows);
                if (logScroll > maxScroll)
                    logScroll = maxScroll;
                const int end =
                    static_cast<int>(lines.size()) - logScroll;
                const int begin = std::max(0, end - maxRows);
                view.overlayLines.assign(
                    lines.begin() + begin, lines.begin() + end);
            }
            const Frame frame =
                composeFrame(rules, session.world(), view, terminal.cols,
                             terminal.rows);
            screen.draw(frame.lines);
            if (frame.cursorRow > 0) {
                screen.showCursor(frame.cursorRow, frame.cursorCol);
            } else {
                screen.hideCursor();
            }
        };

        const auto focusStep = [&](int delta) {
            if (maps.empty())
                return;
            focusPinned = true;
            auto it = std::find(maps.begin(), maps.end(), focusMap);
            int index = it == maps.end()
                            ? 0
                            : static_cast<int>(it - maps.begin());
            index = (index + delta) % static_cast<int>(maps.size());
            if (index < 0)
                index += static_cast<int>(maps.size());
            focusMap = maps[static_cast<size_t>(index)];
        };

        const auto requestHint = [&]() {
            if (hintEnabled)
                hint.request(session.world(),
                             debugStateHash(rules, session.world()),
                             session.looped());
        };

        const auto undoOne = [&]() -> bool {
            if (!session.undo())
                return false;
            if (!appliedMoves.empty()) {
                redoStack.push_back(appliedMoves.back());
                appliedMoves.pop_back();
            }
            view.hintLine.clear();
            requestHint();
            return true;
        };

        const auto drawWorld = [&](const World &world) {
            const Size terminal = screen.size();
            const Frame frame = composeFrame(rules, world, view,
                                             terminal.cols, terminal.rows);
            screen.draw(frame.lines);
            screen.hideCursor();
        };

        const auto waitFrame = [&](int milliseconds) -> bool {
            int remaining = milliseconds;
            while (remaining > 0) {
                const std::optional<KeyEvent> key =
                    screen.readKey(remaining);
                if (!key)
                    return false;
                if (key->kind == KeyKind::Escape ||
                    (key->kind == KeyKind::Char && key->ch == ' ')) {
                    return true;
                }
                deferred.push_back(*key);
                remaining = 10;
            }
            return false;
        };

        const auto updateHint = [&]() -> bool {
            const std::string before = view.hint;
            const std::string beforeLine = view.hintLine;
            if (replayActive) {
                view.hint = tr(options.ascii, "回放", "replay");
                return view.hint != before ||
                       view.hintLine != beforeLine;
            }
            if (!hintEnabled) {
                view.hint = std::string(tr(options.ascii, "关 (", "off (")) +
                            actions.hint + ")";
                return view.hint != before ||
                       view.hintLine != beforeLine;
            }
            const HintService::Snapshot snapshot = hint.snapshot();
            const std::string hash =
                debugStateHash(rules, session.world());
            if (snapshot.state == HintService::State::Thinking ||
                snapshot.hash != hash) {
                view.hint = tr(options.ascii, "计算中…", "thinking...");
                return view.hint != before ||
                       view.hintLine != beforeLine;
            }
            if (session.solved()) {
                view.hint = tr(options.ascii, "已通关", "solved");
                return view.hint != before ||
                       view.hintLine != beforeLine;
            }
            switch (snapshot.state) {
            case HintService::State::Solved: {
                const std::string next =
                    snapshot.moves.empty()
                        ? std::string()
                        : encodeMoves(
                              std::string(1, snapshot.moves.front()),
                              options.notation, options.ascii);
                if (!next.empty()) {
                    view.hint =
                        tr(options.ascii, "下一步：", "next: ") + next +
                        tr(options.ascii, "（剩余 ", " (") +
                        std::to_string(snapshot.length) +
                        tr(options.ascii, " 步）", " steps left)");
                } else {
                    view.hint =
                        tr(options.ascii, "可解 ", "solvable in ") +
                        std::to_string(snapshot.length) +
                        tr(options.ascii, " 步", " steps");
                }
                break;
            }
            case HintService::State::Unsolvable:
                view.hint = tr(options.ascii, "无解", "unsolvable");
                break;
            case HintService::State::Limited:
                view.hint =
                    tr(options.ascii, "预算内未知", "unknown within budget");
                break;
            default:
                view.hint = std::string(tr(options.ascii, "开 (", "on (")) +
                            actions.hint + ")";
                break;
            }
            return view.hint != before ||
                   view.hintLine != beforeLine;
        };

        const auto applyMove = [&](Direction direction) {
            if (session.solved()) {
                message =
                    std::string(tr(options.ascii, "已通关，不能继续移动（",
                                   "already solved; movement disabled (")) +
                    actions.undoLabel +
                    tr(options.ascii, " 可撤销）", " to undo)");
                return;
            }
            if (session.loopChecked()) {
                message =
                    std::string(tr(options.ascii,
                                   "已进入无限循环，不能继续移动（",
                                   "in an infinite loop; movement disabled (")) +
                    actions.undoLabel +
                    tr(options.ascii, " 可撤销）", " to undo)");
                return;
            }
            view.hintLine.clear();
            focusPinned = false;
            std::vector<World> frames;
            FrameObserver observer = [&frames](const World &frame) {
                frames.push_back(frame);
            };
            const TurnResult turn =
                animate ? session.apply(direction, &observer)
                        : session.apply(direction);
            if (animate && hasRealCycle(turn) && !frames.empty()) {
                loopFrames.assign(
                    frames.begin() +
                        std::min<size_t>(static_cast<size_t>(turn.loopFrom),
                                         frames.size()),
                    frames.end());
                if (loopFrames.empty())
                    loopFrames = frames;
                loopIndex = 0;
                loopAnimating = true;
            } else if (animate && frames.size() > 1) {
                const int delay = frames.size() <= 6
                                      ? 80
                                      : (frames.size() <= 12 ? 50 : 30);
                for (size_t i = 0; i + 1 < frames.size(); ++i) {
                    view.steps = session.steps();
                    view.solved = isSolved(rules, frames[i]);
                    drawWorld(frames[i]);
                    if (waitFrame(delay))
                        break;
                }
            }
            if (turn.frames == 0) {
                message = tr(options.ascii, "没有移动",
                             "no movement");
                return;
            }
            appliedMoves.push_back(direction);
            redoStack.clear();
            if (hasRealCycle(turn)) {
                const int cycle = turn.frames - turn.loopFrom;
                message = tr(options.ascii, "进入无限循环（环长 ",
                             "entered an infinite loop (cycle ") +
                          std::to_string(cycle) +
                          std::string(tr(options.ascii, "），", "); ")) +
                          actions.undoLabel +
                          tr(options.ascii, " 可撤销", " to undo");
            } else {
                message.clear();
            }
            if (session.solved()) {
                message = tr(options.ascii, "已通关：", "solved in ") +
                          std::to_string(session.steps()) +
                          tr(options.ascii, " 步", " steps");
                if (hasRealCycle(turn)) {
                    message += tr(options.ascii, "（构造循环，环长 ",
                                  " (loop, cycle ") +
                               std::to_string(turn.frames - turn.loopFrom) +
                               ")";
                }
                if (turn.loopSolved) {
                    message += tr(options.ascii, "，循环内全部 ",
                                  ", all ") +
                               std::to_string(turn.frames - turn.loopFrom) +
                               tr(options.ascii, " 帧满足条件",
                                  " loop frames meet win conditions");
                }
                message += tr(options.ascii, "（", " (") +
                           actions.undoLabel +
                           tr(options.ascii, " 可撤销）", " to undo)");
            }
            if (focusMap < 0 || mapWithPlayer(rules, session.world(),
                                              focusMap) < 0) {
                const int followed = playerMap(rules, session.world());
                if (followed >= 0)
                    focusMap = followed;
            }
            if (!replayActive)
                requestHint();
        };

        const auto replayAdvance = [&]() {
            if (!replayActive)
                return;
            if (replayIndex >= replayMoves.size()) {
                replayActive = false;
                return;
            }
            const Direction direction = replayMoves[replayIndex++];
            applyMove(direction);
            if (replayIndex >= replayMoves.size()) {
                replayActive = false;
                if (!session.solved()) {
                    message = tr(options.ascii, "回放结束",
                                 "replay finished");
                }
                requestHint();
            }
        };

        const auto redoOne = [&]() -> bool {
            if (redoStack.empty())
                return false;
            const Direction direction = redoStack.back();
            std::vector<Direction> rest = redoStack;
            rest.pop_back();
            applyMove(direction);
            redoStack = std::move(rest);
            return true;
        };

        const auto analyze = [&]() {
            SearchOptions search;
            search.astar = true;
            search.safeHeuristic = true;
            search.maxDepth = kPromptMaxDepth;
            search.maxStates = kCheckStateBudget;
            search.timeoutSeconds = kPromptTimeoutSeconds;
            search.looped = session.looped();
            return solver.solveFrom(session.world(), search);
        };

        // :next 只需要一条能走通的解，不要求最短；用 fast A* 换响应速度。
        const auto analyzeNext = [&]() {
            SearchOptions search;
            search.astar = true;
            search.safeHeuristic = false;
            search.maxDepth = kPromptMaxDepth;
            search.maxStates = kHintFastStateBudget;
            search.timeoutSeconds = kPromptTimeoutSeconds;
            search.looped = session.looped();
            return solver.solveFrom(session.world(), search);
        };

        const auto executeCommand = [&](const std::string &text) {
            const std::string commandText = trimText(text);
            if (commandText.empty())
                return;
            const size_t space = commandText.find_first_of(" \t");
            const std::string name = commandText.substr(0, space);
            const std::string argument =
                space == std::string::npos
                    ? ""
                    : trimText(commandText.substr(space + 1));

            if (name == "q" || name == "quit") {
                running = false;
                return;
            }
            if (name == "map") {
                bool modeSpecified = false;
                bool useWide = view.wide;
                std::string mapId;
                std::istringstream tokens(argument);
                std::string token;
                bool valid = true;
                while (tokens >> token) {
                    if (token == "wide" || token == "compact") {
                        if (modeSpecified) {
                            valid = false;
                            break;
                        }
                        modeSpecified = true;
                        useWide = token == "wide";
                    } else if (mapId.empty()) {
                        mapId = token;
                    } else {
                        valid = false;
                        break;
                    }
                }
                if (!valid) {
                    message = tr(options.ascii,
                                 "用法：:map [wide|compact] [地图 id]",
                                 "usage: :map [wide|compact] [map id]");
                    return;
                }
                if (!mapId.empty()) {
                    const auto it = rules.mapIndexById.find(mapId);
                    if (it == rules.mapIndexById.end()) {
                        message = tr(options.ascii, "未知地图：",
                                     "unknown map: ") +
                                  mapId;
                        return;
                    }
                    focusMap = it->second;
                    focusPinned = true;
                }
                view.wide = useWide;
                message.clear();
                return;
            }
            if (name == "detail") {
                toggleOverlay(Overlay::Details);
                return;
            }
            if (name == "conditions" || name == "goals") {
                toggleOverlay(Overlay::Conditions);
                return;
            }
            if (name == "help") {
                toggleOverlay(Overlay::Help);
                return;
            }
            if (name == "check") {
                const SearchResult result = analyze();
                view.hintLine = pathHint(result, options.ascii);
                return;
            }
            if (name == "next") {
                bool wantAll = false;
                int steps = 1;
                if (!argument.empty()) {
                    if (argument == "all") {
                        wantAll = true;
                    } else {
                        try {
                            size_t used = 0;
                            const int parsed = std::stoi(argument, &used);
                            if (used != argument.size() || parsed < 1)
                                throw std::invalid_argument("count");
                            steps = parsed;
                        } catch (const std::exception &) {
                            message = tr(options.ascii,
                                         "用法：:next [n|all]",
                                         "usage: :next [n|all]");
                            return;
                        }
                    }
                }
                const SearchResult result = analyzeNext();
                if (!result.solved) {
                    view.hintLine = pathHint(result, options.ascii);
                    return;
                }
                const std::vector<Direction> remaining =
                    [&result] {
                        std::vector<Direction> moves;
                        for (char c : result.moves) {
                            switch (c) {
                            case 'N':
                                moves.push_back(Direction::North);
                                break;
                            case 'S':
                                moves.push_back(Direction::South);
                                break;
                            case 'W':
                                moves.push_back(Direction::West);
                                break;
                            case 'E':
                                moves.push_back(Direction::East);
                                break;
                            default:
                                break;
                            }
                        }
                        return moves;
                    }();
                const size_t take =
                    wantAll ? remaining.size()
                            : std::min<size_t>(
                                  static_cast<size_t>(steps),
                                  remaining.size());
                std::string canonical;
                for (size_t i = 0; i < take; ++i) {
                    switch (remaining[i]) {
                    case Direction::North:
                        canonical += 'N';
                        break;
                    case Direction::South:
                        canonical += 'S';
                        break;
                    case Direction::West:
                        canonical += 'W';
                        break;
                    case Direction::East:
                        canonical += 'E';
                        break;
                    }
                }
                const std::string path =
                    encodeMoves(canonical, options.notation, options.ascii);
                if (wantAll) {
                    view.hintLine =
                        tr(options.ascii, "完整剩余路径：",
                           "full remaining path: ") +
                        path + tr(options.ascii, "（", " (") +
                        std::to_string(remaining.size()) +
                        tr(options.ascii, " 步）", " steps)");
                } else {
                    view.hintLine =
                        tr(options.ascii, "建议接下来 ", "next ") +
                        std::to_string(take) +
                        tr(options.ascii, " 步：", " moves: ") + path +
                        tr(options.ascii, "（剩余 ", " (") +
                        std::to_string(result.length) +
                        tr(options.ascii, " 步）", " steps left)");
                }
                return;
            }
            if (name == "u" || name == "undo") {
                int steps = 1;
                if (!argument.empty()) {
                    try {
                        size_t used = 0;
                        const int parsed = std::stoi(argument, &used);
                        if (used != argument.size() || parsed < 1)
                            throw std::invalid_argument("count");
                        steps = parsed;
                    } catch (const std::exception &) {
                        message = tr(options.ascii,
                                     "撤销步数必须是正整数",
                                     "undo count must be a positive integer");
                        return;
                    }
                }
                int undone = 0;
                for (int i = 0; i < steps; ++i) {
                    if (!undoOne())
                        break;
                    ++undone;
                }
                message = undone == 0
                              ? tr(options.ascii, "没有可撤销的步",
                                   "nothing to undo")
                              : tr(options.ascii, "撤销 ", "undo ") +
                                    std::to_string(undone) +
                                    tr(options.ascii, " 步", " steps");
                return;
            }
            if (name == "r" || name == "reset") {
                session.reset();
                appliedMoves.clear();
                redoStack.clear();
                view.hintLine.clear();
                requestHint();
                message = tr(options.ascii, "已重置", "reset");
                return;
            }
            message = tr(options.ascii, "未知命令：", "unknown command: ") +
                      commandText;
        };

        redraw();
        while (running && !Screen::interrupted()) {
            if (screen.resizePending()) {
                screen.clearResize();
                screen.clear();
                redraw();
            }
            const std::optional<KeyEvent> key = [&]()
                -> std::optional<KeyEvent> {
                if (!deferred.empty()) {
                    const KeyEvent event = deferred.front();
                    deferred.pop_front();
                    return event;
                }
                // 提示开启时保持 100ms 轮询，避免 worker 恰好在判定后完成
                // 而主线程又阻塞在无限等待里；自动回放用 350ms 节奏
                if (loopAnimating)
                    return screen.readKey(80);
                if (replayActive && !replayStep)
                    return screen.readKey(350);
                return screen.readKey(hintEnabled ? 100 : -1);
            }();
            if (!key) {
                if (loopAnimating) {
                    if (!loopFrames.empty()) {
                        loopIndex = (loopIndex + 1) % loopFrames.size();
                        view.steps = session.steps();
                        view.solved = session.solved();
                        drawWorld(loopFrames[loopIndex]);
                    }
                    continue;
                }
                if (replayActive && !replayStep) {
                    replayAdvance();
                    redraw();
                    continue;
                }
                if (updateHint())
                    redraw();
                continue;
            }
            if (swallowNext) {
                swallowNext = false;
                message.clear();
                redraw();
                continue;
            }
            if (key->kind == KeyKind::Ctrl && key->ch == 'x') {
                if (options.notation == Notation::Emacs) {
                    emacsPrefixX = true;
                    message = "C-x";
                } else {
                    swallowNext = true;
                    message.clear();
                }
                redraw();
                continue;
            }
            if (key->kind == KeyKind::Ctrl && key->ch == 'c') {
                if (options.notation == Notation::Emacs) {
                    if (emacsPrefixX) {
                        running = false;
                        break;
                    }
                } else {
                    running = false;
                    break;
                }
            }

            if (loopAnimating) {
                const char lower =
                    key->kind == KeyKind::Char
                        ? static_cast<char>(std::tolower(
                              static_cast<unsigned char>(key->ch)))
                        : 0;
                bool undo = key->kind == KeyKind::Backspace ||
                            (key->kind == KeyKind::Char &&
                             actions.undo != 0 && lower == actions.undo) ||
                            (options.notation == Notation::Emacs &&
                             key->kind == KeyKind::Ctrl && key->ch == '/');
                if (emacsPrefixX) {
                    emacsPrefixX = false;
                    if (key->kind == KeyKind::Char && key->ch == 'u')
                        undo = true;
                }
                const bool reset = key->kind == KeyKind::Char &&
                                   actions.reset != 0 &&
                                   lower == actions.reset;
                const bool quit = key->kind == KeyKind::Char &&
                                  actions.quit != 0 && lower == actions.quit;
                if (undo) {
                    loopAnimating = false;
                    loopFrames.clear();
                    if (!undoOne()) {
                        message = tr(options.ascii, "没有可撤销的步",
                                     "nothing to undo");
                    }
                    updateHint();
                    redraw();
                } else if (reset) {
                    loopAnimating = false;
                    loopFrames.clear();
                    confirmReset = true;
                    message = tr(
                        options.ascii,
                        "确认重置？Y 确认 / N 或 Esc 取消",
                        "reset? Y to confirm / N or Esc to cancel");
                    redraw();
                } else if (quit) {
                    running = false;
                    break;
                }
                // 其余按键停止循环动画并交给常规处理，让 m/o/?/: 等浮层
                // 与命令仍可用；移动本身仍由 applyMove 的 loopChecked 拦截。
                loopAnimating = false;
                loopFrames.clear();
            }

            if (replayActive) {
                if (key->kind == KeyKind::Enter ||
                    (key->kind == KeyKind::Char && key->ch == ' ')) {
                    replayAdvance();
                } else if (key->kind == KeyKind::Escape) {
                    replayActive = false;
                    view.hintLine.clear();
                    message = tr(options.ascii, "回放已停止",
                                 "replay stopped");
                    requestHint();
                } else if (key->kind == KeyKind::Char &&
                           std::tolower(static_cast<unsigned char>(
                               key->ch)) == actions.quit) {
                    running = false;
                    break;
                }
                updateHint();
                redraw();
                continue;
            }

            if (promptActive) {
                if (key->kind == KeyKind::Enter) {
                    const std::string text = command;
                    promptActive = false;
                    command.clear();
                    executeCommand(text);
                } else if (key->kind == KeyKind::Escape) {
                    promptActive = false;
                    command.clear();
                } else if (key->kind == KeyKind::Backspace) {
                    if (!command.empty())
                        command.pop_back();
                } else if (key->kind == KeyKind::Char) {
                    command.push_back(key->ch);
                }
                redraw();
                continue;
            }

            if (overlay == Overlay::Log) {
                if (key->kind == KeyKind::Escape) {
                    overlay = Overlay::None;
                } else if (key->kind == KeyKind::ArrowUp) {
                    ++logScroll;
                } else if (key->kind == KeyKind::ArrowDown) {
                    if (logScroll > 0)
                        --logScroll;
                } else if (key->kind == KeyKind::Char &&
                           (key->ch == 'g' || key->ch == 'G')) {
                    toggleOverlay(Overlay::Log);
                    logScroll = 0;
                } else if (key->kind == KeyKind::Char &&
                           (key->ch == 'm' || key->ch == 'M')) {
                    overlay = Overlay::Details;
                } else if (key->kind == KeyKind::Char &&
                           key->ch == '?') {
                    overlay = Overlay::Help;
                } else if (key->kind == KeyKind::Char &&
                           (key->ch == 'o' || key->ch == 'O')) {
                    overlay = Overlay::Conditions;
                }
                redraw();
                continue;
            }

            if (confirmReset) {
                if (key->kind == KeyKind::Escape) {
                    confirmReset = false;
                    message.clear();
                } else if (key->kind == KeyKind::Char &&
                           (key->ch == 'y' || key->ch == 'Y')) {
                    confirmReset = false;
                    session.reset();
                    appliedMoves.clear();
                    redoStack.clear();
                    view.hintLine.clear();
                    requestHint();
                    message = tr(options.ascii, "已重置", "reset");
                } else if (key->kind == KeyKind::Char &&
                           (key->ch == 'n' || key->ch == 'N')) {
                    confirmReset = false;
                    message.clear();
                }
                redraw();
                continue;
            }

            if (emacsPrefixX) {
                emacsPrefixX = false;
                const bool plainU = key->kind == KeyKind::Char &&
                                    key->ch == 'u';
                const bool ctrlU = key->kind == KeyKind::Ctrl &&
                                   key->ch == 'u';
                if (plainU || ctrlU) {
                    if (!undoOne()) {
                        message = tr(options.ascii, "没有可撤销的步",
                                     "nothing to undo");
                    }
                }
                updateHint();
                redraw();
                continue;
            }

            if (options.notation == Notation::Emacs &&
                key->kind == KeyKind::Ctrl) {
                message.clear();
                if (key->ch == '/') {
                    if (!undoOne()) {
                        message = tr(options.ascii, "没有可撤销的步",
                                     "nothing to undo");
                    }
                    updateHint();
                    redraw();
                    continue;
                }
                if (key->ch == 'g') {
                    overlay = Overlay::None;
                    confirmReset = false;
                    message.clear();
                    updateHint();
                    redraw();
                    continue;
                }
                Direction direction = Direction::North;
                bool isMove = true;
                switch (key->ch) {
                case 'p':
                    direction = Direction::North;
                    break;
                case 'n':
                    direction = Direction::South;
                    break;
                case 'b':
                    direction = Direction::West;
                    break;
                case 'f':
                    direction = Direction::East;
                    break;
                default:
                    isMove = false;
                    break;
                }
                if (isMove) {
                    applyMove(direction);
                    updateHint();
                    redraw();
                    continue;
                }
            }

            message.clear();
            if (key->kind == KeyKind::Escape) {
                overlay = Overlay::None;
            } else if (key->kind == KeyKind::Tab) {
                focusStep(1);
            } else if (key->kind == KeyKind::BackTab) {
                focusStep(-1);
            } else if (key->kind == KeyKind::Backspace) {
                if (!undoOne()) {
                    message = tr(options.ascii, "没有可撤销的步",
                                 "nothing to undo");
                }
            } else if (key->kind == KeyKind::Ctrl && key->ch == 'r') {
                if (!redoOne()) {
                    message = tr(options.ascii, "没有可重做的步",
                                 "nothing to redo");
                }
            } else if (key->kind == KeyKind::ArrowLeft ||
                       key->kind == KeyKind::ArrowUp) {
                if (options.notation == Notation::Arrows) {
                    applyMove(key->kind == KeyKind::ArrowLeft
                                  ? Direction::West
                                  : Direction::North);
                } else {
                    focusStep(-1);
                }
            } else if (key->kind == KeyKind::ArrowRight ||
                       key->kind == KeyKind::ArrowDown) {
                if (options.notation == Notation::Arrows) {
                    applyMove(key->kind == KeyKind::ArrowRight
                                  ? Direction::East
                                  : Direction::South);
                } else {
                    focusStep(1);
                }
            } else if (key->kind == KeyKind::Char) {
                const char ch = key->ch;
                if (ch == ':') {
                    promptActive = true;
                    command.clear();
                } else if (ch == '?') {
                    toggleOverlay(Overlay::Help);
                } else if (ch >= '1' && ch <= '9') {
                    const size_t index =
                        static_cast<size_t>(ch - '1');
                    if (index < maps.size()) {
                        focusMap = maps[index];
                        focusPinned = true;
                    }
                } else {
                    std::vector<Direction> moves;
                    std::string error;
                    const std::string single(1, ch);
                    if (decodeMoves(single, options.notation, moves, error,
                                    options.ascii)) {
                        if (!moves.empty())
                            applyMove(moves.front());
                    } else {
                        const char lower = static_cast<char>(
                            std::tolower(static_cast<unsigned char>(ch)));
                        if (lower == actions.undo) {
                            if (!undoOne()) {
                                message = tr(options.ascii,
                                             "没有可撤销的步",
                                             "nothing to undo");
                            }
                        } else if (lower == actions.history) {
                            toggleOverlay(Overlay::Log);
                            logScroll = 0;
                        } else if (lower == actions.conditions) {
                            toggleOverlay(Overlay::Conditions);
                        } else if (lower == actions.reset) {
                            confirmReset = true;
                            message = tr(
                                options.ascii,
                                "确认重置？Y 确认 / N 或 Esc 取消",
                                "reset? Y to confirm / N or Esc to cancel");
                        } else if (lower == actions.hint) {
                            hintEnabled = !hintEnabled;
                            view.hintLine.clear();
                            if (hintEnabled)
                                requestHint();
                            updateHint();
                        } else if (lower == actions.anim) {
                            animate = !animate;
                            message =
                                animate
                                    ? tr(options.ascii, "动画：开",
                                         "animation: on")
                                    : tr(options.ascii, "动画：关",
                                         "animation: off");
                        } else if (lower == actions.wide) {
                            view.wide = !view.wide;
                        } else if (lower == actions.details) {
                            toggleOverlay(Overlay::Details);
                        } else if (lower == actions.quit) {
                            running = false;
                        }
                    }
                }
            }
            updateHint();
            redraw();
        }

        hint.stop();
        screen.leave();
#ifndef _WIN32
        // TUI 期间窗口可能被调整过；让父 shell 重新读取尺寸，
        // 避免 zsh 用过期 COLUMNS 计算 PROMPT_SP 的空格数。
        if (isatty(STDOUT_FILENO)) {
            const pid_t parent = getppid();
            if (parent > 1)
                kill(parent, SIGWINCH);
        }
#endif
        std::cout << "\x1b[1G\r\n";
        std::cout.flush();
        const bool solved = session.solved();
        std::cout << (solved ? tr(options.ascii, "已通关：", "solved: ")
                             : tr(options.ascii, "离开 TUI：", "left TUI: "))
                  << session.steps() << tr(options.ascii, " 步", " steps");
        if (session.undoCount() > 0) {
            std::cout << tr(options.ascii, "，撤销 ", ", undo ")
                      << session.undoCount()
                      << tr(options.ascii, " 次", " times");
        }
        std::cout << "\x1b[1G\r\n";
        std::cout.flush();
        return 0;
    }

} // namespace parallel::tui
