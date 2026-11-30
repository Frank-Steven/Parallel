// SPDX-License-Identifier: MIT

#include "cli/state-json.h"

#include "engine/direction.h"

#include <sstream>
#include <stdexcept>
#include <string_view>

namespace parallel {

    namespace {

        std::string quote(std::string_view text) {
            std::string out;
            out.reserve(text.size() + 2);
            out += '"';
            for (char c : text) {
                switch (c) {
                case '"':
                    out += "\\\"";
                    break;
                case '\\':
                    out += "\\\\";
                    break;
                case '\n':
                    out += "\\n";
                    break;
                case '\r':
                    out += "\\r";
                    break;
                case '\t':
                    out += "\\t";
                    break;
                default:
                    if (static_cast<unsigned char>(c) < 0x20) {
                        out += "\\u00";
                        constexpr char kHex[] = "0123456789abcdef";
                        out += kHex[(c >> 4) & 0xf];
                        out += kHex[c & 0xf];
                    } else {
                        out += c;
                    }
                    break;
                }
            }
            out += '"';
            return out;
        }

        const char *objectTypeName(ObjectType type) {
            switch (type) {
            case ObjectType::Player:
                return "player";
            case ObjectType::Box:
                return "box";
            case ObjectType::Flag:
                return "flag";
            case ObjectType::Conveyor:
                return "conveyor";
            case ObjectType::Door:
                return "door";
            case ObjectType::Plate:
                return "plate";
            case ObjectType::Switch:
                return "switch";
            case ObjectType::Key:
                return "key";
            case ObjectType::Keyhole:
                return "keyhole";
            case ObjectType::Lamp:
                return "lamp";
            case ObjectType::Parabox:
                return "parabox";
            case ObjectType::Clone:
                return "clone";
            case ObjectType::Portal:
                return "portal";
            }
            return "player";
        }

        std::string orientationJson(int slot, const World &world) {
            const Orientation orientation{world.orient[slot]};
            const int rotation = orientationRotation(orientation);
            const bool mirrored = orientationMirrored(orientation);
            if (rotation == 0 && !mirrored)
                return {};
            std::string out = ",\"orientation\":{";
            if (rotation != 0)
                out += "\"rotation\":" + std::to_string(rotation);
            if (mirrored) {
                if (rotation != 0)
                    out += ',';
                out += "\"mirrored\":true";
            }
            out += '}';
            return out;
        }

        std::string portalEndJson(const PortalEnd &end) {
            return "\"mapId\":" + quote(end.mapId) +
                   ",\"position\":{\"x\":" + std::to_string(end.x) +
                   ",\"y\":" + std::to_string(end.y) +
                   "},\"direction\":" + quote(directionName(end.direction));
        }

        std::string signalsJson(const LevelObject &object) {
            std::string out = ",\"signals\":[";
            for (size_t i = 0; i < object.signals.size(); ++i) {
                if (i > 0)
                    out += ',';
                out += quote(object.signals[i]);
            }
            out += ']';
            if (object.signalAll)
                out += ",\"signalMode\":\"all\"";
            return out;
        }

        std::string objectJson(const LevelObject &object, const RuleSet &rules,
                               const World &world) {
            std::string out = "{\"type\":" + quote(objectTypeName(object.type));
            out += ",\"id\":" + quote(object.id);

            if (object.type == ObjectType::Portal) {
                out += ",\"a\":{" + portalEndJson(object.a) + "}";
                out += ",\"b\":{" + portalEndJson(object.b) + "}";
                out += '}';
                return out;
            }

            const auto slotIt = rules.slotById.find(object.id);
            if (slotIt == rules.slotById.end()) {
                throw std::runtime_error("cannot export state: unknown object " +
                                         object.id);
            }
            const int slot = slotIt->second;
            const bool alive = ((world.alive >> slot) & 1) != 0;
            const Cell &cell = world.cell[slot];
            if (cell.map < 0 ||
                cell.map >= static_cast<int>(rules.maps.size())) {
                throw std::runtime_error(
                    "cannot export state: object has no map: " + object.id);
            }
            out += ",\"map\":" + quote(rules.maps[static_cast<size_t>(cell.map)].id);
            out += ",\"position\":{\"x\":" + std::to_string(cell.x) +
                   ",\"y\":" + std::to_string(cell.y) + '}';
            if (!alive)
                out += ",\"cut\":true";
            out += orientationJson(slot, world);

            switch (object.type) {
            case ObjectType::Conveyor:
                out += ",\"entrance\":" + quote(directionName(object.entrance));
                out += ",\"exit\":" + quote(directionName(object.exit));
                break;
            case ObjectType::Door:
            case ObjectType::Lamp:
                out += signalsJson(object);
                break;
            case ObjectType::Switch:
                if (((world.latch >> slot) & 1) != 0)
                    out += ",\"active\":true";
                break;
            case ObjectType::Keyhole:
                out += ",\"key\":" + quote(object.key);
                break;
            case ObjectType::Parabox:
                out += ",\"target\":" + quote(object.target);
                break;
            case ObjectType::Clone:
                out += ",\"of\":" + quote(object.of);
                break;
            default:
                break;
            }
            out += '}';
            return out;
        }

        std::string conditionJson(const WinCondition &condition) {
            std::string out = "{\"type\":";
            switch (condition.type) {
            case WinConditionType::Match:
                out += "\"match\"";
                out += ",\"player\":" + quote(condition.player);
                out += ",\"flag\":" + quote(condition.flag);
                break;
            case WinConditionType::EnterOracle:
                out += "\"enter-oracle\"";
                out += ",\"player\":" + quote(condition.player);
                out += ",\"source\":" + quote(condition.source);
                out += ",\"kind\":";
                out += condition.oracleEpsilon ? "\"epsilon\"" : "\"infinity\"";
                break;
            case WinConditionType::Lamps: {
                out += "\"lamps\"";
                out += ",\"on\":[";
                for (size_t i = 0; i < condition.on.size(); ++i) {
                    if (i > 0)
                        out += ',';
                    out += quote(condition.on[i]);
                }
                out += "],\"off\":[";
                for (size_t i = 0; i < condition.off.size(); ++i) {
                    if (i > 0)
                        out += ',';
                    out += quote(condition.off[i]);
                }
                out += ']';
                break;
            }
            case WinConditionType::MapCut:
                out += "\"map-cut\"";
                out += ",\"map\":" + quote(condition.map);
                break;
            case WinConditionType::EntityCut:
                out += "\"entity-cut\"";
                out += ",\"player\":" + quote(condition.player);
                break;
            case WinConditionType::SelfContain:
                out += "\"self-contain\"";
                out += ",\"player\":" + quote(condition.player);
                break;
            case WinConditionType::Loop:
                out += "\"loop\"";
                break;
            }
            out += '}';
            return out;
        }

    } // namespace

    StateJsonResult levelStateJson(const LevelData &level,
                                   const RuleSet &rules, const World &world,
                                   bool looped) {
        StateJsonResult result;

        std::ostringstream out;
        out << "{\n  \"maps\": [";
        for (size_t i = 0; i < level.maps.size(); ++i) {
            const MapData &map = level.maps[i];
            out << (i == 0 ? "" : ",") << "\n    {\"id\":" << quote(map.id)
                << ",\"tiles\":[";
            for (size_t row = 0; row < map.tiles.size(); ++row) {
                if (row > 0)
                    out << ',';
                out << quote(map.tiles[row]);
            }
            out << "]}";
        }
        out << "\n  ],\n  \"objects\": [";
        for (size_t i = 0; i < level.objects.size(); ++i) {
            out << (i == 0 ? "" : ",") << "\n    "
                << objectJson(level.objects[i], rules, world);
        }
        out << "\n  ],\n  \"conditions\": [";
        for (size_t i = 0; i < level.conditions.size(); ++i) {
            out << (i == 0 ? "" : ",") << "\n    "
                << conditionJson(level.conditions[i]);
        }
        out << "\n  ]";
        if (world.cut != 0) {
            out << ",\n  \"cutMaps\": [";
            bool first = true;
            for (size_t map = 0; map < rules.maps.size(); ++map) {
                if (((world.cut >> static_cast<uint32_t>(map)) & 1) == 0)
                    continue;
                if (!first)
                    out << ',';
                first = false;
                out << "\n    " << quote(rules.maps[map].id);
            }
            out << "\n  ]";
        }
        if (looped)
            out << ",\n  \"looped\": true";
        out << "\n}\n";
        result.text = out.str();
        return result;
    }

} // namespace parallel
