// SPDX-License-Identifier: MIT

#include "util/json.h"

#include <cmath>
#include <cstdlib>
#include <stdexcept>

namespace parallel {

    namespace {

        [[noreturn]] void fail(std::string_view message, size_t line, size_t column) {
            throw std::runtime_error("JSON 解析失败（第 " + std::to_string(line) +
                                     " 行第 " + std::to_string(column) + " 列）：" +
                                     std::string(message));
        }

        /** 递归下降解析器；行列号按 1 起始 */
        class Parser {
        public:
            explicit Parser(std::string_view text) : text_(text) {}

            Json parseDocument() {
                skipWhitespace();
                Json value = parseValue();
                skipWhitespace();
                if (pos_ != text_.size())
                    fail("根值之后还有多余内容", line_, column_);
                return value;
            }

        private:
            std::string_view text_;
            size_t pos_ = 0;
            size_t line_ = 1;
            size_t column_ = 1;

            bool eof() const { return pos_ >= text_.size(); }
            char peek() const { return text_[pos_]; }

            char take() {
                char c = text_[pos_++];
                if (c == '\n') {
                    ++line_;
                    column_ = 1;
                } else {
                    ++column_;
                }
                return c;
            }

            void skipWhitespace() {
                while (!eof()) {
                    char c = peek();
                    if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
                        take();
                    } else {
                        break;
                    }
                }
            }

            void expect(char expected, std::string_view what) {
                if (eof() || peek() != expected)
                    fail(what, line_, column_);
                take();
            }

            Json parseValue() {
                if (eof())
                    fail("缺少值", line_, column_);
                switch (peek()) {
                case '{':
                    return parseObject();
                case '[':
                    return parseArray();
                case '"': {
                    Json value;
                    value.type = Json::Type::String;
                    value.string = parseString();
                    return value;
                }
                case 't':
                    expectLiteral("true");
                    return makeBool(true);
                case 'f':
                    expectLiteral("false");
                    return makeBool(false);
                case 'n':
                    expectLiteral("null");
                    return Json{};
                default:
                    return parseNumber();
                }
            }

            static Json makeBool(bool value) {
                Json json;
                json.type = Json::Type::Bool;
                json.boolean = value;
                return json;
            }

            void expectLiteral(std::string_view literal) {
                for (char expected : literal) {
                    if (eof() || peek() != expected) {
                        fail("无法识别的字面量", line_, column_);
                    }
                    take();
                }
            }

            Json parseObject() {
                expect('{', "对象应以 { 开始");
                Json value;
                value.type = Json::Type::Object;
                skipWhitespace();
                if (!eof() && peek() == '}') {
                    take();
                    return value;
                }
                while (true) {
                    skipWhitespace();
                    if (eof() || peek() != '"')
                        fail("对象的键必须是字符串", line_, column_);
                    std::string key = parseString();
                    skipWhitespace();
                    expect(':', "键之后应为 :");
                    skipWhitespace();
                    value.object.emplace_back(std::move(key), parseValue());
                    skipWhitespace();
                    if (eof())
                        fail("对象未闭合", line_, column_);
                    char c = take();
                    if (c == '}')
                        return value;
                    if (c != ',')
                        fail("对象成员之间应为 ,", line_, column_);
                }
            }

            Json parseArray() {
                expect('[', "数组应以 [ 开始");
                Json value;
                value.type = Json::Type::Array;
                skipWhitespace();
                if (!eof() && peek() == ']') {
                    take();
                    return value;
                }
                while (true) {
                    skipWhitespace();
                    value.array.push_back(parseValue());
                    skipWhitespace();
                    if (eof())
                        fail("数组未闭合", line_, column_);
                    char c = take();
                    if (c == ']')
                        return value;
                    if (c != ',')
                        fail("数组元素之间应为 ,", line_, column_);
                }
            }

            std::string parseString() {
                expect('"', "字符串应以 \" 开始");
                std::string out;
                while (true) {
                    if (eof())
                        fail("字符串未闭合", line_, column_);
                    unsigned char c = static_cast<unsigned char>(take());
                    if (c == '"')
                        return out;
                    if (c < 0x20)
                        fail("字符串中出现未转义的控制字符", line_, column_);
                    if (c != '\\') {
                        out.push_back(static_cast<char>(c));
                        continue;
                    }

                    if (eof())
                        fail("转义序列未完成", line_, column_);
                    char escape = take();
                    switch (escape) {
                    case '"':
                        out.push_back('"');
                        break;
                    case '\\':
                        out.push_back('\\');
                        break;
                    case '/':
                        out.push_back('/');
                        break;
                    case 'b':
                        out.push_back('\b');
                        break;
                    case 'f':
                        out.push_back('\f');
                        break;
                    case 'n':
                        out.push_back('\n');
                        break;
                    case 'r':
                        out.push_back('\r');
                        break;
                    case 't':
                        out.push_back('\t');
                        break;
                    case 'u': {
                        unsigned codepoint = parseHex4();
                        if (codepoint >= 0xD800 && codepoint <= 0xDBFF) {
                            // 高代理：必须紧跟一个低位代理
                            if (eof() || take() != '\\' || eof() || take() != 'u') {
                                fail("代理对不完整", line_, column_);
                            }
                            unsigned low = parseHex4();
                            if (low < 0xDC00 || low > 0xDFFF) {
                                fail("代理对不完整", line_, column_);
                            }
                            codepoint =
                                0x10000 + ((codepoint - 0xD800) << 10) + (low - 0xDC00);
                        } else if (codepoint >= 0xDC00 && codepoint <= 0xDFFF) {
                            fail("孤立的低位代理", line_, column_);
                        }
                        appendUtf8(out, codepoint);
                        break;
                    }
                    default:
                        fail("未知的转义序列", line_, column_);
                    }
                }
            }

            unsigned parseHex4() {
                unsigned value = 0;
                for (int i = 0; i < 4; ++i) {
                    if (eof())
                        fail("\\u 需要 4 位十六进制", line_, column_);
                    char c = take();
                    value <<= 4;
                    if (c >= '0' && c <= '9') {
                        value |= static_cast<unsigned>(c - '0');
                    } else if (c >= 'a' && c <= 'f') {
                        value |= static_cast<unsigned>(c - 'a' + 10);
                    } else if (c >= 'A' && c <= 'F') {
                        value |= static_cast<unsigned>(c - 'A' + 10);
                    } else {
                        fail("\\u 需要 4 位十六进制", line_, column_);
                    }
                }
                return value;
            }

            static void appendUtf8(std::string &out, unsigned codepoint) {
                if (codepoint <= 0x7F) {
                    out.push_back(static_cast<char>(codepoint));
                } else if (codepoint <= 0x7FF) {
                    out.push_back(static_cast<char>(0xC0 | (codepoint >> 6)));
                    out.push_back(static_cast<char>(0x80 | (codepoint & 0x3F)));
                } else if (codepoint <= 0xFFFF) {
                    out.push_back(static_cast<char>(0xE0 | (codepoint >> 12)));
                    out.push_back(static_cast<char>(0x80 | ((codepoint >> 6) & 0x3F)));
                    out.push_back(static_cast<char>(0x80 | (codepoint & 0x3F)));
                } else {
                    out.push_back(static_cast<char>(0xF0 | (codepoint >> 18)));
                    out.push_back(static_cast<char>(0x80 | ((codepoint >> 12) & 0x3F)));
                    out.push_back(static_cast<char>(0x80 | ((codepoint >> 6) & 0x3F)));
                    out.push_back(static_cast<char>(0x80 | (codepoint & 0x3F)));
                }
            }

            Json parseNumber() {
                size_t begin = pos_;
                if (!eof() && peek() == '-')
                    take();

                if (eof())
                    fail("数字不完整", line_, column_);
                if (peek() == '0') {
                    take();
                } else if (peek() >= '1' && peek() <= '9') {
                    while (!eof() && peek() >= '0' && peek() <= '9')
                        take();
                } else {
                    fail("不是合法的 JSON 值", line_, column_);
                }

                if (!eof() && peek() == '.') {
                    take();
                    if (eof() || peek() < '0' || peek() > '9') {
                        fail("小数点后缺少数字", line_, column_);
                    }
                    while (!eof() && peek() >= '0' && peek() <= '9')
                        take();
                }

                if (!eof() && (peek() == 'e' || peek() == 'E')) {
                    take();
                    if (!eof() && (peek() == '+' || peek() == '-'))
                        take();
                    if (eof() || peek() < '0' || peek() > '9') {
                        fail("指数缺少数字", line_, column_);
                    }
                    while (!eof() && peek() >= '0' && peek() <= '9')
                        take();
                }

                std::string token(text_.substr(begin, pos_ - begin));
                char *end = nullptr;
                double value = std::strtod(token.c_str(), &end);
                if (end == nullptr || *end != '\0' || !std::isfinite(value)) {
                    fail("数字超出范围", line_, column_);
                }
                Json json;
                json.type = Json::Type::Number;
                json.number = value;
                return json;
            }
        };

    } // namespace

    const Json *Json::find(std::string_view key) const {
        if (type != Type::Object)
            return nullptr;
        for (const auto &entry : object) {
            if (entry.first == key)
                return &entry.second;
        }
        return nullptr;
    }

    const Json &Json::at(std::string_view key) const {
        const Json *value = find(key);
        if (value == nullptr) {
            throw std::runtime_error("JSON 缺少字段：" + std::string(key));
        }
        return *value;
    }

    Json parseJson(std::string_view text) { return Parser(text).parseDocument(); }

} // namespace parallel
