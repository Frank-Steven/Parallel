// SPDX-License-Identifier: MIT

#include "engine/momentum-chain.h"

#include <cstring>
#include <stdexcept>
#include <string>

namespace parallel {

    namespace {

        bool insideMap(const RuleSet &rules, const Cell &cell) {
            if (cell.map < 0 ||
                cell.map >= static_cast<int>(rules.maps.size())) {
                return false;
            }
            const MapInfo &map = rules.maps[static_cast<size_t>(cell.map)];
            return cell.x >= 0 && cell.y >= 0 && cell.x < map.width &&
                   cell.y < map.height;
        }

        bool occupiesSlot(const RuleSet &rules, const World &world,
                          uint64_t doors, int slot) {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if (def.isDoor)
                return ((doors >> slot) & 1) == 0;
            return blocksCell(rules, world, slot);
        }

        bool hasOtherBlockingAt(const RuleSet &rules, const World &world,
                                uint64_t doors, const Cell &cell, int self) {
            int occupants[kMaxEntities];
            const int count =
                entitiesAt(rules, world, cell, occupants, kMaxEntities);
            for (int i = 0; i < count; ++i) {
                const int slot = occupants[i];
                if (slot == self)
                    continue;
                if (occupiesSlot(rules, world, doors, slot))
                    return true;
            }
            return false;
        }

        int openContainerAt(const RuleSet &rules, const World &world,
                            const Cell &cell, uint64_t openContainers) {
            if (openContainers == 0)
                return -1;
            int occupants[kMaxEntities];
            const int count =
                entitiesAt(rules, world, cell, occupants, kMaxEntities);
            for (int i = 0; i < count; ++i) {
                const int slot = occupants[i];
                if (((openContainers >> slot) & 1) != 0)
                    return slot;
            }
            return -1;
        }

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

        UnifiedStep resolveOracleLanding(const RuleSet &rules,
                                         const World &world, const Cell &origin,
                                         int sourceMap, bool epsilon,
                                         Direction moveDir, bool isPlayer,
                                         Orientation orientation,
                                         bool passedPortal) {
            UnifiedStep blocked;
            blocked.cell = origin;
            blocked.direction = moveDir;
            blocked.viaParabox = true;
            blocked.passedPortal = passedPortal;
            blocked.blocked = true;

            const int oracleMap = rules.oracleOf(sourceMap, epsilon);
            if (oracleMap < 0)
                return blocked;
            Cell spawn = oracleSpawn(epsilon, moveDir);
            spawn.map = static_cast<int16_t>(oracleMap);

            const ConveyorEntry conv =
                conveyorEntry(rules, world, spawn, moveDir);
            if (blocksTerrain(rules, world, spawn) ||
                conv == ConveyorEntry::Blocked) {
                return blocked;
            }
            if (spawn == origin)
                return blocked;

            UnifiedStep result;
            result.cell = spawn;
            result.direction = moveDir;
            result.viaParabox = true;
            result.viaPortal = false;
            result.passedPortal = passedPortal;
            result.conveyor = conv;
            result.hasOrientation = isPlayer;
            result.orientation = orientation.index;
            result.blocked = false;
            return result;
        }

        int firstMover(const RuleSet &rules, const World &world,
                       const Cell &cell, uint64_t openContainers) {
            int occupants[kMaxEntities];
            const int count =
                entitiesAt(rules, world, cell, occupants, kMaxEntities);
            for (int i = 0; i < count; ++i) {
                const int slot = occupants[i];
                if (((openContainers >> slot) & 1) != 0)
                    continue;
                if (canMove(rules, world, slot) &&
                    acceptsMomentum(rules, world, slot)) {
                    return slot;
                }
            }
            return -1;
        }

        Chain walkChain(const RuleSet &rules, const World &world,
                        ChainScratch &scratch, int start, Direction direction,
                        MoveType type, MoveType nextType,
                        uint64_t openContainers, uint64_t doors) {
            const int begin = scratch.memberCount;
            bool visited[kMaxEntities * kDirectionCount] = {};

            int entity = start;
            Direction heading = direction;
            MoveType memberType = type;
            MoveType passType = nextType;
            bool viaParabox = false;

            while (entity >= 0) {
                const int key = entity * kDirectionCount +
                                static_cast<int>(heading);
                if (visited[key])
                    break;
                visited[key] = true;

                if (scratch.memberCount >= kMaxChainMembers) {
                    throw std::runtime_error(
                        "动量链成员数超过上限 " +
                        std::to_string(kMaxChainMembers));
                }

                const UnifiedStep step = stepUnified(
                    rules, world, entity, world.cell[entity], heading,
                    Orientation{world.orient[entity]}, openContainers, doors);

                scratch.members[scratch.memberCount++] =
                    ChainMember{static_cast<int16_t>(entity),
                                static_cast<uint8_t>(heading),
                                static_cast<uint8_t>(memberType),
                                viaParabox,
                                step.viaParabox};

                if (step.blocked)
                    break;

                const int neighbor =
                    firstMover(rules, world, step.cell, openContainers);
                if (neighbor < 0)
                    break;
                entity = neighbor;
                heading = step.direction;
                viaParabox = viaParabox || step.viaParabox;
                if (step.passedPortal || step.viaPortal) {
                    memberType = MoveType::Passive;
                    passType = MoveType::Passive;
                } else {
                    memberType = passType;
                }
            }

            return Chain{begin, scratch.memberCount};
        }

        void arbitrate(Momentum &on, int given) {
            if (on.has(Direction::North) && on.has(Direction::South)) {
                on.remove(Direction::North);
                on.remove(Direction::South);
            }
            if (on.has(Direction::East) && on.has(Direction::West)) {
                on.remove(Direction::East);
                on.remove(Direction::West);
            }
            if (given >= 0 && on.has(static_cast<Direction>(given))) {
                on.remove(rotateDirectionCW(static_cast<Direction>(given)));
                on.remove(rotateDirectionCCW(static_cast<Direction>(given)));
            }
            if (on.count() >= 2)
                on.clear();
        }

        void runSynchronousWavefront(const RuleSet &rules,
                                     const Momentum *momentums,
                                     ChainScratch &scratch) {
            const int chainCount = scratch.chainCount;
            for (int entity = 0; entity < rules.entityCount; ++entity) {
                scratch.tokenHead[entity] = -1;
                scratch.on[entity].clear();
            }
            scratch.tokenCount = 0;
            scratch.sentEdgeCount = 0;

            for (int index = 0; index < chainCount; ++index) {
                scratch.nextIndex[index] = 0;
            }

            const auto contributionsAt = [&](int entity) {
                Momentum on;
                for (int token = scratch.tokenHead[entity]; token != -1;
                     token = scratch.tokens[token].next) {
                    const ChainScratch::Token &entry = scratch.tokens[token];
                    const Direction direction =
                        static_cast<Direction>(entry.direction);
                    const MoveType type = static_cast<MoveType>(entry.type);
                    if (!on.has(direction)) {
                        on.set(direction, type, entry.viaParabox);
                    } else {
                        const ArrivalKey cur = arrivalKey(
                            on.at(direction), on.hasVia(direction));
                        const ArrivalKey cand =
                            arrivalKey(type, entry.viaParabox);
                        if (cand > cur) {
                            on.set(direction, type, entry.viaParabox);
                        }
                    }
                }
                return on;
            };

            int toDeliver[kMaxChains];
            while (true) {
                int deliverCount = 0;

                for (int chainIndex = 0; chainIndex < chainCount; ++chainIndex) {
                    const int idx = scratch.nextIndex[chainIndex];
                    const Chain &chain = scratch.chains[chainIndex];
                    const int length = chain.end - chain.begin;
                    if (idx >= length)
                        continue;
                    if (idx == 0) {
                        toDeliver[deliverCount++] = chainIndex;
                        continue;
                    }
                    const int prevGlobal = chain.begin + idx - 1;
                    const ChainMember &prev = scratch.members[prevGlobal];
                    const Momentum &prevOn = scratch.on[prev.entity];
                    if (prevOn.has(static_cast<Direction>(prev.direction)) &&
                        !scratch.disabled[prevGlobal]) {
                        toDeliver[deliverCount++] = chainIndex;
                    }
                }

                if (deliverCount == 0)
                    break;

                uint64_t touchedMask = 0;
                int touchedList[kMaxEntities];
                int touchedCount = 0;

                for (int i = 0; i < deliverCount; ++i) {
                    const int chainIndex = toDeliver[i];
                    const int idx = scratch.nextIndex[chainIndex];
                    const Chain &chain = scratch.chains[chainIndex];
                    if (idx > 0) {
                        if (scratch.sentEdgeCount >= kMaxChainMembers) {
                            throw std::runtime_error(
                                "动量链边数超过上限 " +
                                std::to_string(kMaxChainMembers));
                        }
                        scratch.sentEdges[scratch.sentEdgeCount++] =
                            ChainScratch::SentEdge{
                                static_cast<uint16_t>(chainIndex),
                                static_cast<uint16_t>(idx - 1)};
                    }
                    const ChainMember &member =
                        scratch.members[chain.begin + idx];
                    const int entity = member.entity;
                    if (scratch.tokenCount >= kMaxChainMembers) {
                        throw std::runtime_error(
                            "动量链投递数超过上限 " +
                            std::to_string(kMaxChainMembers));
                    }
                    scratch.tokens[scratch.tokenCount] = ChainScratch::Token{
                        static_cast<uint16_t>(chainIndex),
                        static_cast<uint16_t>(idx), member.direction,
                        member.type, member.viaParabox,
                        scratch.tokenHead[entity]};
                    scratch.tokenHead[entity] =
                        static_cast<int16_t>(scratch.tokenCount);
                    ++scratch.tokenCount;

                    const uint64_t bit =
                        uint64_t{1} << static_cast<uint64_t>(entity);
                    if ((touchedMask & bit) == 0) {
                        touchedMask |= bit;
                        touchedList[touchedCount++] = entity;
                    }
                    scratch.nextIndex[chainIndex] =
                        static_cast<uint16_t>(idx + 1);
                }

                for (int i = 0; i < touchedCount; ++i) {
                    const int entity = touchedList[i];
                    Momentum on = contributionsAt(entity);
                    arbitrate(on, momentums[entity].given);
                    scratch.on[entity] = on;
                }
            }
        }

    } // namespace

    ConveyorEntry conveyorEntry(const RuleSet &rules, const World &world,
                                const Cell &cell, Direction direction) {
        if (!rules.hasConveyors)
            return ConveyorEntry::None;
        const int conveyorSlot = conveyorAt(rules, world, cell);
        if (conveyorSlot < 0)
            return ConveyorEntry::None;
        const EntityDef &conveyor =
            rules.entities[static_cast<size_t>(conveyorSlot)];
        if (direction == opposite(conveyor.exit))
            return ConveyorEntry::Blocked;
        if (direction == opposite(conveyor.entrance))
            return ConveyorEntry::Passive;
        return ConveyorEntry::Insert;
    }

    PortalStep stepPortal(const RuleSet &rules, const Cell &from,
                          Direction direction) {
        const Cell target = stepCell(from, direction);
        const int link = rules.hasPortals ? rules.portalExit(target, direction)
                                          : -1;
        if (link >= 0) {
            const PortalLink &portal =
                rules.portalLinks[static_cast<size_t>(link)];
            const Direction exitDirection = portal.toNormal;
            Cell landing{static_cast<int16_t>(portal.toMap),
                         static_cast<int16_t>(portal.toX),
                         static_cast<int16_t>(portal.toY)};
            landing = stepCell(landing, exitDirection);
            return PortalStep{landing, exitDirection, true};
        }
        return PortalStep{target, direction, false};
    }

    EdgeStep stepEdge(const RuleSet &rules, const World &world,
                      const Cell &from, Direction direction) {
        const PortalStep stepped = stepPortal(rules, from, direction);
        const ConveyorEntry entering =
            conveyorEntry(rules, world, stepped.cell, stepped.direction);
        const bool blocked = entering == ConveyorEntry::Blocked ||
                             blocksTerrain(rules, world, stepped.cell);
        return EdgeStep{stepped.cell, stepped.direction, stepped.viaPortal,
                        entering, blocked};
    }

    bool canStaticEnter(const RuleSet &rules, const World &world, int boxSlot,
                        Direction moveDir, const Cell &origin) {
        Cell landing;
        if (!entryLanding(rules, world, boxSlot, moveDir, landing))
            return false;
        const Direction innerDir = enterDirection(rules, boxSlot, moveDir);
        if (conveyorEntry(rules, world, landing, innerDir) ==
            ConveyorEntry::Blocked) {
            return false;
        }
        if (landing == origin)
            return false;
        return true;
    }

    bool canStaticExit(const RuleSet &rules, const World &world, int entity,
                       int parentSlot, Direction outwardDir, const Cell &origin,
                       int fromMap) {
        if (parentSlot == entity)
            return false;
        const ExitStepResult exit =
            computeExitStep(rules, world, parentSlot, outwardDir);
        if (exit.kind == ExitStepResult::Kind::Blocked)
            return false;
        if (exit.kind == ExitStepResult::Kind::OutOfBounds) {
            if (world.cell[parentSlot].map == fromMap) {
                const int oracleMap = rules.oracleOf(fromMap, false);
                if (oracleMap < 0)
                    return false;
                Cell spawn = oracleSpawn(false, outwardDir);
                spawn.map = static_cast<int16_t>(oracleMap);
                if (blocksTerrain(rules, world, spawn) ||
                    conveyorEntry(rules, world, spawn, outwardDir) ==
                        ConveyorEntry::Blocked) {
                    return false;
                }
                return !(spawn == origin);
            }
            const int outerParent = rules.parentOfMap(exit.oobMap);
            if (outerParent < 0 || outerParent == entity)
                return false;
            return isParaboxLike(rules, world, outerParent);
        }
        if (conveyorEntry(rules, world, exit.landing, exit.landingDirection) ==
            ConveyorEntry::Blocked) {
            return false;
        }
        if (world.cell[parentSlot].map == fromMap && exit.landing == origin)
            return false;
        return true;
    }

    UnifiedStep stepUnified(const RuleSet &rules, const World &world,
                            int entity, const Cell &from, Direction direction,
                            Orientation orientation, uint64_t openContainers,
                            uint64_t doors) {
        const bool isPlayer =
            rules.entities[static_cast<size_t>(entity)].isPlayer;

        const auto blockedResult = [&](int16_t blockedParent = -1) {
            UnifiedStep step;
            step.cell = from;
            step.direction = direction;
            step.blocked = true;
            step.blockedByParent = blockedParent;
            return step;
        };

        const PortalStep portal = stepPortal(rules, from, direction);

        enum class Action : uint8_t { None, Enter, Exit };
        Action action = Action::None;
        bool hasLanding = false;
        Cell landing;
        Direction curDirection = direction;
        Direction landingDirection = direction;
        Orientation curOrientation = orientation;
        bool curViaPortal = false;
        bool passedPortal = false;
        bool allowBoundaryContinue = false;
        int targetSlot = -1;
        uint8_t oobVisited[kMaxMaps] = {};
        int pendingExitOobMap = -1;

        if (portal.viaPortal) {
            const ConveyorEntry conv =
                conveyorEntry(rules, world, portal.cell, portal.direction);
            if (conv == ConveyorEntry::Blocked ||
                blocksTerrain(rules, world, portal.cell)) {
                return blockedResult();
            }
            const int box =
                openContainerAt(rules, world, portal.cell, openContainers);
            if (box < 0) {
                UnifiedStep res;
                res.cell = portal.cell;
                res.direction = portal.direction;
                res.viaParabox = false;
                res.viaPortal = true;
                res.passedPortal = true;
                res.conveyor = conv;
                res.hasOrientation = isPlayer;
                res.orientation = orientation.index;
                res.blocked = false;
                return res;
            }
            const Direction innerDir =
                enterDirection(rules, box, portal.direction);
            Cell nextLanding;
            if (!entryLanding(rules, world, box, portal.direction,
                              nextLanding) ||
                conveyorEntry(rules, world, nextLanding, innerDir) ==
                    ConveyorEntry::Blocked) {
                return blockedResult();
            }
            action = Action::Enter;
            hasLanding = true;
            landing = nextLanding;
            curDirection = innerDir;
            landingDirection = innerDir;
            if (isPlayer)
                curOrientation = enterOrientation(curOrientation, rules, box);
            curViaPortal = false;
            passedPortal = true;
            allowBoundaryContinue = false;
            targetSlot = box;
        } else if (rules.boundaryCell(from, direction)) {
            const int parent = containerParent(rules, world, entity);
            if (parent < 0 || parent == entity)
                return blockedResult();
            if (((openContainers >> parent) & 1) == 0) {
                if (canStaticExit(rules, world, entity, parent, direction, from,
                                  from.map)) {
                    return blockedResult(static_cast<int16_t>(parent));
                }
                return blockedResult();
            }
            if (isPlayer)
                curOrientation = exitOrientation(curOrientation, rules, parent);
            const ExitStepResult exit =
                computeExitStep(rules, world, parent, direction);
            if (exit.kind == ExitStepResult::Kind::Blocked)
                return blockedResult();
            if (exit.kind == ExitStepResult::Kind::OutOfBounds) {
                if (world.cell[parent].map == from.map) {
                    return resolveOracleLanding(rules, world, from, from.map,
                                                false, direction, isPlayer,
                                                curOrientation, false);
                }
                if (from.map >= 0 && from.map < kMaxMaps) {
                    oobVisited[from.map] |=
                        static_cast<uint8_t>(1u << static_cast<uint8_t>(direction));
                }
                action = Action::Exit;
                pendingExitOobMap = exit.oobMap;
                landingDirection = exit.landingDirection;
                targetSlot = parent;
            } else {
                if (conveyorEntry(rules, world, exit.landing,
                                  exit.landingDirection) ==
                    ConveyorEntry::Blocked) {
                    return blockedResult();
                }
                action = Action::Exit;
                hasLanding = true;
                landing = exit.landing;
                curDirection =
                    exit.viaPortal ? exit.landingDirection : direction;
                landingDirection = exit.landingDirection;
                curViaPortal = exit.viaPortal;
                if (exit.viaPortal)
                    passedPortal = true;
                allowBoundaryContinue =
                    !exit.viaPortal && world.cell[parent].map != from.map;
                targetSlot = parent;
            }
        } else {
            const ConveyorEntry conv =
                conveyorEntry(rules, world, portal.cell, direction);
            if (conv == ConveyorEntry::Blocked ||
                blocksTerrain(rules, world, portal.cell)) {
                return blockedResult();
            }
            const int box =
                openContainerAt(rules, world, portal.cell, openContainers);
            if (box < 0) {
                UnifiedStep res;
                res.cell = portal.cell;
                res.direction = direction;
                res.viaParabox = false;
                res.viaPortal = false;
                res.passedPortal = false;
                res.conveyor = conv;
                res.hasOrientation = isPlayer;
                res.orientation = orientation.index;
                res.blocked = false;
                return res;
            }
            const Direction innerDir = enterDirection(rules, box, direction);
            Cell nextLanding;
            if (!entryLanding(rules, world, box, direction, nextLanding) ||
                conveyorEntry(rules, world, nextLanding, innerDir) ==
                    ConveyorEntry::Blocked) {
                return blockedResult();
            }
            action = Action::Enter;
            hasLanding = true;
            landing = nextLanding;
            curDirection = innerDir;
            landingDirection = innerDir;
            if (isPlayer)
                curOrientation = enterOrientation(curOrientation, rules, box);
            curViaPortal = false;
            allowBoundaryContinue = false;
            targetSlot = box;
        }

        enum class AdvanceKind : uint8_t { Landing, Blocked, NeedParent, Infinity };
        struct AdvanceResult {
            AdvanceKind kind = AdvanceKind::Blocked;
            int parent = -1;
            int sourceMap = -1;
            Direction direction = Direction::North;
        };

        const auto advanceOutOfMap = [&](int fromMap, Direction outwardDir) {
            int mapId = fromMap;
            Direction outward = outwardDir;
            while (true) {
                const int parent = rules.parentOfMap(mapId);
                if (parent < 0 || !isParaboxLike(rules, world, parent) ||
                    parent == entity) {
                    return AdvanceResult{AdvanceKind::Blocked, -1, -1, outward};
                }
                if (((openContainers >> parent) & 1) == 0) {
                    if (canStaticExit(rules, world, entity, parent, outward,
                                      from, mapId)) {
                        return AdvanceResult{AdvanceKind::NeedParent, parent,
                                             -1, outward};
                    }
                    return AdvanceResult{AdvanceKind::Blocked, -1, -1, outward};
                }
                const ExitStepResult exit =
                    computeExitStep(rules, world, parent, outward);
                if (exit.kind == ExitStepResult::Kind::Blocked)
                    return AdvanceResult{AdvanceKind::Blocked, -1, -1, outward};
                if (exit.kind == ExitStepResult::Kind::OutOfBounds) {
                    if (world.cell[parent].map == mapId) {
                        return AdvanceResult{AdvanceKind::Infinity, -1, mapId,
                                             outward};
                    }
                    const uint8_t dirBit = static_cast<uint8_t>(
                        1u << static_cast<uint8_t>(outward));
                    if (mapId >= 0 && mapId < kMaxMaps &&
                        (oobVisited[mapId] & dirBit) != 0) {
                        return AdvanceResult{AdvanceKind::Infinity, -1, mapId,
                                             outward};
                    }
                    if (mapId >= 0 && mapId < kMaxMaps)
                        oobVisited[mapId] |= dirBit;
                    if (isPlayer) {
                        curOrientation =
                            exitOrientation(curOrientation, rules, parent);
                    }
                    targetSlot = parent;
                    mapId = exit.oobMap;
                    outward = exit.landingDirection;
                    continue;
                }
                if (conveyorEntry(rules, world, exit.landing,
                                  exit.landingDirection) ==
                    ConveyorEntry::Blocked) {
                    return AdvanceResult{AdvanceKind::Blocked, -1, -1, outward};
                }
                if (isPlayer) {
                    curOrientation =
                        exitOrientation(curOrientation, rules, parent);
                }
                curViaPortal = exit.viaPortal;
                if (exit.viaPortal)
                    passedPortal = true;
                curDirection = exit.viaPortal ? exit.landingDirection : outward;
                hasLanding = true;
                landing = exit.landing;
                landingDirection = exit.landingDirection;
                allowBoundaryContinue =
                    !exit.viaPortal && world.cell[parent].map != mapId;
                targetSlot = parent;
                return AdvanceResult{AdvanceKind::Landing, -1, -1, outward};
            }
        };

        if (pendingExitOobMap >= 0) {
            const AdvanceResult stepped =
                advanceOutOfMap(pendingExitOobMap, landingDirection);
            if (stepped.kind == AdvanceKind::Blocked)
                return blockedResult();
            if (stepped.kind == AdvanceKind::NeedParent)
                return blockedResult(static_cast<int16_t>(stepped.parent));
            if (stepped.kind == AdvanceKind::Infinity) {
                return resolveOracleLanding(rules, world, from,
                                            stepped.sourceMap, false,
                                            stepped.direction, isPlayer,
                                            curOrientation, passedPortal);
            }
        }

        struct VisitKey {
            uint8_t action;
            int16_t map;
            int16_t x;
            int16_t y;
            uint8_t dir;
            uint8_t orient;
            int16_t target;

            bool operator==(const VisitKey &other) const {
                return action == other.action && map == other.map &&
                       x == other.x && y == other.y && dir == other.dir &&
                       orient == other.orient && target == other.target;
            }
        };
        constexpr int kMaxVisits = 512;
        VisitKey visited[kMaxVisits];
        int visitedCount = 0;
        int16_t touchedBoundaryParent = -1;

        while (hasLanding && action != Action::None) {
            const Direction moveDir =
                action == Action::Enter ? curDirection : landingDirection;
            const VisitKey key{static_cast<uint8_t>(action),
                               landing.map,
                               landing.x,
                               landing.y,
                               static_cast<uint8_t>(moveDir),
                               curOrientation.index,
                               static_cast<int16_t>(targetSlot)};
            bool seen = false;
            for (int i = 0; i < visitedCount; ++i) {
                if (visited[i] == key) {
                    seen = true;
                    break;
                }
            }
            if (seen) {
                return resolveOracleLanding(rules, world, from, landing.map,
                                            action == Action::Enter, moveDir,
                                            isPlayer, curOrientation,
                                            passedPortal);
            }
            if (visitedCount >= kMaxVisits)
                return blockedResult();
            visited[visitedCount++] = key;

            if (action == Action::Exit && allowBoundaryContinue) {
                if (rules.boundaryCell(landing, landingDirection) &&
                    !hasOtherBlockingAt(rules, world, doors, landing, entity)) {
                    const int outerParent = rules.parentOfMap(landing.map);
                    if (outerParent >= 0 &&
                        isParaboxLike(rules, world, outerParent)) {
                        if (outerParent == entity)
                            return blockedResult();
                        if (((openContainers >> outerParent) & 1) != 0) {
                            const AdvanceResult stepped = advanceOutOfMap(
                                landing.map, landingDirection);
                            if (stepped.kind == AdvanceKind::Blocked)
                                return blockedResult();
                            if (stepped.kind == AdvanceKind::NeedParent) {
                                return blockedResult(
                                    static_cast<int16_t>(stepped.parent));
                            }
                            if (stepped.kind == AdvanceKind::Infinity) {
                                return resolveOracleLanding(
                                    rules, world, from, stepped.sourceMap,
                                    false, stepped.direction, isPlayer,
                                    curOrientation, passedPortal);
                            }
                            continue;
                        }
                        if (canStaticExit(rules, world, entity, outerParent,
                                          landingDirection, from,
                                          landing.map)) {
                            touchedBoundaryParent =
                                static_cast<int16_t>(outerParent);
                        }
                    }
                }
            }

            const int nextBox =
                openContainerAt(rules, world, landing, openContainers);
            if (nextBox >= 0) {
                const Direction innerDir =
                    enterDirection(rules, nextBox, moveDir);
                if (isPlayer) {
                    curOrientation =
                        enterOrientation(curOrientation, rules, nextBox);
                }
                Cell nextLanding;
                if (!entryLanding(rules, world, nextBox, moveDir,
                                  nextLanding) ||
                    conveyorEntry(rules, world, nextLanding, innerDir) ==
                        ConveyorEntry::Blocked) {
                    return blockedResult();
                }
                curDirection = innerDir;
                landingDirection = innerDir;
                landing = nextLanding;
                action = Action::Enter;
                allowBoundaryContinue = false;
                curViaPortal = false;
                targetSlot = nextBox;
                touchedBoundaryParent = -1;
                continue;
            }

            // 原地自落严格判为受阻
            if (landing == from)
                return blockedResult();

            const ConveyorEntry conv =
                conveyorEntry(rules, world, landing, moveDir);
            if (conv == ConveyorEntry::Blocked)
                return blockedResult();

            UnifiedStep res;
            res.cell = landing;
            res.direction = moveDir;
            res.viaParabox = true;
            res.viaPortal = curViaPortal;
            res.passedPortal = passedPortal;
            res.conveyor = conv;
            res.hasOrientation = isPlayer;
            res.orientation = curOrientation.index;
            res.blocked = false;
            res.touchedBoundaryParent = touchedBoundaryParent;
            return res;
        }

        return blockedResult();
    }

    void seedMomentums(const RuleSet &rules, const World &world, Direction input,
                       Momentum *momentums) {
        for (int slot : rules.dynamicSlots) {
            Momentum &momentum = momentums[slot];
            momentum.reset();
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if (def.isPlayer && world.visible(rules, slot)) {
                momentum.given = static_cast<int8_t>(applyOrientation(
                    Orientation{world.orient[slot]}, input));
            }
        }
    }

    void resetMomentums(const RuleSet &rules, const World &world,
                        Momentum *momentums) {
        (void)world;
        for (int slot : rules.dynamicSlots)
            momentums[slot].reset();
    }

    bool hasMomentum(const RuleSet &rules, const Momentum *momentums) {
        for (int slot : rules.dynamicSlots) {
            if (momentums[slot].given >= 0 || momentums[slot].count() > 0) {
                return true;
            }
        }
        return false;
    }

    void buildMomentumChains(const RuleSet &rules, const World &world,
                             const Momentum *momentums, uint64_t openContainers,
                             uint64_t doors, ChainScratch &scratch) {
        scratch.chainCount = 0;
        scratch.memberCount = 0;

        for (int slot : rules.dynamicSlots) {
            if (momentums[slot].given < 0)
                continue;
            if (((openContainers >> slot) & 1) != 0)
                continue;
            if (!acceptsMomentum(rules, world, slot))
                continue;
            if (scratch.chainCount >= kMaxChains) {
                throw std::runtime_error(
                    "动量链数超过上限 " + std::to_string(kMaxChains));
            }
            scratch.chains[scratch.chainCount++] = walkChain(
                rules, world, scratch, slot,
                static_cast<Direction>(momentums[slot].given),
                MoveType::Operated, MoveType::Pushed, openContainers, doors);
        }

        for (int conveyorSlot : rules.conveyorSlots) {
            const Cell &conveyorCell = world.cell[conveyorSlot];
            const EntityDef &conveyor =
                rules.entities[static_cast<size_t>(conveyorSlot)];
            int occupants[kMaxEntities];
            const int count =
                entitiesAt(rules, world, conveyorCell, occupants, kMaxEntities);
            for (int i = 0; i < count; ++i) {
                const int entity = occupants[i];
                if (!canMove(rules, world, entity))
                    continue;
                if (((openContainers >> entity) & 1) != 0)
                    continue;
                if (scratch.chainCount >= kMaxChains)
                    break;
                scratch.chains[scratch.chainCount++] =
                    walkChain(rules, world, scratch, entity, conveyor.exit,
                              MoveType::Passive, MoveType::Passive,
                              openContainers, doors);
            }
        }

        if (scratch.memberCount > 0) {
            std::memset(scratch.extraDisabled, 0,
                        static_cast<size_t>(scratch.memberCount) *
                            sizeof(bool));
        }
    }

    void solveMomentumWavefront(const RuleSet &rules, Momentum *momentums,
                                ChainScratch &scratch) {
        if (scratch.memberCount > 0) {
            std::memcpy(scratch.disabled, scratch.extraDisabled,
                        static_cast<size_t>(scratch.memberCount) *
                            sizeof(bool));
        }

        while (true) {
            runSynchronousWavefront(rules, momentums, scratch);
            bool added = false;

            for (int i = 0; i < scratch.sentEdgeCount; ++i) {
                const int chainIndex = scratch.sentEdges[i].chain;
                const int memberOffset = scratch.sentEdges[i].memberOffset;
                const Chain &chain = scratch.chains[chainIndex];
                const int globalIndex = chain.begin + memberOffset;
                const ChainMember &sender = scratch.members[globalIndex];
                const ChainMember &receiver = scratch.members[globalIndex + 1];
                const Momentum &finalOn = scratch.on[sender.entity];
                if (finalOn.has(static_cast<Direction>(sender.direction)))
                    continue;

                const uint8_t oppDir = static_cast<uint8_t>(
                    opposite(static_cast<Direction>(sender.direction)));
                bool counterWave = false;
                for (int token = scratch.tokenHead[sender.entity]; token != -1;
                     token = scratch.tokens[token].next) {
                    const ChainScratch::Token &entry = scratch.tokens[token];
                    if (entry.direction != oppDir)
                        continue;
                    if (entry.chain == chainIndex) {
                        counterWave = true;
                        break;
                    }
                    if (entry.memberOffset > 0) {
                        const Chain &otherChain = scratch.chains[entry.chain];
                        const int prevEntity =
                            scratch.members[otherChain.begin +
                                            entry.memberOffset - 1]
                                .entity;
                        if (prevEntity == receiver.entity) {
                            counterWave = true;
                            break;
                        }
                    }
                }

                if (!counterWave && !scratch.disabled[globalIndex]) {
                    scratch.disabled[globalIndex] = true;
                    added = true;
                }
            }

            if (!added)
                break;
        }

        for (int slot : rules.dynamicSlots) {
            Momentum &momentum = momentums[slot];
            std::memcpy(momentum.type, scratch.on[slot].type,
                        sizeof(momentum.type));
            momentum.viaMask = scratch.on[slot].viaMask;
        }
    }

    void resolveMomentumChains(const RuleSet &rules, const World &world,
                               Momentum *momentums, ChainScratch &scratch,
                               uint64_t openContainers, uint64_t doors) {
        buildMomentumChains(rules, world, momentums, openContainers, doors,
                            scratch);
        solveMomentumWavefront(rules, momentums, scratch);
    }

} // namespace parallel
