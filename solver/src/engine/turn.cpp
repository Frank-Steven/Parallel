// SPDX-License-Identifier: MIT

#include "engine/turn.h"

#include "engine/signals.h"

#include <algorithm>
#include <cstdint>

namespace parallel {

    namespace {

        MovePlan blockedPlan(const Cell &cell) {
            MovePlan plan;
            plan.cell = cell;
            plan.type = MoveType::Blocked;
            plan.direction = -1;
            return plan;
        }

        bool occupiesSlot(const RuleSet &rules, const World &world,
                          uint64_t doors, int slot) {
            const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
            if (def.isDoor)
                return ((doors >> slot) & 1) == 0;
            return blocksCell(rules, world, slot);
        }

        void addMoved(TurnScratch &scratch, int slot) {
            const uint64_t bit = uint64_t{1} << static_cast<uint64_t>(slot);
            if ((scratch.moved & bit) != 0)
                return;
            scratch.moved |= bit;
            constexpr int capacity =
                static_cast<int>(sizeof(scratch.movedOrder) /
                                 sizeof(scratch.movedOrder[0]));
            if (scratch.movedCount < capacity) {
                scratch.movedOrder[scratch.movedCount++] = slot;
            }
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
                          const Momentum &momentum, uint64_t openContainers,
                          uint64_t doors, UnifiedStep &outStep,
                          bool &hasStep) {
            const Cell from = world.cell[slot];
            MovePlan plan = blockedPlan(from);
            hasStep = false;

            if (((openContainers >> slot) & 1) != 0)
                return plan;

            const int single = momentum.singleDirection();
            if (single < 0)
                return plan;

            const Direction direction = static_cast<Direction>(single);
            const MoveType baseType = momentum.at(direction);
            outStep = stepUnified(rules, world, slot, from, direction,
                                  Orientation{world.orient[slot]},
                                  openContainers, doors);
            hasStep = true;
            if (outStep.blocked)
                return plan;

            const bool via = outStep.viaParabox || momentum.hasVia(direction);
            const bool isPlayer =
                rules.entities[static_cast<size_t>(slot)].isPlayer;

            if (outStep.viaPortal) {
                plan.cell = outStep.cell;
                plan.type = MoveType::Passive;
                plan.direction = static_cast<int8_t>(outStep.direction);
                plan.via = via;
                plan.viaPortal = true;
                plan.hasOrientation = isPlayer && outStep.hasOrientation;
                plan.orientation = outStep.orientation;
                return plan;
            }

            const MoveType effectiveBase =
                outStep.passedPortal ? MoveType::Passive : baseType;
            plan.cell = outStep.cell;
            plan.type = moveTypeForConveyor(outStep.conveyor, effectiveBase);
            plan.direction = static_cast<int8_t>(outStep.direction);
            plan.via = via;
            plan.viaPortal = false;
            plan.hasOrientation = isPlayer && outStep.hasOrientation;
            plan.orientation = outStep.orientation;
            return plan;
        }

        void planMoves(const RuleSet &rules, const World &world,
                       TurnScratch &scratch, uint64_t openContainers,
                       uint64_t doors) {
            scratch.planned = 0;
            scratch.moved = 0;
            scratch.movedCount = 0;
            scratch.hasStep = 0;

            for (int slot = 0; slot < rules.entityCount; ++slot) {
                if (!world.visible(rules, slot))
                    continue;
                const uint64_t bit = uint64_t{1}
                                     << static_cast<uint64_t>(slot);
                scratch.planned |= bit;
                const EntityDef &def = rules.entities[static_cast<size_t>(slot)];
                if (def.movable) {
                    bool stepped = false;
                    scratch.final[slot] = planMove(
                        rules, world, slot, scratch.momentums[slot],
                        openContainers, doors, scratch.steps[slot], stepped);
                    if (stepped)
                        scratch.hasStep |= bit;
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
                               TurnScratch &scratch, uint64_t doors) {
            struct Arrival {
                int entity;
                Cell cell;
                ArrivalKey key;
            };

            int arrivalSlots[kMaxEntities];
            int arrivalSlotCount = 0;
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

                    const bool isLoser =
                        blocksTerrain(rules, world, plan.cell) ||
                        winnerCount != 1 || winner != entity;
                    if (!isLoser)
                        continue;

                    scratch.moved &=
                        ~(uint64_t{1} << static_cast<uint64_t>(entity));
                    scratch.final[entity] = blockedPlan(world.cell[entity]);
                    changed = true;
                }
            }
        }

        /** 在给定的 `openContainers` 位掩码下执行一趟统一动量求解 + 幽灵推箱防线 */
        void runUnifiedPass(const RuleSet &rules, const World &world,
                            TurnScratch &scratch, uint64_t openContainers,
                            uint64_t doors) {
            buildMomentumChains(rules, world, scratch.momentums, openContainers,
                                doors, scratch.chain);

            while (true) {
                solveMomentumWavefront(rules, scratch.momentums, scratch.chain);
                planMoves(rules, world, scratch, openContainers, doors);
                arbitrateArrivals(rules, world, scratch, doors);

                bool added = false;
                for (int i = 0; i < scratch.chain.sentEdgeCount; ++i) {
                    const int chainIndex = scratch.chain.sentEdges[i].chain;
                    const int memberOffset =
                        scratch.chain.sentEdges[i].memberOffset;
                    const Chain &chain = scratch.chain.chains[chainIndex];
                    const int globalIndex = chain.begin + memberOffset;
                    const ChainMember &sender =
                        scratch.chain.members[globalIndex];
                    const ChainMember &receiver =
                        scratch.chain.members[globalIndex + 1];
                    if (!sender.stepViaParabox && !sender.viaParabox)
                        continue;
                    const bool senderMoved =
                        ((scratch.moved >> sender.entity) & 1) != 0;
                    const bool receiverMoved =
                        ((scratch.moved >> receiver.entity) & 1) != 0;
                    if (senderMoved || !receiverMoved)
                        continue;

                    if (!scratch.chain.extraDisabled[globalIndex]) {
                        scratch.chain.extraDisabled[globalIndex] = true;
                        added = true;
                    }
                }

                if (!added)
                    break;
            }
        }

        /** 在 `nodes` 依赖图上用 Tarjan 求终端强连通分量（纯环破局，严格顺序无关） */
        uint64_t terminalSccMembers(uint64_t nodes,
                                    const uint64_t *deps,
                                    int entityCount) {
            int index[kMaxEntities];
            int lowlink[kMaxEntities];
            int sccOf[kMaxEntities];
            int stack[kMaxEntities];
            int stackTop = 0;
            uint64_t onStack = 0;
            uint64_t sccMasks[kMaxEntities] = {};
            int sccCount = 0;
            int nextIdx = 0;

            for (int i = 0; i < entityCount; ++i) {
                index[i] = -1;
                lowlink[i] = -1;
                sccOf[i] = -1;
            }

            const auto strongConnect = [&](auto &&self, int v) -> void {
                index[v] = nextIdx;
                lowlink[v] = nextIdx;
                ++nextIdx;
                stack[stackTop++] = v;
                onStack |= uint64_t{1} << static_cast<uint64_t>(v);

                uint64_t edges = deps[v] & nodes;
                while (edges != 0) {
                    const int w = __builtin_ctzll(edges);
                    edges &= edges - 1;
                    if (index[w] < 0) {
                        self(self, w);
                        lowlink[v] = std::min(lowlink[v], lowlink[w]);
                    } else if (((onStack >> w) & 1) != 0) {
                        lowlink[v] = std::min(lowlink[v], index[w]);
                    }
                }

                if (lowlink[v] == index[v]) {
                    const int id = sccCount++;
                    uint64_t mask = 0;
                    while (true) {
                        const int w = stack[--stackTop];
                        onStack &= ~(uint64_t{1} << static_cast<uint64_t>(w));
                        sccOf[w] = id;
                        mask |= uint64_t{1} << static_cast<uint64_t>(w);
                        if (w == v)
                            break;
                    }
                    sccMasks[id] = mask;
                }
            };

            uint64_t iter = nodes;
            while (iter != 0) {
                const int v = __builtin_ctzll(iter);
                iter &= iter - 1;
                if (index[v] < 0)
                    strongConnect(strongConnect, v);
            }

            uint64_t result = 0;
            for (int id = 0; id < sccCount; ++id) {
                uint64_t members = sccMasks[id];
                bool hasOut = false;
                while (members != 0) {
                    const int v = __builtin_ctzll(members);
                    members &= members - 1;
                    if (((deps[v] & nodes) & ~sccMasks[id]) != 0) {
                        hasOut = true;
                        break;
                    }
                }
                if (!hasOut)
                    result |= sccMasks[id];
            }
            return result;
        }

        /** 计算下一批要打开的前沿容器位掩码（含经中间箱子传递的依赖，严格顺序无关） */
        uint64_t findNextApertureFrontier(const RuleSet &rules,
                                          const World &world,
                                          const TurnScratch &scratch,
                                          uint64_t openContainers) {
            uint64_t triggered = 0;
            uint64_t rawDeps[kMaxEntities] = {};

            const auto isUnopenedBlockedContainer = [&](int slot) {
                return slot >= 0 && isParaboxLike(rules, world, slot) &&
                       ((openContainers >> slot) & 1) == 0 &&
                       scratch.final[slot].type == MoveType::Blocked;
            };

            const auto addRawDep = [&](int from, int to) {
                if (from == to)
                    return;
                rawDeps[from] |= uint64_t{1} << static_cast<uint64_t>(to);
            };

            uint64_t steppedMask = scratch.hasStep;
            while (steppedMask != 0) {
                const int entity = __builtin_ctzll(steppedMask);
                steppedMask &= steppedMask - 1;
                const UnifiedStep &step = scratch.steps[entity];
                const bool entityMoved =
                    ((scratch.moved >> entity) & 1) != 0;

                // 触发 1：未移动实体在地图边界/嵌套越界处受阻于未开父箱
                if (!entityMoved && step.blocked && step.blockedByParent >= 0) {
                    const int parent = step.blockedByParent;
                    if (isUnopenedBlockedContainer(parent)) {
                        triggered |= uint64_t{1}
                                     << static_cast<uint64_t>(parent);
                        addRawDep(entity, parent);
                    }
                    continue;
                }

                // 触发 2：离开落点落在父图空边界格，且外层父箱仍保持 blocked
                if (!step.blocked && step.touchedBoundaryParent >= 0) {
                    const int parent = step.touchedBoundaryParent;
                    if (isUnopenedBlockedContainer(parent)) {
                        triggered |= uint64_t{1}
                                     << static_cast<uint64_t>(parent);
                        addRawDep(entity, parent);
                    }
                }

                // 触发 3：未移动实体尝试步入某格（容器触发或中间阻挡边传递）
                if (!entityMoved && !step.blocked) {
                    int occupants[kMaxEntities];
                    const int count = entitiesAt(rules, world, step.cell,
                                                 occupants, kMaxEntities);
                    int box = -1;
                    for (int i = 0; i < count; ++i) {
                        if (isUnopenedBlockedContainer(occupants[i])) {
                            box = occupants[i];
                            break;
                        }
                    }
                    if (box >= 0 && box != entity &&
                        canStaticEnter(rules, world, box, step.direction,
                                       world.cell[entity])) {
                        triggered |= uint64_t{1} << static_cast<uint64_t>(box);
                        addRawDep(entity, box);
                    } else {
                        for (int i = 0; i < count; ++i) {
                            const int occ = occupants[i];
                            if (occ == entity)
                                continue;
                            if (((scratch.moved >> occ) & 1) == 0 &&
                                ((scratch.hasStep >> occ) & 1) != 0) {
                                addRawDep(entity, occ);
                            }
                        }
                    }
                }
            }

            if (triggered == 0)
                return 0;

            // 在全实体阻挡图上求每个受触发容器可达的其他受触发容器
            uint64_t containerDeps[kMaxEntities] = {};
            uint64_t iter = triggered;
            while (iter != 0) {
                const int start = __builtin_ctzll(iter);
                iter &= iter - 1;
                const uint64_t startBit = uint64_t{1}
                                          << static_cast<uint64_t>(start);
                uint64_t seen = startBit;
                uint64_t frontier = startBit;
                while (frontier != 0) {
                    const int cur = __builtin_ctzll(frontier);
                    frontier &= frontier - 1;
                    const uint64_t nextMask = rawDeps[cur] & ~seen;
                    seen |= nextMask;
                    frontier |= nextMask;
                }
                containerDeps[start] = (seen & ~startBit) & triggered;
            }

            uint64_t sinks = 0;
            iter = triggered;
            while (iter != 0) {
                const int container = __builtin_ctzll(iter);
                iter &= iter - 1;
                if (containerDeps[container] == 0) {
                    sinks |= uint64_t{1} << static_cast<uint64_t>(container);
                }
            }

            if (sinks != 0)
                return sinks;
            return terminalSccMembers(triggered, containerDeps,
                                      rules.entityCount);
        }

        /** 统计本轮收敛后挤压开关的动量（经 stepUnified 统一支持平地、传送门与跨容器顶开关） */
        void collectSwitchPresses(const RuleSet &rules, const World &world,
                                  const TurnScratch &scratch,
                                  uint64_t openContainers, uint64_t doors,
                                  uint8_t *presses) {
            for (int slot : rules.dynamicSlots) {
                if (((openContainers >> slot) & 1) != 0)
                    continue;
                const Momentum &momentum = scratch.momentums[slot];
                if (momentum.count() != 1)
                    continue;
                const int single = momentum.singleDirection();
                const UnifiedStep stepped = stepUnified(
                    rules, world, slot, world.cell[slot],
                    static_cast<Direction>(single),
                    Orientation{world.orient[slot]}, openContainers, doors);
                if (stepped.blocked)
                    continue;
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

        /** 把仲裁后的末位置提交为新状态 */
        void commit(const RuleSet &rules, World &world,
                    const TurnScratch &scratch) {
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

        void applySwitchToggles(const RuleSet &rules, World &world,
                                uint64_t toggles) {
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

            uint64_t openContainers = 0;
            runUnifiedPass(rules, world, scratch, openContainers, doors);
            if (!hasMomentum(rules, momentums))
                return finish();

            if (rules.hasContainers) {
                while (true) {
                    const uint64_t nextFrontier = findNextApertureFrontier(
                        rules, world, scratch, openContainers);
                    if (nextFrontier == 0)
                        break;
                    openContainers |= nextFrontier;
                    runUnifiedPass(rules, world, scratch, openContainers,
                                   doors);
                }
            }

            uint8_t switchPresses[kMaxEntities] = {};
            if (rules.hasSwitches) {
                collectSwitchPresses(rules, world, scratch, openContainers,
                                     doors, switchPresses);
            }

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
