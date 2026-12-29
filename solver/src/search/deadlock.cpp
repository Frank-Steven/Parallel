// SPDX-License-Identifier: MIT

#include "search/deadlock.h"

#include <algorithm>
#include <deque>

namespace parallel {

    namespace {

        constexpr Direction kDirections[kDirectionCount] = {
            Direction::North, Direction::South, Direction::West, Direction::East};

        bool walkable(const RuleSet &rules, const Cell &cell) {
            return !rules.blocked(cell);
        }

        /** 检查 mapIndex 是否存在静态可达的关门切父箱来源 */
        bool hasMapCutTrigger(const RuleSet &rules, int mapIndex) {
            std::vector<uint8_t> visited(rules.maps.size(), 0);
            const bool canMoveCrossMap =
                rules.hasPortals || rules.hasContainers;
            int current = mapIndex;
            while (current >= 0 &&
                   current < static_cast<int>(rules.maps.size()) &&
                   !visited[static_cast<size_t>(current)]) {
                visited[static_cast<size_t>(current)] = 1;
                const int parent = rules.parentOfMap(current);
                if (parent < 0)
                    break;
                const EntityDef &box =
                    rules.entities[static_cast<size_t>(parent)];
                for (int slot = 0; slot < rules.entityCount; ++slot) {
                    const EntityDef &door =
                        rules.entities[static_cast<size_t>(slot)];
                    if (!door.isDoor)
                        continue;
                    if (door.home.map != box.home.map &&
                        !(box.movable && canMoveCrossMap)) {
                        continue;
                    }
                    const bool onHome = door.home.map == box.home.map &&
                                        door.home.x == box.home.x &&
                                        door.home.y == box.home.y;
                    if (!onHome && !box.movable)
                        continue;
                    return true;
                }
                current = box.home.map;
            }
            return false;
        }

        void pushUniqueSlot(std::vector<int> &slots, int slot) {
            if (slot < 0)
                return;
            if (std::find(slots.begin(), slots.end(), slot) == slots.end())
                slots.push_back(slot);
        }

        /** 为无容器关卡的单个目标箱构建反向可达表（含传送门与传送带免费携带） */
        std::vector<uint8_t> buildBoxReachable(
            const RuleSet &rules, int flagId,
            const std::vector<std::vector<int>> &portalSources,
            const std::vector<std::vector<int>> &conveyorSources) {
            const int totalCells = rules.totalCells;
            std::vector<uint8_t> reachable(static_cast<size_t>(totalCells), 0);
            if (flagId < 0 || flagId >= totalCells)
                return reachable;

            const auto canPushFrom = [&](const Cell &box, Direction back) {
                const Cell pusher = stepCell(box, back);
                if (walkable(rules, pusher))
                    return true;
                if (!rules.hasPortals)
                    return false;
                const int link = rules.portalExit(pusher, back);
                if (link < 0)
                    return false;
                const PortalLink &portal =
                    rules.portalLinks[static_cast<size_t>(link)];
                Cell remote{static_cast<int16_t>(portal.toMap),
                            static_cast<int16_t>(portal.toX),
                            static_cast<int16_t>(portal.toY)};
                remote = stepCell(remote, portal.toNormal);
                return walkable(rules, remote);
            };

            std::deque<int> queue;
            reachable[static_cast<size_t>(flagId)] = 1;
            queue.push_back(flagId);
            while (!queue.empty()) {
                const int current = queue.front();
                queue.pop_front();
                const Cell cell = rules.cellAt(current);
                if (!walkable(rules, cell))
                    continue;
                const auto add = [&](int previous) {
                    if (previous < 0 || previous >= totalCells)
                        return;
                    if (reachable[static_cast<size_t>(previous)] != 0)
                        return;
                    reachable[static_cast<size_t>(previous)] = 1;
                    queue.push_back(previous);
                };
                for (Direction direction : kDirections) {
                    const Direction back = opposite(direction);
                    const Cell box = stepCell(cell, back);
                    if (!walkable(rules, box) || !canPushFrom(box, back))
                        continue;
                    add(rules.cellId(box));
                }
                for (int from : portalSources[static_cast<size_t>(current)])
                    add(from);
                for (int from : conveyorSources[static_cast<size_t>(current)])
                    add(from);
            }
            return reachable;
        }

    } // namespace

    DeadlockPruner::DeadlockPruner(const RuleSet &rules) : rules_(rules) {
        if (rules_.conditions.empty())
            return;

        // 1. 收集各类条件的静态必死与可见性约束
        for (const RuleSet::Condition &condition : rules_.conditions) {
            switch (condition.kind) {
            case WinConditionType::Match:
                pushUniqueSlot(requiredVisibleSlots_, condition.subjectSlot);
                pushUniqueSlot(requiredVisibleSlots_, condition.flagSlot);
                break;
            case WinConditionType::EnterOracle:
                pushUniqueSlot(requiredVisibleSlots_, condition.subjectSlot);
                if (!rules_.hasContainers) {
                    oracleNoContainerChecks_.emplace_back(
                        condition.subjectSlot,
                        rules_.oracleOf(condition.mapIndex,
                                        condition.oracleEpsilon));
                }
                break;
            case WinConditionType::SelfContain:
                pushUniqueSlot(requiredVisibleSlots_, condition.subjectSlot);
                break;
            case WinConditionType::Lamps:
                for (const auto &[slot, lit] : condition.lampStates) {
                    pushUniqueSlot(requiredVisibleSlots_, slot);
                    if (!lit &&
                        !rules_.entities[static_cast<size_t>(slot)]
                             .hasSignals) {
                        staticallyDead_ = true;
                    }
                }
                break;
            case WinConditionType::MapCut: {
                const bool hasTrig =
                    hasMapCutTrigger(rules_, condition.mapIndex);
                if (!hasTrig) {
                    mapCutChecks_.emplace_back(condition.mapIndex, 0);
                }
                break;
            }
            case WinConditionType::EntityCut: {
                const EntityDef &def =
                    rules_.entities[static_cast<size_t>(condition.subjectSlot)];
                if (!def.movable && rules_.parentOfMap(def.home.map) < 0) {
                    // 静态无父箱实体若初始仍可见，永远无法被切
                    // 在 isDead 中按实时可见性复核，保留完全一致行为
                    oracleNoContainerChecks_.emplace_back(
                        condition.subjectSlot, -2);
                }
                break;
            }
            case WinConditionType::Loop:
                break;
            }
        }

        // 仅当关卡含门（可能切实体/切图）时，动态可见性才可能丢失
        hasVisibilityChecks_ =
            rules_.hasDoors && !requiredVisibleSlots_.empty();

        // 2. 无容器关卡的箱子反向可达表（与 Heuristic 保持完全同源）
        const int totalCells = rules_.totalCells;
        if (!rules_.hasContainers && totalCells > 0) {
            std::vector<std::pair<int, int>> boxCondPairs;
            for (const RuleSet::Condition &condition : rules_.conditions) {
                if (condition.kind != WinConditionType::Match)
                    continue;
                const EntityDef &subject =
                    rules_.entities[static_cast<size_t>(condition.subjectSlot)];
                if (subject.isBox) {
                    boxCondPairs.emplace_back(condition.subjectSlot,
                                              condition.flagSlot);
                }
            }

            if (!boxCondPairs.empty()) {
                std::vector<std::vector<int>> portalSources(
                    static_cast<size_t>(totalCells));
                for (const PortalLink &link : rules_.portalLinks) {
                    if (link.fromMap < 0 || link.toMap < 0)
                        continue;
                    Cell from{static_cast<int16_t>(link.fromMap),
                              static_cast<int16_t>(link.fromX),
                              static_cast<int16_t>(link.fromY)};
                    from = stepCell(from, link.fromNormal);
                    Cell to{static_cast<int16_t>(link.toMap),
                            static_cast<int16_t>(link.toX),
                            static_cast<int16_t>(link.toY)};
                    to = stepCell(to, link.toNormal);
                    if (!walkable(rules_, from) || !walkable(rules_, to))
                        continue;
                    const int fromId = rules_.cellId(from);
                    const int toId = rules_.cellId(to);
                    if (fromId >= 0 && toId >= 0) {
                        portalSources[static_cast<size_t>(toId)].push_back(
                            fromId);
                    }
                }

                std::vector<std::vector<int>> conveyorSources(
                    static_cast<size_t>(totalCells));
                if (rules_.hasConveyors) {
                    const auto collectChain = [&](int startId,
                                                  std::vector<int> &out) {
                        const int slot =
                            rules_.conveyorAtCell[static_cast<size_t>(startId)];
                        if (slot < 0)
                            return;
                        Cell current = rules_.cellAt(startId);
                        Direction direction =
                            rules_.entities[static_cast<size_t>(slot)].exit;
                        std::vector<int> visited{startId};
                        for (int guard = 0; guard < totalCells; ++guard) {
                            const Cell target = stepCell(current, direction);
                            const int link =
                                rules_.portalExit(target, direction);
                            if (link >= 0) {
                                const PortalLink &portal =
                                    rules_.portalLinks[static_cast<size_t>(
                                        link)];
                                Cell landing{
                                    static_cast<int16_t>(portal.toMap),
                                    static_cast<int16_t>(portal.toX),
                                    static_cast<int16_t>(portal.toY)};
                                landing = stepCell(landing, portal.toNormal);
                                if (!walkable(rules_, landing))
                                    return;
                                const int landingId = rules_.cellId(landing);
                                if (landingId < 0)
                                    return;
                                out.push_back(landingId);
                                const int next =
                                    rules_.conveyorAtCell[static_cast<size_t>(
                                        landingId)];
                                if (next < 0)
                                    return;
                                if (std::find(visited.begin(), visited.end(),
                                              landingId) != visited.end()) {
                                    return;
                                }
                                visited.push_back(landingId);
                                current = landing;
                                direction =
                                    rules_.entities[static_cast<size_t>(next)]
                                        .exit;
                                continue;
                            }
                            if (!walkable(rules_, target))
                                return;
                            const int targetId = rules_.cellId(target);
                            if (targetId < 0)
                                return;
                            out.push_back(targetId);
                            const int next =
                                rules_.conveyorAtCell[static_cast<size_t>(
                                    targetId)];
                            if (next < 0)
                                return;
                            if (std::find(visited.begin(), visited.end(),
                                          targetId) != visited.end()) {
                                return;
                            }
                            visited.push_back(targetId);
                            current = target;
                            direction =
                                rules_.entities[static_cast<size_t>(next)].exit;
                        }
                    };
                    for (int slot : rules_.conveyorSlots) {
                        const int startId = rules_.cellId(
                            rules_.entities[static_cast<size_t>(slot)].home);
                        if (startId < 0)
                            continue;
                        std::vector<int> reached;
                        collectChain(startId, reached);
                        for (int cell : reached) {
                            conveyorSources[static_cast<size_t>(cell)]
                                .push_back(startId);
                        }
                    }
                }

                for (const auto &[subSlot, flagSlot] : boxCondPairs) {
                    const Cell flagCell =
                        rules_.entities[static_cast<size_t>(flagSlot)].home;
                    const int flagId = rules_.cellId(flagCell);
                    if (flagId < 0)
                        continue;
                    BoxMatchEntry entry;
                    entry.subjectSlot = subSlot;
                    entry.flagSlot = flagSlot;
                    entry.flagCell = flagCell;
                    entry.reachable = buildBoxReachable(
                        rules_, flagId, portalSources, conveyorSources);
                    boxMatches_.push_back(std::move(entry));
                }
            }
        }

        // 3. 无限推力不动点冻结剥离预计算（无容器且无传送带，且至少 2 个非玩家固体）
        if (!rules_.hasContainers && !rules_.hasConveyors && totalCells > 0) {
            for (int slot : rules_.dynamicSlots) {
                const EntityDef &def =
                    rules_.entities[static_cast<size_t>(slot)];
                if (def.isBox || def.isKey)
                    freezeCandidateSlots_.push_back(slot);
            }

            if (freezeCandidateSlots_.size() >= 2) {
                freezeHasMatchTarget_.assign(freezeCandidateSlots_.size(), 0);
                freezeMatchTarget_.resize(freezeCandidateSlots_.size());
                bool anyMatched = false;

                for (const RuleSet::Condition &condition : rules_.conditions) {
                    if (condition.kind != WinConditionType::Match)
                        continue;
                    const Cell flagCell =
                        rules_.entities[static_cast<size_t>(condition.flagSlot)]
                            .home;
                    for (size_t i = 0; i < freezeCandidateSlots_.size(); ++i) {
                        if (freezeCandidateSlots_[i] == condition.subjectSlot) {
                            freezeHasMatchTarget_[i] = 1;
                            freezeMatchTarget_[i] = flagCell;
                            anyMatched = true;
                        }
                    }
                }

                if (anyMatched) {
                    freezeEnabled_ = true;
                    isDoorCell_.assign(static_cast<size_t>(totalCells), 0);
                    for (int slot : rules_.doorSlots) {
                        const int cid = rules_.cellId(
                            rules_.entities[static_cast<size_t>(slot)].home);
                        if (cid >= 0)
                            isDoorCell_[static_cast<size_t>(cid)] = 1;
                    }

                    // 标记不可移除静态固体格（switch / lamp；不含可开门）
                    std::vector<uint8_t> staticSolid(
                        static_cast<size_t>(totalCells), 0);
                    for (int slot : rules_.switchSlots) {
                        const int cid = rules_.cellId(
                            rules_.entities[static_cast<size_t>(slot)].home);
                        if (cid >= 0)
                            staticSolid[static_cast<size_t>(cid)] = 1;
                    }
                    for (int slot : rules_.lampSlots) {
                        const int cid = rules_.cellId(
                            rules_.entities[static_cast<size_t>(slot)].home);
                        if (cid >= 0)
                            staticSolid[static_cast<size_t>(cid)] = 1;
                    }

                    hardWallMask_.assign(static_cast<size_t>(totalCells), 0);
                    for (int cid = 0; cid < totalCells; ++cid) {
                        const Cell cur = rules_.cellAt(cid);
                        if (rules_.blocked(cur))
                            continue;
                        uint8_t mask = 0;
                        for (Direction d : kDirections) {
                            const Cell adj = stepCell(cur, d);
                            bool hard = false;
                            if (!rules_.validCell(adj)) {
                                hard = true;
                            } else if (rules_.blocked(adj)) {
                                hard = !rules_.hasPortals ||
                                       rules_.portalExit(adj, d) < 0;
                            } else {
                                const int adjId = rules_.cellId(adj);
                                if (adjId >= 0 &&
                                    staticSolid[static_cast<size_t>(adjId)] !=
                                        0) {
                                    hard = true;
                                }
                            }
                            if (hard) {
                                mask |= static_cast<uint8_t>(
                                    1u << static_cast<unsigned>(d));
                            }
                        }
                        hardWallMask_[static_cast<size_t>(cid)] = mask;
                    }
                }
            }
        }

        active_ = staticallyDead_ || hasVisibilityChecks_ ||
                  !boxMatches_.empty() || !mapCutChecks_.empty() ||
                  !oracleNoContainerChecks_.empty() || freezeEnabled_;
    }

    bool DeadlockPruner::hasFrozenMatchBox(const World &world) const {
        const size_t n = freezeCandidateSlots_.size();
        int cellIds[kMaxEntities];
        uint64_t frozenMask = 0;

        for (size_t i = 0; i < n; ++i) {
            const int slot = freezeCandidateSlots_[i];
            if (!world.visible(rules_, slot)) {
                cellIds[i] = -1;
                continue;
            }
            const EntityDef &def = rules_.entities[static_cast<size_t>(slot)];
            const Cell &c = world.cell[slot];
            // 已锁存钥匙无碰撞箱，不构成冻结阻挡
            if (def.isKey && def.keyholeSlot >= 0 &&
                c == rules_.entities[static_cast<size_t>(def.keyholeSlot)]
                         .home) {
                cellIds[i] = -1;
                continue;
            }
            const int cid = rules_.cellId(c);
            if (cid < 0 || isDoorCell_[static_cast<size_t>(cid)] != 0) {
                // 站在门格上的箱子可能被关门切掉，保守排除出冻结集
                cellIds[i] = -1;
                continue;
            }
            cellIds[i] = cid;
            frozenMask |= uint64_t{1} << i;
        }

        if ((frozenMask & (frozenMask - 1)) == 0)
            return false;

        // 沿指定方向穿过连续冻结箱链，判断链末端是否顶死在硬墙上
        const auto chainEndHard = [&](size_t startIdx, Direction dir) -> bool {
            int curCid = cellIds[startIdx];
            const uint8_t dirBit =
                static_cast<uint8_t>(1u << static_cast<unsigned>(dir));
            while (true) {
                if ((hardWallMask_[static_cast<size_t>(curCid)] & dirBit) != 0)
                    return true;
                const Cell nextCell = stepCell(rules_.cellAt(curCid), dir);
                // 墙面若带传送门则非硬墙，箱链末端视为开放
                if (rules_.blocked(nextCell))
                    return false;
                const int nextCid = rules_.cellId(nextCell);
                if (nextCid < 0)
                    return true;
                int found = -1;
                uint64_t m = frozenMask;
                while (m != 0) {
                    const int j = __builtin_ctzll(m);
                    m &= m - 1;
                    if (cellIds[j] == nextCid) {
                        found = j;
                        break;
                    }
                }
                if (found < 0)
                    return false;
                curCid = nextCid;
            }
        };

        // 不动点剥离：只要任一轴（东西或南北）两端皆非硬墙，该箱链可被推手整链推动
        bool changed = true;
        while (changed && frozenMask != 0) {
            changed = false;
            uint64_t m = frozenMask;
            while (m != 0) {
                const int i = __builtin_ctzll(m);
                m &= m - 1;
                const bool hFree =
                    !chainEndHard(static_cast<size_t>(i), Direction::East) &&
                    !chainEndHard(static_cast<size_t>(i), Direction::West);
                if (hFree) {
                    frozenMask &= ~(uint64_t{1} << i);
                    changed = true;
                    continue;
                }
                const bool vFree =
                    !chainEndHard(static_cast<size_t>(i), Direction::North) &&
                    !chainEndHard(static_cast<size_t>(i), Direction::South);
                if (vFree) {
                    frozenMask &= ~(uint64_t{1} << i);
                    changed = true;
                }
            }
        }

        if (frozenMask == 0)
            return false;

        uint64_t m = frozenMask;
        while (m != 0) {
            const int i = __builtin_ctzll(m);
            m &= m - 1;
            if (freezeHasMatchTarget_[static_cast<size_t>(i)] == 0)
                continue;
            const int slot = freezeCandidateSlots_[static_cast<size_t>(i)];
            if (!(world.cell[slot] ==
                  freezeMatchTarget_[static_cast<size_t>(i)])) {
                return true;
            }
        }
        return false;
    }

    bool DeadlockPruner::isDead(const World &world) const {
        if (!active_)
            return false;
        if (staticallyDead_)
            return true;

        if (hasVisibilityChecks_) {
            for (int slot : requiredVisibleSlots_) {
                if (!world.visible(rules_, slot))
                    return true;
            }
        }

        for (const BoxMatchEntry &bm : boxMatches_) {
            if (!world.visible(rules_, bm.subjectSlot))
                return true;
            const int cid = rules_.cellId(world.cell[bm.subjectSlot]);
            if (cid < 0 || bm.reachable[static_cast<size_t>(cid)] == 0)
                return true;
        }

        for (const auto &[mapIndex, hasTrig] : mapCutChecks_) {
            if (hasTrig == 0 &&
                ((world.cut >> static_cast<uint32_t>(mapIndex)) & 1) == 0) {
                return true;
            }
        }

        for (const auto &[slot, targetMap] : oracleNoContainerChecks_) {
            if (targetMap == -2) {
                // 无父箱静态实体的 EntityCut：仍可见则永远无法被切
                if (world.visible(rules_, slot))
                    return true;
            } else {
                if (!world.visible(rules_, slot))
                    return true;
                if (world.cell[slot].map != targetMap)
                    return true;
            }
        }

        if (freezeEnabled_ && hasFrozenMatchBox(world))
            return true;

        return false;
    }

    bool DeadlockPruner::isStaticBoxDead(int subjectSlot, int flagSlot,
                                         int cellId) const {
        for (const BoxMatchEntry &bm : boxMatches_) {
            if (bm.subjectSlot == subjectSlot && bm.flagSlot == flagSlot) {
                if (cellId < 0 ||
                    static_cast<size_t>(cellId) >= bm.reachable.size()) {
                    return true;
                }
                return bm.reachable[static_cast<size_t>(cellId)] == 0;
            }
        }
        return false;
    }

} // namespace parallel
