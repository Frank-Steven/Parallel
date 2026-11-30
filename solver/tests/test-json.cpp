// SPDX-License-Identifier: MIT

#include "harness.h"
#include "util/json.h"

#include <stdexcept>

using parallel::Json;
using parallel::parseJson;

TEST(json_对象与数组) {
    const Json root = parseJson(R"({
        "maps": [{"id": "m", "tiles": ["WWW", "W.W", "WWW"]}],
        "n": 12,
        "flag": true,
        "none": null
    })");
    EXPECT_TRUE(root.type == Json::Type::Object);
    EXPECT_EQ(root.at("n").number, 12.0);
    EXPECT_TRUE(root.at("flag").boolean);
    EXPECT_TRUE(root.at("none").type == Json::Type::Null);
    const Json &maps = root.at("maps");
    EXPECT_EQ(maps.array.size(), size_t{1});
    EXPECT_EQ(maps.array[0].at("id").string, std::string("m"));
    EXPECT_EQ(maps.array[0].at("tiles").array.size(), size_t{3});
}

TEST(json_转义与代理对) {
    const Json root = parseJson(R"({"s": "a\"b\\c\n\u4e2d\ud83d\ude00"})");
    EXPECT_EQ(root.at("s").string,
              std::string("a\"b\\c\n\xe4\xb8\xad\xf0\x9f\x98\x80"));
}

TEST(json_负数与指数) {
    const Json root = parseJson("[-1, 1.5, 2e3, -2.5e-1]");
    EXPECT_EQ(root.array.size(), size_t{4});
    EXPECT_EQ(root.array[0].number, -1.0);
    EXPECT_EQ(root.array[1].number, 1.5);
    EXPECT_EQ(root.array[2].number, 2000.0);
    EXPECT_EQ(root.array[3].number, -0.25);
}

TEST(json_错误带位置) {
    bool thrown = false;
    try {
        parseJson("{\n  \"a\": [1,]\n}");
    } catch (const std::runtime_error &error) {
        thrown = true;
        const std::string message = error.what();
        EXPECT_TRUE(message.find("第 2 行") != std::string::npos);
    }
    EXPECT_TRUE(thrown);
}

TEST(json_拒绝多余内容) {
    bool thrown = false;
    try {
        parseJson("{} {}");
    } catch (const std::runtime_error &) {
        thrown = true;
    }
    EXPECT_TRUE(thrown);
}
