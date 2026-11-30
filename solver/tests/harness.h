// SPDX-License-Identifier: MIT

#pragma once

#include <sstream>
#include <string>
#include <vector>

namespace testing {

    struct TestCase {
        std::string name;
        void (*function)();
    };

    std::vector<TestCase> &registry();

    struct Register {
        Register(const char *name, void (*function)());
    };

    struct Failure {
        std::string message;
    };

    [[noreturn]] void fail(const char *file, int line, const std::string &message);

    template <typename T>
    std::string describe(const T &value) {
        std::ostringstream stream;
        stream << value;
        return stream.str();
    }

} // namespace testing

#define TEST(name)                                           \
    static void name();                                      \
    static ::testing::Register register_##name(#name, name); \
    static void name()

#define EXPECT_TRUE(condition)                        \
    do {                                              \
        if (!(condition)) {                           \
            ::testing::fail(__FILE__, __LINE__,       \
                            "期望为真：" #condition); \
        }                                             \
    } while (0)

#define EXPECT_FALSE(condition)                       \
    do {                                              \
        if ((condition)) {                            \
            ::testing::fail(__FILE__, __LINE__,       \
                            "期望为假：" #condition); \
        }                                             \
    } while (0)

#define EXPECT_EQ(a, b)                                                    \
    do {                                                                   \
        const auto &lhs = (a);                                             \
        const auto &rhs = (b);                                             \
        if (!(lhs == rhs)) {                                               \
            ::testing::fail(__FILE__, __LINE__,                            \
                            std::string("期望相等：") + #a + " == " + #b + \
                                "\n  左值：" + ::testing::describe(lhs) +  \
                                "\n  右值：" + ::testing::describe(rhs));  \
        }                                                                  \
    } while (0)

#define EXPECT_NE(a, b)                                                      \
    do {                                                                     \
        const auto &lhs = (a);                                               \
        const auto &rhs = (b);                                               \
        if (lhs == rhs) {                                                    \
            ::testing::fail(__FILE__, __LINE__,                              \
                            std::string("期望不相等：") + #a + " != " + #b); \
        }                                                                    \
    } while (0)
