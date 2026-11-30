// SPDX-License-Identifier: MIT

#pragma once

#include "engine/rules.h"
#include "engine/world.h"

#include <string>
#include <string_view>
#include <vector>

namespace parallel::tui {

    /** 显示宽度：跳过 ANSI 序列，按 UTF-8 解码，CJK 与全角字符记 2 列 */
    int displayWidth(std::string_view text);

    /** 按显示宽度截断并补空格到恰好 `width` 列；不会切断 ANSI 序列 */
    std::string fitLine(std::string_view text, int width);

    /** 按显示宽度把纯文本折行；不切断 UTF-8 字符 */
    std::vector<std::string> wrapText(std::string_view text, int width);

    /** 当前世界下会显示的地图索引（声明地图 + 有可见实体的地图） */
    std::vector<int> visibleMapIndices(const RuleSet &rules, const World &world);

    /** 单条通关条件的可读描述；lamps 会拆成每盏灯一行 */
    std::vector<std::string> conditionLines(
        const RuleSet &rules, const World &world,
        const RuleSet::Condition &condition, bool ascii, bool looped,
        bool color);

    /** 详情栏/浮层正文：实例、关联与逐条条件（不含标题） */
    std::vector<std::string> detailLines(const RuleSet &rules,
                                         const World &world, bool ascii,
                                         bool looped, bool color,
                                         bool conveyorDetails,
                                         bool legendKey = true);

    /** 单独的胜利条件浮层正文（不含标题） */
    std::vector<std::string> victoryLines(const RuleSet &rules,
                                          const World &world, bool ascii,
                                          bool looped, bool color);

    /** 一帧要显示的界面状态；由 app 填充，frame 只负责排版 */
    struct ViewState {
        std::string levelName;
        int steps = 0;
        int undoCount = 0;
        bool wide = false;
        bool ascii = false;
        bool color = false;

        /** 已本地化的提示状态，如 `off (h)` / `thinking` / `solvable in 3` */
        std::string hint;
        /** 提示行正文（下一步建议、消息等） */
        std::string hintLine;
        /** 底栏有效键位说明 */
        std::string keyHelp;
        /** 非提示状态下的命令行内容（错误消息等） */
        std::string message;
        std::string command;
        bool promptActive = false;

        /** 焦点地图索引；-1 表示不特别标记 */
        int focusMap = -1;
        /** 焦点地图的 id，显示在顶栏 */
        std::string mapLabel;
        bool solved = false;
        /** 上一回合是否形成真循环；供 loop 条件判定 */
        bool looped = false;

        bool showDetails = false;
        bool showHelp = false;
        bool showLog = false;
        bool showConditions = false;
        /** 浮层正文；由 app 提供（已本地化） */
        std::vector<std::string> overlayLines;
    };

    struct Frame {
        std::vector<std::string> lines;
        /** 1-based 光标位置；-1 表示隐藏光标 */
        int cursorRow = -1;
        int cursorCol = -1;
    };

    /**
     * 合成整屏
     * @description 返回恰好 `rows` 行、每行恰好 `cols` 显示宽度的帧；
     *              过小窗口显示最小尺寸提示。地图优先全部显示；宽格放不下时
     *              先收窄详情栏，挤到消失仍放不下才退回 compact 并恢复详情栏；
     *              仍放不下时退化为焦点地图 + `+N more`。
     */
    Frame composeFrame(const RuleSet &rules, const World &world,
                       const ViewState &state, int cols, int rows);

} // namespace parallel::tui
