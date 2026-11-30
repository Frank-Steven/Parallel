// SPDX-License-Identifier: MIT

#include "engine/momentum-chain.h"

#include <algorithm>
#include <cassert>
#include <cstring>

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

                if (scratch.memberCount >= kMaxChainMembers)
                    break;
                scratch.members[scratch.memberCount++] =
                    ChainMember{static_cast<int16_t>(entity),
                                static_cast<uint8_t>(heading),
                                static_cast<uint8_t>(memberType)};

                const Cell target = stepCell(world.cell[entity], heading);
                const int link = rules.hasPortals
                                     ? rules.portalExit(target, heading)
                                     : -1;
                if (link >= 0) {
                    const PortalLink &portal =
                        rules.portalLinks[static_cast<size_t>(link)];
                    const Direction exitDirection = portal.toNormal;
                    Cell landing{static_cast<int16_t>(portal.toMap),
                                 static_cast<int16_t>(portal.toX),
                                 static_cast<int16_t>(portal.toY)};
                    landing = stepCell(landing, exitDirection);
                    if (conveyorEntry(rules, world, landing, exitDirection) ==
                        ConveyorEntry::Blocked) {
                        break;
                    }
                    const int neighbor = firstMover(rules, world, landing);
                    if (neighbor < 0)
                        break;
                    entity = neighbor;
                    heading = exitDirection;
                    memberType = MoveType::Passive;
                    passType = MoveType::Passive;
                    continue;
                }

                const int neighbor = firstMover(rules, world, target);
                if (neighbor < 0)
                    break;
                entity = neighbor;
                memberType = passType;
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

        /**
         * 在给定的幻影链集合下跑一次波前
         * @description 与 core 的 runWavefront 逐语句对应：FIFO 队列、incoming 首现顺序、
         * 重新送达时允许实体重新结算、链在某方向缺失时截断。
         */
        void runWavefront(const RuleSet &rules, const World &world,
                          const Momentum *momentums, ChainScratch &scratch,
                          const bool *phantom) {
            (void)world;
            const int chainCount = scratch.chainCount;

            for (int entity = 0; entity < rules.entityCount; ++entity) {
                scratch.incomingCount[entity] = 0;
                scratch.incomingLast[entity] = -1;
                scratch.deliveryHead[entity] = -1;
                scratch.tokenHead[entity] = -1;
                scratch.settled[entity] = false;
                scratch.on[entity].clear();
            }
            scratch.incomingOrderCount = 0;
            scratch.deliveryCount = 0;
            scratch.tokenCount = 0;

            for (int index = 0; index < chainCount; ++index) {
                const Chain &chain = scratch.chains[index];
                const int length = chain.end - chain.begin;
                scratch.activeEnd[index] =
                    (phantom[index] && length > 1) ? chain.begin + 1 : chain.end;
                scratch.deliveredFlag[index] = 0;
                scratch.stopped[index] = false;
                scratch.finished[index] = false;
                scratch.frontier[index] = 0;

                for (int member = chain.begin; member < scratch.activeEnd[index];
                     ++member) {
                    const int entity = scratch.members[member].entity;
                    if (scratch.incomingLast[entity] == index)
                        continue;
                    scratch.incomingLast[entity] = static_cast<int16_t>(index);
                    const uint16_t count = scratch.incomingCount[entity];
                    if (count == 0) {
                        scratch.incomingOrder[scratch.incomingOrderCount++] =
                            static_cast<uint16_t>(entity);
                    }
                    if (count < kMaxChains) {
                        scratch.incoming[entity][count] = static_cast<uint16_t>(index);
                        scratch.incomingCount[entity] =
                            static_cast<uint16_t>(count + 1);
                    }
                }
            }

            const auto deliver = [&](int entity, int chain, int member) {
                if (scratch.deliveryCount < kMaxChainMembers) {
                    scratch.deliveries[scratch.deliveryCount] =
                        ChainScratch::Delivery{static_cast<uint16_t>(chain),
                                               static_cast<uint16_t>(member),
                                               scratch.deliveryHead[entity]};
                    scratch.deliveryHead[entity] =
                        static_cast<int16_t>(scratch.deliveryCount);
                    ++scratch.deliveryCount;
                }
                if (scratch.tokenCount < kMaxChainMembers) {
                    scratch.tokens[scratch.tokenCount] = ChainScratch::Token{
                        static_cast<uint16_t>(chain),
                        scratch.members[member].direction,
                        scratch.tokenHead[entity]};
                    scratch.tokenHead[entity] =
                        static_cast<int16_t>(scratch.tokenCount);
                    ++scratch.tokenCount;
                }
                scratch.deliveredFlag[chain] |= uint64_t{1}
                                                << static_cast<uint64_t>(entity);
                if (member > scratch.frontier[chain]) {
                    scratch.frontier[chain] = static_cast<uint16_t>(member);
                }
                scratch.settled[entity] = false;
            };

            for (int index = 0; index < chainCount; ++index) {
                const Chain &chain = scratch.chains[index];
                deliver(scratch.members[chain.begin].entity, index, chain.begin);
                if (chain.begin + 1 < scratch.activeEnd[index]) {
                    deliver(scratch.members[chain.begin + 1].entity, index,
                            chain.begin + 1);
                } else {
                    scratch.finished[index] = true;
                }
            }

            const auto isReady = [&](int entity) {
                if (scratch.settled[entity])
                    return false;
                const uint16_t count = scratch.incomingCount[entity];
                if (count == 0)
                    return false;
                for (int k = 0; k < count; ++k) {
                    const int chain = scratch.incoming[entity][k];
                    if (scratch.stopped[chain] || scratch.finished[chain])
                        continue;
                    if (((scratch.deliveredFlag[chain] >> entity) & 1) != 0)
                        continue;
                    return false;
                }
                return true;
            };

            const auto contributionsAt = [&](int entity) {
                Momentum on;
                for (int delivery = scratch.deliveryHead[entity]; delivery != -1;
                     delivery = scratch.deliveries[delivery].next) {
                    const ChainMember &member = scratch.members
                                                    [scratch.deliveries[delivery].member];
                    const Direction direction = static_cast<Direction>(member.direction);
                    const MoveType type = static_cast<MoveType>(member.type);
                    if (moveTypePriority(on.at(direction)) < moveTypePriority(type)) {
                        on.set(direction, type);
                    }
                }
                return on;
            };

            scratch.queue.clear();
            size_t head = 0;
            const auto enqueueReady = [&]() {
                for (int i = 0; i < scratch.incomingOrderCount; ++i) {
                    const int entity = scratch.incomingOrder[i];
                    if (isReady(entity))
                        scratch.queue.push_back(entity);
                }
            };

            enqueueReady();

            while (head < scratch.queue.size()) {
                const int entity = scratch.queue[head++];
                if (!isReady(entity))
                    continue;
                scratch.settled[entity] = true;

                Momentum on = contributionsAt(entity);
                arbitrate(on, momentums[entity].given);
                scratch.on[entity] = on;

                const uint16_t incomingCount = scratch.incomingCount[entity];
                for (int k = 0; k < incomingCount; ++k) {
                    const int index = scratch.incoming[entity][k];
                    if (((scratch.deliveredFlag[index] >> entity) & 1) == 0)
                        continue;
                    const int memberIndex = scratch.frontier[index];
                    if (memberIndex >= scratch.activeEnd[index])
                        continue;
                    const ChainMember &member = scratch.members[memberIndex];
                    if (member.entity != entity)
                        continue;
                    if (!on.has(static_cast<Direction>(member.direction))) {
                        scratch.stopped[index] = true;
                        continue;
                    }
                    if (scratch.stopped[index] || scratch.finished[index])
                        continue;

                    const int nextIndex = memberIndex + 1;
                    if (nextIndex < scratch.activeEnd[index]) {
                        deliver(scratch.members[nextIndex].entity, index, nextIndex);
                    } else {
                        scratch.finished[index] = true;
                    }
                }

                enqueueReady();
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
                if (scratch.chainCount >= kMaxChains)
                    break;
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

        bool phantom[kMaxChains] = {};
        for (int pass = 0; pass <= scratch.chainCount; ++pass) {
            runWavefront(rules, world, momentums, scratch, phantom);

            bool next[kMaxChains] = {};
            int nextCount = 0;
            for (int index = 0; index < scratch.chainCount; ++index) {
                const Chain &chain = scratch.chains[index];
                const ChainMember &source = scratch.members[chain.begin];
                const Momentum &on = scratch.on[source.entity];
                if (on.has(static_cast<Direction>(source.direction)))
                    continue;
                if (chain.end - chain.begin < 2)
                    continue;

                const int target = scratch.members[chain.begin + 1].entity;
                bool mutual = false;
                for (int token = scratch.tokenHead[source.entity]; token != -1;
                     token = scratch.tokens[token].next) {
                    const ChainScratch::Token &entry = scratch.tokens[token];
                    if (entry.direction != static_cast<uint8_t>(opposite(
                                               static_cast<Direction>(
                                                   source.direction)))) {
                        continue;
                    }
                    const int contributingChain = entry.chain;
                    if (contributingChain == index ||
                        scratch.members[scratch.chains[contributingChain].begin]
                                .entity == target) {
                        mutual = true;
                        break;
                    }
                }
                if (!mutual) {
                    next[index] = true;
                    ++nextCount;
                }
            }

            int phantomCount = 0;
            for (int index = 0; index < scratch.chainCount; ++index) {
                if (phantom[index])
                    ++phantomCount;
            }
            bool same = nextCount == phantomCount;
            if (same) {
                for (int index = 0; index < scratch.chainCount; ++index) {
                    if (next[index] != phantom[index]) {
                        same = false;
                        break;
                    }
                }
            }
            if (same)
                break;
            std::memcpy(phantom, next, sizeof(bool) * static_cast<size_t>(kMaxChains));
        }

        for (int slot : rules.dynamicSlots) {
            Momentum &momentum = momentums[slot];
            std::memcpy(momentum.type, scratch.on[slot].type,
                        sizeof(momentum.type));
        }
    }

} // namespace parallel
