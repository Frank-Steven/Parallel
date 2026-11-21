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
