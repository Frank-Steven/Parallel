# Parallel 新关卡 · 64 关覆盖表

- 8 章 × 8 关 = 64 关；`levels/index.json` 为 8×8。
- 状态：**64 / 64 可解**；总最短步数 **1618**。
- `L` = 已知最短步数；`A* safe` 为可采纳 A* 证明的最短，`A* reopen` 为加权 A* 找到的最短已知解，`witness` 为已验证见证（不保证最短）。
- 全量 A\* reopen（60 步 / 60M 状态）64/64 有解：expanded 12,768,936，visited 16,530,260，71.7s。
- 设计标准：`docs/levels-design.md`。

## 章节

| 章  | 标题 | 文件     | 条件重点                            |
| --- | ---- | -------- | ----------------------------------- |
| 1   | 同行 | `1-1..8` | `match`                             |
| 2   | 信号 | `2-1..8` | `match` + `lamps`                   |
| 3   | 切割 | `3-1..8` | `match` + `entity-cut` + `map-cut`  |
| 4   | 悖论 | `4-1..8` | `match` + `enter-oracle`            |
| 5   | 循环 | `5-1..8` | `loop` + `self-contain` + `map-cut` |
| 6   | 合流 | `6-1..8` | 混合条件                            |
| 7   | 回响 | `7-1..8` | clone/parabox 回响、自含、互指      |
| 8   | 试炼 | `8-1..8` | 高难混合 4–6 条件                   |

## 逐关数据

| 关卡  | 名字 |   L | conditions                                             | 验证       |
| ----- | ---- | --: | ------------------------------------------------------ | ---------- |
| `1-1` | 醒来 |  14 | `match`                                                | BFS        |
| `1-2` | 让道 |  22 | `match`                                                | BFS        |
| `1-3` | 天井 |   9 | `match`                                                | BFS        |
| `1-4` | 台阶 |  18 | `match`                                                | BFS        |
| `1-5` | 中途 |  27 | `match`                                                | BFS        |
| `1-6` | 搭手 |  22 | `match`                                                | BFS        |
| `1-7` | 夹道 |  23 | `match`                                                | BFS        |
| `1-8` | 并步 |  19 | `match`                                                | BFS        |
| `2-1` | 应答 |  22 | `match`                                                | BFS        |
| `2-2` | 相望 |  22 | `match`                                                | BFS        |
| `2-3` | 借光 |  21 | `match+lamps on/off`                                   | BFS        |
| `2-4` | 松手 |  24 | `match+lamps off`                                      | BFS        |
| `2-5` | 折返 |  21 | `match+lamps off`                                      | BFS        |
| `2-6` | 静默 |  33 | `match+lamps off`                                      | BFS        |
| `2-7` | 错身 |  25 | `match+lamps off`                                      | BFS        |
| `2-8` | 合拍 |  24 | `match+lamps on/off`                                   | BFS        |
| `3-1` | 擦肩 |  25 | `match`                                                | BFS        |
| `3-2` | 扶门 |  17 | `match+entity-cut`                                     | BFS        |
| `3-3` | 留守 |  23 | `map-cut+match`                                        | BFS        |
| `3-4` | 同归 |  18 | `entity-cut+map-cut+match`                             | BFS        |
| `3-5` | 遗物 |  29 | `entity-cut+match`                                     | BFS        |
| `3-6` | 搬家 |  32 | `map-cut+match`                                        | witness    |
| `3-7` | 放手 |  23 | `entity-cut+match`                                     | BFS        |
| `3-8` | 归途 |  41 | `entity-cut+map-cut+match`                             | witness    |
| `4-1` | 空页 |   5 | `enter-oracle(infinity)+enter-oracle(epsilon)`         | BFS        |
| `4-2` | 口袋 |  22 | `match`                                                | BFS        |
| `4-3` | 错位 |  30 | `match`                                                | BFS        |
| `4-4` | 取景 |  30 | `match`                                                | witness    |
| `4-5` | 侧身 |  17 | `match`                                                | BFS        |
| `4-6` | 落脚 |  27 | `match`                                                | BFS        |
| `4-7` | 豁口 |  22 | `match`                                                | BFS        |
| `4-8` | 首尾 |  26 | `enter-oracle(infinity)+enter-oracle(epsilon)+map-cut` | witness    |
| `5-1` | 发条 |   4 | `loop+match`                                           | BFS        |
| `5-2` | 匣中 |  20 | `map-cut+match`                                        | BFS        |
| `5-3` | 巡夜 |  23 | `loop+match`                                           | BFS        |
| `5-4` | 衔尾 |  25 | `map-cut+self-contain+match`                           | BFS        |
| `5-5` | 拥挤 |  26 | `self-contain+match`                                   | BFS        |
| `5-6` | 目送 |  28 | `match+loop`                                           | BFS        |
| `5-7` | 阁楼 |  30 | `loop+self-contain+map-cut+match`                      | BFS        |
| `5-8` | 接力 |  45 | `match+loop`                                           | A\* reopen |
| `6-1` | 对岸 |  20 | `match`                                                | BFS        |
| `6-2` | 长夜 |  23 | `match+lamps off`                                      | BFS        |
| `6-3` | 空屋 |  22 | `map-cut+match`                                        | BFS        |
| `6-4` | 内室 |  28 | `enter-oracle+self-contain+lamps off+match`            | BFS        |
| `6-5` | 墙后 |  48 | `match+enter-oracle+lamps off`                         | witness    |
| `6-6` | 并肩 |  25 | `lamps off+match`                                      | BFS        |
| `6-7` | 原位 |  33 | `entity-cut+match`                                     | A\* safe   |
| `6-8` | 入海 |  37 | `enter-oracle+match+lamps off+map-cut`                 | BFS        |
| `7-1` | 应声 |  17 | `match`                                                | BFS        |
| `7-2` | 重影 |  18 | `match`                                                | BFS        |
| `7-3` | 回廊 |  20 | `match`                                                | BFS        |
| `7-4` | 照面 |  17 | `self-contain+match`                                   | BFS        |
| `7-5` | 失声 |  37 | `map-cut+entity-cut+match`                             | BFS        |
| `7-6` | 替身 |  21 | `match+entity-cut`                                     | BFS        |
| `7-7` | 对镜 |  21 | `loop+self-contain+match`                              | A\* reopen |
| `7-8` | 余音 |  28 | `self-contain+map-cut+match`                           | witness    |
| `8-1` | 渡口 |  20 | `enter-oracle+entity-cut+lamps off+match`              | BFS        |
| `8-2` | 自影 |  32 | `match+self-contain+lamps off`                         | BFS        |
| `8-3` | 两难 |  45 | `entity-cut+map-cut+match`                             | BFS        |
| `8-4` | 定影 |  27 | `loop+self-contain+enter-oracle+match`                 | BFS        |
| `8-5` | 入夜 |  33 | `map-cut+match+lamps off`                              | A\* safe   |
| `8-6` | 缓行 |  50 | `match+entity-cut`                                     | A\* reopen |
| `8-7` | 余烬 |  32 | `self-contain+map-cut+entity-cut+match`                | witness    |
| `8-8` | 谢幕 |  30 | `loop+map-cut+lamps on+match`                          | A\* safe   |

## witness

10 关默认 BFS 在 2M 状态内未收敛；另有 5-4、6-8、7-5、8-3 以 BFS 求最短时也需提高 `--max-states`。全量 A* reopen 均能找到解，其中 5-8、7-7、8-6 的已知最短解来自 A* reopen。全部 `--verify` 通过；CI 以 `solver/tests/witnesses.txt` 为准逐关回放校验。

```text
3-6    32 步  NWSSSWSSNENWSWWNEESEEESWSSSWSWWW
3-8    41 步  NNSWSSSSWSSNESWWWWWWSSSEEEENESEEESSWWWWWW
4-4    30 步  SWWWSEEEEWNSEENWNSEESWNWNWNNEN
4-8    26 步  NNNESSEENWNWWWWWNNNNESNNWS
5-8    45 步  WENWWWEESEEENWWWSWSSSSWWWNWWWNNESWSESENESEEES
6-5    48 步  WNNNWWWWSEEEENESSSWSEEENWWNNNEEENSWWWWNWNESSSEES
7-7    21 步  EENNEEEEEESSSESSSSEEE
7-8    28 步  ESSSENNNEENESNSEESSENNENEESS
8-6    50 步  SEENNEEEENESSESWWWWWWWWESENNEEEESWWWWENWSESWNNNNNS
8-7    32 步  EWWWSENNWWWSSWSESSESENNNNNNSSSSS
```

## 复现

```bash
cd <repo>
for f in levels/[0-9]*.json; do
  nice -n 19 solver/build/parallel_solver "$f" --json --max-depth 60
done

# 全量兜底：A* reopen，60 步 / 60M 状态
solver/build/parallel_solver levels --wide --notation vim --astar-reopen \
  --bench --max-depth 60 --max-states 60000000
```

重关用更高状态上限或 `--astar-safe`；loop 关以 `--verify` 为准。
