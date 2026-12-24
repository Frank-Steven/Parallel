// SPDX-License-Identifier: MIT

#include "engine/momentum-chain.h"

#include <cstring>
#include <stdexcept>
#include <string>

namespace parallel {

    namespace {

        int firstMover(const RuleSet &rules, const World &world, const Cell &cell) {
            int occupants[kMaxEntities];
            const int count = entitiesAt(rules, world, cell, occupants, kMaxEntities);
            for (int i = 0; i < count; ++i) {
                const int slot = occupants[i];
                if (canMove(rules, world, slot) &&
                    acceptsMomentum(rules, world, slot)) {
                    return slot;
                }
            }
            return -1;
        }

        Chain walkChain(const RuleSet &rules, const World &world,
                        ChainScratch &scratch, int start, Direction direction,
                        MoveType type, MoveType nextType) {
            const int begin = scratch.memberCount;
            bool visited[kMaxEntities * kDirectionCount] = {};

            int entity = start;
            Direction heading = direction;
            MoveType memberType = type;
            MoveType passType = nextType;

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
                scratch.members[scratch.memberCount++] =
                    ChainMember{static_cast<int16_t>(entity),
                                static_cast<uint8_t>(heading),
                                static_cast<uint8_t>(memberType)};

                const EdgeStep edge =
                    stepEdge(rules, world, world.cell[entity], heading);
                if (edge.blocked)
                    break;

                const int neighbor = firstMover(rules, world, edge.cell);
                if (neighbor < 0)
                    break;
                entity = neighbor;
                heading = edge.direction;
                if (edge.viaPortal) {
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

        /** 按跳数同步推进一次波前（与 core 的 runSynchronousWavefront 逐语句对应） */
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
                    if (moveTypePriority(on.at(direction)) <
                        moveTypePriority(type)) {
                        on.set(direction, type);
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
                        member.type, scratch.tokenHead[entity]};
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

        void buildChains(const RuleSet &rules, const World &world,
                         const Momentum *momentums, ChainScratch &scratch) {
            scratch.chainCount = 0;
            scratch.memberCount = 0;

            for (int slot : rules.dynamicSlots) {
                if (momentums[slot].given < 0)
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
                    MoveType::Operated, MoveType::Pushed);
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
                    if (scratch.chainCount >= kMaxChains)
                        break;
                    scratch.chains[scratch.chainCount++] =
                        walkChain(rules, world, scratch, entity, conveyor.exit,
                                  MoveType::Passive, MoveType::Passive);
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

    void resolveMomentumChains(const RuleSet &rules, const World &world,
                               Momentum *momentums, ChainScratch &scratch) {
        buildChains(rules, world, momentums, scratch);

        if (scratch.memberCount > 0) {
            std::memset(scratch.disabled, 0,
                        static_cast<size_t>(scratch.memberCount) * sizeof(bool));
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
        }
    }

} // namespace parallel
