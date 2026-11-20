cmake_minimum_required(VERSION 3.20)
project(parallel_solver LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

set(SOLVER_WARNINGS -Wall -Wextra -Wpedantic)

add_library(parallel_core STATIC
    src/json.cpp
    src/direction.cpp
    src/level.cpp
    src/rules.cpp
    src/world.cpp
    src/momentum.cpp
    src/momentum-chain.cpp
    src/signals.cpp
    src/turn.cpp
    src/search.cpp
)
target_include_directories(parallel_core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_compile_options(parallel_core PRIVATE ${SOLVER_WARNINGS})

add_executable(parallel_solver src/main.cpp)
target_link_libraries(parallel_solver PRIVATE parallel_core)

add_executable(parallel_solver_tests
    tests/test-main.cpp
    tests/test-json.cpp
    tests/test-level.cpp
    tests/test-key.cpp
    tests/test-turn.cpp
    tests/test-trace.cpp
    tests/test-solve.cpp
)
target_link_libraries(parallel_solver_tests PRIVATE parallel_core)
target_include_directories(parallel_solver_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/tests)
target_compile_options(parallel_solver_tests PRIVATE ${SOLVER_WARNINGS})
target_compile_definitions(parallel_solver_tests PRIVATE
    PARALLEL_REPO_ROOT="${CMAKE_CURRENT_SOURCE_DIR}/.."
)

enable_testing()
add_test(NAME solver_tests COMMAND parallel_solver_tests)
