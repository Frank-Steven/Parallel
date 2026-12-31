cmake_minimum_required(VERSION 3.20)
project(parallel_solver LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

option(SOLVER_LTO "Enable interprocedural optimization for Release" OFF)
option(SOLVER_NATIVE "Enable native CPU tuning (-mcpu/-march=native)" OFF)

if(SOLVER_LTO)
    set(CMAKE_INTERPROCEDURAL_OPTIMIZATION_RELEASE ON)
endif()

set(SOLVER_WARNINGS -Wall -Wextra -Wpedantic)
set(SOLVER_NATIVE_FLAG)
if(SOLVER_NATIVE)
    if(APPLE AND CMAKE_SYSTEM_PROCESSOR MATCHES "arm64|aarch64")
        set(SOLVER_NATIVE_FLAG -mcpu=native)
    else()
        set(SOLVER_NATIVE_FLAG -march=native)
    endif()
endif()

find_package(Threads REQUIRED)

add_library(parallel_core STATIC
    src/util/json.cpp
    src/engine/direction.cpp
    src/engine/level.cpp
    src/engine/rules.cpp
    src/engine/world.cpp
    src/engine/momentum.cpp
    src/engine/momentum-chain.cpp
    src/engine/signals.cpp
    src/engine/turn.cpp
    src/engine/reverse.cpp
    src/analysis/metrics.cpp
    src/analysis/graph-export.cpp
    src/search/deadlock.cpp
    src/search/search.cpp
    src/search/heuristic.cpp
    src/cli/notation.cpp
    src/cli/render.cpp
    src/cli/session.cpp
    src/cli/state-json.cpp
    src/cli/terminal.cpp
    src/cli/tui/app.cpp
    src/cli/tui/frame.cpp
    src/cli/tui/hint.cpp
    src/cli/tui/keys.cpp
    src/cli/tui/screen.cpp
    src/cli/cli.cpp
)
target_include_directories(parallel_core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(parallel_core PUBLIC Threads::Threads)
target_compile_options(parallel_core PRIVATE ${SOLVER_WARNINGS} ${SOLVER_NATIVE_FLAG})

add_executable(parallel_solver src/cli/main.cpp)
target_link_libraries(parallel_solver PRIVATE parallel_core)

add_executable(parallel_solver_tests
    tests/test-main.cpp
    tests/test-json.cpp
    tests/test-level.cpp
    tests/test-key.cpp
    tests/test-turn.cpp
    tests/test-reverse.cpp
    tests/test-analyze.cpp
    tests/test-graph-export.cpp
    tests/test-notation.cpp
    tests/test-render.cpp
    tests/test-session.cpp
    tests/test-state-json.cpp
    tests/test-tui-frame.cpp
    tests/test-tui-hint.cpp
    tests/test-tui-keys.cpp
    tests/test-tui-screen.cpp
    tests/test-astar.cpp
    tests/test-trace.cpp
    tests/test-solve.cpp
    tests/test-symmetry.cpp
    tests/test-via.cpp
    tests/test-cli.cpp
)
target_link_libraries(parallel_solver_tests PRIVATE parallel_core)
target_include_directories(parallel_solver_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/tests)
target_compile_options(parallel_solver_tests PRIVATE ${SOLVER_WARNINGS})
target_compile_definitions(parallel_solver_tests PRIVATE
    PARALLEL_REPO_ROOT="${CMAKE_CURRENT_SOURCE_DIR}/.."
)

enable_testing()
add_test(NAME solver_tests COMMAND parallel_solver_tests)
