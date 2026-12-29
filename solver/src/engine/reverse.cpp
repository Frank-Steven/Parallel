// SPDX-License-Identifier: MIT

#include "engine/reverse.h"

#include "engine/momentum-chain.h"

#include <algorithm>
#include <cstdint>
#include <unordered_set>
#include <vector>

namespace parallel {

    namespace {

        constexpr Direction kAllDirections[4] = {
            Direction::North, Direction::East, Direction::South,
            Direction::West};

        struct CandidateOrigin {
            Cell cell;
            uint8_t orient = 0;
            /** 可沿静态前向表抵达终态格的出发方向位掩码；原地停留为 0 */
            uint8_t moveDirMask = 0;
        };

        struct ForwardHit {
            int destCid = -1;
            uint8_t arriveDir = 0;
        };

        struct DirectStepOrigin {
            Cell from;
            Direction moveDir = Direction::North;
            Direction arriveDir = Direction::North;
        };

        struct ReverseBudget {
            size_t checked = 0;
            size_t maxCandidates = 100000;
            bool truncated = false;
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

        /** 计算真父箱从 outerSide 离开的落点（含出箱直穿传送门） */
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

            std::vector<DirectStepOrigin> directBuf;
            collectDirectPredecessors(rules, world, targetCell, directBuf);
            for (const DirectStepOrigin &d : directBuf) {
                addOrigin(d.from, targetOrient);
            }

            if (containers.empty())
                return;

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

        /**
         * 静态闸门定理下的单步前向邻接表（按需缓存）
         * @description 给定终态中所有静止容器位置，对任意 `(cid, dir)` 给出 `stepUnified`
         * 可能到达的全部 `(destCid, arriveDir)`（平地、传送门、静止容器进出与神谕），
         * 作为零误杀超集用于传送带定向射线与第 0 帧动量传播剪枝。
         */
        struct StaticForwardTable {
            const RuleSet &rules;
            const World &world;
            std::vector<int> containerAtCell;
            std::vector<uint8_t> computed;
            std::vector<std::vector<ForwardHit>> edges;

            StaticForwardTable(const RuleSet &r, const World &w,
                               const std::vector<int> &containers)
                : rules(r), world(w),
                  containerAtCell(static_cast<size_t>(r.totalCells), -1),
                  computed(static_cast<size_t>(r.totalCells) * 4, 0),
                  edges(static_cast<size_t>(r.totalCells) * 4) {
                for (int box : containers) {
                    const int cid = r.cellId(w.cell[box]);
                    if (cid >= 0)
                        containerAtCell[static_cast<size_t>(cid)] = box;
                }
            }

            const std::vector<ForwardHit> &at(int cid, Direction dir) {
                const size_t slotIdx =
                    static_cast<size_t>(cid) * 4 + static_cast<size_t>(dir);
                if (computed[slotIdx])
                    return edges[slotIdx];
                computed[slotIdx] = 1;
                auto &out = edges[slotIdx];

                const Cell cell = rules.cellById[static_cast<size_t>(cid)];
                if (!isUsableCell(rules, world, cell))
                    return out;

                const auto addHit = [&](const Cell &dest, Direction arriveDir) {
                    if (!isUsableCell(rules, world, dest))
                        return;
                    if (conveyorEntry(rules, world, dest, arriveDir) ==
                        ConveyorEntry::Blocked) {
                        return;
                    }
                    const int dcid = rules.cellId(dest);
                    if (dcid < 0)
                        return;
                    const uint8_t d = static_cast<uint8_t>(arriveDir);
                    for (const ForwardHit &h : out) {
                        if (h.destCid == dcid && h.arriveDir == d)
                            return;
                    }
                    out.push_back(ForwardHit{dcid, d});
                };

                const auto emitLandingOrContainer = [&](const Cell &land,
                                                        Direction moveDir) {
                    if (!isUsableCell(rules, world, land))
                        return;
                    if (conveyorEntry(rules, world, land, moveDir) ==
                        ConveyorEntry::Blocked) {
                        return;
                    }
                    addHit(land, moveDir);
                    const int lcid = rules.cellId(land);
                    int curBox =
                        lcid >= 0
                            ? containerAtCell[static_cast<size_t>(lcid)]
                            : -1;
                    if (curBox < 0)
                        return;

                    uint8_t seen[kMaxEntities] = {};
                    Direction curDir = moveDir;
                    while (curBox >= 0) {
                        const uint8_t bit = static_cast<uint8_t>(
                            1u << static_cast<uint8_t>(curDir));
                        if ((seen[curBox] & bit) != 0) {
                            const int landMap = world.cell[curBox].map;
                            const int oracleMap =
                                landMap >= 0 ? rules.oracleOf(landMap, true)
                                             : -1;
                            if (oracleMap >= 0) {
                                Cell sp = oracleSpawn(true, curDir);
                                sp.map = static_cast<int16_t>(oracleMap);
                                addHit(sp, curDir);
                            }
                            return;
                        }
                        seen[curBox] |= bit;
                        const Direction innerDir =
                            enterDirection(rules, curBox, curDir);
                        Cell nextLand;
                        if (!entryLanding(rules, world, curBox, curDir,
                                          nextLand)) {
                            return;
                        }
                        if (conveyorEntry(rules, world, nextLand, innerDir) ==
                            ConveyorEntry::Blocked) {
                            return;
                        }
                        addHit(nextLand, innerDir);
                        const int ncid = rules.cellId(nextLand);
                        curBox = ncid >= 0
                                     ? containerAtCell[static_cast<size_t>(
                                           ncid)]
                                     : -1;
                        curDir = innerDir;
                    }
                };

                const PortalStep st = stepPortal(rules, cell, dir);
                if (st.viaPortal) {
                    emitLandingOrContainer(st.cell, st.direction);
                    return out;
                }

                const MapInfo &map = rules.maps[static_cast<size_t>(cell.map)];
                if (st.cell.x < 0 || st.cell.y < 0 || st.cell.x >= map.width ||
                    st.cell.y >= map.height) {
                    int curMap = cell.map;
                    Direction outward = dir;
                    uint8_t oobSeen[kMaxMaps] = {};
                    while (true) {
                        const int parent = rules.parentOfMap(curMap);
                        if (parent < 0 || !world.visible(rules, parent))
                            break;
                        const EntityDef &pdef =
                            rules.entities[static_cast<size_t>(parent)];
                        if (!pdef.isParabox)
                            break;
                        const Direction outerSide =
                            exitSide(rules, world, parent, outward);
                        const PortalStep exitSt =
                            stepPortal(rules, world.cell[parent], outerSide);
                        if (exitSt.viaPortal) {
                            emitLandingOrContainer(exitSt.cell,
                                                   exitSt.direction);
                            break;
                        }
                        const int pMap = world.cell[parent].map;
                        const MapInfo &pm =
                            rules.maps[static_cast<size_t>(pMap)];
                        if (exitSt.cell.x < 0 || exitSt.cell.y < 0 ||
                            exitSt.cell.x >= pm.width ||
                            exitSt.cell.y >= pm.height) {
                            const uint8_t bit = static_cast<uint8_t>(
                                1u << static_cast<uint8_t>(outward));
                            if (pMap == curMap ||
                                (curMap < kMaxMaps &&
                                 (oobSeen[curMap] & bit) != 0)) {
                                const int oracleMap =
                                    rules.oracleOf(curMap, false);
                                if (oracleMap >= 0) {
                                    Cell sp = oracleSpawn(false, outward);
                                    sp.map = static_cast<int16_t>(oracleMap);
                                    addHit(sp, outward);
                                }
                                break;
                            }
                            if (curMap < kMaxMaps)
                                oobSeen[curMap] |= bit;
                            curMap = pMap;
                            outward = outerSide;
                            continue;
                        }
                        emitLandingOrContainer(exitSt.cell, outerSide);
                        break;
                    }
                    return out;
                }

                emitLandingOrContainer(st.cell, dir);
                return out;
            }
        };

        /** 计算每格上所有可见传送带的出口方向位掩码 */
        std::vector<uint8_t> buildConveyorExitMask(const RuleSet &rules,
                                                   const World &world) {
            std::vector<uint8_t> mask(static_cast<size_t>(rules.totalCells), 0);
            if (!rules.hasConveyors)
                return mask;
            for (int cvSlot : rules.conveyorSlots) {
                if (!world.visible(rules, cvSlot))
                    continue;
                const int cid = rules.cellId(world.cell[cvSlot]);
                if (cid >= 0) {
                    const Direction exitDir =
                        rules.entities[static_cast<size_t>(cvSlot)].exit;
                    mask[static_cast<size_t>(cid)] |=
                        static_cast<uint8_t>(1u << static_cast<uint8_t>(exitDir));
                }
            }
            return mask;
        }

        /** 计算从 origCid 沿哪些方向出发可在 fwd 中单步抵达 destCid */
        uint8_t moveDirMaskBetween(StaticForwardTable &fwd, int origCid,
                                   int destCid, uint8_t allowedDirs = 0x0Fu) {
            uint8_t mask = 0;
            for (int d = 0; d < 4; ++d) {
                const uint8_t bit = static_cast<uint8_t>(1u << d);
                if ((allowedDirs & bit) == 0)
                    continue;
                for (const ForwardHit &h :
                     fwd.at(origCid, static_cast<Direction>(d))) {
                    if (h.destCid == destCid) {
                        mask |= bit;
                        break;
                    }
                }
            }
            return mask;
        }

        /** 按当前静态前向表和占格数组传播 4 向动量位掩码至不动点 */
        void propagatePoweredDirs(StaticForwardTable &fwd, size_t dynCount,
                                  const std::vector<int> &chosenCellId,
                                  const std::vector<int16_t> &cellOwner,
                                  uint8_t *poweredDir) {
            bool changed = true;
            while (changed) {
                changed = false;
                for (size_t j = 0; j < dynCount; ++j) {
                    uint8_t mask = poweredDir[j];
                    while (mask != 0) {
                        const int d = __builtin_ctz(mask);
                        mask &= static_cast<uint8_t>(mask - 1);
                        for (const ForwardHit &h :
                             fwd.at(chosenCellId[j],
                                    static_cast<Direction>(d))) {
                            const int targetIdx =
                                cellOwner[static_cast<size_t>(h.destCid)];
                            if (targetIdx >= 0) {
                                const uint8_t bit =
                                    static_cast<uint8_t>(1u << h.arriveDir);
                                if ((poweredDir[targetIdx] & bit) == 0) {
                                    poweredDir[targetIdx] |= bit;
                                    changed = true;
                                }
                            }
                        }
                    }
                }
            }
        }

        /** 收集本帧被有效动量推送触及的可见开关槽位 */
        int collectActiveSwitches(const RuleSet &rules, const World &world,
                                  StaticForwardTable &fwd, size_t dynCount,
                                  const std::vector<int> &chosenCellId,
                                  const uint8_t *poweredDir, int *outSlots) {
            if (!rules.hasSwitches)
                return 0;
            uint64_t hitMask = 0;
            int count = 0;
            for (size_t j = 0; j < dynCount; ++j) {
                uint8_t mask = poweredDir[j];
                while (mask != 0) {
                    const int d = __builtin_ctz(mask);
                    mask &= static_cast<uint8_t>(mask - 1);
                    for (const ForwardHit &h :
                         fwd.at(chosenCellId[j], static_cast<Direction>(d))) {
                        const int sw =
                            rules.switchAtCell[static_cast<size_t>(h.destCid)];
                        if (sw == -1)
                            continue;
                        if (sw >= 0) {
                            if (world.visible(rules, sw)) {
                                const uint64_t bit =
                                    uint64_t{1} << static_cast<uint64_t>(sw);
                                if ((hitMask & bit) == 0) {
                                    hitMask |= bit;
                                    outSlots[count++] = sw;
                                }
                            }
                        } else {
                            const Cell &swCell =
                                rules.cellById[static_cast<size_t>(h.destCid)];
                            for (int slot : rules.switchSlots) {
                                if (!world.visible(rules, slot))
                                    continue;
                                if (!(world.cell[slot] == swCell))
                                    continue;
                                const uint64_t bit =
                                    uint64_t{1} << static_cast<uint64_t>(slot);
                                if ((hitMask & bit) == 0) {
                                    hitMask |= bit;
                                    outSlots[count++] = slot;
                                }
                            }
                        }
                    }
                }
            }
            return count;
        }

        /** 枚举可通过单次 cutClosedDoors 变成 target 的前驱（恢复 1..maxCutEntities 个非父箱被切实体） */
        std::vector<World> autonomousCutPredecessors(const RuleSet &rules,
                                                     const World &target,
                                                     int maxCutEntities,
                                                     TurnScratch &scratch,
                                                     ReverseBudget &budget) {
            std::vector<World> out;
            if (!rules.hasDoors || maxCutEntities <= 0)
                return out;

            const uint64_t openDoors = target.openDoors(rules);
            std::vector<uint8_t> occupied(
                static_cast<size_t>(rules.totalCells), 0);
            for (int slot : rules.dynamicSlots) {
                if (!target.visible(rules, slot))
                    continue;
                if (!blocksCell(rules, target, slot))
                    continue;
                const int cid = rules.cellId(target.cell[slot]);
                if (cid >= 0)
                    occupied[static_cast<size_t>(cid)] = 1;
            }

            std::vector<Cell> closedDoorCells;
            for (int doorSlot : rules.doorSlots) {
                if (!target.visible(rules, doorSlot))
                    continue;
                if (((openDoors >> doorSlot) & 1) != 0)
                    continue;
                const Cell &c = target.cell[doorSlot];
                const int cid = rules.cellId(c);
                if (cid >= 0 && occupied[static_cast<size_t>(cid)] == 0)
                    closedDoorCells.push_back(c);
            }
            if (closedDoorCells.empty())
                return out;

            std::vector<int> deadNonParabox;
            bool hasOrientedContainer = false;
            for (int slot : rules.dynamicSlots) {
                const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
                if ((def.isParabox || def.isClone) &&
                    def.orientation.index != 0) {
                    hasOrientedContainer = true;
                }
                if (((target.alive >> slot) & 1) == 0 && !def.isParabox) {
                    deadNonParabox.push_back(slot);
                }
            }
            if (deadNonParabox.empty())
                return out;

            const Key targetKey = packKey(rules, target);
            const int keyWords = rules.layout.wordCount;
            std::unordered_set<Key, KeyHash> verifiedKeys(16,
                                                          KeyHash{keyWords});
            const int limit = std::min(
                maxCutEntities,
                static_cast<int>(
                    std::min(deadNonParabox.size(), closedDoorCells.size())));

            struct Placed {
                int slot;
                Cell cell;
                uint8_t orient;
            };
            std::vector<Placed> placed;
            std::vector<uint8_t> usedDoor(closedDoorCells.size(), 0);
            World cand;
            World sim;

            const auto testPlaced = [&]() {
                if (budget.checked >= budget.maxCandidates) {
                    budget.truncated = true;
                    return;
                }
                ++budget.checked;
                copyWorld(rules, cand, target);
                for (const Placed &p : placed) {
                    cand.alive |= uint64_t{1} << static_cast<uint64_t>(p.slot);
                    cand.cell[p.slot] = p.cell;
                    cand.orient[p.slot] = p.orient;
                }
                if (rules.hasKeys)
                    cand.syncLatchedKeys(rules);
                copyWorld(rules, sim, cand);
                if (!stepAutonomousFrame(rules, sim, scratch))
                    return;
                if (!keyEquals(packKey(rules, sim), targetKey, keyWords))
                    return;
                const Key ck = packKey(rules, cand);
                if (verifiedKeys.insert(ck).second)
                    out.push_back(cand);
            };

            const auto pick = [&](auto &&self, size_t startIdx,
                                  int remaining) -> void {
                if (budget.truncated)
                    return;
                if (remaining == 0) {
                    testPlaced();
                    return;
                }
                for (size_t i = startIdx;
                     i + static_cast<size_t>(remaining) <=
                     deadNonParabox.size();
                     ++i) {
                    const int slot = deadNonParabox[i];
                    const EntityDef &def =
                        rules.entities[static_cast<size_t>(slot)];
                    const int oriCount =
                        (def.isPlayer && hasOrientedContainer) ? 8 : 1;
                    for (size_t d = 0; d < closedDoorCells.size(); ++d) {
                        if (usedDoor[d] != 0)
                            continue;
                        usedDoor[d] = 1;
                        for (int o = 0; o < oriCount; ++o) {
                            if (budget.truncated)
                                break;
                            const uint8_t ori =
                                oriCount == 8 ? static_cast<uint8_t>(o)
                                              : def.orientation.index;
                            placed.push_back(
                                Placed{slot, closedDoorCells[d], ori});
                            self(self, i + 1, remaining - 1);
                            placed.pop_back();
                        }
                        usedDoor[d] = 0;
                    }
                }
            };

            for (int count = 1; count <= limit; ++count)
                pick(pick, 0, count);
            return out;
        }

        /** 枚举无玩家输入、仅由传送带驱动一步到达 target 的精确前驱 */
        std::vector<World> autonomousConveyorPredecessors(
            const RuleSet &rules, const World &target, TurnScratch &scratch,
            ReverseBudget &budget) {
            std::vector<World> out;
            if (!rules.hasConveyors)
                return out;

            const std::vector<uint8_t> conveyorExitMask =
                buildConveyorExitMask(rules, target);
            bool anyVisibleConveyor = false;
            for (int cvSlot : rules.conveyorSlots) {
                if (target.visible(rules, cvSlot)) {
                    anyVisibleConveyor = true;
                    break;
                }
            }
            if (!anyVisibleConveyor)
                return out;

            const Key targetKey = packKey(rules, target);
            const int keyWords = rules.layout.wordCount;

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
            if (dynSlots.empty())
                return out;

            StaticForwardTable fwd(rules, target, containers);
            const size_t dynCount = dynSlots.size();

            // 沿全部可见传送带出口追踪定向射线（至多 dynCount 跳），零误杀收敛候选边
            std::vector<uint8_t> rayEmitMask(
                static_cast<size_t>(rules.totalCells), 0);
            std::vector<uint8_t> rayDestReached(
                static_cast<size_t>(rules.totalCells), 0);
            std::vector<uint8_t> minDist(
                static_cast<size_t>(rules.totalCells) * 4, 255);
            struct RayNode {
                int cid = 0;
                uint8_t dir = 0;
                uint8_t dist = 0;
            };
            std::vector<RayNode> rayQueue;
            const auto pushRay = [&](int cid, uint8_t dir, uint8_t dist) {
                const size_t idx =
                    static_cast<size_t>(cid) * 4 + static_cast<size_t>(dir);
                if (dist >= minDist[idx])
                    return;
                minDist[idx] = dist;
                rayQueue.push_back(RayNode{cid, dir, dist});
            };
            for (int cvSlot : rules.conveyorSlots) {
                if (!target.visible(rules, cvSlot))
                    continue;
                const int cid = rules.cellId(target.cell[cvSlot]);
                if (cid < 0)
                    continue;
                const uint8_t d = static_cast<uint8_t>(
                    rules.entities[static_cast<size_t>(cvSlot)].exit);
                pushRay(cid, d, 0);
            }
            for (size_t head = 0; head < rayQueue.size(); ++head) {
                const RayNode node = rayQueue[head];
                rayEmitMask[static_cast<size_t>(node.cid)] |=
                    static_cast<uint8_t>(1u << node.dir);
                if (node.dist >= dynCount)
                    continue;
                for (const ForwardHit &h :
                     fwd.at(node.cid, static_cast<Direction>(node.dir))) {
                    rayDestReached[static_cast<size_t>(h.destCid)] = 1;
                    if (static_cast<size_t>(node.dist) + 1 < dynCount) {
                        pushRay(h.destCid, h.arriveDir,
                                static_cast<uint8_t>(node.dist + 1));
                    }
                }
            }

            std::vector<uint8_t> permStaticBlock(
                static_cast<size_t>(rules.totalCells), 0);
            for (int slot : rules.occupyingStaticSlots) {
                if (!target.visible(rules, slot))
                    continue;
                const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
                if (def.isDoor)
                    continue;
                const int cid = rules.cellId(def.home);
                if (cid >= 0)
                    permStaticBlock[static_cast<size_t>(cid)] = 1;
            }

            std::vector<CandidateOrigin> tmpOrigins;
            std::vector<std::vector<CandidateOrigin>> candidatesByEntity(
                dynCount);
            for (size_t i = 0; i < dynCount; ++i) {
                const int slot = dynSlots[i];
                const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
                const Cell curCell = target.cell[slot];
                const uint8_t curOri = target.orient[slot];

                auto &list = candidatesByEntity[i];
                list.push_back(CandidateOrigin{curCell, curOri, 0});
                const int curCid = rules.cellId(curCell);
                if (curCid < 0 ||
                    rayDestReached[static_cast<size_t>(curCid)] == 0) {
                    continue;
                }

                reverseStepOrigins(rules, target, curCell, curOri, def.isPlayer,
                                   containers, trueParents, slot, tmpOrigins);
                for (const CandidateOrigin &o : tmpOrigins) {
                    if (o.cell == curCell &&
                        (!def.isPlayer || o.orient == curOri)) {
                        continue;
                    }
                    const int cid = rules.cellId(o.cell);
                    if (cid < 0 ||
                        permStaticBlock[static_cast<size_t>(cid)] != 0) {
                        continue;
                    }
                    const uint8_t allowed = rayEmitMask[static_cast<size_t>(cid)];
                    if (allowed == 0)
                        continue;
                    const uint8_t moveMask =
                        moveDirMaskBetween(fwd, cid, curCid, allowed);
                    if (moveMask == 0)
                        continue;
                    list.push_back(CandidateOrigin{o.cell, o.orient, moveMask});
                }
            }

            const auto isLatchedKeyAt = [&](int slot,
                                            const Cell &cell) -> bool {
                const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
                if (!def.isKey || def.keyholeSlot < 0)
                    return false;
                if (!target.visible(rules, def.keyholeSlot))
                    return false;
                return target.cell[def.keyholeSlot] == cell;
            };

            std::vector<CandidateOrigin> chosen(dynCount);
            std::vector<int> chosenCellId(dynCount, -1);
            std::vector<uint8_t> chosenLatched(dynCount, 0);
            std::vector<int16_t> cellOwner(
                static_cast<size_t>(rules.totalCells), -1);
            std::unordered_set<Key, KeyHash> verifiedKeys(32,
                                                          KeyHash{keyWords});
            World candidateBase;
            copyWorld(rules, candidateBase, target);
            World simWorld;

            const auto verifyAssignment = [&]() {
                uint8_t poweredDir[kMaxEntities] = {};
                bool anyPowered = false;
                for (size_t i = 0; i < dynCount; ++i) {
                    if (chosenLatched[i])
                        continue;
                    const uint8_t cvMask =
                        conveyorExitMask[static_cast<size_t>(chosenCellId[i])];
                    if (cvMask != 0) {
                        poweredDir[i] = cvMask;
                        anyPowered = true;
                    }
                }
                if (!anyPowered)
                    return;

                propagatePoweredDirs(fwd, dynCount, chosenCellId, cellOwner,
                                     poweredDir);

                for (size_t i = 0; i < dynCount; ++i) {
                    if (chosen[i].moveDirMask != 0 &&
                        (poweredDir[i] & chosen[i].moveDirMask) == 0) {
                        return;
                    }
                }

                int activeSw[kMaxEntities];
                const int activeSwCount = collectActiveSwitches(
                    rules, target, fwd, dynCount, chosenCellId, poweredDir,
                    activeSw);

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
                    if (budget.checked >= budget.maxCandidates) {
                        budget.truncated = true;
                        return;
                    }
                    ++budget.checked;

                    uint64_t latch = target.latch;
                    for (int bit = 0; bit < activeSwCount; ++bit) {
                        if (((mask >> bit) & 1) != 0) {
                            latch ^= uint64_t{1}
                                     << static_cast<uint64_t>(activeSw[bit]);
                        }
                    }
                    candidateBase.latch = latch;
                    const Key candKey = packKey(rules, candidateBase);
                    if (keyEquals(candKey, targetKey, keyWords))
                        continue;

                    copyWorld(rules, simWorld, candidateBase);
                    if (!stepAutonomousFrame(rules, simWorld, scratch))
                        continue;
                    if (!keyEquals(packKey(rules, simWorld), targetKey,
                                   keyWords)) {
                        continue;
                    }
                    if (verifiedKeys.insert(candKey).second)
                        out.push_back(candidateBase);
                }
            };

            const auto dfs = [&](auto &&self, size_t idx) -> void {
                if (budget.truncated)
                    return;
                if (idx == dynCount) {
                    verifyAssignment();
                    return;
                }
                const int slot = dynSlots[idx];
                for (const CandidateOrigin &cand : candidatesByEntity[idx]) {
                    if (budget.truncated)
                        return;
                    const int cid = rules.cellId(cand.cell);
                    if (cid < 0)
                        continue;
                    const bool latched = isLatchedKeyAt(slot, cand.cell);
                    if (!latched && cellOwner[static_cast<size_t>(cid)] >= 0)
                        continue;
                    if (!latched) {
                        cellOwner[static_cast<size_t>(cid)] =
                            static_cast<int16_t>(idx);
                    }
                    chosen[idx] = cand;
                    chosenCellId[idx] = cid;
                    chosenLatched[idx] = latched ? 1 : 0;
                    self(self, idx + 1);
                    if (!latched)
                        cellOwner[static_cast<size_t>(cid)] = -1;
                }
            };

            dfs(dfs, 0);
            return out;
        }

        /** 对给定第 0 帧后的中间态反推第 0 帧输入候选，并用完整 runTurn 精确验真最终态 */
        void searchFrame0Predecessors(
            const RuleSet &rules, const World &afterFrame0,
            Direction direction, const Key &targetKey, bool targetLooped,
            const std::unordered_set<Key, KeyHash> &seenIntermediate,
            bool useFrame0PreFilter,
            std::unordered_set<Key, KeyHash> &triedCand, TurnScratch &scratch,
            std::unordered_set<Key, KeyHash> &verifiedKeys,
            std::vector<World> &out, ReverseBudget &budget) {
            const int keyWords = rules.layout.wordCount;

            std::vector<int> dynSlots;
            std::vector<int> containers;
            std::vector<int> trueParents;
            for (int slot : rules.dynamicSlots) {
                if (!afterFrame0.visible(rules, slot))
                    continue;
                dynSlots.push_back(slot);
                if (isParaboxLike(rules, afterFrame0, slot)) {
                    containers.push_back(slot);
                    if (rules.entities[static_cast<size_t>(slot)].isParabox)
                        trueParents.push_back(slot);
                }
            }

            StaticForwardTable fwd(rules, afterFrame0, containers);
            const std::vector<uint8_t> conveyorExitMask =
                buildConveyorExitMask(rules, afterFrame0);

            std::vector<uint8_t> permStaticBlock(
                static_cast<size_t>(rules.totalCells), 0);
            for (int slot : rules.occupyingStaticSlots) {
                if (!afterFrame0.visible(rules, slot))
                    continue;
                const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
                if (def.isDoor)
                    continue;
                const int cid = rules.cellId(def.home);
                if (cid >= 0)
                    permStaticBlock[static_cast<size_t>(cid)] = 1;
            }

            const auto isLatchedKeyAt = [&](int slot,
                                            const Cell &cell) -> bool {
                const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
                if (!def.isKey || def.keyholeSlot < 0)
                    return false;
                if (!afterFrame0.visible(rules, def.keyholeSlot))
                    return false;
                return afterFrame0.cell[def.keyholeSlot] == cell;
            };

            const size_t dynCount = dynSlots.size();
            std::vector<CandidateOrigin> tmpOrigins;
            std::vector<std::vector<CandidateOrigin>> candidatesByEntity(
                dynCount);
            std::vector<uint8_t> possibleCell(
                static_cast<size_t>(rules.totalCells), 0);
            std::vector<uint8_t> cellEmitMask(
                static_cast<size_t>(rules.totalCells), 0);

            for (size_t i = 0; i < dynCount; ++i) {
                const int slot = dynSlots[i];
                const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
                const Cell curCell = afterFrame0.cell[slot];
                const uint8_t curOri = afterFrame0.orient[slot];
                const int curCid = rules.cellId(curCell);

                auto &list = candidatesByEntity[i];
                list.push_back(CandidateOrigin{curCell, curOri, 0});

                reverseStepOrigins(rules, afterFrame0, curCell, curOri,
                                   def.isPlayer, containers, trueParents, slot,
                                   tmpOrigins);
                for (const CandidateOrigin &o : tmpOrigins) {
                    if (o.cell == curCell &&
                        (!def.isPlayer || o.orient == curOri)) {
                        continue;
                    }
                    const int cid = rules.cellId(o.cell);
                    if (cid < 0 ||
                        permStaticBlock[static_cast<size_t>(cid)] != 0) {
                        continue;
                    }
                    const uint8_t moveMask =
                        moveDirMaskBetween(fwd, cid, curCid);
                    if (moveMask == 0)
                        continue;
                    list.push_back(CandidateOrigin{o.cell, o.orient, moveMask});
                }

                for (const CandidateOrigin &cand : list) {
                    const int cid = rules.cellId(cand.cell);
                    if (cid < 0 || isLatchedKeyAt(slot, cand.cell))
                        continue;
                    possibleCell[static_cast<size_t>(cid)] = 1;
                    if (def.isPlayer) {
                        const Direction pd = applyOrientation(
                            Orientation{cand.orient}, direction);
                        cellEmitMask[static_cast<size_t>(cid)] |=
                            static_cast<uint8_t>(1u << static_cast<uint8_t>(pd));
                    }
                    cellEmitMask[static_cast<size_t>(cid)] |=
                        conveyorExitMask[static_cast<size_t>(cid)];
                }
            }

            // 预剪枝不动点：在全部候选格超集上传播玩家与传送带动量，剔除必无动力驱动的候选边
            std::vector<std::pair<int, uint8_t>> propQueue;
            for (int cid = 0; cid < rules.totalCells; ++cid) {
                uint8_t m = cellEmitMask[static_cast<size_t>(cid)];
                while (m != 0) {
                    const uint8_t d = static_cast<uint8_t>(__builtin_ctz(m));
                    m &= static_cast<uint8_t>(m - 1);
                    propQueue.emplace_back(cid, d);
                }
            }
            for (size_t head = 0; head < propQueue.size(); ++head) {
                const int cid = propQueue[head].first;
                const uint8_t d = propQueue[head].second;
                for (const ForwardHit &h :
                     fwd.at(cid, static_cast<Direction>(d))) {
                    if (possibleCell[static_cast<size_t>(h.destCid)] == 0)
                        continue;
                    const uint8_t bit = static_cast<uint8_t>(1u << h.arriveDir);
                    if ((cellEmitMask[static_cast<size_t>(h.destCid)] & bit) ==
                        0) {
                        cellEmitMask[static_cast<size_t>(h.destCid)] |= bit;
                        propQueue.emplace_back(h.destCid, h.arriveDir);
                    }
                }
            }
            for (size_t i = 0; i < dynCount; ++i) {
                auto &list = candidatesByEntity[i];
                size_t write = 0;
                for (size_t r = 0; r < list.size(); ++r) {
                    if (list[r].moveDirMask == 0) {
                        list[write++] = list[r];
                        continue;
                    }
                    const int cid = rules.cellId(list[r].cell);
                    if (cid >= 0 &&
                        (cellEmitMask[static_cast<size_t>(cid)] &
                         list[r].moveDirMask) != 0) {
                        list[write++] = list[r];
                    }
                }
                list.resize(write);
            }

            std::vector<CandidateOrigin> chosen(dynCount);
            std::vector<int> chosenCellId(dynCount, -1);
            std::vector<uint8_t> chosenLatched(dynCount, 0);
            std::vector<int16_t> cellOwner(
                static_cast<size_t>(rules.totalCells), -1);
            World candidateBase;
            copyWorld(rules, candidateBase, afterFrame0);
            World simWorld;

            const auto verifyAssignment = [&]() {
                uint8_t poweredDir[kMaxEntities] = {};
                for (size_t i = 0; i < dynCount; ++i) {
                    if (chosenLatched[i])
                        continue;
                    const int slot = dynSlots[i];
                    if (rules.entities[static_cast<size_t>(slot)].isPlayer) {
                        const Direction pd = applyOrientation(
                            Orientation{chosen[i].orient}, direction);
                        poweredDir[i] |= static_cast<uint8_t>(
                            1u << static_cast<uint8_t>(pd));
                    }
                    poweredDir[i] |=
                        conveyorExitMask[static_cast<size_t>(chosenCellId[i])];
                }

                propagatePoweredDirs(fwd, dynCount, chosenCellId, cellOwner,
                                     poweredDir);

                for (size_t i = 0; i < dynCount; ++i) {
                    if (chosen[i].moveDirMask != 0 &&
                        (poweredDir[i] & chosen[i].moveDirMask) == 0) {
                        return;
                    }
                }

                int activeSw[kMaxEntities];
                const int activeSwCount = collectActiveSwitches(
                    rules, afterFrame0, fwd, dynCount, chosenCellId, poweredDir,
                    activeSw);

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
                    uint64_t latch = afterFrame0.latch;
                    for (int bit = 0; bit < activeSwCount; ++bit) {
                        if (((mask >> bit) & 1) != 0) {
                            latch ^= uint64_t{1}
                                     << static_cast<uint64_t>(activeSw[bit]);
                        }
                    }
                    candidateBase.latch = latch;
                    const Key candKey = packKey(rules, candidateBase);
                    if (!triedCand.insert(candKey).second)
                        continue;

                    if (budget.checked >= budget.maxCandidates) {
                        budget.truncated = true;
                        return;
                    }
                    ++budget.checked;

                    if (useFrame0PreFilter) {
                        copyWorld(rules, simWorld, candidateBase);
                        if (!stepPlayerFrame(rules, simWorld, direction,
                                             scratch)) {
                            continue;
                        }
                        if (seenIntermediate.find(packKey(rules, simWorld)) ==
                            seenIntermediate.end()) {
                            continue;
                        }
                    }

                    copyWorld(rules, simWorld, candidateBase);
                    const TurnResult turn =
                        runTurn(rules, simWorld, direction, scratch);
                    if (turn.frames == 0)
                        continue;
                    if (hasRealCycle(turn) != targetLooped)
                        continue;
                    if (!keyEquals(packKey(rules, simWorld), targetKey,
                                   keyWords)) {
                        continue;
                    }

                    if (verifiedKeys.insert(candKey).second)
                        out.push_back(candidateBase);
                }
            };

            const auto dfs = [&](auto &&self, size_t idx) -> void {
                if (budget.truncated)
                    return;
                if (idx == dynCount) {
                    verifyAssignment();
                    return;
                }
                const int slot = dynSlots[idx];
                for (const CandidateOrigin &cand : candidatesByEntity[idx]) {
                    if (budget.truncated)
                        return;
                    const int cid = rules.cellId(cand.cell);
                    if (cid < 0)
                        continue;
                    const bool latched = isLatchedKeyAt(slot, cand.cell);
                    if (!latched && cellOwner[static_cast<size_t>(cid)] >= 0)
                        continue;
                    if (!latched) {
                        cellOwner[static_cast<size_t>(cid)] =
                            static_cast<int16_t>(idx);
                    }
                    chosen[idx] = cand;
                    chosenCellId[idx] = cid;
                    chosenLatched[idx] = latched ? 1 : 0;
                    self(self, idx + 1);
                    if (!latched)
                        cellOwner[static_cast<size_t>(cid)] = -1;
                }
            };

            dfs(dfs, 0);
        }

    } // namespace

    PredecessorResult predecessors(const RuleSet &rules, const World &target,
                                   bool targetLooped, Direction direction,
                                   TurnScratch &scratch,
                                   const ReverseOptions &options) {
        PredecessorResult result;
        ReverseBudget budget{0, options.maxCandidates, false};
        const Key targetKey = packKey(rules, target);
        const int keyWords = rules.layout.wordCount;
        constexpr size_t kMaxIntermediate = 2048;

        // 第一阶段：从目标态反向做自主帧闭包（关门切割恢复与传送带单步逆推）
        struct AutoNode {
            World world;
            int depth = 0;
        };
        std::vector<AutoNode> intermediate;
        intermediate.push_back(AutoNode{target, 0});
        std::unordered_set<Key, KeyHash> seenIntermediate(64,
                                                          KeyHash{keyWords});
        seenIntermediate.insert(targetKey);

        const int maxAutoDepth = std::max(
            rules.hasConveyors ? options.maxConveyorFrames : 0,
            options.includeEntityCut ? 2 : 0);

        for (size_t head = 0; head < intermediate.size() && !budget.truncated;
             ++head) {
            const int depth = intermediate[head].depth;
            if (depth >= maxAutoDepth)
                continue;
            const World cur = intermediate[head].world;

            if (options.includeEntityCut) {
                for (World &prev : autonomousCutPredecessors(
                         rules, cur, options.maxCutEntities, scratch, budget)) {
                    const Key k = packKey(rules, prev);
                    if (seenIntermediate.insert(k).second) {
                        if (intermediate.size() >= kMaxIntermediate) {
                            budget.truncated = true;
                            break;
                        }
                        intermediate.push_back(
                            AutoNode{std::move(prev), depth + 1});
                    }
                }
            }

            if (rules.hasConveyors && depth < options.maxConveyorFrames &&
                !budget.truncated) {
                for (World &prev : autonomousConveyorPredecessors(
                         rules, cur, scratch, budget)) {
                    const Key k = packKey(rules, prev);
                    if (seenIntermediate.insert(k).second) {
                        if (intermediate.size() >= kMaxIntermediate) {
                            budget.truncated = true;
                            break;
                        }
                        intermediate.push_back(
                            AutoNode{std::move(prev), depth + 1});
                    }
                }
            }
        }

        // 第二阶段：对每个自主闭包中间态反推第 0 帧玩家输入，并用完整 runTurn 精确验真
        std::unordered_set<Key, KeyHash> verifiedKeys(64, KeyHash{keyWords});
        std::unordered_set<Key, KeyHash> triedCand(128, KeyHash{keyWords});
        const bool useFrame0PreFilter =
            intermediate.size() > 1 || targetLooped;
        for (const AutoNode &node : intermediate) {
            if (budget.truncated)
                break;
            searchFrame0Predecessors(rules, node.world, direction, targetKey,
                                     targetLooped, seenIntermediate,
                                     useFrame0PreFilter, triedCand, scratch,
                                     verifiedKeys, result.predecessors, budget);
        }

        // 第三阶段：兼容开局即落在关门格的合成态（第 0 帧移动前先发生关门切割）
        if (options.includeEntityCut && !budget.truncated) {
            const size_t baseCount = result.predecessors.size();
            World sim;
            for (size_t i = 0; i < baseCount && !budget.truncated; ++i) {
                const World pred = result.predecessors[i];
                for (const World &preCut : autonomousCutPredecessors(
                         rules, pred, options.maxCutEntities, scratch,
                         budget)) {
                    copyWorld(rules, sim, preCut);
                    const TurnResult turn =
                        runTurn(rules, sim, direction, scratch);
                    if (turn.frames == 0)
                        continue;
                    if (hasRealCycle(turn) != targetLooped)
                        continue;
                    if (!keyEquals(packKey(rules, sim), targetKey, keyWords))
                        continue;
                    const Key k = packKey(rules, preCut);
                    if (verifiedKeys.insert(k).second)
                        result.predecessors.push_back(preCut);
                }
            }
        }

        result.truncated = budget.truncated;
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
