// SPDX-License-Identifier: MIT

#include "engine/turn.h"

#include "engine/signals.h"

#include <algorithm>
#include <cstring>
#include <stdexcept>
#include <string>
#include <vector>

namespace parallel {

    namespace {

        /** 格是否在地图边界内（不含墙判断） */
        bool insideMap(const RuleSet &rules, const Cell &cell) {
            if (cell.map < 0 ||
                cell.map >= static_cast<int>(rules.maps.size())) {
                return false;
            }
            const MapInfo &map = rules.maps[static_cast<size_t>(cell.map)];
            return cell.x >= 0 && cell.y >= 0 && cell.x < map.width &&
                   cell.y < map.height;
        }

        MovePlan blockedPlan(const Cell &cell) {
            MovePlan plan;
            plan.cell = cell;
            plan.type = MoveType::Blocked;
            plan.direction = -1;
            return plan;
        }

        bool occupiesSlot(const RuleSet &rules, const World &world, uint64_t doors,
                          int slot) {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if (def.isDoor)
                return ((doors >> slot) & 1) == 0;
            return blocksCell(rules, world, slot);
        }

        /** Set 语义：不在集合中时追加到末尾；已在集合中时不重复添加 */
        void addMoved(TurnScratch &scratch, int slot) {
            const uint64_t bit = uint64_t{1} << static_cast<uint64_t>(slot);
            if ((scratch.moved & bit) != 0)
                return;
            scratch.moved |= bit;
            for (int i = 0; i < scratch.movedCount; ++i) {
                if (scratch.movedOrder[i] != slot)
                    continue;
                for (int j = i; j + 1 < scratch.movedCount; ++j) {
                    scratch.movedOrder[j] = scratch.movedOrder[j + 1];
                }
                --scratch.movedCount;
                break;
            }
            constexpr int capacity =
                static_cast<int>(sizeof(scratch.movedOrder) /
                                 sizeof(scratch.movedOrder[0]));
            if (scratch.movedCount < capacity) {
                scratch.movedOrder[scratch.movedCount++] = slot;
            }
        }

        int stationaryOccupants(const RuleSet &rules, const World &world,
                                const TurnScratch &scratch, const Cell &cell,
                                int self, uint64_t doors, int *out) {
            int count = 0;
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                if (slot == self)
                    continue;
                if (((scratch.planned >> slot) & 1) == 0)
                    continue;
                if (!(scratch.final[slot].cell == cell))
                    continue;
                if (((scratch.moved >> slot) & 1) != 0)
                    continue;
                if (!occupiesSlot(rules, world, doors, slot))
                    continue;
                if (count < kMaxEntities)
                    out[count] = slot;
                ++count;
            }
            return count;
        }

        /** 从容器边界向外迈出一步的结果（统一普通父箱与自指父箱，含传送门折叠） */
        struct ExitStepResult {
            enum class Kind : uint8_t { Blocked,
                                        OutOfBounds,
                                        Landing } kind = Kind::Blocked;
            Cell landing;
            Direction landingDirection = Direction::North;
            int oobMap = -1;
            bool viaPortal = false;
        };

        ExitStepResult computeExitStep(const RuleSet &rules, const World &world,
                                       int box, Direction outwardDirection) {
            const Cell &boxCell = world.cell[box];
            if (boxCell.map < 0 ||
                boxCell.map >= static_cast<int>(rules.maps.size()) ||
                ((world.cut >> boxCell.map) & 1) != 0) {
                return ExitStepResult{};
            }

            const Direction outerSide =
                exitSide(rules, world, box, outwardDirection);
            const PortalStep stepped = stepPortal(rules, boxCell, outerSide);

            if (stepped.viaPortal) {
                if (blocksTerrain(rules, world, stepped.cell))
                    return ExitStepResult{};
                ExitStepResult result;
                result.kind = ExitStepResult::Kind::Landing;
                result.landing = stepped.cell;
                result.landingDirection = stepped.direction;
                result.viaPortal = true;
                return result;
            }

            if (!insideMap(rules, stepped.cell)) {
                ExitStepResult result;
                result.kind = ExitStepResult::Kind::OutOfBounds;
                result.oobMap = boxCell.map;
                result.landingDirection = outerSide;
                return result;
            }
            if (blocksTerrain(rules, world, stepped.cell))
                return ExitStepResult{};
            ExitStepResult result;
            result.kind = ExitStepResult::Kind::Landing;
            result.landing = stepped.cell;
            result.landingDirection = outerSide;
            result.viaPortal = false;
            return result;
        }

        MoveType moveTypeForConveyor(ConveyorEntry entering,
                                     MoveType fallback) {
            if (entering == ConveyorEntry::Passive)
                return MoveType::Passive;
            if (entering == ConveyorEntry::Insert)
                return MoveType::Insert;
            return fallback;
        }

        MovePlan planMove(const RuleSet &rules, const World &world, int slot,
                          const Momentum &momentum) {
            const Cell from = world.cell[slot];
            MovePlan plan = blockedPlan(from);

            const int single = momentum.singleDirection();
            if (single < 0)
                return plan;
            const Direction direction = static_cast<Direction>(single);
            const MoveType type = momentum.at(direction);
            const EdgeStep edge = stepEdge(rules, world, from, direction);
            if (edge.conveyor == ConveyorEntry::Blocked)
                return plan;
            plan.cell = edge.cell;
            plan.type = edge.viaPortal
                            ? MoveType::Passive
                            : moveTypeForConveyor(edge.conveyor, type);
            plan.direction = static_cast<int8_t>(edge.direction);
            plan.viaPortal = edge.viaPortal;
            return plan;
        }

        void planMoves(const RuleSet &rules, const World &world,
                       TurnScratch &scratch) {
            scratch.planned = 0;
            scratch.moved = 0;
            scratch.movedCount = 0;

            for (int slot = 0; slot < rules.entityCount; ++slot) {
                if (!world.visible(rules, slot))
                    continue;
                scratch.planned |= uint64_t{1} << static_cast<uint64_t>(slot);
                const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
                if (def.movable) {
                    scratch.final[slot] =
                        planMove(rules, world, slot, scratch.momentums[slot]);
                    if (scratch.final[slot].direction >= 0) {
                        addMoved(scratch, slot);
                    }
                } else {
                    scratch.final[slot] = blockedPlan(world.cell[slot]);
                }
            }
        }

        /** 对末位置仲裁：落点按移动类型的赢面竞争，输家退回原位，循环到不再变化 */
        void arbitrateArrivals(const RuleSet &rules, const World &world,
                               TurnScratch &scratch, uint64_t doors,
                               bool cascadeTransfers = false) {
            struct Arrival {
                int entity;
                Cell cell;
                ArrivalKey key;
            };

            int arrivalSlots[kMaxEntities];
            int arrivalSlotCount = 0;
            // occupiesSlot 只看 planned/doors/静态占格，与循环内的 final 无关，
            // 可以只算一次
            for (int other = 0; other < rules.entityCount; ++other) {
                if (((scratch.planned >> other) & 1) == 0)
                    continue;
                if (!occupiesSlot(rules, world, doors, other))
                    continue;
                arrivalSlots[arrivalSlotCount++] = other;
            }

            bool changed = true;
            while (changed) {
                changed = false;

                // 与 core 一致：每轮扫描开始时重建一次落点表，本轮内不再更新
                Arrival arrivals[kMaxEntities];
                for (int i = 0; i < arrivalSlotCount; ++i) {
                    const int other = arrivalSlots[i];
                    arrivals[i] = Arrival{
                        other, scratch.final[other].cell,
                        arrivalKey(scratch.final[other].type,
                                   scratch.final[other].via)};
                }

                for (int i = 0; i < scratch.movedCount; ++i) {
                    const int entity = scratch.movedOrder[i];
                    if (((scratch.moved >> entity) & 1) == 0)
                        continue;
                    const MovePlan &plan = scratch.final[entity];

                    ArrivalKey top{-2, -2};
                    int winner = -1;
                    int winnerCount = 0;
                    for (int k = 0; k < arrivalSlotCount; ++k) {
                        if (!(arrivals[k].cell == plan.cell))
                            continue;
                        if (arrivals[k].key > top) {
                            top = arrivals[k].key;
                            winner = arrivals[k].entity;
                            winnerCount = 1;
                        } else if (arrivals[k].key == top) {
                            ++winnerCount;
                        }
                    }

                    const bool isLoser = blocksTerrain(rules, world, plan.cell) ||
                                         winnerCount != 1 || winner != entity;
                    if (!isLoser)
                        continue;

                    scratch.moved &= ~(uint64_t{1} << static_cast<uint64_t>(entity));
                    scratch.final[entity] = blockedPlan(world.cell[entity]);
                    changed = true;

                    if (cascadeTransfers && scratch.pushedByTransfer[entity] != 0) {
                        uint64_t pushedMask = scratch.pushedByTransfer[entity];
                        while (pushedMask != 0) {
                            const int pushedSlot = __builtin_ctzll(pushedMask);
                            pushedMask &= pushedMask - 1;
                            if (((scratch.moved >> pushedSlot) & 1) == 0)
                                continue;
                            scratch.moved &=
                                ~(uint64_t{1}
                                  << static_cast<uint64_t>(pushedSlot));
                            scratch.final[pushedSlot] =
                                blockedPlan(world.cell[pushedSlot]);
                        }
                    }
                }
            }
        }

        /** 统计本轮挤压开关的动量（经 stepPortal 支持跨传送门顶开关） */
        void collectSwitchPresses(const RuleSet &rules, const World &world,
                                  const TurnScratch &scratch,
                                  uint8_t *presses) {
            for (int slot : rules.dynamicSlots) {
                const Momentum &momentum = scratch.momentums[slot];
                if (momentum.count() != 1)
                    continue;
                const int single = momentum.singleDirection();
                const PortalStep stepped = stepPortal(
                    rules, world.cell[slot], static_cast<Direction>(single));
                int occupants[kMaxEntities];
                const int count = entitiesAt(rules, world, stepped.cell,
                                             occupants, kMaxEntities);
                for (int i = 0; i < count; ++i) {
                    const int occupant = occupants[i];
                    if (!rules.entities[static_cast<size_t>(occupant)].isSwitch) {
                        continue;
                    }
                    ++presses[occupant];
                }
            }
        }

        uint64_t switchTogglesFromPresses(const RuleSet &rules,
                                          const uint8_t *presses) {
            uint64_t toggles = 0;
            for (int slot : rules.switchSlots) {
                if ((presses[slot] & 1) != 0) {
                    toggles |= uint64_t{1} << static_cast<uint64_t>(slot);
                }
            }
            return toggles;
        }

        /** 转移链的循环检测键；只要求等价关系与 core 一致，不要求文本一致 */
        std::string chainKey(const RuleSet &rules, const World &world, int entity,
                             bool entering, const Cell &cell, Direction direction,
                             Orientation orientation, int targetSlot) {
            std::vector<std::string> background;
            background.reserve(static_cast<size_t>(rules.dynamicSlots.size()));
            for (int slot : rules.dynamicSlots) {
                if (slot == entity)
                    continue;
                if (((world.alive >> slot) & 1) == 0)
                    continue;
                const Cell &position = world.cell[slot];
                background.push_back(
                    std::to_string(slot) + "@" + std::to_string(position.map) + ":" +
                    std::to_string(position.x) + "," + std::to_string(position.y));
            }
            std::sort(background.begin(), background.end());

            std::vector<std::string> cuts;
            for (size_t map = 0; map < rules.maps.size(); ++map) {
                if ((world.cut >> map) & 1)
                    cuts.push_back(rules.maps[map].id);
            }
            std::sort(cuts.begin(), cuts.end());

            std::string key;
            key += std::to_string(entity);
            key += ';';
            key += entering ? 'e' : 'x';
            key += ';';
            key += std::to_string(cell.map);
            key += ';';
            key += std::to_string(cell.x);
            key += ',';
            key += std::to_string(cell.y);
            key += ';';
            key += std::to_string(static_cast<int>(direction));
            key += ';';
            key += std::to_string(orientation.index);
            key += ';';
            key += std::to_string(targetSlot);
            key += ';';
            for (size_t i = 0; i < background.size(); ++i) {
                if (i > 0)
                    key += '|';
                key += background[i];
            }
            key += ';';
            for (size_t i = 0; i < cuts.size(); ++i) {
                if (i > 0)
                    key += ',';
                key += cuts[i];
            }
            return key;
        }

        struct PushedPlan {
            int entity = -1;
            MovePlan plan;
        };

        struct ChainOutcome {
            MovePlan plan;
            int pushedCount = 0;
            PushedPlan pushed[kMaxEntities];
        };

        /**
         * 沿同一方向经统一原语 `stepEdge` 收集一条推箱链：first 先动，后面的实体依次补位。
         * 支持经传送门继续传递，遵守传送带出口阻挡；链尾必须是空地，任何一格被阻挡、
         * 多于一个实体、成环或含本轮已在转移的实体，整条链失败。
         */
        bool planPushChain(const RuleSet &rules, const World &world,
                           const TurnScratch &scratch, int first,
                           Direction direction, int movingEntity, uint64_t doors,
                           uint64_t transferEntities, uint8_t *presses,
                           ChainOutcome &out) {
            if (((transferEntities >> first) & 1) != 0)
                return false;

            bool visited[kMaxEntities * kDirectionCount] = {};
            int count = 0;
            int current = first;
            Direction heading = direction;

            while (true) {
                if (!canMove(rules, world, current) ||
                    !acceptsMomentum(rules, world, current) ||
                    scratch.final[current].type != MoveType::Blocked) {
                    return false;
                }
                const int visitKey =
                    current * kDirectionCount + static_cast<int>(heading);
                if (visited[visitKey])
                    return false;
                visited[visitKey] = true;

                const EdgeStep edge =
                    stepEdge(rules, world, world.cell[current], heading);
                if (edge.blocked)
                    return false;
                if (count >= kMaxEntities)
                    return false;

                out.pushed[count].entity = current;
                out.pushed[count].plan = MovePlan{
                    edge.cell,
                    edge.viaPortal
                        ? MoveType::Passive
                        : moveTypeForConveyor(edge.conveyor, MoveType::Pushed),
                    static_cast<int8_t>(edge.direction),
                    false,
                    edge.viaPortal,
                    0,
                    false};
                ++count;

                int occupants[kMaxEntities];
                const int found = stationaryOccupants(
                    rules, world, scratch, edge.cell, movingEntity, doors,
                    occupants);
                if (found > 1)
                    return false;
                if (found == 0)
                    break;
                const int next = occupants[0];
                if (rules.entities[static_cast<size_t>(next)].isSwitch) {
                    ++presses[next];
                    return false;
                }
                if (((transferEntities >> next) & 1) != 0)
                    return false;
                current = next;
                heading = edge.direction;
            }
            out.pushedCount = count;
            return true;
        }

        /**
         * 生成 Oracle 转移
         * @description 落点按普通移动处理：空则落；有静止 movable 时沿统一推箱链推走；
         * 不可落或被占则整条 Oracle 转移失败。
         */
        bool oraclePlan(const RuleSet &rules, const World &world,
                        const TurnScratch &scratch, int entity, Direction direction,
                        MoveType base, Orientation orientation, bool epsilon,
                        int sourceMap, uint64_t doors,
                        uint64_t transferEntities, uint8_t *presses,
                        ChainOutcome &out) {
            const int oracleId = rules.oracleOf(sourceMap, epsilon);
            if (oracleId < 0)
                return false;

            Cell spawn = oracleSpawn(epsilon, direction);
            spawn.map = static_cast<int16_t>(oracleId);
            const ConveyorEntry entering =
                conveyorEntry(rules, world, spawn, direction);
            if (blocksTerrain(rules, world, spawn) ||
                entering == ConveyorEntry::Blocked) {
                return false;
            }

            int occupants[kMaxEntities];
            int count =
                stationaryOccupants(rules, world, scratch, spawn, entity, doors,
                                    occupants);
            if (count > 1)
                return false;

            out.pushedCount = 0;
            if (count == 1) {
                if (rules.entities[static_cast<size_t>(occupants[0])].isSwitch) {
                    ++presses[occupants[0]];
                    return false;
                }
                if (!planPushChain(rules, world, scratch, occupants[0],
                                   direction, entity, doors, transferEntities,
                                   presses, out)) {
                    return false;
                }
            }

            const bool isPlayer =
                rules.entities[static_cast<size_t>(entity)].isPlayer;
            out.plan = MovePlan{spawn,
                                moveTypeForConveyor(entering, base),
                                static_cast<int8_t>(direction),
                                true,
                                false,
                                orientation.index,
                                isPlayer};
            return true;
        }

        /**
         * 解析一条转移链
         * @description 落点空则落；静止容器则继续进入；可推箱子则沿推箱链推走；
         * 顶到开关则记录挤压；链重复到同一状态时按 action 判 epsilon 或 infinity。
         */
        bool resolveTransferChain(const RuleSet &rules, const World &world,
                                  const TurnScratch &scratch,
                                  const Transfer &initial, uint64_t doors,
                                  uint64_t transferEntities, uint8_t *presses,
                                  ChainOutcome &out) {
            const int entity = initial.entity;
            const bool isPlayer =
                rules.entities[static_cast<size_t>(entity)].isPlayer;
            MoveType base = initial.base;
            Orientation orientation = initial.hasOrientation
                                          ? Orientation{initial.orientation}
                                          : Orientation{world.orient[entity]};
            Direction direction = initial.direction;
            bool entering = initial.kind == Transfer::Kind::Enter;
            bool hasLanding = initial.hasLanding;
            Cell landing = initial.landing;
            Direction landingDirection = initial.hasLandingDirection
                                             ? initial.landingDirection
                                             : initial.direction;
            bool allowBoundaryContinue = initial.allowBoundaryContinue;
            bool viaPortal = initial.viaPortal;
            int targetSlot = initial.kind == Transfer::Kind::Enter ? initial.box
                                                                   : initial.parent;

            if (initial.kind == Transfer::Kind::Infinity) {
                return oraclePlan(rules, world, scratch, entity, direction, base,
                                  orientation, false, world.cell[entity].map,
                                  doors, transferEntities, presses, out);
            }

            std::vector<std::string> visited;
            std::vector<std::pair<int, Direction>> oobVisited;
            int occupants[kMaxEntities];

            enum class AdvanceKind { Landing,
                                     Blocked,
                                     Infinity };
            struct AdvanceResult {
                AdvanceKind kind = AdvanceKind::Blocked;
                int sourceMap = -1;
                Direction direction = Direction::North;
            };

            const auto advanceOutOfMap = [&](int fromMap,
                                             Direction outwardDir) -> AdvanceResult {
                int mapId = fromMap;
                Direction outward = outwardDir;
                while (true) {
                    const int parent = rules.parentOfMap(mapId);
                    if (parent < 0 || !world.visible(rules, parent) ||
                        !isParaboxLike(rules, world, parent) ||
                        scratch.final[parent].type != MoveType::Blocked) {
                        return AdvanceResult{AdvanceKind::Blocked, -1, outward};
                    }
                    if (parent == entity) {
                        return AdvanceResult{AdvanceKind::Blocked, -1, outward};
                    }

                    const ExitStepResult exit =
                        computeExitStep(rules, world, parent, outward);
                    if (exit.kind == ExitStepResult::Kind::Blocked) {
                        return AdvanceResult{AdvanceKind::Blocked, -1, outward};
                    }

                    if (exit.kind == ExitStepResult::Kind::OutOfBounds) {
                        if (world.cell[parent].map == mapId) {
                            return AdvanceResult{AdvanceKind::Infinity, mapId,
                                                 outward};
                        }
                        const auto oobKey = std::make_pair(mapId, outward);
                        if (std::find(oobVisited.begin(), oobVisited.end(),
                                      oobKey) != oobVisited.end()) {
                            return AdvanceResult{AdvanceKind::Infinity, mapId,
                                                 outward};
                        }
                        oobVisited.push_back(oobKey);
                        if (isPlayer) {
                            orientation =
                                exitOrientation(orientation, rules, parent);
                        }
                        targetSlot = parent;
                        mapId = exit.oobMap;
                        outward = exit.landingDirection;
                        continue;
                    }

                    if (conveyorEntry(rules, world, exit.landing,
                                      exit.landingDirection) ==
                        ConveyorEntry::Blocked) {
                        return AdvanceResult{AdvanceKind::Blocked, -1, outward};
                    }
                    if (isPlayer) {
                        orientation =
                            exitOrientation(orientation, rules, parent);
                    }
                    if (exit.viaPortal)
                        base = MoveType::Passive;
                    viaPortal = exit.viaPortal;
                    direction =
                        exit.viaPortal ? exit.landingDirection : outward;
                    landing = exit.landing;
                    landingDirection = exit.landingDirection;
                    allowBoundaryContinue =
                        !exit.viaPortal && world.cell[parent].map != mapId;
                    targetSlot = parent;
                    hasLanding = true;
                    return AdvanceResult{AdvanceKind::Landing, -1, outward};
                }
            };

            if (initial.kind == Transfer::Kind::ExitOob &&
                initial.oobMap >= 0) {
                oobVisited.emplace_back(world.cell[entity].map,
                                        initial.direction);
                const AdvanceResult stepped =
                    advanceOutOfMap(initial.oobMap, landingDirection);
                if (stepped.kind == AdvanceKind::Blocked)
                    return false;
                if (stepped.kind == AdvanceKind::Infinity) {
                    return oraclePlan(rules, world, scratch, entity,
                                      stepped.direction, base, orientation,
                                      false, stepped.sourceMap, doors,
                                      transferEntities, presses, out);
                }
            }

            while (hasLanding) {
                const Direction moveDirection =
                    entering ? direction : landingDirection;
                const std::string key = chainKey(rules, world, entity, entering,
                                                 landing, moveDirection,
                                                 orientation, targetSlot);
                if (std::find(visited.begin(), visited.end(), key) !=
                    visited.end()) {
                    return oraclePlan(rules, world, scratch, entity,
                                      moveDirection, base, orientation, entering,
                                      landing.map, doors, transferEntities,
                                      presses, out);
                }
                visited.push_back(key);

                // 离开落点正好在父层的边界上：继续往外出，直到落到内部格、经传送门折叠或触发 infinity
                if (!entering && allowBoundaryContinue) {
                    if (landing.map >= 0 &&
                        rules.boundaryCell(landing, landingDirection) &&
                        stationaryOccupants(rules, world, scratch, landing,
                                            entity, doors, occupants) == 0) {
                        const int parent = rules.parentOfMap(landing.map);
                        if (parent >= 0 && world.visible(rules, parent) &&
                            isParaboxLike(rules, world, parent) &&
                            scratch.final[parent].type == MoveType::Blocked) {
                            const AdvanceResult stepped =
                                advanceOutOfMap(landing.map, landingDirection);
                            if (stepped.kind == AdvanceKind::Blocked)
                                return false;
                            if (stepped.kind == AdvanceKind::Infinity) {
                                return oraclePlan(
                                    rules, world, scratch, entity,
                                    stepped.direction, base, orientation, false,
                                    stepped.sourceMap, doors, transferEntities,
                                    presses, out);
                            }
                            continue;
                        }
                    }
                }

                int count = stationaryOccupants(rules, world, scratch, landing,
                                                entity, doors, occupants);
                if (count > 1)
                    return false;

                const MoveType landingType =
                    viaPortal
                        ? MoveType::Passive
                        : moveTypeForConveyor(
                              conveyorEntry(rules, world, landing, moveDirection),
                              base);

                if (count == 0) {
                    out.plan = MovePlan{landing,
                                        landingType,
                                        static_cast<int8_t>(moveDirection),
                                        true,
                                        viaPortal,
                                        orientation.index,
                                        isPlayer};
                    out.pushedCount = 0;
                    return true;
                }

                const int occupant = occupants[0];
                if (rules.entities[static_cast<size_t>(occupant)].isSwitch) {
                    ++presses[occupant];
                    return false;
                }

                const bool blocked =
                    scratch.final[occupant].type == MoveType::Blocked;
                const bool container = isParaboxLike(rules, world, occupant);

                // 落点上的可移动实体优先推走；推不动时才进入容器。
                if (blocked && canMove(rules, world, occupant)) {
                    if (planPushChain(rules, world, scratch, occupant,
                                      moveDirection, entity, doors,
                                      transferEntities, presses, out)) {
                        out.plan = MovePlan{landing,
                                            landingType,
                                            static_cast<int8_t>(moveDirection),
                                            true,
                                            viaPortal,
                                            orientation.index,
                                            isPlayer};
                        return true;
                    }
                    if (!container)
                        return false;
                }

                if (container && blocked) {
                    const Direction innerDirection =
                        enterDirection(rules, occupant, moveDirection);
                    if (isPlayer) {
                        orientation =
                            enterOrientation(orientation, rules, occupant);
                    }
                    Cell nextLanding;
                    if (!entryLanding(rules, world, occupant, moveDirection,
                                      nextLanding)) {
                        return false;
                    }
                    if (conveyorEntry(rules, world, nextLanding,
                                      innerDirection) ==
                        ConveyorEntry::Blocked) {
                        return false;
                    }
                    direction = innerDirection;
                    landing = nextLanding;
                    entering = true;
                    allowBoundaryContinue = false;
                    viaPortal = false;
                    targetSlot = occupant;
                    continue;
                }

                return false;
            }

            return false;
        }

        /** 收集本轮可以穿过静止容器的进/出转移 */
        int collectTransfers(const RuleSet &rules, const World &world,
                             TurnScratch &scratch) {
            scratch.transferCount = 0;
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                if (((scratch.planned >> slot) & 1) == 0)
                    continue;
                const MovePlan &plan = scratch.attempted[slot];
                if (plan.direction < 0)
                    continue;
                if (((scratch.moved >> slot) & 1) != 0)
                    continue;

                const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
                const Direction direction = static_cast<Direction>(plan.direction);

                int box = -1;
                {
                    int occupants[kMaxEntities];
                    const int count = entitiesAt(rules, world, plan.cell, occupants,
                                                 kMaxEntities);
                    for (int i = 0; i < count; ++i) {
                        if (isParaboxLike(rules, world, occupants[i])) {
                            box = occupants[i];
                            break;
                        }
                    }
                }

                if (box >= 0 && scratch.final[box].type == MoveType::Blocked) {
                    Cell landing;
                    const Direction innerDirection =
                        enterDirection(rules, box, direction);
                    if (entryLanding(rules, world, box, direction, landing) &&
                        conveyorEntry(rules, world, landing, innerDirection) !=
                            ConveyorEntry::Blocked) {
                        Transfer &transfer = scratch.transfers[scratch.transferCount++];
                        transfer = Transfer{};
                        transfer.entity = slot;
                        transfer.kind = Transfer::Kind::Enter;
                        transfer.hasLanding = true;
                        transfer.landing = landing;
                        transfer.viaPortal = false;
                        transfer.box = box;
                        transfer.direction = innerDirection;
                        transfer.base = plan.type;
                        if (def.isPlayer) {
                            transfer.hasOrientation = true;
                            transfer.orientation =
                                enterOrientation(Orientation{world.orient[slot]},
                                                 rules, box)
                                    .index;
                        }
                    }
                    continue;
                }

                if (plan.viaPortal)
                    continue;

                const Cell &position = world.cell[slot];
                if (position.map < 0 || !rules.boundaryCell(position, direction)) {
                    continue;
                }
                const int parent = containerParent(rules, world, slot);
                if (parent < 0)
                    continue;
                // 父箱自己不能离开自己的空间
                if (parent == slot)
                    continue;
                if (scratch.final[parent].type != MoveType::Blocked)
                    continue;

                Transfer &transfer = scratch.transfers[scratch.transferCount++];
                transfer = Transfer{};
                transfer.entity = slot;
                transfer.parent = parent;
                transfer.direction = direction;
                transfer.base = plan.type;
                if (def.isPlayer) {
                    transfer.hasOrientation = true;
                    transfer.orientation =
                        exitOrientation(Orientation{world.orient[slot]}, rules, parent)
                            .index;
                }

                const ExitStepResult exit =
                    computeExitStep(rules, world, parent, direction);
                if (exit.kind == ExitStepResult::Kind::Blocked) {
                    --scratch.transferCount;
                    continue;
                }
                if (exit.kind == ExitStepResult::Kind::OutOfBounds) {
                    if (world.cell[parent].map == position.map) {
                        transfer.kind = Transfer::Kind::Infinity;
                    } else {
                        transfer.kind = Transfer::Kind::ExitOob;
                        transfer.oobMap = exit.oobMap;
                        transfer.hasLandingDirection = true;
                        transfer.landingDirection = exit.landingDirection;
                    }
                    continue;
                }
                if (conveyorEntry(rules, world, exit.landing,
                                  exit.landingDirection) ==
                    ConveyorEntry::Blocked) {
                    --scratch.transferCount;
                    continue;
                }
                transfer.kind = Transfer::Kind::Exit;
                transfer.hasLanding = true;
                transfer.landing = exit.landing;
                transfer.hasLandingDirection = true;
                transfer.landingDirection = exit.landingDirection;
                transfer.allowBoundaryContinue =
                    !exit.viaPortal && world.cell[parent].map != position.map;
                transfer.viaPortal = exit.viaPortal;
                if (exit.viaPortal)
                    transfer.base = MoveType::Passive;
            }
            return scratch.transferCount;
        }

        /**
         * 应用转移链：分「快照解析 -> 对称预仲裁 -> 提交」三阶段，消除对象声明顺序依赖。
         */
        void applyTransfers(const RuleSet &rules, const World &world,
                            TurnScratch &scratch, uint64_t doors,
                            uint8_t *presses) {
            std::memset(scratch.pushedByTransfer, 0,
                        static_cast<size_t>(rules.entityCount) *
                            sizeof(uint64_t));
            const int transferCount = scratch.transferCount;
            if (transferCount == 0)
                return;

            int byEntity[kMaxEntities];
            for (int slot = 0; slot < rules.entityCount; ++slot)
                byEntity[slot] = -1;
            uint64_t transferEntities = 0;
            for (int i = 0; i < transferCount; ++i) {
                const Transfer &transfer = scratch.transfers[i];
                byEntity[transfer.entity] = i;
                transferEntities |=
                    uint64_t{1} << static_cast<uint64_t>(transfer.entity);
            }

            // Phase 1: 在不改写 scratch.final、且仅将转移主体自身记入 moved 的快照下解析各链
            const uint64_t baseMoved = scratch.moved;
            const int baseMovedCount = scratch.movedCount;
            int baseMovedOrder[kMaxEntities];
            for (int i = 0; i < baseMovedCount; ++i)
                baseMovedOrder[i] = scratch.movedOrder[i];

            ChainOutcome staged[kMaxEntities];
            uint64_t stagedMask = 0;

            // -1 = 未知，0 = stay，1 = moved
            int8_t outcomes[kMaxEntities];
            for (int slot = 0; slot < rules.entityCount; ++slot)
                outcomes[slot] = -1;
            bool resolving[kMaxEntities] = {};

            const auto stageAttempted = [&](int entity) {
                const MovePlan &plan = scratch.attempted[entity];
                if (plan.direction < 0)
                    return false;
                if (blocksTerrain(rules, world, plan.cell))
                    return false;
                int occupants[kMaxEntities];
                if (stationaryOccupants(rules, world, scratch, plan.cell, entity,
                                        doors, occupants) > 0) {
                    return false;
                }
                staged[entity].plan = MovePlan{
                    plan.cell, plan.type, plan.direction, false, plan.viaPortal,
                    0, false};
                staged[entity].pushedCount = 0;
                stagedMask |= uint64_t{1} << static_cast<uint64_t>(entity);
                scratch.moved |= uint64_t{1} << static_cast<uint64_t>(entity);
                return true;
            };

            auto resolve = [&](auto &&self, int transferIndex) -> int {
                const Transfer &transfer = scratch.transfers[transferIndex];
                const int entity = transfer.entity;
                if (outcomes[entity] >= 0)
                    return outcomes[entity];
                if (resolving[entity])
                    return 0;
                resolving[entity] = true;

                const int dependency =
                    transfer.kind == Transfer::Kind::Enter ? transfer.box
                                                           : transfer.parent;
                if (dependency >= 0) {
                    const int dependencyTransfer = byEntity[dependency];
                    if (dependencyTransfer >= 0) {
                        const int outcome = self(self, dependencyTransfer);
                        if (outcome == 1) {
                            if (transfer.kind == Transfer::Kind::Enter) {
                                const int result =
                                    stageAttempted(entity) ? 1 : 0;
                                outcomes[entity] = static_cast<int8_t>(result);
                                resolving[entity] = false;
                                return result;
                            }
                            outcomes[entity] = 0;
                            resolving[entity] = false;
                            return 0;
                        }
                    }
                }

                if (transfer.hasLanding) {
                    int occupants[kMaxEntities];
                    const int count = entitiesAt(rules, world, transfer.landing,
                                                 occupants, kMaxEntities);
                    for (int i = 0; i < count; ++i) {
                        if (occupants[i] == entity)
                            continue;
                        const int occupantTransfer = byEntity[occupants[i]];
                        if (occupantTransfer >= 0)
                            self(self, occupantTransfer);
                    }
                }

                ChainOutcome result;
                if (!resolveTransferChain(rules, world, scratch, transfer, doors,
                                          transferEntities, presses, result)) {
                    outcomes[entity] = 0;
                    resolving[entity] = false;
                    return 0;
                }

                staged[entity] = result;
                stagedMask |= uint64_t{1} << static_cast<uint64_t>(entity);
                scratch.moved |= uint64_t{1} << static_cast<uint64_t>(entity);
                outcomes[entity] = 1;
                resolving[entity] = false;
                return 1;
            };

            for (int i = 0; i < transferCount; ++i)
                resolve(resolve, i);

            // 恢复 Phase 1 前的 moved 状态，准备 Phase 2/3
            scratch.moved = baseMoved;
            scratch.movedCount = baseMovedCount;
            for (int i = 0; i < baseMovedCount; ++i)
                scratch.movedOrder[i] = baseMovedOrder[i];

            // Phase 2a: 对落点相同的暂存转移按颜色规则对称仲裁，剔除输家与平局
            uint64_t dropMask = 0;
            for (int i = 0; i < transferCount; ++i) {
                const int entity = scratch.transfers[i].entity;
                if (((stagedMask >> entity) & 1) == 0)
                    continue;
                const MovePlan &plan = staged[entity].plan;
                const ArrivalKey myKey = arrivalKey(plan.type, plan.via);
                ArrivalKey top = myKey;
                int winnerCount = 0;
                for (int j = 0; j < transferCount; ++j) {
                    const int other = scratch.transfers[j].entity;
                    if (((stagedMask >> other) & 1) == 0)
                        continue;
                    if (!(staged[other].plan.cell == plan.cell))
                        continue;
                    const ArrivalKey otherKey =
                        arrivalKey(staged[other].plan.type,
                                   staged[other].plan.via);
                    if (otherKey > top) {
                        top = otherKey;
                        winnerCount = 1;
                    } else if (otherKey == top) {
                        ++winnerCount;
                    }
                }
                if (!(myKey == top) || winnerCount != 1) {
                    dropMask |= uint64_t{1} << static_cast<uint64_t>(entity);
                }
            }
            stagedMask &= ~dropMask;

            // Phase 2b: 若多个存活转移争抢推动同一个箱子，全部作废
            uint8_t pushClaims[kMaxEntities] = {};
            for (int i = 0; i < transferCount; ++i) {
                const int entity = scratch.transfers[i].entity;
                if (((stagedMask >> entity) & 1) == 0)
                    continue;
                for (int k = 0; k < staged[entity].pushedCount; ++k) {
                    ++pushClaims[staged[entity].pushed[k].entity];
                }
            }
            uint64_t contestedDrop = 0;
            for (int i = 0; i < transferCount; ++i) {
                const int entity = scratch.transfers[i].entity;
                if (((stagedMask >> entity) & 1) == 0)
                    continue;
                for (int k = 0; k < staged[entity].pushedCount; ++k) {
                    if (pushClaims[staged[entity].pushed[k].entity] >= 2) {
                        contestedDrop |=
                            uint64_t{1} << static_cast<uint64_t>(entity);
                        break;
                    }
                }
            }
            stagedMask &= ~contestedDrop;

            // Phase 3: 提交所有存活转移与附属推箱链
            for (int i = 0; i < transferCount; ++i) {
                const int entity = scratch.transfers[i].entity;
                if (((stagedMask >> entity) & 1) == 0)
                    continue;
                const ChainOutcome &result = staged[entity];
                uint64_t pushedMask = 0;
                for (int k = 0; k < result.pushedCount; ++k) {
                    scratch.final[result.pushed[k].entity] =
                        result.pushed[k].plan;
                    addMoved(scratch, result.pushed[k].entity);
                    pushedMask |=
                        uint64_t{1}
                        << static_cast<uint64_t>(result.pushed[k].entity);
                }
                scratch.pushedByTransfer[entity] = pushedMask;
                scratch.final[entity] = result.plan;
                addMoved(scratch, entity);
            }
        }

        /** 转移结算后，重试所有仍被挡住的 attempted 移动（含转移推箱链级联回滚） */
        void retryBlockedMoves(const RuleSet &rules, const World &world,
                               TurnScratch &scratch, uint64_t doors) {
            uint64_t tried = 0;
            bool changed = true;

            while (changed) {
                changed = false;

                for (int slot = 0; slot < rules.entityCount; ++slot) {
                    if (((scratch.planned >> slot) & 1) == 0)
                        continue;
                    if (((scratch.moved >> slot) & 1) != 0)
                        continue;
                    if (((tried >> slot) & 1) != 0)
                        continue;
                    const MovePlan &plan = scratch.attempted[slot];
                    if (plan.direction < 0)
                        continue;
                    if (blocksTerrain(rules, world, plan.cell))
                        continue;
                    int occupants[kMaxEntities];
                    if (stationaryOccupants(rules, world, scratch, plan.cell, slot,
                                            doors, occupants) > 0) {
                        continue;
                    }

                    scratch.final[slot] = MovePlan{plan.cell,
                                                   plan.type,
                                                   plan.direction,
                                                   false,
                                                   plan.viaPortal,
                                                   0,
                                                   false};
                    addMoved(scratch, slot);
                    changed = true;
                }

                if (!changed)
                    break;

                const uint64_t before = scratch.moved;
                arbitrateArrivals(rules, world, scratch, doors, true);
                tried |= before & ~scratch.moved;
            }
        }

        /** 把仲裁后的末位置提交为新状态 */
        void commit(const RuleSet &rules, World &world, const TurnScratch &scratch) {
            for (int i = 0; i < scratch.movedCount; ++i) {
                const int slot = scratch.movedOrder[i];
                if (((scratch.moved >> slot) & 1) == 0)
                    continue;
                if (((world.alive >> slot) & 1) == 0)
                    continue;
                const MovePlan &plan = scratch.final[slot];
                world.cell[slot] = plan.cell;
                if (plan.hasOrientation)
                    world.orient[slot] = plan.orientation;
            }
            world.syncLatchedKeys(rules);
        }

        void applySwitchToggles(const RuleSet &rules, World &world, uint64_t toggles) {
            if (toggles == 0)
                return;
            for (int slot : rules.switchSlots) {
                if (((toggles >> slot) & 1) != 0) {
                    world.latch ^= uint64_t{1} << static_cast<uint64_t>(slot);
                }
            }
        }

    } // namespace

    TurnResult runTurn(const RuleSet &rules, World &world, Direction input,
                       TurnScratch &scratch, FrameObserver *observer) {
        Momentum *momentums = scratch.momentums;
        seedMomentums(rules, world, input, momentums);

        TurnResult result;
        scratch.seenFrames.clear();
        scratch.hasLastFrame = false;
        scratch.lastUnsolvedFrame = -1;

        const auto detectLoopWin = [&]() {
            if (!scratch.trackLoopWin)
                return;
            if (!hasRealCycle(result))
                return;
            // 循环内所有帧都必须满足非 loop 条件；lastUnsolvedFrame
            // 在 loopFrom 之前才说明环内没有失败帧
            if (scratch.lastUnsolvedFrame < result.loopFrom)
                result.loopSolved = true;
        };

        const auto pushFrame = [&]() {
            const Key key = packKey(rules, world);
            for (const auto &[previous, index] : scratch.seenFrames) {
                if (previous == key) {
                    result.loopFrom = index;
                    detectLoopWin();
                    return true;
                }
            }
            const int frameIndex = result.frames;
            scratch.seenFrames.emplace_back(key, frameIndex);
            ++result.frames;
            scratch.lastFrame = world;
            scratch.hasLastFrame = true;
            if (scratch.trackLoopWin && !isSolvedExceptLoop(rules, world))
                scratch.lastUnsolvedFrame = frameIndex;
            if (observer != nullptr)
                (*observer)(world);
            return false;
        };

        const auto finish = [&]() {
            if (scratch.hasLastFrame)
                world = scratch.lastFrame;
            return result;
        };

        while (true) {
            // 每轮循环开始时推导关联状态并处理关门切开
            uint64_t doors = 0;
            if (rules.hasDoors) {
                while (true) {
                    uint64_t open = 0;
                    if (!cutClosedDoors(rules, world, &open)) {
                        doors = open;
                        break;
                    }
                    for (int slot : rules.dynamicSlots) {
                        if (((world.alive >> slot) & 1) == 0)
                            momentums[slot].reset();
                    }
                    if (pushFrame())
                        return finish();
                }
            }

            // 新动量产生与预处理：从初动量源铺出动量链，仲裁后再决定传递到哪
            resolveMomentumChains(rules, world, momentums, scratch.chain);
            if (!hasMomentum(rules, momentums))
                return finish();

            // 开关状态：动量链仲裁后先统计直接/跨传送门挤压，转移落点挤压会在 applyTransfers 中追加
            uint8_t switchPresses[kMaxEntities] = {};
            if (rules.hasSwitches) {
                collectSwitchPresses(rules, world, scratch, switchPresses);
            }

            // 应用动量：求出末位置并处理落点冲突
            planMoves(rules, world, scratch);
            std::memcpy(scratch.attempted, scratch.final,
                        static_cast<size_t>(rules.entityCount) *
                            sizeof(MovePlan));
            arbitrateArrivals(rules, world, scratch, doors);

            // 只对最终 blocked 的容器处理进/出
            if (rules.hasContainers) {
                collectTransfers(rules, world, scratch);
                applyTransfers(rules, world, scratch, doors, switchPresses);
            }

            // 转移落点可能与普通移动或其它转移抢格；用同一套颜色规则再仲裁一次，
            // 转移主体落败时同步回滚其附属推箱链
            arbitrateArrivals(rules, world, scratch, doors, true);

            // 转移后统一重试被挡的 attempted 移动
            retryBlockedMoves(rules, world, scratch, doors);

            commit(rules, world, scratch);
            if (rules.hasSwitches) {
                const uint64_t toggles =
                    switchTogglesFromPresses(rules, switchPresses);
                applySwitchToggles(rules, world, toggles);
            }

            if (pushFrame())
                return finish();
            resetMomentums(rules, world, momentums);
        }
    }

} // namespace parallel
