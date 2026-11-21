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
        }

        if (mode_ == Mode::Safe) {
            // 3. 容器进入：一次输入可以连进多个容器，边代价取 0 才是下界。
            //    转移链可能直接落在容器格上，所以 home 也作为 source。
            for (const EntityDef &def : rules_.entities) {
                if (!(def.isParabox || def.isClone) || def.targetMap < 0)
                    continue;
                std::vector<int> sources;
                sources.push_back(rules_.cellId(def.home));
                for (Direction direction : kDirections) {
                    const Cell neighbor = stepCell(def.home, direction);
                    if (!walkable(rules_, neighbor))
                        continue;
                    sources.push_back(rules_.cellId(neighbor));
                }
                std::vector<int> landings;
                for (Direction side : kDirections) {
                    const Cell landing = rules_.centerCell(def.targetMap, side);
                    if (!walkable(rules_, landing))
                        continue;
                    landings.push_back(rules_.cellId(landing));
                }
                for (int source : sources) {
                    for (int landing : landings)
                        addEdge(reverseAdj, source, landing, 0);
                }
            }

            // 4. 容器离开：目标图边界 → 父箱外侧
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
                                    rules_.cellId(landing), 0);
                        }
                    }
                }
            }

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

        // 8. 每个条件 flag 的反向 0-1 BFS
        distances_.assign(rules_.conditions.size(), {});
        for (size_t index = 0; index < rules_.conditions.size(); ++index) {
            const RuleSet::Condition &condition = rules_.conditions[index];
            if (condition.kind != WinConditionType::Match)
                continue;
            std::vector<int> &distance = distances_[index];
            distance.assign(static_cast<size_t>(totalCells), -1);
            const EntityDef &flag =
                rules_.entities[static_cast<size_t>(condition.flagSlot)];
            const int flagId = rules_.cellId(flag.home);
            if (flagId < 0)
                continue;
            std::deque<int> queue;
            distance[static_cast<size_t>(flagId)] = 0;
            queue.push_back(flagId);
            while (!queue.empty()) {
                const int current = queue.front();
                queue.pop_front();
                const int currentDistance =
                    distance[static_cast<size_t>(current)];
                for (const Edge &edge : reverseAdj[static_cast<size_t>(current)]) {
                    const int previous = edge.from;
                    const int candidate = currentDistance + edge.cost;
                    if (distance[static_cast<size_t>(previous)] >= 0 &&
                        candidate >= distance[static_cast<size_t>(previous)]) {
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
        }
    }

    bool Heuristic::dead(const World &world) const {
        for (const RuleSet::Condition &condition : rules_.conditions) {
            if (condition.kind != WinConditionType::Match)
                continue;
            if (!world.visible(rules_, condition.subjectSlot))
                return true;
            if (!world.visible(rules_, condition.flagSlot))
                return true;
        }
        return false;
    }

    int Heuristic::estimate(const World &world) const {
        if (rules_.conditions.empty())
            return 0;
        if (dead(world))
            return 0;

        int total = 0;
        for (size_t index = 0; index < rules_.conditions.size(); ++index) {
            const RuleSet::Condition &condition = rules_.conditions[index];
            if (condition.kind != WinConditionType::Match)
                continue;
            const Cell &subject = world.cell[condition.subjectSlot];
            const int subjectId = rules_.cellId(subject);
            int distance = subjectId >= 0
                               ? distances_[index][static_cast<size_t>(
                                     subjectId)]
                               : -1;

            if (distance < 0 && mode_ == Mode::Fast &&
                !mapDistances_.empty()) {
                const int subjectMap = subject.map;
                const int flagMap =
                    rules_.entities[static_cast<size_t>(condition.flagSlot)]
                        .home.map;
                if (subjectMap >= 0 && flagMap >= 0 &&
                    subjectMap < static_cast<int>(mapDistances_.size()) &&
                    flagMap < static_cast<int>(mapDistances_.size())) {
                    distance =
                        mapDistances_[static_cast<size_t>(subjectMap)]
                                     [static_cast<size_t>(flagMap)];
                }
            }
            if (distance < 0)
                distance = 0;

            if (mode_ == Mode::Fast) {
                total += distance;
                if (total > 100000)
                    total = 100000;
            } else if (distance > total) {
                total = distance;
            }
        }
        return total;
    }

} // namespace parallel
