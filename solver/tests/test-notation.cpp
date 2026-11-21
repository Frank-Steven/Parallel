#include "harness.h"
#include "cli/notation.h"

#include <string>
#include <vector>

using namespace parallel;

TEST(notation_编码单个方向) {
    EXPECT_EQ(encodeMove(Direction::North, Notation::Nsew), std::string("N"));
    EXPECT_EQ(encodeMove(Direction::South, Notation::Vim), std::string("j"));
    EXPECT_EQ(encodeMove(Direction::West, Notation::Emacs), std::string("b"));
    EXPECT_EQ(encodeMove(Direction::East, Notation::Emacs), std::string("f"));
    EXPECT_EQ(encodeMove(Direction::North, Notation::Arrows), std::string("↑"));
    EXPECT_EQ(encodeMove(Direction::South, Notation::Arrows), std::string("↓"));
    EXPECT_EQ(encodeMove(Direction::West, Notation::Wasd), std::string("a"));
    EXPECT_EQ(encodeMove(Direction::East, Notation::Lrud), std::string("r"));
}

TEST(notation_编码整条路径) {
    EXPECT_EQ(encodeMoves("NSEW", Notation::Nsew), std::string("NSEW"));
    EXPECT_EQ(encodeMoves("NSEW", Notation::Vim), std::string("kjlh"));
    EXPECT_EQ(encodeMoves("NSEW", Notation::Emacs), std::string("pnfb"));
    EXPECT_EQ(encodeMoves("NSEW", Notation::Arrows),
              std::string("↑↓→←"));
    EXPECT_EQ(encodeMoves("NSEW", Notation::Wasd), std::string("wsda"));
    EXPECT_EQ(encodeMoves("NSEW", Notation::Lrud), std::string("udrl"));
}

TEST(notation_解码) {
    const auto check = [](const std::string &text, Notation notation) {
        std::vector<Direction> moves;
        std::string error;
        EXPECT_TRUE(decodeMoves(text, notation, moves, error));
        EXPECT_EQ(moves.size(), size_t{4});
        EXPECT_TRUE(moves[0] == Direction::North);
        EXPECT_TRUE(moves[1] == Direction::South);
        EXPECT_TRUE(moves[2] == Direction::East);
        EXPECT_TRUE(moves[3] == Direction::West);
    };
    check("NSEW", Notation::Nsew);
    check("kjlh", Notation::Vim);
    check("pnfb", Notation::Emacs);
    check("↑↓→←", Notation::Arrows);
    check("wsda", Notation::Wasd);
    check("udrl", Notation::Lrud);
}

TEST(notation_解码大小写与分隔符) {
    std::vector<Direction> moves;
    std::string error;
    EXPECT_TRUE(decodeMoves("K J,l", Notation::Vim, moves, error));
    EXPECT_EQ(moves.size(), size_t{3});
    EXPECT_TRUE(moves[0] == Direction::North);
    EXPECT_TRUE(moves[1] == Direction::South);
    EXPECT_TRUE(moves[2] == Direction::East);
}

TEST(notation_非法字符带位置) {
    std::vector<Direction> moves;
    std::string error;
    EXPECT_FALSE(decodeMoves("kjx", Notation::Vim, moves, error));
    EXPECT_TRUE(error.find("第 3") != std::string::npos);
}

TEST(notation_别名与名称) {
    Notation notation = Notation::Nsew;
    EXPECT_TRUE(parseNotation("npfb", notation));
    EXPECT_TRUE(notation == Notation::Emacs);
    EXPECT_EQ(std::string(notationName(Notation::Emacs)), std::string("emacs"));
    EXPECT_FALSE(parseNotation("unknown", notation));
}
