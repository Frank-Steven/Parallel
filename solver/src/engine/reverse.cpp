// SPDX-License-Identifier: MIT

#include "engine/reverse.h"

#include "engine/momentum-chain.h"

#include <algorithm>
#include <array>
#include <cstdint>
#include <unordered_set>

namespace parallel {

    namespace {

        constexpr Direction kAllDirections[4] = {
            Direction::North, Direction::East, Direction::South,
            Direction::West};

        struct CandidateOrigin {
            Cell cell;
            uint8_t orient = 0;
        };

        struct DirectStepOrigin {
            Cell from;
            Direction moveDir = Direction::North;
            Direction arriveDir = Direction::North;
        };

        struct KeyHash {
            int words = 1;
            size_t operator()(const Key &k) const {
                return static_cast<size_t>(hashKey(k, words));
            }
        };

        bool isUsableCell(const RuleSet &rules, const World &world,
                          const Cell &cell) {
            if (cell.map < 0 ||
                cell.map >= static_cast<int>(rules.maps.size())) {
                return false;
            }
            if (((world.cut >> static_cast<uint32_t>(cell.map)) & 1) != 0)
                return false;
            return !rules.blocked(cell);
        }

        /** 一步直接（平地或传送门，不穿容器）能到达 target 的所有来源 */
        void collectDirectPredecessors(const RuleSet &rules, const World &world,
                                       const Cell &target,
                                       std::vector<DirectStepOrigin> &out) {
            out.clear();
            for (Direction dir : kAllDirections) {
                const Cell from = stepCell(target, opposite(dir));
                if (!isUsableCell(rules, world, from))
                    continue;
                const PortalStep stepped = stepPortal(rules, from, dir);
                if (!stepped.viaPortal && stepped.cell == target) {
                    out.push_back(DirectStepOrigin{from, dir, dir});
                }
            }

            if (!rules.hasPortals)
                return;
            for (const PortalLink &link : rules.portalLinks) {
                if (link.toMap != target.map)
                    continue;
                const Cell exitWall{static_cast<int16_t>(link.toMap),
                                    static_cast<int16_t>(link.toX),
                                    static_cast<int16_t>(link.toY)};
                const Cell exitWork = stepCell(exitWall, link.toNormal);
                if (!(exitWork == target))
                    continue;
                const Cell entryWall{static_cast<int16_t>(link.fromMap),
                                     static_cast<int16_t>(link.fromX),
                                     static_cast<int16_t>(link.fromY)};
                const Cell entryWork = stepCell(entryWall, link.fromNormal);
                if (!isUsableCell(rules, world, entryWork))
                    continue;
                out.push_back(DirectStepOrigin{
                    entryWork, opposite(link.fromNormal), link.toNormal});
            }
        }

        /** 收集某地图某边界上的全部非墙边缘格 */
        void collectBoundaryFloorCells(const RuleSet &rules, const World &world,
                                       int mapIdx, Direction side,
                                       std::vector<Cell> &out) {
            out.clear();
            if (mapIdx < 0 ||
                mapIdx >= static_cast<int>(rules.maps.size())) {
                return;
            }
            if (((world.cut >> static_cast<uint32_t>(mapIdx)) & 1) != 0)
                return;
            const MapInfo &map = rules.maps[static_cast<size_t>(mapIdx)];
            if (side == Direction::North || side == Direction::South) {
                const int16_t y = static_cast<int16_t>(
                    side == Direction::North ? 0 : map.height - 1);
                for (int16_t x = 0; x < map.width; ++x) {
                    const Cell c{static_cast<int16_t>(mapIdx), x, y};
                    if (!rules.blocked(c))
                        out.push_back(c);
                }
            } else {
                const int16_t x = static_cast<int16_t>(
                    side == Direction::West ? 0 : map.width - 1);
                for (int16_t y = 0; y < map.height; ++y) {
                    const Cell c{static_cast<int16_t>(mapIdx), x, y};
                    if (!rules.blocked(c))
                        out.push_back(c);
                }
            }
        }

        /** 计算真父箱从 outward 离开的落点（含出箱直穿传送门） */
        bool parentExitLanding(const RuleSet &rules, const World &world,
                               int parentSlot, Direction outerSide,
                               Cell &landing, Direction &landingDir) {
            const Cell &boxCell = world.cell[parentSlot];
            if (boxCell.map < 0 ||
                boxCell.map >= static_cast<int>(rules.maps.size()) ||
                ((world.cut >> static_cast<uint32_t>(boxCell.map)) & 1) != 0) {
                return false;
            }
            const PortalStep stepped = stepPortal(rules, boxCell, outerSide);
            if (!isUsableCell(rules, world, stepped.cell))
                return false;
            landing = stepped.cell;
            landingDir = stepped.viaPortal ? stepped.direction : outerSide;
            return true;
        }

        /**
         * 反向追溯单步 stepUnified 的全部可能起点
         * @description 与 src/core/reverse.ts 的 reverseStepOrigins 同构。
         */
        void reverseStepOrigins(const RuleSet &rules, const World &world,
                                const Cell &targetCell, uint8_t targetOrient,
                                bool isPlayer,
                                const std::vector<int> &containers,
                                const std::vector<int> &trueParents,
                                int selfSlot,
                                std::vector<CandidateOrigin> &out) {
            out.clear();
            std::unordered_set<uint64_t> seenOut;

            const auto addOrigin = [&](const Cell &c, uint8_t ori) {
                if (!isUsableCell(rules, world, c))
                    return;
                const int cid = rules.cellId(c);
                if (cid < 0)
                    return;
                const uint64_t key =
                    (static_cast<uint64_t>(cid) << 4) |
                    (isPlayer ? static_cast<uint64_t>(ori & 7) : 0ull);
                if (seenOut.insert(key).second) {
                    out.push_back(CandidateOrigin{c, ori});
                }
            };

            std::unordered_set<uint64_t> exitVisited;
            const auto traceBoundaryExits = [&](auto &&self, int parentSlot,
                                                Direction outerSide,
                                                uint8_t orientAfterExit)
                -> void {
                if (parentSlot == selfSlot)
                    return;
                const EntityDef &pdef =
                    rules.entities[static_cast<size_t>(parentSlot)];
                const int innerMap = pdef.targetMap;
                if (innerMap < 0 ||
                    ((world.cut >> static_cast<uint32_t>(innerMap)) & 1) != 0) {
                    return;
                }
                const Direction outwardDir =
                    applyOrientation(pdef.orientation, outerSide);
                const uint8_t prevOrient =
                    isPlayer
                        ? enterOrientation(Orientation{orientAfterExit}, rules,
                                           parentSlot)
                              .index
                        : orientAfterExit;
                const uint64_t vKey =
                    (static_cast<uint64_t>(parentSlot) << 8) |
                    (static_cast<uint64_t>(outwardDir) << 4) |
                    (isPlayer ? static_cast<uint64_t>(prevOrient & 7) : 0ull);
                if (!exitVisited.insert(vKey).second)
                    return;

                std::vector<Cell> edges;
                collectBoundaryFloorCells(rules, world, innerMap, outwardDir,
                                          edges);
                for (const Cell &edgeCell : edges) {
                    addOrigin(edgeCell, prevOrient);
                    for (int innerParent : trueParents) {
                        if (world.cell[innerParent] == edgeCell) {
                            self(self, innerParent, outwardDir, prevOrient);
                        }
                    }
                }
            };

            // 1. 直接平地 / 传送门到达
            std::vector<DirectStepOrigin> directBuf;
            collectDirectPredecessors(rules, world, targetCell, directBuf);
            for (const DirectStepOrigin &d : directBuf) {
                addOrigin(d.from, targetOrient);
            }

            if (containers.empty())
                return;

            // 2. 经静止容器链与神谕到达
            struct QueueNode {
                Cell cell;
                uint8_t orient = 0;
                int8_t reqArriveDir = -1;
            };
            std::vector<QueueNode> queue;
            std::unordered_set<uint64_t> seenQueue;
            const auto enqueue = [&](const Cell &c, uint8_t ori,
                                     int8_t reqDir) {
                const int cid = rules.cellId(c);
                if (cid < 0)
                    return;
                const uint64_t qKey =
                    (static_cast<uint64_t>(cid) << 8) |
                    (isPlayer ? (static_cast<uint64_t>(ori & 7) << 4) : 0ull) |
                    static_cast<uint64_t>(reqDir + 1);
                if (seenQueue.insert(qKey).second) {
                    queue.push_back(QueueNode{c, ori, reqDir});
                }
            };

            enqueue(targetCell, targetOrient, -1);

            while (!queue.empty()) {
                const QueueNode cur = queue.back();
                queue.pop_back();
                if (cur.cell.map < 0 ||
                    cur.cell.map >= static_cast<int>(rules.maps.size())) {
                    continue;
                }
                const MapInfo &curMap =
                    rules.maps[static_cast<size_t>(cur.cell.map)];

                // 2a. Oracle 落点（epsilon / infinity）
                if (curMap.oracle) {
                    const int sourceMap = curMap.sourceMap;
                    for (Direction moveDir : kAllDirections) {
                        if (cur.reqArriveDir >= 0 &&
                            cur.reqArriveDir != static_cast<int8_t>(moveDir)) {
                            continue;
                        }
                        Cell spawn = oracleSpawn(curMap.oracleEpsilon, moveDir);
                        spawn.map = cur.cell.map;
                        if (!(spawn == cur.cell))
                            continue;

                        const int oriCount = isPlayer ? 8 : 1;
                        if (!curMap.oracleEpsilon) {
                            std::vector<Cell> edges;
                            collectBoundaryFloorCells(rules, world, sourceMap,
                                                      moveDir, edges);
                            for (int o = 0; o < oriCount; ++o) {
                                const uint8_t ori =
                                    isPlayer ? static_cast<uint8_t>(o)
                                             : cur.orient;
                                for (const Cell &edgeCell : edges) {
                                    addOrigin(edgeCell, ori);
                                    for (int innerParent : trueParents) {
                                        if (world.cell[innerParent] ==
                                            edgeCell) {
                                            traceBoundaryExits(
                                                traceBoundaryExits, innerParent,
                                                moveDir, ori);
                                        }
                                    }
                                }
                            }
                        } else {
                            for (int box : containers) {
                                const Cell &boxCell = world.cell[box];
                                collectDirectPredecessors(rules, world, boxCell,
                                                          directBuf);
                                for (int o = 0; o < oriCount; ++o) {
                                    const uint8_t ori =
                                        isPlayer ? static_cast<uint8_t>(o)
                                                 : cur.orient;
                                    for (const DirectStepOrigin &d :
                                         directBuf) {
                                        addOrigin(d.from, ori);
                                    }
                                    enqueue(boxCell, ori, -1);
                                }
                            }
                        }
                    }
                    continue;
                }

                // 2b. 从某容器外侧进入，落在当前边中心格
                for (Direction innerSide : kAllDirections) {
                    if (cur.reqArriveDir >= 0 &&
                        opposite(static_cast<Direction>(cur.reqArriveDir)) !=
                            innerSide) {
                        continue;
                    }
                    const Cell center =
                        rules.centerCell(cur.cell.map, innerSide);
                    if (!(center == cur.cell))
                        continue;

                    for (int box : containers) {
                        const EntityDef &bdef =
                            rules.entities[static_cast<size_t>(box)];
                        if (bdef.targetMap != cur.cell.map)
                            continue;
                        const Direction outerMoveDir = opposite(
                            applyOrientation(inverseOrientation(bdef.orientation),
                                             innerSide));
                        const uint8_t prevOrient =
                            isPlayer
                                ? exitOrientation(Orientation{cur.orient},
                                                  rules, box)
                                      .index
                                : cur.orient;
                        const Cell &boxCell = world.cell[box];

                        collectDirectPredecessors(rules, world, boxCell,
                                                  directBuf);
                        for (const DirectStepOrigin &d : directBuf) {
                            if (d.arriveDir == outerMoveDir) {
                                addOrigin(d.from, prevOrient);
                            }
                        }
                        enqueue(boxCell, prevOrient,
                                static_cast<int8_t>(outerMoveDir));
                    }
                }

                // 2c. 从某真父箱内部离开，落在 cur.cell（含出箱直穿传送门）
                for (int parentSlot : trueParents) {
                    if (parentSlot == selfSlot)
                        continue;
                    for (Direction outerSide : kAllDirections) {
                        Cell landing;
                        Direction landingDir = Direction::North;
                        if (!parentExitLanding(rules, world, parentSlot,
                                               outerSide, landing,
                                               landingDir)) {
                            continue;
                        }
                        if (!(landing == cur.cell))
                            continue;
                        if (cur.reqArriveDir >= 0 &&
                            cur.reqArriveDir !=
                                static_cast<int8_t>(landingDir)) {
                            continue;
                        }
                        traceBoundaryExits(traceBoundaryExits, parentSlot,
                                           outerSide, cur.orient);
                    }
                }
            }
        }

        bool cellInSortedList(const std::vector<int> &sortedIds, int cid) {
            return std::binary_search(sortedIds.begin(), sortedIds.end(), cid);
        }

    } // namespace

    PredecessorResult predecessors(const RuleSet &rules, const World &target,
                                   bool targetLooped, Direction direction,
                                   TurnScratch &scratch,
                                   const ReverseOptions &options) {
        PredecessorResult result;
        const Key targetKey = packKey(rules, target);
        const int keyWords = rules.layout.wordCount;

        // 收集当前可见的动态实体与容器
        std::vector<int> dynSlots;
        std::vector<int> containers;
        std::vector<int> trueParents;
        for (int slot : rules.dynamicSlots) {
            if (!target.visible(rules, slot))
                continue;
            dynSlots.push_back(slot);
            if (isParaboxLike(rules, target, slot)) {
                containers.push_back(slot);
                if (rules.entities[static_cast<size_t>(slot)].isParabox)
                    trueParents.push_back(slot);
            }
        }

        // 永久占格静态实体格（switch / lamp；door 开合动态不在此剔除）
        std::vector<uint8_t> permStaticBlock(
            static_cast<size_t>(rules.totalCells), 0);
        std::vector<int> visibleSwitches;
        for (int slot : rules.occupyingStaticSlots) {
            if (!target.visible(rules, slot))
                continue;
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if (def.isDoor)
                continue;
            const int cid = rules.cellId(def.home);
            if (cid >= 0)
                permStaticBlock[static_cast<size_t>(cid)] = 1;
            if (def.isSwitch)
                visibleSwitches.push_back(slot);
        }

        // 预计算每个可见开关的 1 步反向可达格
        std::vector<std::vector<int>> switchReach(visibleSwitches.size());
        std::vector<CandidateOrigin> tmpOrigins;
        for (size_t s = 0; s < visibleSwitches.size(); ++s) {
            const int swSlot = visibleSwitches[s];
            reverseStepOrigins(rules, target, target.cell[swSlot], 0, false,
                               containers, trueParents, -1, tmpOrigins);
            auto &ids = switchReach[s];
            ids.reserve(tmpOrigins.size());
            for (const CandidateOrigin &o : tmpOrigins) {
                const int cid = rules.cellId(o.cell);
                if (cid >= 0)
                    ids.push_back(cid);
            }
            std::sort(ids.begin(), ids.end());
            ids.erase(std::unique(ids.begin(), ids.end()), ids.end());
        }

        // 惰性缓存：格 id → 1 步反向可达格（用于移动箱子推手存在性剪枝）
        std::vector<uint8_t> reachComputed(
            static_cast<size_t>(rules.totalCells), 0);
        std::vector<std::vector<int>> reachCache(
            static_cast<size_t>(rules.totalCells));
        const auto getReachIds = [&](const Cell &cell)
            -> const std::vector<int> & {
            const int cid = rules.cellId(cell);
            auto &ids = reachCache[static_cast<size_t>(cid)];
            if (!reachComputed[static_cast<size_t>(cid)]) {
                reachComputed[static_cast<size_t>(cid)] = 1;
                reverseStepOrigins(rules, target, cell, 0, false, containers,
                                   trueParents, -1, tmpOrigins);
                ids.reserve(tmpOrigins.size());
                for (const CandidateOrigin &o : tmpOrigins) {
                    const int fromId = rules.cellId(o.cell);
                    if (fromId >= 0)
                        ids.push_back(fromId);
                }
                std::sort(ids.begin(), ids.end());
                ids.erase(std::unique(ids.begin(), ids.end()), ids.end());
            }
            return ids;
        };

        // 为每个可见动态实体构建候选列表（原地排第一）
        const size_t dynCount = dynSlots.size();
        std::vector<std::vector<CandidateOrigin>> candidatesByEntity(dynCount);
        for (size_t i = 0; i < dynCount; ++i) {
            const int slot = dynSlots[i];
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            const Cell curCell = target.cell[slot];
            const uint8_t curOri = target.orient[slot];

            auto &list = candidatesByEntity[i];
            list.push_back(CandidateOrigin{curCell, curOri});

            reverseStepOrigins(rules, target, curCell, curOri, def.isPlayer,
                               containers, trueParents, slot, tmpOrigins);
            for (const CandidateOrigin &o : tmpOrigins) {
                if (o.cell == curCell && (!def.isPlayer || o.orient == curOri))
                    continue;
                const int cid = rules.cellId(o.cell);
                if (cid < 0 || permStaticBlock[static_cast<size_t>(cid)] != 0)
                    continue;
                list.push_back(o);
            }
        }

        const auto isLatchedKeyAt = [&](int slot, const Cell &cell) -> bool {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if (!def.isKey || def.keyholeSlot < 0)
                return false;
            if (!target.visible(rules, def.keyholeSlot))
                return false;
            return target.cell[def.keyholeSlot] == cell;
        };

        std::vector<CandidateOrigin> chosen(dynCount);
        std::vector<int> chosenCellId(dynCount, -1);
        std::vector<uint8_t> occupiedDyn(
            static_cast<size_t>(rules.totalCells), 0);
        std::unordered_set<Key, KeyHash> verifiedKeys(64, KeyHash{keyWords});
        size_t checkedCandidates = 0;
        World candidateBase;
        copyWorld(rules, candidateBase, target);
        World simWorld;

        const auto verifyAssignment = [&]() {
            // 100% 完备强剪枝：移动了且起点不在传送带上的非玩家实体，后方必有推手
            for (size_t i = 0; i < dynCount; ++i) {
                const int slot = dynSlots[i];
                if (rules.entities[static_cast<size_t>(slot)].isPlayer)
                    continue;
                if (chosen[i].cell == target.cell[slot])
                    continue;
                if (rules.hasConveyors &&
                    conveyorAt(rules, target, chosen[i].cell) >= 0) {
                    continue;
                }
                const auto &reach = getReachIds(chosen[i].cell);
                bool supported = false;
                for (size_t j = 0; j < dynCount; ++j) {
                    if (j == i)
                        continue;
                    if (cellInSortedList(reach, chosenCellId[j])) {
                        supported = true;
                        break;
                    }
                }
                if (!supported)
                    return;
            }

            // 找出本组合下可能被挤压的开关
            int activeSw[kMaxEntities];
            int activeSwCount = 0;
            for (size_t s = 0; s < visibleSwitches.size(); ++s) {
                const auto &reach = switchReach[s];
                bool near = false;
                for (size_t j = 0; j < dynCount; ++j) {
                    if (cellInSortedList(reach, chosenCellId[j])) {
                        near = true;
                        break;
                    }
                }
                if (near)
                    activeSw[activeSwCount++] = visibleSwitches[s];
            }

            for (size_t i = 0; i < dynCount; ++i) {
                const int slot = dynSlots[i];
                candidateBase.cell[slot] = chosen[i].cell;
                candidateBase.orient[slot] = chosen[i].orient;
            }
            if (rules.hasKeys)
                candidateBase.syncLatchedKeys(rules);

            const uint64_t combos =
                activeSwCount >= 20 ? (uint64_t{1} << 20)
                                    : (uint64_t{1} << activeSwCount);
            for (uint64_t mask = 0; mask < combos; ++mask) {
                if (checkedCandidates >= options.maxCandidates) {
                    result.truncated = true;
                    return;
                }
                ++checkedCandidates;

                uint64_t latch = target.latch;
                for (int bit = 0; bit < activeSwCount; ++bit) {
                    if (((mask >> bit) & 1) != 0) {
                        latch ^= uint64_t{1}
                                 << static_cast<uint64_t>(activeSw[bit]);
                    }
                }
                candidateBase.latch = latch;

                copyWorld(rules, simWorld, candidateBase);
                const TurnResult turn =
                    runTurn(rules, simWorld, direction, scratch);
                if (turn.frames == 0)
                    continue;
                if (hasRealCycle(turn) != targetLooped)
                    continue;
                if (!keyEquals(packKey(rules, simWorld), targetKey, keyWords))
                    continue;

                const Key candKey = packKey(rules, candidateBase);
                if (verifiedKeys.insert(candKey).second) {
                    result.predecessors.push_back(candidateBase);
                }
            }
        };

        const auto dfs = [&](auto &&self, size_t idx) -> void {
            if (result.truncated)
                return;
            if (idx == dynCount) {
                verifyAssignment();
                return;
            }
            const int slot = dynSlots[idx];
            for (const CandidateOrigin &cand : candidatesByEntity[idx]) {
                if (result.truncated)
                    return;
                const int cid = rules.cellId(cand.cell);
                if (cid < 0)
                    continue;
                const bool blocks = !isLatchedKeyAt(slot, cand.cell);
                if (blocks && occupiedDyn[static_cast<size_t>(cid)] != 0)
                    continue;
                if (blocks)
                    occupiedDyn[static_cast<size_t>(cid)] = 1;
                chosen[idx] = cand;
                chosenCellId[idx] = cid;
                self(self, idx + 1);
                if (blocks)
                    occupiedDyn[static_cast<size_t>(cid)] = 0;
            }
        };

        dfs(dfs, 0);
        return result;
    }

    std::vector<ReverseEdge> allPredecessors(
        const RuleSet &rules, const World &target, bool targetLooped,
        TurnScratch &scratch, const ReverseOptions &options) {
        std::vector<ReverseEdge> edges;
        for (Direction dir : kAllDirections) {
            PredecessorResult res =
                predecessors(rules, target, targetLooped, dir, scratch,
                             options);
            for (World &w : res.predecessors) {
                edges.push_back(ReverseEdge{dir, std::move(w)});
            }
        }
        return edges;
    }

} // namespace parallel
