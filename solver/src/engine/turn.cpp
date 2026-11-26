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

        MovePlan planMove(const RuleSet &rules, const World &world, int slot,
                          const Momentum &momentum) {
            const Cell from = world.cell[slot];
            MovePlan plan = blockedPlan(from);

            const int single = momentum.singleDirection();
            if (single < 0)
                return plan;
            const Direction direction = static_cast<Direction>(single);
            const MoveType type = momentum.at(direction);
            const Cell target = stepCell(from, direction);

            // 传送门：目标格上有正对着来处的表面，就把落点换成配对出口的工作格
            const int link = rules.portalExit(target, direction);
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
                    return plan;
                }
                plan.cell = landing;
                plan.type = MoveType::Passive;
                plan.direction = static_cast<int8_t>(exitDirection);
                return plan;
            }

            const ConveyorEntry entering = conveyorEntry(rules, world, target, direction);
            if (entering == ConveyorEntry::Blocked)
                return plan;
            plan.cell = target;
            if (entering == ConveyorEntry::None) {
                plan.type = type;
            } else if (entering == ConveyorEntry::Passive) {
                plan.type = MoveType::Passive;
            } else {
                plan.type = MoveType::Insert;
            }
            plan.direction = static_cast<int8_t>(direction);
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
                    if (scratch.momentums[slot].count() == 1) {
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
                }
            }
        }

        /** 统计本轮挤压开关的动量；抵消后每个实体最多只有一个方向 */
        uint64_t collectSwitchToggles(const RuleSet &rules, const World &world,
                                      const TurnScratch &scratch) {
            uint8_t presses[kMaxEntities] = {};

            for (int slot : rules.dynamicSlots) {
                const Momentum &momentum = scratch.momentums[slot];
                if (momentum.count() != 1)
                    continue;
                const int single = momentum.singleDirection();
                const Cell target =
                    stepCell(world.cell[slot], static_cast<Direction>(single));
                int occupants[kMaxEntities];
                const int count =
                    entitiesAt(rules, world, target, occupants, kMaxEntities);
                for (int i = 0; i < count; ++i) {
                    const int occupant = occupants[i];
                    if (!rules.entities[static_cast<size_t>(occupant)].isSwitch) {
                        continue;
                    }
                    ++presses[occupant];
                }
            }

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
         * 沿同一方向收集一条推箱链：first 先动，后面的实体依次补位。
         * 链尾必须是空地；任何一格是墙、多于一个实体、或含本轮已在
         * 转移的实体，整条链失败。成功时把每一格的 Pushed plan 写入 out。
         */
        bool planPushChain(const RuleSet &rules, const World &world,
                           const TurnScratch &scratch, int first,
                           Direction direction, int movingEntity, uint64_t doors,
                           uint64_t transferEntities, ChainOutcome &out) {
            int chain[kMaxEntities];
            int count = 0;
            if (((transferEntities >> first) & 1) != 0)
                return false;
            if (!canMove(rules, world, first) ||
                scratch.final[first].type != MoveType::Blocked) {
                return false;
            }
            chain[count++] = first;
            Cell cursor = stepCell(world.cell[first], direction);
            while (true) {
                if (blocksTerrain(rules, world, cursor))
                    return false;
                int occupants[kMaxEntities];
                const int found = stationaryOccupants(
                    rules, world, scratch, cursor, movingEntity, doors,
                    occupants);
                if (found > 1)
                    return false;
                if (found == 0)
                    break;
                const int next = occupants[0];
                if (!canMove(rules, world, next) ||
                    scratch.final[next].type != MoveType::Blocked) {
                    return false;
                }
                if (((transferEntities >> next) & 1) != 0)
                    return false;
                if (count >= kMaxEntities)
                    return false;
                chain[count++] = next;
                cursor = stepCell(world.cell[next], direction);
            }
            out.pushedCount = count;
            for (int i = 0; i < count; ++i) {
                const int slot = chain[i];
                out.pushed[i].entity = slot;
                out.pushed[i].plan =
                    MovePlan{stepCell(world.cell[slot], direction),
                             MoveType::Pushed,
                             static_cast<int8_t>(direction), false, 0, false};
            }
            return true;
        }

        /**
         * 生成 Oracle 转移
         * @description 落点按普通移动处理：空则落；恰有一个静止 movable 时沿本轮方向推一格；
         * 推格越界或被占则整条 Oracle 转移失败。
         */
        bool oraclePlan(const RuleSet &rules, const World &world,
                        const TurnScratch &scratch, int entity, Direction direction,
                        MoveType base, Orientation orientation, bool epsilon,
                        int sourceMap, uint64_t doors, ChainOutcome &out) {
            const int oracleId = rules.oracleOf(sourceMap, epsilon);
            if (oracleId < 0)
                return false;

            Cell spawn = oracleSpawn(epsilon, direction);
            spawn.map = static_cast<int16_t>(oracleId);
            if (blocksTerrain(rules, world, spawn))
                return false;

            int occupants[kMaxEntities];
            int count =
                stationaryOccupants(rules, world, scratch, spawn, entity, doors,
                                    occupants);
            if (count > 1)
                return false;

            out.pushedCount = 0;
            if (count == 1) {
                if (!planPushChain(rules, world, scratch, occupants[0],
                                   direction, entity, doors, 0, out)) {
                    return false;
                }
            }

            out.plan = MovePlan{spawn,
                                base,
                                static_cast<int8_t>(direction),
                                true,
                                orientation.index,
                                true};
            return true;
        }

        /**
         * 解析一条转移链
         * @description 落点空则落；静止容器则继续进入；可推箱子则推一格；否则失败。
         * 链重复到同一状态时，按重复键的 action 判 epsilon 或 infinity。
         */
        bool resolveTransferChain(const RuleSet &rules, const World &world,
                                  const TurnScratch &scratch, const Transfer &initial,
                                  uint64_t doors, uint64_t transferEntities,
                                  ChainOutcome &out) {
            const int entity = initial.entity;
            const MoveType base = initial.base;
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
            int targetSlot = initial.kind == Transfer::Kind::Enter ? initial.box
                                                                   : initial.parent;

            if (initial.kind == Transfer::Kind::Infinity) {
                return oraclePlan(rules, world, scratch, entity, direction, base,
                                  orientation, false, world.cell[entity].map, doors,
                                  out);
            }

            std::vector<std::string> visited;
            int occupants[kMaxEntities];

            while (hasLanding) {
                const Direction moveDirection = entering ? direction : landingDirection;
                const std::string key = chainKey(rules, world, entity, entering,
                                                 landing, moveDirection, orientation,
                                                 targetSlot);
                if (std::find(visited.begin(), visited.end(), key) != visited.end()) {
                    return oraclePlan(rules, world, scratch, entity, moveDirection,
                                      base, orientation, entering, landing.map, doors,
                                      out);
                }
                visited.push_back(key);

                // 离开落点正好在父层的边界上：继续往外出，直到落到内部格或自指 infinity
                if (!entering) {
                    if (landing.map >= 0 &&
                        rules.boundaryCell(landing, landingDirection) &&
                        stationaryOccupants(rules, world, scratch, landing, entity,
                                            doors, occupants) == 0) {
                        const int parent = rules.parentOfMap(landing.map);
                        if (parent >= 0 && world.visible(rules, parent) &&
                            isParaboxLike(rules, world, parent) &&
                            scratch.final[parent].type == MoveType::Blocked) {
                            if (world.cell[parent].map == landing.map) {
                                // 父箱自己不能离开自己的空间；其余实体先算外侧落点
                                if (parent == entity)
                                    return false;
                                const Direction outer = exitSide(
                                    rules, world, parent, landingDirection);
                                const Cell next =
                                    stepCell(world.cell[parent], outer);
                                if (!insideMap(rules, next)) {
                                    return oraclePlan(
                                        rules, world, scratch, entity,
                                        landingDirection, base, orientation,
                                        false, landing.map, doors, out);
                                }
                                if (rules.blocked(next))
                                    return false;
                                orientation = exitOrientation(
                                    orientation, rules, parent);
                                direction = outer;
                                landing = next;
                                landingDirection = outer;
                                targetSlot = parent;
                                // 已经落回地图内部，按普通落点处理；
                                // 改记为 enter 链，避免同一格再次被当成出口。
                                entering = true;
                                continue;
                            }
                            Cell nextLanding;
                            if (!exitLanding(rules, world, parent, landingDirection,
                                             nextLanding)) {
                                return false;
                            }
                            orientation =
                                exitOrientation(orientation, rules, parent);
                            direction = landingDirection;
                            landing = nextLanding;
                            landingDirection =
                                exitSide(rules, world, parent, landingDirection);
                            targetSlot = parent;
                            continue;
                        }
                    }
                }

                int count = stationaryOccupants(rules, world, scratch, landing, entity,
                                                doors, occupants);
                if (count > 1)
                    return false;
                if (count == 0) {
                    out.plan = MovePlan{landing, base,
                                        static_cast<int8_t>(moveDirection), true,
                                        orientation.index, true};
                    out.pushedCount = 0;
                    return true;
                }

                const int occupant = occupants[0];
                const bool blocked =
                    scratch.final[occupant].type == MoveType::Blocked;
                const bool container =
                    isParaboxLike(rules, world, occupant);

                // 落点上的 clone 优先推走；推不动时才进入它，避免从
                // 父箱入口落到自己的 clone 上时直接连锁进 epsilon。
                // 父箱本身仍按原规则进入，自指环依赖这一点。
                const EntityDef &occupantDef =
                    rules.entities[static_cast<size_t>(occupant)];
                if (blocked && canMove(rules, world, occupant) &&
                    (occupantDef.isClone || !container)) {
                    if (planPushChain(rules, world, scratch, occupant,
                                      moveDirection, entity, doors,
                                      transferEntities, out)) {
                        out.plan = MovePlan{landing, base,
                                            static_cast<int8_t>(moveDirection),
                                            true, orientation.index, true};
                        return true;
                    }
                    if (!container)
                        return false;
                }

                if (container && blocked) {
                    orientation = enterOrientation(orientation, rules, occupant);
                    Cell nextLanding;
                    if (!entryLanding(rules, world, occupant, moveDirection,
                                      nextLanding)) {
                        return false;
                    }
                    direction = moveDirection;
                    landing = nextLanding;
                    entering = true;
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
                    if (entryLanding(rules, world, box, direction, landing)) {
                        Transfer &transfer = scratch.transfers[scratch.transferCount++];
                        transfer = Transfer{};
                        transfer.entity = slot;
                        transfer.kind = Transfer::Kind::Enter;
                        transfer.hasLanding = true;
                        transfer.landing = landing;
                        transfer.box = box;
                        transfer.direction = direction;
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

                if (world.cell[parent].map == position.map) {
                    const Direction outer =
                        exitSide(rules, world, parent, direction);
                    const Cell landing = stepCell(world.cell[parent], outer);
                    if (!insideMap(rules, landing)) {
                        transfer.kind = Transfer::Kind::Infinity;
                    } else if (rules.blocked(landing)) {
                        --scratch.transferCount;
                    } else {
                        transfer.kind = Transfer::Kind::Exit;
                        transfer.hasLanding = true;
                        transfer.landing = landing;
                        transfer.hasLandingDirection = true;
                        transfer.landingDirection = outer;
                    }
                    continue;
                }

                Cell landing;
                if (!exitLanding(rules, world, parent, direction, landing)) {
                    --scratch.transferCount;
                    continue;
                }
                transfer.kind = Transfer::Kind::Exit;
                transfer.hasLanding = true;
                transfer.landing = landing;
                transfer.hasLandingDirection = true;
                transfer.landingDirection = exitSide(rules, world, parent, direction);
            }
            return scratch.transferCount;
        }

        /** 应用转移链：链成功才提交它和被推的箱子 */
        void applyTransfers(const RuleSet &rules, const World &world,
                            TurnScratch &scratch, uint64_t doors) {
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

            // -1 = 未知，0 = stay，1 = moved
            int8_t outcomes[kMaxEntities];
            for (int slot = 0; slot < rules.entityCount; ++slot)
                outcomes[slot] = -1;
            bool resolving[kMaxEntities] = {};

            const auto moveToAttempted = [&](int entity) {
                const MovePlan &plan = scratch.attempted[entity];
                if (plan.direction < 0)
                    return false;
                if (blocksTerrain(rules, world, plan.cell))
                    return false;
                int occupants[kMaxEntities];
                if (stationaryOccupants(rules, world, scratch, plan.cell, entity, doors,
                                        occupants) > 0) {
                    return false;
                }
                scratch.final[entity] = MovePlan{plan.cell, plan.type, plan.direction,
                                                 false, 0, false};
                addMoved(scratch, entity);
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
                                const int result = moveToAttempted(entity) ? 1 : 0;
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
                                          transferEntities, result)) {
                    outcomes[entity] = 0;
                    resolving[entity] = false;
                    return 0;
                }

                for (int i = 0; i < result.pushedCount; ++i) {
                    scratch.final[result.pushed[i].entity] =
                        result.pushed[i].plan;
                    addMoved(scratch, result.pushed[i].entity);
                }
                scratch.final[entity] = result.plan;
                addMoved(scratch, entity);
                outcomes[entity] = 1;
                resolving[entity] = false;
                return 1;
            };

            for (int i = 0; i < transferCount; ++i)
                resolve(resolve, i);
        }

        /** 转移结算后，重试所有仍被挡住的 attempted 移动 */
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

                    scratch.final[slot] = MovePlan{plan.cell, plan.type,
                                                   plan.direction, false, 0, false};
                    addMoved(scratch, slot);
                    changed = true;
                }

                if (!changed)
                    break;

                const uint64_t before = scratch.moved;
                arbitrateArrivals(rules, world, scratch, doors);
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

            // 开关状态：仲裁前计算，本轮提交后应用
            const uint64_t toggles =
                rules.hasSwitches ? collectSwitchToggles(rules, world, scratch)
                                  : 0;

            // 应用动量：求出末位置并处理落点冲突
            planMoves(rules, world, scratch);
            std::memcpy(scratch.attempted, scratch.final,
                        static_cast<size_t>(rules.entityCount) *
                            sizeof(MovePlan));
            arbitrateArrivals(rules, world, scratch, doors);

            // 只对最终 blocked 的容器处理进/出
            if (rules.hasContainers) {
                collectTransfers(rules, world, scratch);
                applyTransfers(rules, world, scratch, doors);
            }

            // 转移落点可能与普通移动或其它转移抢格；用同一套颜色规则再仲裁一次
            arbitrateArrivals(rules, world, scratch, doors);

            // 转移后统一重试被挡的 attempted 移动
            retryBlockedMoves(rules, world, scratch, doors);

            commit(rules, world, scratch);
            applySwitchToggles(rules, world, toggles);

            if (pushFrame())
                return finish();
            resetMomentums(rules, world, momentums);
        }
    }

} // namespace parallel
