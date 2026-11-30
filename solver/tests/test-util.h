// SPDX-License-Identifier: MIT

#pragma once

#include "engine/level.h"
#include "engine/rules.h"
#include "engine/world.h"

#include <cstdint>
#include <fstream>
#include <iomanip>
#include <sstream>
#include <string>

#ifndef PARALLEL_REPO_ROOT
#define PARALLEL_REPO_ROOT "."
#endif

inline std::string repoPath(const std::string &relative) {
    return std::string(PARALLEL_REPO_ROOT) + "/" + relative;
}

inline std::string readTextFile(const std::string &path) {
    std::ifstream input(path, std::ios::binary);
    if (!input)
        throw std::runtime_error("无法读取文件：" + path);
    std::ostringstream buffer;
    buffer << input.rdbuf();
    return buffer.str();
}

inline parallel::RuleSet loadRepoRules(const std::string &relative) {
    return parallel::RuleSet::fromLevel(
        parallel::loadLevelFile(repoPath(relative)));
}

inline parallel::RuleSet parseRules(const std::string &json) {
    return parallel::RuleSet::fromLevel(
        parallel::parseLevel(parallel::parseJson(json)));
}

/** 4 格传送带环；旗在环的第二帧，循环内只有部分帧满足条件 */
inline parallel::RuleSet loopPartialRules() {
    return parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W",
                            "W.....W", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 5, "y": 3}},
            {"type": "box", "id": "O", "position": {"x": 4, "y": 3}},
            {"type": "conveyor", "id": "c1", "position": {"x": 2, "y": 2},
             "entrance": "west", "exit": "east"},
            {"type": "conveyor", "id": "c2", "position": {"x": 3, "y": 2},
             "entrance": "north", "exit": "south"},
            {"type": "conveyor", "id": "c3", "position": {"x": 3, "y": 3},
             "entrance": "east", "exit": "west"},
            {"type": "conveyor", "id": "c4", "position": {"x": 2, "y": 3},
             "entrance": "south", "exit": "north"},
            {"type": "flag", "id": "f", "position": {"x": 2, "y": 3}}
        ],
        "conditions": [
            {"type": "match", "player": "O", "flag": "f"},
            {"type": "loop"}
        ]
    })");
}

/** 4 格传送带环；旗在循环末帧，末帧满足但其他帧不满足 */
inline parallel::RuleSet loopFinalRules() {
    return parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W",
                            "W.....W", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 5, "y": 3}},
            {"type": "box", "id": "O", "position": {"x": 4, "y": 3}},
            {"type": "conveyor", "id": "c1", "position": {"x": 2, "y": 2},
             "entrance": "west", "exit": "east"},
            {"type": "conveyor", "id": "c2", "position": {"x": 3, "y": 2},
             "entrance": "north", "exit": "south"},
            {"type": "conveyor", "id": "c3", "position": {"x": 3, "y": 3},
             "entrance": "east", "exit": "west"},
            {"type": "conveyor", "id": "c4", "position": {"x": 2, "y": 3},
             "entrance": "south", "exit": "north"},
            {"type": "flag", "id": "f", "position": {"x": 3, "y": 2}}
        ],
        "conditions": [
            {"type": "match", "player": "O", "flag": "f"},
            {"type": "loop"}
        ]
    })");
}

/** 4 格传送带环 + 静止箱子压旗；循环内所有帧都满足条件 */
inline parallel::RuleSet loopAllRules() {
    return parseRules(R"({
        "maps": [{"id": "m",
                  "tiles": ["WWWWWWW", "W.....W", "W.....W", "W.....W",
                            "W.....W", "W.....W", "WWWWWWW"]}],
        "objects": [
            {"type": "player", "id": "A", "position": {"x": 5, "y": 3}},
            {"type": "box", "id": "O", "position": {"x": 4, "y": 3}},
            {"type": "box", "id": "S", "position": {"x": 1, "y": 5}},
            {"type": "conveyor", "id": "c1", "position": {"x": 2, "y": 2},
             "entrance": "west", "exit": "east"},
            {"type": "conveyor", "id": "c2", "position": {"x": 3, "y": 2},
             "entrance": "north", "exit": "south"},
            {"type": "conveyor", "id": "c3", "position": {"x": 3, "y": 3},
             "entrance": "east", "exit": "west"},
            {"type": "conveyor", "id": "c4", "position": {"x": 2, "y": 3},
             "entrance": "south", "exit": "north"},
            {"type": "flag", "id": "f", "position": {"x": 1, "y": 5}}
        ],
        "conditions": [
            {"type": "match", "player": "S", "flag": "f"},
            {"type": "loop"}
        ]
    })");
}

/** FNV-1a 64：与 vitest 生成器使用同一算法 */
inline uint64_t fnv1a64(const std::string &text) {
    uint64_t hash = 14695981039346656037ull;
    for (unsigned char byte : text) {
        hash ^= byte;
        hash *= 1099511628211ull;
    }
    return hash;
}

inline std::string hex64(uint64_t value) {
    std::ostringstream stream;
    stream << std::hex << std::setw(16) << std::setfill('0') << value;
    return stream.str();
}

inline std::string digestOf(const parallel::RuleSet &rules,
                            const parallel::World &world) {
    return hex64(fnv1a64(parallel::debugStateHash(rules, world)));
}

inline int slotOf(const parallel::RuleSet &rules, const std::string &id) {
    auto it = rules.slotById.find(id);
    return it == rules.slotById.end() ? -1 : it->second;
}
