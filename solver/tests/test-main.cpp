// SPDX-License-Identifier: MIT

#include "harness.h"

#include <iostream>

namespace testing {

    std::vector<TestCase> &registry() {
        static std::vector<TestCase> tests;
        return tests;
    }

    Register::Register(const char *name, void (*function)()) {
        registry().push_back(TestCase{name, function});
    }

    void fail(const char *file, int line, const std::string &message) {
        std::ostringstream stream;
        stream << file << ":" << line << "：" << message;
        throw Failure{stream.str()};
    }

} // namespace testing

int main() {
    int failed = 0;
    for (const testing::TestCase &test : testing::registry()) {
        try {
            test.function();
            std::cout << "[通过] " << test.name << "\n";
        } catch (const testing::Failure &failure) {
            ++failed;
            std::cout << "[失败] " << test.name << "\n  " << failure.message
                      << "\n";
        } catch (const std::exception &error) {
            ++failed;
            std::cout << "[异常] " << test.name << "\n  " << error.what()
                      << "\n";
        }
    }
    std::cout << (failed == 0 ? "全部通过" : "有失败") << "："
              << testing::registry().size() - static_cast<size_t>(failed)
              << "/" << testing::registry().size() << "\n";
    return failed == 0 ? 0 : 1;
}
