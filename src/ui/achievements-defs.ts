/** 32 枚成就章静态定义、求解器最优步数表与收藏品 ID 映射。 */

export type AchievementId =
  // 一、菜单与系统彩蛋（4 枚）
  | "stage-tease"
  | "total-silence"
  | "key-rebel"
  | "idle-watcher"
  // 二、物理与失误整活（7 枚）
  | "wall-stubborn"
  | "head-on-clash"
  | "back-and-forth"
  | "back-to-zero"
  | "time-rewind"
  | "last-second-undo"
  | "closer-look"
  // 三、机关与规则奇观（11 枚）
  | "self-cut"
  | "whole-room-cut"
  | "double-cut"
  | "triple-cut"
  | "door-escape"
  | "portal-dizzy"
  | "switch-disco"
  | "hamster-wheel"
  | "both-oracles"
  | "orphan-oracle"
  | "conveyor-brake"
  // 四、技巧、毅力与终局里程碑（10 枚）
  | "no-regret"
  | "three-streak"
  | "optimal-clear"
  | "attic-flawless"
  | "ten-chapters-flawless"
  | "thousand-steps"
  | "end-poem"
  | "read-every-word"
  | "all-levels-cleared"
  | "full-collection";

export interface AchievementDef {
  readonly id: AchievementId;
  readonly title: string;
  readonly stampText: string;
  readonly archiveCode: string;
  readonly segments: readonly { kind: "lore" | "note"; text: string }[];
  readonly replayEndPoem?: boolean;
  readonly links?: readonly {
    label: string;
    url: string;
    icon: "github" | "avatar";
    avatarUrl?: string;
    fallbackInitials?: string;
  }[];
}

const lore = (text: string): { kind: "lore"; text: string } => ({ kind: "lore", text });
const note = (text: string): { kind: "note"; text: string } => ({ kind: "note", text });

const END_POEM_LINKS: readonly NonNullable<AchievementDef["links"]>[number][] = [
  {
    label: "GitHub 页面",
    url: "https://github.com/Frank-Steven/parallel",
    icon: "github",
  },
  {
    label: "Frank Steven",
    url: "https://github.com/Frank-Steven",
    icon: "avatar",
    avatarUrl: "https://github.com/Frank-Steven.png?size=64",
    fallbackInitials: "FS",
  },
  {
    label: "Zhou Chenyu",
    url: "https://github.com/Castle-Zhou",
    icon: "avatar",
    avatarUrl: "https://github.com/Castle-Zhou.png?size=64",
    fallbackInitials: "ZC",
  },
];

export const ACHIEVEMENTS: readonly AchievementDef[] = [
  // 一、菜单与系统彩蛋（4 枚）
  {
    id: "stage-tease",
    title: "三心二意",
    stampText: "遛人",
    archiveCode: "成就章 · 01",
    segments: [
      lore("刚迈出两步想去按「继续」，指尖又点去了「设置」；掉头还没走拢，目标又换成了「收藏」。舞台上的小人一连拐了三个急弯，停在格子正中喘气：你到底想让我去哪一格？"),
      note("达成条件：在主菜单中角色尚未走到按钮旁时，连续 3 次点击其他按钮临时改道。"),
    ],
  },
  {
    id: "total-silence",
    title: "绝对寂静",
    stampText: "寂静",
    archiveCode: "成就章 · 02",
    segments: [
      lore("旋律收进线里，脚步声退到地砖下面，连按钮清脆的轻响也一并关了闸。房间突然静得像一张刚铺平的草稿纸，只剩方块在无声里发光。"),
      note("达成条件：在设置页将音乐、音效与界面三组音量全部调为 0。"),
    ],
  },
  {
    id: "key-rebel",
    title: "键位叛徒",
    stampText: "改键",
    archiveCode: "成就章 · 03",
    segments: [
      lore("「WASD 不是挺好用的吗？」\n「手有手的脾气。」\n键盘上的字母悄悄换了防区，指尖终于按到了自己最顺手的那一格。"),
      note("达成条件：在设置页将任意按键绑定修改为非默认键位。"),
    ],
  },
  {
    id: "idle-watcher",
    title: "摸鱼观察员",
    stampText: "发呆",
    archiveCode: "成就章 · 04",
    segments: [
      lore("光标一直没动，键盘也安静得很。舞台上的两位先是互看了一眼，确认外面那位确实走神了，便自己迈开小步子，在标题底下慢悠悠逛起街来。"),
      note("达成条件：停留在主菜单不做操作，目送角色自动进入闲置游走状态。"),
    ],
  },

  // 二、物理与失误整活（7 枚）
  {
    id: "wall-stubborn",
    title: "头铁到底",
    stampText: "头铁",
    archiveCode: "成就章 · 05",
    segments: [
      lore("咚。咚。咚。一连八下，墙面纹丝不动，连灰都没掉下来半粒。Albert 揉了揉发红的脑门，转头问 Kai：「你说，第九下会不会其实有暗门？」"),
      note("达成条件：关卡内连续 8 次移动全部被阻挡（没有任何物体发生位移）。"),
    ],
  },
  {
    id: "head-on-clash",
    title: "狭路相逢",
    stampText: "相撞",
    archiveCode: "成就章 · 06",
    segments: [
      lore("一格空地，两双同时落下来的脚。红叉在半空一闪而过，两位默契地各自弹回原地——狭路相逢，这次谁也没让过谁。"),
      note("达成条件：关卡内首次触发两个实体争抢同一空位的落点冲突红叉。"),
    ],
  },
  {
    id: "back-and-forth",
    title: "左右横跳",
    stampText: "横跳",
    archiveCode: "成就章 · 07",
    segments: [
      lore("左一步，右一步，再左一步，再右一步。地砖都被蹭出了一道隐隐约约的折返线，旁边的箱子看呆了：这究竟是在热身，还是在原地纠结？"),
      note("达成条件：关卡内连续 6 次有效移动均为相邻反方向（东↔西 或 南↔北）。"),
    ],
  },
  {
    id: "back-to-zero",
    title: "退回原点",
    stampText: "归零",
    archiveCode: "成就章 · 08",
    segments: [
      lore("明明已经走出了十几步远，却一路按着撤销原路倒放，直到所有脚印一笔勾销，两人重新站回开局的起跑线——就当刚才那段是彩排吧。"),
      note("达成条件：单关内步数曾达到 ≥ 10 步后，连续撤销直至回到开局第 0 步。"),
    ],
  },
  {
    id: "time-rewind",
    title: "时光倒流症",
    stampText: "倒流",
    archiveCode: "成就章 · 09",
    segments: [
      lore("退一步看看，再退两步试试，不行再退回刚才那个岔口。时间在这一关里被来回揉皱了十几次，好在最后摊平的时候，旗子稳稳亮起来了。"),
      note("达成条件：单关内累计撤销 ≥ 15 次后最终顺利通关。"),
    ],
  },
  {
    id: "last-second-undo",
    title: "临门反悔",
    stampText: "反悔",
    archiveCode: "成就章 · 10",
    segments: [
      lore("旗子刚亮起欢呼的微光，胜利浮层还没来得及铺开，时光突然被一把拽了回来。场上的两人愣在半步之外：「等等，刚才不是已经赢了吗？！」"),
      note("达成条件：通关触发后、结算浮层弹出前的 0.5 秒缓冲期内按下撤销。"),
    ],
  },
  {
    id: "closer-look",
    title: "凑近瞧瞧",
    stampText: "细看",
    archiveCode: "成就章 · 11",
    segments: [
      lore("顶部那张小缩略图实在太小了，眯着眼也数不清墙角有几格。干脆把它拎到眼前放大细看——原来盒子里面藏着的机关，凑近了清清楚楚。"),
      note("达成条件：在多地图关卡中点开顶部缩略图卡片的放大预览。"),
    ],
  },

  // 三、机关与规则奇观（11 枚）
  {
    id: "self-cut",
    title: "痛下杀手",
    stampText: "自刃",
    archiveCode: "成就章 · 12",
    segments: [
      lore("门叶干脆利落地合拢，连带着还站在门框里的自己一起化作一缕青烟。剩下的空气安静了半秒，像在提醒你：撤销键就在手边。"),
      note("达成条件：首次通过关门切掉场上的一名角色自身。"),
    ],
  },
  {
    id: "whole-room-cut",
    title: "连窝端了",
    stampText: "连切",
    archiveCode: "成就章 · 13",
    segments: [
      lore("门落下来的时候，盒子里还老老实实站着一位同伴。连窗带屋一块儿熄灭成烟——这下可好，真成了字面意义上的连窝端。"),
      note("达成条件：关门切掉一只内部正站着角色的悖论盒。"),
    ],
  },
  {
    id: "double-cut",
    title: "一门双响",
    stampText: "双切",
    archiveCode: "成就章 · 14",
    segments: [
      lore("啪嗒一声轻响，同一回合里两只实体齐刷刷化作淡烟。刀口利落得像排练过，一拍之内清出了双倍的空位。"),
      note("达成条件：单次移动（含连锁切图）一次性移除 ≥ 2 个可移动实体。"),
    ],
  },
  {
    id: "triple-cut",
    title: "一刃三落",
    stampText: "三切",
    archiveCode: "成就章 · 15",
    segments: [
      lore("一扇门落下，三处身影接连散进空气里，连带着整片房间的回声都轻了三分。这一刀下去，堪称干净利落的满堂彩。"),
      note("达成条件：单次移动（含连锁切图）一次性移除 ≥ 3 个可移动实体。"),
    ],
  },
  {
    id: "door-escape",
    title: "门缝求生",
    stampText: "擦肩",
    archiveCode: "成就章 · 16",
    segments: [
      lore("后脚跟刚刚离开门格，冰凉的门刃就在背后「咔哒」合紧。衣角带起一阵微风，回头看一眼——真险，差一拍就交代在门缝里了。"),
      note("达成条件：角色刚离开一扇开启的门格，同一回合内该门立刻闭合。"),
    ],
  },
  {
    id: "portal-dizzy",
    title: "空间晕车",
    stampText: "晕门",
    archiveCode: "成就章 · 17",
    segments: [
      lore("东墙进、西墙出、南墙进、北墙又跌出来。连着四步全在光缝里打转，站稳以后天花板好像还在慢慢画圈——谁有晕门药？"),
      note("达成条件：关卡内连续 4 步每一步都发生了传送门穿越。"),
    ],
  },
  {
    id: "switch-disco",
    title: "开关蹦迪",
    stampText: "蹦迪",
    archiveCode: "成就章 · 18",
    segments: [
      lore("亮，灭，亮，灭，再亮，再灭。灯带跟着开关的节奏疯狂眨眼，把原本正经的谜题房间硬生生按出了迪斯科舞厅的气氛。"),
      note("达成条件：单关内累计切换开关状态 ≥ 10 次。"),
    ],
  },
  {
    id: "hamster-wheel",
    title: "电子仓鼠",
    stampText: "死循",
    archiveCode: "成就章 · 19",
    segments: [
      lore("传送带嘎哒嘎哒转个不停，一圈又一圈回到起点，却偏偏差了那一点通关条件。方向键暂时罢工，只剩你在环外看着这只停不下来的跑轮发呆。"),
      note("达成条件：首次触发未满足通关条件的传送带无限循环并锁定方向键。"),
    ],
  },
  {
    id: "both-oracles",
    title: "两极巡礼",
    stampText: "两极",
    archiveCode: "成就章 · 20",
    segments: [
      lore("往里缩到无穷小（ε），是一方立着石柱的空页；往外跨到无穷大（∞），是另一方一模一样的空页。你把宇宙最窄与最阔的两端，全都踩在了脚下。"),
      note("达成条件：在当前存档中累计踏足过无穷小（ε）与无穷大（∞）两种神谕空间。"),
    ],
  },
  {
    id: "orphan-oracle",
    title: "无根之页",
    stampText: "无根",
    archiveCode: "成就章 · 21",
    segments: [
      lore("来源房间连同门框一起化作淡烟，脚下这片五乘五的空页却纹丝未动。没有了源头，也没有了归处——可你依然稳稳站在这里。"),
      note("达成条件：角色身处无穷小（ε）或无穷大（∞）神谕空间时，其来源地图对应的悖论盒被门切掉，角色仍在神谕空间中安然存活。"),
    ],
  },
  {
    id: "conveyor-brake",
    title: "以静制动",
    stampText: "制动",
    archiveCode: "成就章 · 22",
    segments: [
      lore("两条传送带在空位前针锋相对，谁也不肯先让半格。你从侧面轻轻抵住箱子——横向的推力被垂直抵消了一拍，箱子纹丝不动，另一条轨道却趁机滑出了僵局。"),
      note("达成条件：单回合内靠垂直动量抵消让受传送带推动的物体原地停住，同时让另一条传送带上原本受阻的实体趁机脱困。"),
    ],
  },

  // 四、技巧、毅力与终局里程碑（10 枚）
  {
    id: "no-regret",
    title: "无悔一步",
    stampText: "无悔",
    archiveCode: "成就章 · 23",
    segments: [
      lore("从落脚第一格到亮起最后一面旗，没有一次回头，也没有一次重来。每一步都像提前在心里排好队，稳稳当当落进它该去的位置。"),
      note("达成条件：在第 4 章及之后的任意关卡中，0 撤销、0 重置一次通关。"),
    ],
  },
  {
    id: "three-streak",
    title: "一气呵成",
    stampText: "连胜",
    archiveCode: "成就章 · 24",
    segments: [
      lore("第一关干净收尾，第二关行云流水，第三关依旧滴水不漏。连过三关未曾犹豫半步，节奏顺得像一口气吹亮了三盏灯。"),
      note("达成条件：连续通关 3 个不同的关卡，期间全程 0 撤销、0 重置。"),
    ],
  },
  {
    id: "optimal-clear",
    title: "一步不差",
    stampText: "最优",
    archiveCode: "成就章 · 25",
    segments: [
      lore("没有多余的试探，没有绕远的拐弯，每一拍都精准踩在最短路径的节拍器上——连严谨的求解器看了，都得默默递上一枚满分印章。"),
      note("达成条件：在第 6 章及之后的任意关卡中，0 撤销、0 重置且步数 ≤ 求解器最优步数通关。"),
    ],
  },
  {
    id: "attic-flawless",
    title: "破晓阁楼",
    stampText: "破晓",
    archiveCode: "成就章 · 26",
    segments: [
      lore("传送门、切图、自含与发条环在阁楼里层层咬合，而你一气推演到底，不退一步、不重开一次，亲手推开了天亮前的最后一扇窗。"),
      note("达成条件：在最终主线关「10-3 阁楼」做到 0 撤销、0 重置一次通关。"),
    ],
  },
  {
    id: "ten-chapters-flawless",
    title: "十章无瑕",
    stampText: "无瑕",
    archiveCode: "成就章 · 27",
    segments: [
      lore("从最初同时落脚的暗蓝方格，到边界之外收束成线的阁楼，整整十章路途，每一章里都留下一枚零失误的干净脚印。"),
      note("达成条件：第 1 至第 10 章每一章至少有 1 关做到 0 撤销、0 重置通关。"),
    ],
  },
  {
    id: "thousand-steps",
    title: "百转千回",
    stampText: "执着",
    archiveCode: "成就章 · 28",
    segments: [
      lore("两百四十九步还没放弃，第二百五十步依然肯往前迈。哪怕绕遍了房间的每一寸地砖，只要没有按下重置，这段漫长的试错终究还是通向了终点。"),
      note("达成条件：单关内累计走满 ≥ 250 步不重开并最终通关。"),
    ],
  },
  {
    id: "end-poem",
    title: "终末之诗",
    stampText: "终末",
    archiveCode: "同行纪事 · 终章",
    segments: [
      lore("「你看见那个人了吗。」\n屏幕之外的节拍没有散去。走过最后一间阁楼，Albert 与 Kai 跨出方格边界，在星野微光里并肩回头望了一眼。"),
      lore("所有同时迈出的步子、隔墙亮起的灯，以及一次次退回重来的耐心，都在这一刻落回同一个句点。谢谢你陪他们走到这里。"),
      note("达成条件：通关最终主线关「10-3 阁楼」即永久解锁本终章成就；随时可点击下方按钮重温完整的《终末之诗》演出。"),
    ],
    replayEndPoem: true,
    links: END_POEM_LINKS,
  },
  {
    id: "read-every-word",
    title: "一字不落",
    stampText: "细读",
    archiveCode: "成就章 · 30",
    segments: [
      lore("没有按快进，也没有提前离席。你任由星光里的每一行对话按它原本的呼吸慢慢浮现，又慢慢沉入夜色，听完了他们想说的最后一个字。"),
      note("达成条件：全程未跳过且未加速，完整看完一遍《终末之诗》。"),
    ],
  },
  {
    id: "all-levels-cleared",
    title: "全图制霸",
    stampText: "全通",
    archiveCode: "成就章 · 31",
    segments: [
      lore("主线长廊与星标挑战无一遗漏，六十七间屋子的灯火全部点亮。方格世界里再没有未解的锁，只剩一路走来的清晰回响。"),
      note("达成条件：通关全部主线关卡与全部挑战关卡。"),
    ],
  },
  {
    id: "full-collection",
    title: "藏册圆满",
    stampText: "圆满",
    archiveCode: "成就章 · 32",
    segments: [
      lore("十卷同行纪事、所有特殊事件与其余全部成就章皆已收入册中，每一页右上角都落下了沉甸甸的印记。合上藏册的那一刻，整段旅程终于严丝合缝。"),
      note("达成条件：集齐并盖下全部主线印章、全部特殊事件印章以及其余全部成就章。"),
    ],
  },
];

export const ACHIEVEMENT_BY_ID: Readonly<Record<AchievementId, AchievementDef>> = Object.fromEntries(
  ACHIEVEMENTS.map((def) => [def.id, def]),
) as Record<AchievementId, AchievementDef>;

/** 各关卡求解器最优步数（来源：solver/tests/witnesses.txt，共 67 关）。 */
export const OPTIMAL_STEPS: Readonly<Record<string, number>> = {
  "1-1.json": 14,
  "1-2.json": 9,
  "1-3.json": 18,
  "1-4.json": 18,
  "2-1.json": 7,
  "2-2.json": 19,
  "2-3.json": 14,
  "2-4.json": 22,
  "2-c1.json": 23,
  "2-c2.json": 27,
  "2-c3.json": 24,
  "2-c4.json": 19,
  "3-1.json": 22,
  "3-2.json": 24,
  "3-3.json": 18,
  "3-4.json": 25,
  "3-c1.json": 22,
  "3-c2.json": 21,
  "3-c3.json": 24,
  "3-c4.json": 33,
  "4-1.json": 17,
  "4-2.json": 23,
  "4-3.json": 22,
  "4-c1.json": 29,
  "4-c2.json": 33,
  "5-1.json": 6,
  "5-2.json": 20,
  "5-3.json": 20,
  "5-4.json": 22,
  "5-c1.json": 30,
  "5-c2.json": 20,
  "6-1.json": 7,
  "6-2.json": 17,
  "6-3.json": 16,
  "6-4.json": 17,
  "6-c1.json": 17,
  "6-c2.json": 22,
  "6-c3.json": 27,
  "6-c4.json": 28,
  "6-c5.json": 26,
  "7-1.json": 23,
  "7-2.json": 20,
  "7-3.json": 25,
  "7-4.json": 20,
  "7-c1.json": 18,
  "7-c2.json": 21,
  "7-c3.json": 31,
  "7-c4.json": 37,
  "7-c5.json": 41,
  "7-c6.json": 45,
  "8-1.json": 5,
  "8-2.json": 20,
  "8-3.json": 26,
  "8-c1.json": 28,
  "8-c2.json": 23,
  "9-1.json": 4,
  "9-2.json": 19,
  "9-3.json": 21,
  "9-4.json": 23,
  "9-c1.json": 28,
  "9-c2.json": 30,
  "9-c3.json": 43,
  "10-1.json": 20,
  "10-2.json": 26,
  "10-3.json": 30,
  "10-c1.json": 32,
  "10-c2.json": 33,
};

/** 成就 id → 收藏品卡片 id（"achievement:<id>"）。 */
export function achievementCollectibleId(id: AchievementId): string {
  return `achievement:${id}`;
}

export interface DirectionKeymap {
  up: string;
  down: string;
  left: string;
  right: string;
}

/** 当前方向键是否为 Vim 风格（H / J / K / L）。 */
export function isVimKeymap(keymap: DirectionKeymap): boolean {
  return (
    keymap.left.toLowerCase() === "h" &&
    keymap.down.toLowerCase() === "j" &&
    keymap.up.toLowerCase() === "k" &&
    keymap.right.toLowerCase() === "l"
  );
}

/** 解析成就展示文案：将「键位叛徒」的 Vim 彩蛋收口在定义层，避免视图层硬编码业务 ID。 */
export function resolveAchievementSegments(
  def: AchievementDef,
  keymap?: DirectionKeymap,
): { kind: "lore" | "note"; text: string }[] {
  if (def.id === "key-rebel" && keymap && isVimKeymap(keymap)) {
    return [
      ...def.segments.slice(0, 1),
      {
        kind: "lore",
        text: "检测到 H / J / K / L——尊贵的 Vim 教徒，欢迎用编辑器的指法推箱子。放心，退出关卡不用输入 :q!。",
      },
      ...def.segments.slice(1),
    ];
  }
  return [...def.segments];
}
