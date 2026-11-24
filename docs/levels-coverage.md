# Parallel 新关卡 · 64 关覆盖表

- 8 章 × 8 关 = 64 关；`levels/index.json` 为 8×8。
- 状态：**64 / 64 可解**；总最短步数 **1657**。
- `L` = 已知最短步数；`A* safe` 为可采纳 A* 证明的最短，`witness` 为已验证见证（不保证最短）。
- 设计标准：`docs/levels-design.md`。

## 章节

| 章 | 标题 | 文件 | 条件重点 |
| --- | --- | --- | --- |
| 1 | 同行 | `ch1-1..8` | `match` |
| 2 | 信号 | `ch2-1..8` | `match` + `lamps` |
| 3 | 切割 | `ch3-1..8` | `match` + `entity-cut` + `map-cut` |
| 4 | 容器 | `ch4-1..8` | `match` + `enter-oracle` |
| 5 | 悖论 | `ch5-1..8` | `loop` + `self-contain` + `map-cut` |
| 6 | 合流 | `ch6-1..8` | 混合条件 |
| 7 | 回响 | `ch7-1..8` | clone/parabox 回响、自含、互指 |
| 8 | 试炼 | `ch8-1..8` | 高难混合 6 条件 |

## 逐关数据

| 关卡 | L | conditions | 验证 |
| --- | ---: | --- | --- |
| `ch1-1` | 14 | `match` | BFS |
| `ch1-2` | 22 | `match` | BFS |
| `ch1-3` | 9 | `match` | BFS |
| `ch1-4` | 18 | `match` | BFS |
| `ch1-5` | 27 | `match` | BFS |
| `ch1-6` | 22 | `match` | BFS |
| `ch1-7` | 23 | `match` | BFS |
| `ch1-8` | 19 | `match` | BFS |
| `ch2-1` | 22 | `match` | BFS |
| `ch2-2` | 22 | `match` | BFS |
| `ch2-3` | 21 | `match+lamps on/off` | BFS |
| `ch2-4` | 24 | `match+lamps off` | BFS |
| `ch2-5` | 21 | `match+lamps off` | BFS |
| `ch2-6` | 33 | `match+lamps off` | BFS |
| `ch2-7` | 25 | `match+lamps off` | BFS |
| `ch2-8` | 24 | `match+lamps on/off` | BFS |
| `ch3-1` | 25 | `match` | BFS |
| `ch3-2` | 17 | `match+entity-cut` | BFS |
| `ch3-3` | 23 | `map-cut+match` | BFS |
| `ch3-4` | 18 | `entity-cut+map-cut+match` | BFS |
| `ch3-5` | 29 | `entity-cut+match` | BFS |
| `ch3-6` | 32 | `map-cut+match` | witness |
| `ch3-7` | 23 | `entity-cut+match` | BFS |
| `ch3-8` | 43 | `entity-cut+map-cut+match` | witness |
| `ch4-1` | 30 | `match` | BFS |
| `ch4-2` | 30 | `match` | witness |
| `ch4-3` | 22 | `match` | BFS |
| `ch4-4` | 25 | `enter-oracle+lamps off+match` | BFS |
| `ch4-5` | 17 | `match` | BFS |
| `ch4-6` | 27 | `match` | BFS |
| `ch4-7` | 22 | `match` | BFS |
| `ch4-8` | 23 | `match+enter-oracle` | BFS |
| `ch5-1` | 50 | `match+loop` | witness |
| `ch5-2` | 28 | `match+loop` | BFS |
| `ch5-3` | 26 | `self-contain+match` | BFS |
| `ch5-4` | 25 | `map-cut+self-contain+match` | BFS |
| `ch5-5` | 23 | `loop+match` | BFS |
| `ch5-6` | 11 | `match` | BFS |
| `ch5-7` | 20 | `map-cut+match` | BFS |
| `ch5-8` | 30 | `loop+self-contain+map-cut+match` | BFS |
| `ch6-1` | 20 | `match` | BFS |
| `ch6-2` | 23 | `match+lamps off` | BFS |
| `ch6-3` | 22 | `map-cut+match` | BFS |
| `ch6-4` | 28 | `enter-oracle+self-contain+lamps off+match` | BFS |
| `ch6-5` | 48 | `match+enter-oracle+lamps off` | witness |
| `ch6-6` | 29 | `lamps off+match` | BFS |
| `ch6-7` | 33 | `entity-cut+match` | A* safe |
| `ch6-8` | 37 | `enter-oracle+match+lamps off+map-cut` | BFS |
| `ch7-1` | 17 | `match` | BFS |
| `ch7-2` | 18 | `match` | BFS |
| `ch7-3` | 20 | `match` | BFS |
| `ch7-4` | 17 | `self-contain+match` | BFS |
| `ch7-5` | 37 | `map-cut+entity-cut+match` | BFS |
| `ch7-6` | 21 | `match+entity-cut` | BFS |
| `ch7-7` | 24 | `loop+self-contain+match` | witness |
| `ch7-8` | 28 | `self-contain+map-cut+match` | witness |
| `ch8-1` | 32 | `match+self-contain+lamps off` | BFS |
| `ch8-2` | 45 | `entity-cut+map-cut+match` | BFS |
| `ch8-3` | 28 | `loop+self-contain+enter-oracle+match` | BFS |
| `ch8-4` | 33 | `map-cut+match+lamps off` | A* safe |
| `ch8-5` | 52 | `match+entity-cut` | witness |
| `ch8-6` | 30 | `self-contain+map-cut+entity-cut+match` | witness |
| `ch8-7` | 20 | `enter-oracle+entity-cut+lamps off+match` | BFS |
| `ch8-8` | 30 | `loop+map-cut+lamps on+match` | A* safe |

## witness

9 关需要见证（默认 BFS 在 2M 状态内未收敛）。全部 `--verify` 通过：

```text
ch3-6    32 步  NWSSSWSSNENWSWWNEESEEESWSSSWSWWW
ch3-8    43 步  NNSWSSSSWSSNESWWWWWWSSSEEEENESEEESSWWWWWW
ch4-2    30 步  SWWWSEEEEWNSEENWNSEESWNWNWNNEN
ch5-1    50 步  WENWWWESWSSSSWEESEENWWWSSSSSWWWWNWNNEWSESSEENSEEES
ch6-5    48 步  WNNNWWWWSEEEENESSSWSEEENWWNNNEEENSWWWWNWNESSSEES
ch7-7    24 步  ENESNSESWWWNNNESSSESEEEE
ch7-8    28 步  ESSSENNNEENESNSEESSENNENEESS
ch8-5    52 步  SENENNEEEENESSESWWWWWWWWWWEEEEEEESENNWWNWSESWWNNNNNS
ch8-6    30 步  ENWSWSSSSSNNNESSESENNNNNNSSSSS
```

## 复现

```bash
cd <repo>
for f in levels/ch*.json; do
  nice -n 19 solver/build/parallel_solver "$f" --json --max-depth 60
done
```

重关用更高状态上限或 `--astar-safe`；loop 关以 `--verify` 为准。
