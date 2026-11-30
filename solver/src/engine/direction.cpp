// SPDX-License-Identifier: MIT

#include "engine/direction.h"

namespace parallel {

    bool parseDirectionName(std::string_view name, Direction &out) {
        if (name == "north") {
            out = Direction::North;
            return true;
        }
        if (name == "south") {
            out = Direction::South;
            return true;
        }
        if (name == "east") {
            out = Direction::East;
            return true;
        }
        if (name == "west") {
            out = Direction::West;
            return true;
        }
        return false;
    }

    std::string_view directionName(Direction direction) {
        switch (direction) {
        case Direction::North:
            return "north";
        case Direction::South:
            return "south";
        case Direction::East:
            return "east";
        case Direction::West:
            return "west";
        }
        return "north";
    }

    std::string_view directionEnumName(Direction direction) {
        switch (direction) {
        case Direction::North:
            return "NORTH";
        case Direction::South:
            return "SOUTH";
        case Direction::East:
            return "EAST";
        case Direction::West:
            return "WEST";
        }
        return "NORTH";
    }

} // namespace parallel
