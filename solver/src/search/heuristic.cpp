// SPDX-License-Identifier: MIT

#include "search/heuristic.h"

#include <algorithm>
#include <deque>
#include <queue>
#include <vector>

namespace parallel {

    namespace {

        constexpr Direction kDirections[kDirectionCount] = {
            Direction::North, Direction::South, Direction::West, Direction::East};

        bool walkable(const RuleSet &rules, const Cell &cell) {
            return !rules.blocked(cell);
        }

        /** 反向表里的一条边：前驱与穿越代价（0/1） */
        struct Edge {
            int from = -1;
            uint8_t cost = 1;
        };

        /** 前向边 u→v 写进 v 的反向邻接表 */
        void addEdge(std::vector<std::vector<Edge>> &reverseAdj, int from, int to,
                     uint8_t cost = 1) {
            if (from < 0 || to < 0 || from == to)
                return;
            reverseAdj[static_cast<size_t>(to)].push_back(Edge{from, cost});
        }

        void addMapEdge(std::vector<std::vector<int>> &adj, int from, int to) {
            if (from < 0 || to < 0 || from == to)
                return;
            if (from >= static_cast<int>(adj.size()) ||
                to >= static_cast<int>(adj.size())) {
                return;
            }
            adj[static_cast<size_t>(from)].push_back(to);
        }

        void addCell(const RuleSet &rules, const Cell &cell,
                     std::vector<int> &roots) {
            const int id = rules.cellId(cell);
            if (id >= 0)
                roots.push_back(id);
        }

        void addMapCells(const RuleSet &rules, int mapIndex,
                         std::vector<int> &roots) {
            if (mapIndex < 0 ||
                mapIndex >= static_cast<int>(rules.maps.size()))
                return;
            const MapInfo &map = rules.maps[static_cast<size_t>(mapIndex)];
            for (int y = 0; y < map.height; ++y) {
                for (int x = 0; x < map.width; ++x) {
                    const Cell cell{static_cast<int16_t>(mapIndex),
                                    static_cast<int16_t>(x),
                                    static_cast<int16_t>(y)};
                    if (!rules.blocked(cell))
                        addCell(rules, cell, roots);
                }
            }
        }

        void addSignalSources(const RuleSet &rules, const EntityDef &def,
                              std::vector<int> &roots) {
            for (int slot = 0; slot < rules.entityCount; ++slot) {
                if (((def.signalMask >> static_cast<uint64_t>(slot)) & 1) ==
                    0) {
                    continue;
                }
                const EntityDef &source =
                    rules.entities[static_cast<size_t>(slot)];
                addCell(rules, source.home, roots);
                if (source.isKeyhole && source.keySlot >= 0) {
                    addCell(rules,
                            rules.entities[static_cast<size_t>(source.keySlot)]
                                .home,
                            roots);
                }
            }
        }

        /** 收集切掉 map 的静态触发来源：父箱格上的门，必要时沿父箱链向上 */
        bool addCutTriggerRoots(const RuleSet &rules, int mapIndex,
                                std::vector<int> &roots) {
            std::vector<uint8_t> visited(rules.maps.size(), 0);
            const bool canMoveCrossMap =
                rules.hasPortals || rules.hasContainers;
            bool found = false;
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
                    // 可移动父箱能被推到同图或跨图（经传送门/容器）的任意门格上；
                    // 只有静态父箱才必须死在原格。漏掉这条会把可解状态误判成 dead。
                    const bool onHome = door.home.map == box.home.map &&
                                        door.home.x == box.home.x &&
                                        door.home.y == box.home.y;
                    if (!onHome && !box.movable)
                        continue;
                    addSignalSources(rules, door, roots);
                    found = true;
                }
                current = box.home.map;
            }
            return found;
        }

        void addLoopRoots(const RuleSet &rules, std::vector<int> &roots) {
            for (int slot : rules.conveyorSlots) {
                addCell(rules,
                        rules.entities[static_cast<size_t>(slot)].home,
                        roots);
            }
            for (const PortalLink &link : rules.portalLinks) {
                if (link.fromMap < 0 || link.toMap < 0)
                    continue;
                Cell from{static_cast<int16_t>(link.fromMap),
                          static_cast<int16_t>(link.fromX),
                          static_cast<int16_t>(link.fromY)};
                from = stepCell(from, link.fromNormal);
                addCell(rules, from, roots);
                Cell to{static_cast<int16_t>(link.toMap),
                        static_cast<int16_t>(link.toX),
                        static_cast<int16_t>(link.toY)};
                to = stepCell(to, link.toNormal);
                addCell(rules, to, roots);
            }
        }

        bool conditionSatisfied(const RuleSet &rules, const World &world,
                                const RuleSet::Condition &condition,
                                uint64_t lamps) {
            switch (condition.kind) {
            case WinConditionType::Match: {
                if (!world.visible(rules, condition.subjectSlot) ||
                    !world.visible(rules, condition.flagSlot)) {
                    return false;
                }
                const Cell &subject = world.cell[condition.subjectSlot];
                const Cell &flag = world.cell[condition.flagSlot];
                return subject.map == flag.map && subject.x == flag.x &&
                       subject.y == flag.y;
            }
            case WinConditionType::EnterOracle: {
                if (!world.visible(rules, condition.subjectSlot))
                    return false;
                const int oracle =
                    rules.oracleOf(condition.mapIndex,
                                   condition.oracleEpsilon);
                return oracle >= 0 &&
                       world.cell[condition.subjectSlot].map == oracle;
            }
            case WinConditionType::Lamps:
                for (const auto &[slot, lit] : condition.lampStates) {
                    if (!world.visible(rules, slot))
                        return false;
                    const bool actual =
                        ((lamps >> static_cast<uint64_t>(slot)) & 1) != 0;
                    if (actual != lit)
                        return false;
                }
                return true;
            case WinConditionType::MapCut:
                return condition.mapIndex >= 0 &&
                       ((world.cut >> static_cast<uint32_t>(
                                          condition.mapIndex)) &
                        1) != 0;
            case WinConditionType::EntityCut:
                return !world.visible(rules, condition.subjectSlot);
            case WinConditionType::SelfContain: {
                if (!world.visible(rules, condition.subjectSlot))
                    return false;
                const EntityDef &def =
                    rules.entities[static_cast<size_t>(
                        condition.subjectSlot)];
                return def.isParabox &&
                       world.cell[condition.subjectSlot].map ==
                           def.targetMap;
            }
            case WinConditionType::Loop:
                return false;
            }
            return false;
        }

    } // namespace

    Heuristic::Heuristic(const RuleSet &rules, Mode mode)
        : rules_(rules), mode_(mode) {
        const int totalCells = rules_.totalCells;
        std::vector<std::vector<Edge>> reverseAdj(
            static_cast<size_t>(totalCells));

        // 1. 相邻可行走格
        for (int id = 0; id < totalCells; ++id) {
            const Cell cell = rules_.cellAt(id);
            if (!walkable(rules_, cell))
                continue;
            for (Direction direction : kDirections) {
                const Cell neighbor = stepCell(cell, direction);
                if (!walkable(rules_, neighbor))
                    continue;
                const int neighborId = rules_.cellId(neighbor);
                if (neighborId >= 0)
                    addEdge(reverseAdj, id, neighborId);
            }
        }

        // 2. 传送门：入口工作格 → 出口工作格（双向，每对两条链接）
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
            addEdge(reverseAdj, rules_.cellId(from), rules_.cellId(to));
        }

        if (mode_ == Mode::Fast) {
            // 3. parabox / clone 进入
            for (const EntityDef &def : rules_.entities) {
                if (!(def.isParabox || def.isClone) || def.targetMap < 0)
                    continue;
                for (Direction direction : kDirections) {
                    const Cell from = stepCell(def.home, opposite(direction));
                    if (!walkable(rules_, from))
                        continue;
                    const Cell landing = rules_.centerCell(
                        def.targetMap,
                        applyOrientation(def.orientation, opposite(direction)));
                    if (!walkable(rules_, landing))
                        continue;
                    addEdge(reverseAdj, rules_.cellId(from),
                            rules_.cellId(landing));
                }
            }

            // 4. parabox 离开：目标图边界 → 父箱外侧
            for (int map = 0; map < rules_.declaredMapCount; ++map) {
                const int parent = rules_.parentOfMap(map);
                if (parent < 0)
                    continue;
                const EntityDef &box =
                    rules_.entities[static_cast<size_t>(parent)];
                const MapInfo &info = rules_.maps[static_cast<size_t>(map)];
                for (int y = 0; y < info.height; ++y) {
                    for (int x = 0; x < info.width; ++x) {
                        Cell boundary{static_cast<int16_t>(map),
                                      static_cast<int16_t>(x),
                                      static_cast<int16_t>(y)};
                        if (!walkable(rules_, boundary))
                            continue;
                        for (Direction direction : kDirections) {
                            if (!rules_.boundaryCell(boundary, direction))
                                continue;
                            const Direction outer = applyOrientation(
                                inverseOrientation(box.orientation), direction);
                            const Cell landing = stepCell(box.home, outer);
                            if (!walkable(rules_, landing))
                                continue;
                            addEdge(reverseAdj, rules_.cellId(boundary),
                                    rules_.cellId(landing));
                        }
                    }
                }
            }

            // 5. 神谕：从 parabox/clone 及其相邻格连到神谕 spawn
            for (const EntityDef &def : rules_.entities) {
                if (!(def.isParabox || def.isClone))
                    continue;
                std::vector<int> sources;
                sources.push_back(rules_.cellId(def.home));
                for (Direction direction : kDirections) {
                    const Cell neighbor = stepCell(def.home, direction);
                    if (walkable(rules_, neighbor))
                        sources.push_back(rules_.cellId(neighbor));
                }
                for (bool epsilon : {true, false}) {
                    // 自指容器：infinity 只能从源地图边界离开，不能从容器格直接进
                    if (!epsilon && def.home.map == def.targetMap)
                        continue;
                    const int oracle = rules_.oracleOf(def.home.map, epsilon);
                    if (oracle < 0)
                        continue;
                    for (Direction direction : kDirections) {
                        Cell spawn = oracleSpawn(epsilon, direction);
                        spawn.map = static_cast<int16_t>(oracle);
                        if (!walkable(rules_, spawn))
                            continue;
                        const int spawnId = rules_.cellId(spawn);
                        for (int source : sources)
                            addEdge(reverseAdj, source, spawnId);
                    }
                }
            }

            // 5b. 自指父箱：从源地图的任意可走边界格离开会进入 infinity
            for (int map = 0; map < rules_.declaredMapCount; ++map) {
                const int parent = rules_.parentOfMap(map);
                if (parent < 0)
                    continue;
                const EntityDef &box =
                    rules_.entities[static_cast<size_t>(parent)];
                if (box.home.map != map)
                    continue;
                const int infinity = rules_.oracleOf(map, false);
                if (infinity < 0)
                    continue;
                std::vector<int> spawns;
                for (Direction direction : kDirections) {
                    Cell spawn = oracleSpawn(false, direction);
                    spawn.map = static_cast<int16_t>(infinity);
                    if (!walkable(rules_, spawn))
                        continue;
                    const int spawnId = rules_.cellId(spawn);
                    if (spawnId >= 0)
                        spawns.push_back(spawnId);
                }
                if (spawns.empty())
                    continue;
                const MapInfo &info = rules_.maps[static_cast<size_t>(map)];
                for (int y = 0; y < info.height; ++y) {
                    for (int x = 0; x < info.width; ++x) {
                        const Cell cell{static_cast<int16_t>(map),
                                        static_cast<int16_t>(x),
                                        static_cast<int16_t>(y)};
                        if (!walkable(rules_, cell))
                            continue;
                        bool boundary = false;
                        for (Direction direction : kDirections) {
                            if (rules_.boundaryCell(cell, direction)) {
                                boundary = true;
                                break;
                            }
                        }
                        if (!boundary)
                            continue;
                        const int from = rules_.cellId(cell);
                        for (int spawn : spawns)
                            addEdge(reverseAdj, from, spawn);
                    }
                }
            }
        }

        if (mode_ == Mode::Safe) {
            // 3/4. 容器进出不再建静态边：parabox 会被推走，用初始 home
            //      生成的 0 代价边既可能高估也可能低估。跨容器距离在
            //      estimate() 里按当前世界动态计算下界。
            // 5. 神谕：有容器时，从每张声明地图的任意格连到 spawn。
            //    一次神谕转移消耗一次输入，所以代价为 1。
            if (rules_.hasContainers) {
                for (int map = 0; map < rules_.declaredMapCount; ++map) {
                    const MapInfo &info = rules_.maps[static_cast<size_t>(map)];
                    const int epsilon = rules_.oracleOf(map, true);
                    const int infinity = rules_.oracleOf(map, false);
                    if (epsilon < 0 && infinity < 0)
                        continue;
                    for (int y = 0; y < info.height; ++y) {
                        for (int x = 0; x < info.width; ++x) {
                            const Cell source{static_cast<int16_t>(map),
                                              static_cast<int16_t>(x),
                                              static_cast<int16_t>(y)};
                            const int sourceId = rules_.cellId(source);
                            if (sourceId < 0)
                                continue;
                            for (bool isEpsilon : {true, false}) {
                                const int oracle =
                                    isEpsilon ? epsilon : infinity;
                                if (oracle < 0)
                                    continue;
                                for (Direction direction : kDirections) {
                                    Cell spawn =
                                        oracleSpawn(isEpsilon, direction);
                                    spawn.map = static_cast<int16_t>(oracle);
                                    if (!walkable(rules_, spawn))
                                        continue;
                                    addEdge(reverseAdj, sourceId,
                                            rules_.cellId(spawn), 1);
                                }
                            }
                        }
                    }
                }
            }
        }

        if (mode_ == Mode::Safe) {
            // 每格到所在图最近可行走边界的距离。跨容器时，容器出口的
            // 真实落点取决于父箱的当前位置，静态边不可采纳；estimate()
            // 用本表 + 当前父箱位置计算动态下界。
            boundaryDistances_.assign(static_cast<size_t>(totalCells), -1);
            for (size_t mapIndex = 0; mapIndex < rules_.maps.size();
                 ++mapIndex) {
                const MapInfo &info = rules_.maps[mapIndex];
                std::deque<int> queue;
                for (int y = 0; y < info.height; ++y) {
                    for (int x = 0; x < info.width; ++x) {
                        const Cell cell{static_cast<int16_t>(mapIndex),
                                        static_cast<int16_t>(x),
                                        static_cast<int16_t>(y)};
                        if (!walkable(rules_, cell))
                            continue;
                        bool boundary = false;
                        for (Direction direction : kDirections) {
                            if (rules_.boundaryCell(cell, direction)) {
                                boundary = true;
                                break;
                            }
                        }
                        if (!boundary)
                            continue;
                        const int id = rules_.cellId(cell);
                        if (id < 0)
                            continue;
                        boundaryDistances_[static_cast<size_t>(id)] = 0;
                        queue.push_back(id);
                    }
                }
                while (!queue.empty()) {
                    const int current = queue.front();
                    queue.pop_front();
                    const int distance =
                        boundaryDistances_[static_cast<size_t>(current)];
                    const Cell cell = rules_.cellAt(current);
                    for (Direction direction : kDirections) {
                        const Cell neighbor = stepCell(cell, direction);
                        if (neighbor.map != cell.map || !walkable(rules_, neighbor))
                            continue;
                        const int id = rules_.cellId(neighbor);
                        if (id < 0 ||
                            boundaryDistances_[static_cast<size_t>(id)] >= 0)
                            continue;
                        boundaryDistances_[static_cast<size_t>(id)] = distance + 1;
                        queue.push_back(id);
                    }
                }
            }
        }

        // 6. 传送带：Fast 连到链条终点；Safe 连到链条上每个中间格
        for (int slot : rules_.conveyorSlots) {
            const EntityDef &def = rules_.entities[static_cast<size_t>(slot)];
            int current = rules_.cellId(def.home);
            if (current < 0)
                continue;

            Direction direction = def.exit;
            std::vector<int> path;
            std::vector<int> visited;
            int landing = -1;
            while (true) {
                if (current < 0)
                    break;
                if (std::find(visited.begin(), visited.end(), current) !=
                    visited.end()) {
                    landing = current;
                    break;
                }
                visited.push_back(current);
                path.push_back(current);
                if (path.size() >
                    static_cast<size_t>(rules_.totalCells)) {
                    landing = current;
                    break;
                }
                const Cell next = stepCell(rules_.cellAt(current), direction);
                if (!walkable(rules_, next)) {
                    landing = current;
                    break;
                }
                const int nextId = rules_.cellId(next);
                if (nextId < 0) {
                    landing = current;
                    break;
                }
                const int nextConveyor =
                    rules_.conveyorAtCell[static_cast<size_t>(nextId)];
                if (nextConveyor < 0) {
                    landing = nextId;
                    break;
                }
                current = nextId;
                direction =
                    rules_.entities[static_cast<size_t>(nextConveyor)].exit;
            }
            if (landing < 0)
                continue;

            std::vector<int> sources;
            sources.push_back(rules_.cellId(def.home));
            for (Direction side : kDirections) {
                if (side == def.exit)
                    continue;
                const Cell neighbor = stepCell(def.home, side);
                if (walkable(rules_, neighbor))
                    sources.push_back(rules_.cellId(neighbor));
            }

            for (int source : sources) {
                if (mode_ == Mode::Fast) {
                    addEdge(reverseAdj, source, landing);
                } else {
                    for (int cell : path)
                        addEdge(reverseAdj, source, cell);
                    addEdge(reverseAdj, source, landing);
                }
            }
        }

        // 7. 地图级连通性（Fast 的跨图回退）
        const int mapCount = static_cast<int>(rules_.maps.size());
        std::vector<std::vector<int>> mapAdj(static_cast<size_t>(mapCount));
        for (const PortalLink &link : rules_.portalLinks)
            addMapEdge(mapAdj, link.fromMap, link.toMap);
        if (mode_ == Mode::Fast) {
            for (const EntityDef &def : rules_.entities) {
                if (def.isParabox) {
                    addMapEdge(mapAdj, def.home.map, def.targetMap);
                    addMapEdge(mapAdj, def.targetMap, def.home.map);
                } else if (def.isClone) {
                    addMapEdge(mapAdj, def.home.map, def.targetMap);
                    const int parent = rules_.parentOfMap(def.targetMap);
                    if (parent >= 0) {
                        addMapEdge(
                            mapAdj, def.targetMap,
                            rules_.entities[static_cast<size_t>(parent)]
                                .home.map);
                    }
                }
            }
            for (int map = 0; map < rules_.declaredMapCount; ++map) {
                const int epsilon = rules_.oracleOf(map, true);
                const int infinity = rules_.oracleOf(map, false);
                if (epsilon >= 0)
                    addMapEdge(mapAdj, map, epsilon);
                if (infinity >= 0)
                    addMapEdge(mapAdj, map, infinity);
            }
        }

        mapDistances_.assign(static_cast<size_t>(mapCount),
                             std::vector<int>(static_cast<size_t>(mapCount),
                                              -1));
        for (int start = 0; start < mapCount; ++start) {
            std::queue<int> queue;
            mapDistances_[static_cast<size_t>(start)][static_cast<size_t>(
                start)] = 0;
            queue.push(start);
            while (!queue.empty()) {
                const int current = queue.front();
                queue.pop();
                for (int next : mapAdj[static_cast<size_t>(current)]) {
                    if (mapDistances_[static_cast<size_t>(start)]
                                     [static_cast<size_t>(next)] >= 0) {
                        continue;
                    }
                    mapDistances_[static_cast<size_t>(start)]
                                 [static_cast<size_t>(next)] =
                                     mapDistances_[static_cast<size_t>(start)]
                                                  [static_cast<size_t>(current)] +
                                     1;
                    queue.push(next);
                }
            }
        }

        // 8. 每个条件的多根距离场
        distances_.assign(rules_.conditions.size(), {});
        lampFields_.assign(rules_.conditions.size(), {});
        conditionHasTrigger_.assign(rules_.conditions.size(), 0);
        const auto buildField = [&](const std::vector<int> &roots) {
            std::vector<int> distance(static_cast<size_t>(totalCells), -1);
            std::deque<int> queue;
            for (int root : roots) {
                if (root < 0 || root >= totalCells)
                    continue;
                if (distance[static_cast<size_t>(root)] >= 0)
                    continue;
                distance[static_cast<size_t>(root)] = 0;
                queue.push_back(root);
            }
            while (!queue.empty()) {
                const int current = queue.front();
                queue.pop_front();
                const int currentDistance =
                    distance[static_cast<size_t>(current)];
                for (const Edge &edge :
                     reverseAdj[static_cast<size_t>(current)]) {
                    const int previous = edge.from;
                    if (previous < 0 || previous >= totalCells)
                        continue;
                    const int candidate = currentDistance + edge.cost;
                    if (distance[static_cast<size_t>(previous)] >= 0 &&
                        candidate >=
                            distance[static_cast<size_t>(previous)]) {
                        continue;
                    }
                    distance[static_cast<size_t>(previous)] = candidate;
                    if (edge.cost == 0) {
                        queue.push_front(previous);
                    } else {
                        queue.push_back(previous);
                    }
                }
            }
            return distance;
        };

        for (size_t index = 0; index < rules_.conditions.size(); ++index) {
            const RuleSet::Condition &condition = rules_.conditions[index];
            std::vector<int> roots;
            bool needField = false;
            switch (condition.kind) {
            case WinConditionType::Match: {
                const int flagId = rules_.cellId(
                    rules_.entities[static_cast<size_t>(condition.flagSlot)]
                        .home);
                if (flagId >= 0) {
                    roots.push_back(flagId);
                    needField = true;
                }
                break;
            }
            case WinConditionType::EnterOracle:
                if (mode_ == Mode::Fast) {
                    const int oracle = rules_.oracleOf(
                        condition.mapIndex, condition.oracleEpsilon);
                    addMapCells(rules_, oracle, roots);
                    needField = !roots.empty();
                }
                break;
            case WinConditionType::SelfContain: {
                const EntityDef &def =
                    rules_.entities[static_cast<size_t>(
                        condition.subjectSlot)];
                addMapCells(rules_, def.targetMap, roots);
                needField = !roots.empty();
                break;
            }
            case WinConditionType::Lamps:
                if (mode_ == Mode::Fast) {
                    for (const auto &[slot, lit] :
                         condition.lampStates) {
                        addSignalSources(
                            rules_,
                            rules_.entities[static_cast<size_t>(slot)],
                            roots);
                    }
                    needField = !roots.empty();
                }
                break;
            case WinConditionType::MapCut: {
                const bool found = addCutTriggerRoots(
                    rules_, condition.mapIndex, roots);
                conditionHasTrigger_[index] = found ? 1 : 0;
                if (mode_ == Mode::Fast)
                    needField = !roots.empty();
                break;
            }
            case WinConditionType::EntityCut:
                if (mode_ == Mode::Fast &&
                    condition.subjectSlot >= 0) {
                    const EntityDef &def =
                        rules_.entities[static_cast<size_t>(
                            condition.subjectSlot)];
                    addCutTriggerRoots(rules_, def.home.map, roots);
                    if (def.movable) {
                        for (const EntityDef &door : rules_.entities) {
                            if (door.isDoor &&
                                door.home.map == def.home.map) {
                                addSignalSources(rules_, door, roots);
                            }
                        }
                    }
                    needField = !roots.empty();
                }
                break;
            case WinConditionType::Loop:
                if (mode_ == Mode::Fast) {
                    addLoopRoots(rules_, roots);
                    needField = !roots.empty();
                }
                break;
            }
            if (needField)
                distances_[index] = buildField(roots);
        }

        // 9. 箱子 match：反向拉箱距离场与可达性场
        pushDistances_.assign(rules_.conditions.size(), {});
        boxReachable_.assign(rules_.conditions.size(), {});
        std::vector<size_t> boxConditions;
        for (size_t index = 0; index < rules_.conditions.size(); ++index) {
            const RuleSet::Condition &condition = rules_.conditions[index];
            if (condition.kind != WinConditionType::Match)
                continue;
            const EntityDef &subject =
                rules_.entities[static_cast<size_t>(condition.subjectSlot)];
            if (subject.isBox)
                boxConditions.push_back(index);
        }
        if (!boxConditions.empty()) {
            // 传送门在反向图里的前驱：箱子从 from 推进表面后落到 to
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
                if (fromId < 0 || toId < 0)
                    continue;
                portalSources[static_cast<size_t>(toId)].push_back(fromId);
            }

            // 传送带免费携带：从任一传送带格出发，沿出口方向走完整条链，
            // 链上后续格都能在 1 步内到达；穿传送门后若落点仍是传送带则继续
            std::vector<std::vector<int>> conveyorSources(
                static_cast<size_t>(totalCells));
            if (rules_.hasConveyors && !rules_.hasContainers) {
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
                        const int link = rules_.portalExit(target, direction);
                        if (link >= 0) {
                            const PortalLink &portal =
                                rules_.portalLinks[static_cast<size_t>(link)];
                            Cell landing{static_cast<int16_t>(portal.toMap),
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
                            direction = rules_
                                            .entities[static_cast<size_t>(next)]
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
                    const int startId =
                        rules_.cellId(rules_.entities[static_cast<size_t>(slot)]
                                          .home);
                    if (startId < 0)
                        continue;
                    std::vector<int> reached;
                    collectChain(startId, reached);
                    for (int cell : reached)
                        conveyorSources[static_cast<size_t>(cell)].push_back(
                            startId);
                }
            }

            // 推手既可以站在箱子背后相邻空地，也可以经由箱子背后墙面上的传送门穿墙推箱
            const auto canPushFrom = [&](const Cell &box, Direction back) {
                const Cell pusher = stepCell(box, back);
                if (walkable(rules_, pusher))
                    return true;
                if (!rules_.hasPortals)
                    return false;
                const int link = rules_.portalExit(pusher, back);
                if (link < 0)
                    return false;
                const PortalLink &portal =
                    rules_.portalLinks[static_cast<size_t>(link)];
                Cell remote{static_cast<int16_t>(portal.toMap),
                            static_cast<int16_t>(portal.toX),
                            static_cast<int16_t>(portal.toY)};
                remote = stepCell(remote, portal.toNormal);
                return walkable(rules_, remote);
            };

            const auto buildReversePush = [&](int flagId, bool withPortals) {
                std::vector<int> distance(static_cast<size_t>(totalCells), -1);
                std::deque<int> queue;
                distance[static_cast<size_t>(flagId)] = 0;
                queue.push_back(flagId);
                while (!queue.empty()) {
                    const int current = queue.front();
                    queue.pop_front();
                    const Cell cell = rules_.cellAt(current);
                    if (!walkable(rules_, cell))
                        continue;
                    const int candidate =
                        distance[static_cast<size_t>(current)] + 1;
                    for (Direction direction : kDirections) {
                        const Direction back = opposite(direction);
                        const Cell box = stepCell(cell, back);
                        if (!walkable(rules_, box) ||
                            !canPushFrom(box, back)) {
                            continue;
                        }
                        const int boxId = rules_.cellId(box);
                        if (boxId < 0 ||
                            distance[static_cast<size_t>(boxId)] >= 0) {
                            continue;
                        }
                        distance[static_cast<size_t>(boxId)] = candidate;
                        queue.push_back(boxId);
                    }
                    if (!withPortals)
                        continue;
                    for (int from : portalSources[static_cast<size_t>(
                             current)]) {
                        if (distance[static_cast<size_t>(from)] >= 0)
                            continue;
                        distance[static_cast<size_t>(from)] = candidate;
                        queue.push_back(from);
                    }
                }
                return distance;
            };

            const auto buildReverseReach = [&](int flagId) {
                std::vector<uint8_t> reachable(static_cast<size_t>(totalCells),
                                               0);
                std::deque<int> queue;
                reachable[static_cast<size_t>(flagId)] = 1;
                queue.push_back(flagId);
                while (!queue.empty()) {
                    const int current = queue.front();
                    queue.pop_front();
                    const Cell cell = rules_.cellAt(current);
                    if (!walkable(rules_, cell))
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
                        if (!walkable(rules_, box) ||
                            !canPushFrom(box, back)) {
                            continue;
                        }
                        add(rules_.cellId(box));
                    }
                    for (int from :
                         portalSources[static_cast<size_t>(current)]) {
                        add(from);
                    }
                    for (int from :
                         conveyorSources[static_cast<size_t>(current)]) {
                        add(from);
                    }
                }
                return reachable;
            };

            for (size_t index : boxConditions) {
                const RuleSet::Condition &condition = rules_.conditions[index];
                const int flagId = rules_.cellId(
                    rules_.entities[static_cast<size_t>(condition.flagSlot)]
                        .home);
                if (flagId < 0)
                    continue;
                // 传送带会把箱子免费带走，Safe 不单独用推箱距离；
                // 无传送带时传送门按静态图的 1 步边计入推箱距离
                pushDistances_[index] =
                    buildReversePush(flagId, !rules_.hasConveyors);
                if (!rules_.hasContainers)
                    boxReachable_[index] = buildReverseReach(flagId);
            }
        }
    }

    int Heuristic::nearestMoverDistance(const std::vector<int> &field,
                                        const World &world) const {
        if (field.empty())
            return -1;
        int best = -1;
        const auto consider = [&](int slot) {
            if (!world.visible(rules_, slot))
                return;
            const int id = rules_.cellId(world.cell[slot]);
            if (id < 0)
                return;
            const int distance = field[static_cast<size_t>(id)];
            if (distance >= 0 && (best < 0 || distance < best))
                best = distance;
        };
        for (int slot : rules_.playerSlots)
            consider(slot);
        if (best < 0) {
            for (int slot : rules_.dynamicSlots)
                consider(slot);
        }
        return best;
    }

    bool Heuristic::dead(const World &world) const {
        const uint64_t lamps = world.litLamps(rules_);
        for (size_t index = 0; index < rules_.conditions.size(); ++index) {
            const RuleSet::Condition &condition = rules_.conditions[index];
            switch (condition.kind) {
            case WinConditionType::Match:
                if (!world.visible(rules_, condition.subjectSlot))
                    return true;
                if (!world.visible(rules_, condition.flagSlot))
                    return true;
                if (!boxReachable_[index].empty()) {
                    // 箱子无论怎么推、被传送带/传送门带到哪里都到不了目标
                    const int subjectId = rules_.cellId(
                        world.cell[condition.subjectSlot]);
                    if (subjectId < 0 ||
                        boxReachable_[index][static_cast<size_t>(subjectId)] ==
                            0) {
                        return true;
                    }
                }
                break;
            case WinConditionType::EnterOracle:
                if (!world.visible(rules_, condition.subjectSlot))
                    return true;
                // 没有容器时无法通过转移链进入神谕；除非主体本来就在里面
                if (!conditionSatisfied(rules_, world, condition, lamps) &&
                    !rules_.hasContainers) {
                    return true;
                }
                break;
            case WinConditionType::SelfContain:
                if (!world.visible(rules_, condition.subjectSlot))
                    return true;
                break;
            case WinConditionType::Lamps:
                for (const auto &[slot, lit] : condition.lampStates) {
                    if (!world.visible(rules_, slot))
                        return true;
                    if (!lit &&
                        !rules_.entities[static_cast<size_t>(slot)]
                             .hasSignals) {
                        // 没有信号源的灯常亮，无法满足 off
                        return true;
                    }
                }
                break;
            case WinConditionType::MapCut:
                if (!conditionSatisfied(rules_, world, condition, lamps) &&
                    !conditionHasTrigger_[index]) {
                    return true;
                }
                break;
            case WinConditionType::EntityCut: {
                if (!world.visible(rules_, condition.subjectSlot))
                    break; // 已经被切，条件已满足
                const EntityDef &def =
                    rules_.entities[static_cast<size_t>(
                        condition.subjectSlot)];
                // 静态实体只能通过切图被切；没有父箱就没有切图来源
                if (!def.movable &&
                    rules_.parentOfMap(def.home.map) < 0) {
                    return true;
                }
                break;
            }
            case WinConditionType::Loop:
                break;
            }
        }
        return false;
    }

    int Heuristic::estimate(const World &world) const {
        if (rules_.conditions.empty())
            return 0;
        if (dead(world))
            return 0;

        const uint64_t lamps = world.litLamps(rules_);
        int total = 0;
        for (size_t index = 0; index < rules_.conditions.size(); ++index) {
            const RuleSet::Condition &condition = rules_.conditions[index];
            int contribution = 0;
            switch (condition.kind) {
            case WinConditionType::Match: {
                const Cell &subject = world.cell[condition.subjectSlot];
                const int subjectId = rules_.cellId(subject);
                int distance =
                    subjectId >= 0 && !distances_[index].empty()
                        ? distances_[index][static_cast<size_t>(subjectId)]
                        : -1;
                if (mode_ == Mode::Safe && distance < 0) {
                    // 跨容器：静态场不含容器边（parabox 会移动，初始
                    // home 建的边不可采纳）。只有「主体在某层容器内、
                    // 目标在其祖先图」时能给出安全下界：先走到当前图
                    // 边界，出容器落在父箱旁边，再递归向上；每层出口
                    // 少算 1 步（落点与父箱相邻）。
                    const int flagMap =
                        rules_
                            .entities[static_cast<size_t>(
                                condition.flagSlot)]
                            .home.map;
                    int map = subject.map;
                    bool ancestor = false;
                    uint32_t seenAncestor = 0;
                    while (map >= 0 &&
                           map < static_cast<int>(rules_.maps.size()) &&
                           ((seenAncestor >> static_cast<uint32_t>(map)) & 1) ==
                               0) {
                        if (map == flagMap) {
                            ancestor = true;
                            break;
                        }
                        seenAncestor |=
                            uint32_t{1} << static_cast<uint32_t>(map);
                        const int parent = rules_.parentOfMap(map);
                        if (parent < 0 || !world.visible(rules_, parent))
                            break;
                        map = world.cell[parent].map;
                    }
                    if (ancestor) {
                        int bound = 0;
                        Cell current = subject;
                        int currentMap = current.map;
                        uint32_t seenClimb = 0;
                        bool ok = true;
                        while (currentMap != flagMap) {
                            if (currentMap < 0 ||
                                currentMap >=
                                    static_cast<int>(rules_.maps.size()) ||
                                ((seenClimb >>
                                  static_cast<uint32_t>(currentMap)) &
                                 1) != 0) {
                                ok = false;
                                break;
                            }
                            seenClimb |=
                                uint32_t{1} << static_cast<uint32_t>(currentMap);
                            const int id = rules_.cellId(current);
                            const int boundary =
                                id >= 0 ? boundaryDistances_[static_cast<size_t>(id)]
                                        : -1;
                            if (boundary < 0) {
                                ok = false;
                                break;
                            }
                            bound += boundary + 1;
                            const int parent = rules_.parentOfMap(currentMap);
                            if (parent < 0 || !world.visible(rules_, parent)) {
                                ok = false;
                                break;
                            }
                            current = world.cell[parent];
                            bound -= 1;
                            if (bound < 0)
                                bound = 0;
                            currentMap = current.map;
                        }
                        if (ok && currentMap == flagMap) {
                            const int id = rules_.cellId(current);
                            const int tail =
                                id >= 0 && !distances_[index].empty()
                                    ? distances_[index][static_cast<size_t>(id)]
                                    : -1;
                            distance = tail >= 0 ? bound + tail : 0;
                        } else {
                            distance = 0;
                        }
                    }
                }
                if (mode_ == Mode::Safe && subjectId >= 0 &&
                    !pushDistances_[index].empty()) {
                    const int push =
                        pushDistances_[index][static_cast<size_t>(subjectId)];
                    if (push >= 0) {
                        if (rules_.hasContainers || rules_.hasConveyors) {
                            // 容器会带走箱子、传送带会免费移动箱子，推箱距离
                            // 可能高估；与现有静态距离取 min 保可采纳
                            if (distance >= 0 && push < distance)
                                distance = push;
                        } else {
                            // 无容器/传送带时箱子每输入最多动一格，推箱距离
                            // 与静态距离都是可采纳下界，取较大者收紧
                            distance = distance >= 0
                                           ? std::max(distance, push)
                                           : push;
                        }
                    }
                }
                if (mode_ == Mode::Fast && subjectId >= 0 &&
                    !pushDistances_[index].empty()) {
                    const int push =
                        pushDistances_[index][static_cast<size_t>(subjectId)];
                    if (push >= 0) {
                        distance = distance >= 0
                                       ? std::max(distance, push)
                                       : push;
                    }
                }
                if (distance < 0 && mode_ == Mode::Fast &&
                    !mapDistances_.empty()) {
                    const int subjectMap = subject.map;
                    const int flagMap =
                        rules_
                            .entities[static_cast<size_t>(
                                condition.flagSlot)]
                            .home.map;
                    if (subjectMap >= 0 && flagMap >= 0 &&
                        subjectMap <
                            static_cast<int>(mapDistances_.size()) &&
                        flagMap <
                            static_cast<int>(mapDistances_.size())) {
                        distance =
                            mapDistances_[static_cast<size_t>(subjectMap)]
                                         [static_cast<size_t>(flagMap)];
                    }
                }
                if (distance < 0)
                    distance = 0;
                contribution = distance;
                break;
            }
            case WinConditionType::EnterOracle: {
                if (conditionSatisfied(rules_, world, condition, lamps))
                    break;
                if (mode_ == Mode::Safe) {
                    contribution = 1;
                    break;
                }
                const int id =
                    rules_.cellId(world.cell[condition.subjectSlot]);
                const int distance =
                    id >= 0 && !distances_[index].empty()
                        ? distances_[index][static_cast<size_t>(id)]
                        : -1;
                contribution = distance >= 0 ? distance : 1;
                break;
            }
            case WinConditionType::SelfContain: {
                if (conditionSatisfied(rules_, world, condition, lamps))
                    break;
                const int id =
                    rules_.cellId(world.cell[condition.subjectSlot]);
                const int distance =
                    id >= 0 && !distances_[index].empty()
                        ? distances_[index][static_cast<size_t>(id)]
                        : -1;
                contribution = distance >= 0 ? distance : 1;
                break;
            }
            case WinConditionType::Lamps: {
                if (conditionSatisfied(rules_, world, condition, lamps))
                    break;
                if (mode_ == Mode::Safe) {
                    contribution = 1;
                    break;
                }
                const int distance =
                    nearestMoverDistance(distances_[index], world);
                contribution = distance >= 0 ? distance + 1 : 1;
                break;
            }
            case WinConditionType::MapCut:
            case WinConditionType::EntityCut:
            case WinConditionType::Loop: {
                if (condition.kind != WinConditionType::Loop &&
                    conditionSatisfied(rules_, world, condition, lamps)) {
                    break;
                }
                if (mode_ == Mode::Safe) {
                    contribution = 1;
                    break;
                }
                const int distance =
                    nearestMoverDistance(distances_[index], world);
                contribution = distance >= 0 ? distance + 1 : 1;
                break;
            }
            }

            if (mode_ == Mode::Fast) {
                total += contribution;
                if (total > 100000)
                    total = 100000;
            } else if (contribution > total) {
                total = contribution;
            }
        }
        return total;
    }

} // namespace parallel
