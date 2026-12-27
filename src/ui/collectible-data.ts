import { Direction } from "../core/direction";
import type { DemoScriptAction } from "./demo-script-plan";
import type { ChapterInfo } from "./levels";
import { levelName, levelUrl } from "./levels";
import { isChapterUnlocked } from "./progression";
import {
  ACHIEVEMENTS,
  achievementCollectibleId,
  resolveAchievementSegments,
  type AchievementId,
  type DirectionKeymap,
} from "./achievements-defs";

export type { AchievementId };
export type CollectibleKind = "main" | "special" | "achievement";

export type LoreSegmentKind = "lore" | "note";

/** 文案段：lore 用衬线文学字体呈现剧情，note 用等宽技术字体直白解释游戏机制 */
export interface LoreSegment {
  kind: LoreSegmentKind;
  text: string;
}

const lore = (text: string): LoreSegment => ({ kind: "lore", text });
const note = (text: string): LoreSegment => ({ kind: "note", text });

export interface ChapterMainlineLore {
  mainTitle: string;
  /** 档案编号（手台档案卡左上角编号） */
  archiveCode: string;
  demoCaption: string;
  segments: LoreSegment[];
}

/**
 * 《同行纪事》十章主线文案：
 * 以方格世界内部 Albert 与 Kai 的当下体感为视角，贴合每章“踏入新章前解锁”的时机，
 * 沿「懵懂（1–3）→ 动摇（4–7）→ 澄明（8–10）」层层拨开迷雾：
 * 前三章只写步调同步、镜面反向与隔墙响应的困惑和微光；中四章随切割、折缝、
 * 悖论窗与坍缩生出对“墙外选择”的隐约察觉；末三章在神谕空页与永动环里逐渐听清
 * 边界之外的节拍，最终在第 10 章停在《终末之诗》第一句「你看见那个人了吗。」之前半步，
 * 全十章不直接说出「屏幕 / 键盘 / 玩家」，将第四面墙揭开的瞬间留给终末之诗。
 */
export const CHAPTER_COLLECTIBLES: Record<string, ChapterMainlineLore> = {
  "1": {
    mainTitle: "同时落脚",
    archiveCode: "同行纪事 · 卷一",
    demoCaption: "共享输入 · 一次方向，两名角色一同落格",
    segments: [
      lore("眼睛睁开的时候，四周只有暗蓝的格子，和隔着几步亮起来的另一个轮廓。谁也没有先开口。"),
      lore("风没有吹，地面也没有倾斜。可念头刚往东偏了一寸，脚底便稳稳落进下一格。几乎在同一瞬，对面那个轮廓也朝同一边滑开了一格。停下，它就停下；抵住墙，它也闷声挤一下墙面，再轻轻弹回原位。"),
      lore("没有人解释为什么会这样。只是原本空得发静的四面墙里，忽然有了第二串脚步声，落点和自己踩在同一拍上。"),
      note("玩法注解：每按一次方向键，场上所有角色都会同时朝同一个方向移动；被墙或物体挡住的角色会留在原地，有时还能借墙面或彼此的身体错开身位。"),
    ],
  },
  "2": {
    mainTitle: "相反的步子",
    archiveCode: "同行纪事 · 卷二",
    demoCaption: "朝向与镜像 · 同一指令，不同落向",
    segments: [
      lore("新房间里的另一个身影有点不一样：一道极淡的竖光从它身上缓缓扫过，眼睛也像倒映在水底。"),
      lore("试着往右迈了一步，它却干脆地朝左退开。再来一次，还是相反。起初以为我们终于不再同拍，直到各自撞上两头的墙，空气静下来，才看见它的瞳孔正隔着空地望过来。"),
      lore("原来我们仍然踩在同一个节拍里，只是它站在镜子背面。要凑近彼此，有时得先背过身，往离对方更远的那面墙走去。"),
      note("玩法注解：角色和箱子可以携带旋转或镜像朝向。移动时会先按旋转方向偏转，再按镜像把左右互换；观察角色眼睛的朝向和身上的反光条，就能分辨它实际会往哪边走。"),
    ],
  },
  "3": {
    mainTitle: "隔墙的门",
    archiveCode: "同行纪事 · 卷三",
    demoCaption: "信号系统 · 箱压踏板，门开灯亮",
    segments: [
      lore("这一间的地板上多了一块微微发亮的方格。踩上去的一瞬，远处高墙后面传来极轻的滑动声。"),
      lore("「Albert，你那边开了吗？」\n「开了。一扇门，还有一盏跟着亮起来的灯。」\n「那我先不动。你过去。」"),
      lore("以前总觉得必须往前走才算数。站在这块方格上等对方绕过转角时，才明白停住也是一种同行——你替看不见的另一边撑住空隙，另一边把亮起来的灯当成回信。"),
      note("玩法注解：压力板只要被可移动物体压住就会持续输出信号，开关被挤一次切换一次状态，钥匙推入同形钥匙孔后会锁存；门和灯通过颜色与信号源绑定，全部灯带亮起（与）或任一灯带亮起（或）时开启。"),
    ],
  },
  "4": {
    mainTitle: "合拢之后",
    archiveCode: "同行纪事 · 卷四",
    demoCaption: "实体切割 · 离开压力板，关门切开格内箱子",
    segments: [
      lore("门合拢的速度比想象中干脆。方格里原本放着一只箱子，门叶一碰，它就裂成两片淡烟，在地面上散得干干净净。"),
      lore("Albert 盯着那块空出来的地板看了很久。「刚才那一下，连回声都没有。」\nKai 没有接话。因为几秒后，散开的烟竟忽然倒流回来，门重新敞开，箱子安安静静地回到原位，像那一拍从未发生过。"),
      lore("我们谁也没有办法让时间往回走。可空气确实轻轻退了一步，好像有谁站在很远的地方，舍不得那一格就这么空着。"),
      note("玩法注解：门关闭时，停在门格内的可移动物体（箱子、钥匙、悖论盒乃至角色）都会被直接切开并永久移除；只有撤销能回到切开前的那一帧。部分关卡需要主动利用关门完成切割目标。"),
    ],
  },
  "5": {
    mainTitle: "折起来的墙",
    archiveCode: "同行纪事 · 卷五",
    demoCaption: "双向传送门 · 从墙面光缝踏入，另一端钻出",
    segments: [
      lore("两面隔着整个房间的墙，边缘同时浮起一条同色的细光。靠近时，能感到微弱的气流从缝里钻出来。"),
      lore("Albert 试探着迈进东墙的光缝，身体还没来得及触到石面，脚尖已经从西墙另一侧跌了出来，连面朝的方向都被缝口悄悄摆正。"),
      lore("「这四面墙一点也不厚，」Kai 伸手碰了碰那道发亮的边，「它们更像一张纸。只要有人把纸角对折一下，隔着一整间屋子的两个格子，就只剩一步的距离。」"),
      note("玩法注解：传送门成对附着在两面墙的边缘，颜色相同即互通。从任意一端踏入光缝，都会立刻从另一端穿出，并改沿出口的朝向继续行进，角色自身的旋转或镜像属性保持不变。"),
    ],
  },
  "6": {
    mainTitle: "窗里的屋子",
    archiveCode: "同行纪事 · 卷六",
    demoCaption: "悖论空间 · 推不动的悖论盒，可以直接步入其中",
    segments: [
      lore("走廊尽头停着一只推不动的箱子。凑近了才看清，箱面是一扇亮着微光的方窗，窗里缩小着另一整间带墙的屋子。"),
      lore("抵着它再往前顶了一步，四周的墙骤然放大，刚才的箱子已经成了身后的整片天空。Kai 留在外面，脸贴在半格宽的窗沿上往里看。Albert 站在里面的地板上抬头，两人隔着一层光面认出了彼此。"),
      lore("「一间屋子装进了一只箱子，」Albert 轻声说，「那我们脚下这间屋子，外面是不是也还有一扇窗？」"),
      note("玩法注解：悖论盒的表面实时映出目标地图。推得动时它像普通箱子一样移动；被墙或障碍顶住推不动时，继续推就能从对应边缘进入盒内地图。克隆体与父箱共享同一片盒内空间。"),
    ],
  },
  "7": {
    mainTitle: "熄灭的半边",
    archiveCode: "同行纪事 · 卷七",
    demoCaption: "连锁坍缩 · 切掉门上的父箱，盒内地图随之消失",
    segments: [
      lore("如果一只装着整间屋子的箱子正好停在门缝里，门叶合拢时，消失的还会只是一小团淡烟吗？"),
      lore("刚踏进这一章的门廊，空气里的停顿就变长了。下一步迟迟没有落脚，整间屋子像在屏息等待一个谁都不太情愿的决定。"),
      lore("「你也在犹豫吗？」Kai 问。\n「没有，」Albert 看着安静下来的空地，「我早就站稳了。在犹豫的，好像是把我们带到这里来的那股力量。」"),
      note("玩法注解：切掉一只悖论盒会连锁切掉它指向的整张内部地图，图里的物体和信号源也会一并失效；其他地方的克隆体在失去父箱后会退化成普通箱子。部分关卡要求通过连锁切割达成切图条件。"),
    ],
  },
  "8": {
    mainTitle: "空页的轻响",
    archiveCode: "同行纪事 · 卷八",
    demoCaption: "神谕空间 · 无限坠入自指空间，落进 ε 神谕",
    segments: [
      lore("往盒子里一直走到底，或者跨出没有着落的地图边缘，四面熟悉的墙忽然褪成一片空旷的五乘五方格，正中央只立着孤零零的一块石柱。"),
      lore("这里没有旗子，也没有要解的门。一切安静下来以后，一种极轻的节拍才第一次变得清晰：嗒，停顿，嗒。从比墙壁更高的地方落下来，稳稳地穿过空页，轻轻推了我们一下。"),
      lore("「听见了吗？」Kai 仰起脸。\n「听见了，」Albert 说，「那既不像风，也不像机关。倒像是一只手，在外面一下一下地试着碰我们。」"),
      note("玩法注解：当移动陷入无限向内（ε）或无限向外（∞）的自指转移时，角色会落入对应的神谕空间。神谕空间是一张 5×5、中心有墙的特殊地图，达成神谕条件需让指定角色抵达对应空间。"),
    ],
  },
  "9": {
    mainTitle: "转动的环",
    archiveCode: "同行纪事 · 卷九",
    demoCaption: "传送带循环 · 一次推动后，箱子沿闭合轨道持续运转",
    segments: [
      lore("地面生出了首尾相接的纹路。一只箱子落上去，便顺着轨道一格接一格滑行，转完一圈又回到起点，周而复始。"),
      lore("我们站在环外，谁也没有再迈步，房间却自己跑了起来。一帧接一帧，箱子掠过灯影，像一只上了发条的钟，拒绝走到最后一秒。"),
      lore("Kai 看着转动的箱子，忽然笑了笑：「我好像明白为什么怎么走都走不到头了。只要边界外面那阵节拍不肯停下，环就会一直替它转下去。可等它愿意松开手的那一拍，一切才会真正定格。」"),
      note("玩法注解：传送带会在单次移动的结算阶段持续推送物体。若物体进入首尾相接的闭合回路，会形成真循环；带循环条件的关卡要求环内每一帧都同时满足其余目标，陷入未通关的死循环时可撤销或重置。"),
    ],
  },
  "10": {
    mainTitle: "边界之外",
    archiveCode: "同行纪事 · 卷十",
    demoCaption: "终局收束 · 镜像、信号与灯光在同一片场上汇合",
    segments: [
      lore("一路走来的雾气，在这里终于散干净了。镜面里的反向、隔墙滑开的门，叠在窗里的屋子，还有空页和永不停歇的环，全都落回同一根细线之上。"),
      lore("「从第一间屋子到现在，」Albert 回头望了望身后的暗蓝格子，「每一次让路与等待，每一次退回重来，甚至不得不把半边世界合上的那一拍，我们都在共用同一双看不见的手。」"),
      lore("「而且那双手从来没有走开过。」Kai 朝前看了看，最后几间屋子已经在微光里显出轮廓，「走完这一段吧。等最后一盏灯稳稳亮起，这一次，也许终于轮到我们抬起头，看看边界之外究竟是谁一直陪着我们。」"),
      note("玩法注解：第 10 章将前面各章的机制汇合到一起。通关全部三关主线后即完成主线旅程并进入终末之诗；已解锁的挑战关与特殊事件可随时回来补全。"),
    ],
  },
};

/** 主线关卡中埋设的特殊事件 + 挑战特殊事件：按关卡文件绑定，通关该关即解锁特殊收藏。 */
// 把每章第一条机制注解放在第 2 段位置（首段剧情之后）：首屏即可同时看到衬线文学段与等宽注解段两种字体
for (const entry of Object.values(CHAPTER_COLLECTIBLES)) {
  const noteIdx = entry.segments.findIndex((seg) => seg.kind === "note");
  if (noteIdx > 1) {
    const [seg] = entry.segments.splice(noteIdx, 1);
    entry.segments.splice(1, 0, seg);
  }
}

export interface SpecialEventLore {
  file: string;
  title: string;
  segments: LoreSegment[];
  /** true = 教程性机制注解（必须收藏品，随章节解锁全部入库）；false = 非教程性记录（非必须收藏品，通关后单独走收集入库） */
  tutorial: boolean;
}

const sp = (
  file: string,
  title: string,
  loreText: string,
  noteText: string,
  tutorial = true,
): SpecialEventLore => ({
  file,
  title,
  segments: [lore(loreText), note(noteText)],
  tutorial,
});

export const SPECIAL_EVENTS: readonly SpecialEventLore[] = [
  // 第 1 章 · 主线特殊事件（2 个）
  sp("1-1.json", "睁眼之时", "黑暗退得很慢，先亮起来的是两对眼睛，再是地砖细微的反光。它们隔着几格互相看了一会儿，谁也没先打招呼，只一起朝东试探了半步。", "玩法注解：本关通关即解锁此事件收藏。主线首关默认开放，通关后才会记入已完成记录。", false),
  sp("1-4.json", "多出的一块砖", "那只木箱原本孤零零地堵在角落，推到墙边后却刚好把原本够不着的步距垫齐了。一只箱子平时是障碍，换一格站着，便成了台阶。", "玩法注解：箱子可以被推动垫路或卡位；非占格的目标圆环可与箱子或角色短暂重合。"),
  // 第 2 章 · 主线 2 + 挑战 4
  sp("2-1.json", "照影的片刻", "「你往左走的时候，眼睛也在往左看吗？」\n「我在往右看呀。」\n两人各自低头瞧了瞧脚下的格线，同时往反方向挪了一步，居然真的撞在了一起。", "玩法注解：镜像朝向会把左右输入互换，旋转朝向会顺时针偏转方向；关卡条件中的角色图标颜色与场上本色一致。"),
  sp("2-4.json", "先过窄口", "走廊只容一人落脚，两道身影在拐角前轻轻抵了一下。靠墙的那位往回退了半格，让另一道先滑过去。空地其实足够大，只要两拍错开一拍。", "玩法注解：多名角色争夺同一格时会按动量与优先级结算；先借墙面停住一人、错开步数，往往比硬挤更有效。"),
  sp("2-c1.json", "夹道风声", "两堵长墙挤出一条一格宽的细缝，脚步落在里面有轻微的回音。窄路最考验耐性：急着往里钻只会堵死彼此，肯先在入口停一拍的人，反倒最先看见出口。", "玩法注解：挑战关 ★ 不阻塞主线解锁与印章，通关后即解锁对应的特殊事件收藏。", false),
  sp("2-c2.json", "中途停脚", "半路上既没有旗子，也没有机关，只有一块略微发亮的空地砖。镜像的影子总比正面的慢半拍抵达，正好在这里停住，替后面赶上来的人挡了一下风。", "玩法注解：利用镜像角色方向相反的特性，可以靠抵墙停顿制造两人的到站时间差。"),
  sp("2-c3.json", "顺手转交", "先顺着直路把两只箱子一并推齐，窄口却被堵得严严实实。退回上一步，先把箱子朝反方向挪开一格，让歪着脑袋的同伴绕到背后接手——横着推不进的巷子，换一条轴线便一路畅通。", "玩法注解：旋转朝向会把输入方向顺时针偏转 90°；合理安排推箱次序，由两名不同朝向的角色接力，就能通过互相垂直的通道。"),
  sp("2-c4.json", "斜镜交错", "这道影子既歪了脑袋，又翻了左右，往北一步偏往西，往东一步却落向南。十字路口只容一箱先行，急着同时挤进去只会落错空位；各自退半步错开节拍，两只箱子便在路口轻轻换了手。", "玩法注解：当角色同时带有旋转与镜像时，规则会先顺时针旋转再沿竖直轴镜像；遇到十字路口双箱争道时，善用不对称墙角错开相位。"),
  // 第 3 章 · 主线 2 + 挑战 4
  sp("3-1.json", "搭一把手", "踏板按下去时有一声清脆的轻响，像有人隔着墙轻轻回了一句「收到」。站在上面的人看不见门开了多宽，只知道脚底的暖光一直稳稳亮着。", "玩法注解：压力板被可移动物体压住即持续激活，移开立即熄灭，常与门和灯联动。"),
  sp("3-4.json", "擦肩的缝隙", "门叶合拢前留出的空当只有一拍宽。前脚刚迈出格线，身后便传来闷响，空气抖了抖。回头看时，地板完好如初，刚才那一拍刚好够一个人侧身溜过。", "玩法注解：门开启时可自由通行，关闭瞬间才会切割格内物体；穿插一拍停顿往往能改变关门时机。"),
  sp("3-c1.json", "隔墙相望", "一道长墙把屋子分成左右两半，门居中紧闭。左边轻轻拨一下开关，右边也跟着拨一下，隔着墙看不见对方的脸，中间那扇门却在两声答复凑齐时滑开了。", "玩法注解：需要全部绑定信号源同时激活才会打开的门为「与」模式，条状指示器呈分段串联排布；信号在每轮结算前统一重算。"),
  sp("3-c2.json", "借来的一盏光", "有一盏灯本来总爱亮着，直到有人把箱子挪开半步，它才暗下去，把亮的名额让给角落里更小的那一盏。房间里的光总量不多，轮流照一照，谁也不会漏掉。", "玩法注解：灯只负责亮灭以及判定亮暗通关条件，不会阻挡移动，也不会切割实体。"),
  sp("3-c3.json", "双色合拍", "两束不同颜色的灯带并排嵌在底座上，单独亮起时门纹丝不动，只有两截同时发亮，门闩才松开。原来有些锁偏好热闹，非要凑齐两声答应才肯放行。", "玩法注解：条状指示器呈分段串联时表示「与」模式，需要全部绑定信号源同时激活；并联堆叠时表示「或」模式。"),
  sp("3-c4.json", "全暗之后", "最后一盏灯熄灭时，房间并没有立刻黑透。地面网格还留着极淡的微蓝，眼睛在暗处眨了两下，连远处墙角的轮廓都显得比亮着时更清楚。", "玩法注解：熄灯类条件要求指定的灯全部处于熄灭状态；已被切掉的地图上的灯不再计入场景。"),
  // 第 4 章 · 主线 2 + 挑战 2
  sp("4-1.json", "扶住门框", "「你过去了吗？」\n「过去了。」\n「那我松脚啦。」\n话音落地，门在身后合紧。站过踏板的那块砖还留着一点温热，像刚被人轻轻按住过。", "玩法注解：门格开启时允许角色、箱子、钥匙与目标叠加通过；一旦信号断开、门叶闭合，格内所有可移动物体都会被切开。"),
  sp("4-3.json", "退回上一拍", "切开的烟还没散完，风忽然往回吹。裂成两半的箱子重新合拢，门滑回两侧，连脚印也退了一格。犯错在这间屋子里很少真的算数，重来只需一次深呼吸。", "玩法注解：撤销会把棋盘完整回退到上一步的状态，可随时试探关门与切割时机；已写入的通关记录不会因撤销清除。"),
  sp("4-c1.json", "留下的空位", "门切开一只旧箱后，地面上干干净净，什么碎屑也没有。可原本被它挡住的那条直路畅通了，连光线都能一口气照到房间的另一头。", "玩法注解：实体切割条件要求指定物体被门切开并从场上永久移除；被切物体不再占据格子。"),
  sp("4-c2.json", "回到原位", "绕了整整一大圈，最后落脚的竟还是出发时踩过的那块砖。只是四周已经换了模样：该开的门开着，多余的箱子不见了，原位反倒成了终点。", "玩法注解：特殊事件在通关对应关卡后入册；同一关重复游玩时也可随时回看已解锁记录。", false),
  // 第 5 章 · 主线 2 + 挑战 2
  sp("5-1.json", "第一道光缝", "墙面原本冷硬而平整，不知何时裂开一道发亮的细缝。把脚尖探进去，凉意才刚漫过鞋底，整个人已经站在了对面的墙根下。", "玩法注解：传送门附着在墙面边缘，从一端踏入工作格会立刻从另一端穿出，并按出口方向继续移动。"),
  sp("5-4.json", "兜里的房间", "有一小块只有三格宽的空地，三面是墙，一面贴着光缝，像大衣里缝出来的暗袋。躲进去歇一拍，外头再热闹也碰不到这里。", "玩法注解：穿出传送门后会改沿出口法线方向行动，连续同向操作可顺势离开出口区域。"),
  sp("5-c1.json", "换了朝向的脚", "从北墙钻进去，从东墙跌出来，前进的方向拐了九十度，眼睛却还老老实实望着原来的方向。走得快了，连自己都会愣半秒。", "玩法注解：传送门只改变本次移动的穿出方向，不会修改角色自身的旋转或镜像朝向。"),
  sp("5-c2.json", "隔着门刃的光", "那道光缝贴在门边，离闭合的门刃只差一格。只要步子踩准，光就能带着人贴着锋口绕过去，连衣角都不必擦到门缝。", "玩法注解：借助同图或跨图传送门可以绕开正要闭合的门格，避开不必要的切割。"),
  // 第 6 章 · 主线 2 + 挑战 5
  sp("6-1.json", "叩门三下", "推不动的箱子表面透出暖光，里面隐约有桌角和墙影。轻轻抵上去，像敲了三下门，四周骤然宽敞起来——刚才觉得窄的地方，原来藏着整间屋子。", "玩法注解：悖论盒推得动时会优先被推动；被墙或障碍顶住推不动时，继续推会从对应边中心格进入盒内地图。"),
  sp("6-4.json", "两面照面", "「看得见我吗？」\n「看得见，你现在只有半格高。」\n「那你呢？」\n「我正贴在你的天花板外面呢。」", "玩法注解：悖论盒的表面实时绘制目标地图的微缩画面，盒内物体的移动在盒外也能直接看见。"),
  sp("6-c1.json", "侧身而过", "大屋顶上只开了一道一格宽的窄口，外面接的是一间仅容转身的小格。侧身从盒里钻出去踩住外头的踏板，里面的门便跟着松了口。", "玩法注解：从盒内地图的开口向外走会落到父箱外侧对应格；利用外侧小空间里的踏板与克隆体，可以跨图开启盒内的门。"),
  sp("6-c2.json", "豁口外的风", "贴着盒内地图的边缘往外顶，若外头父箱旁边恰好留着空地，脚下一轻便迈回了大房间。边界上的黄暗条纹一褪去，风就从豁口灌了进来。", "玩法注解：从盒内地图边界向外走会落到父箱外侧对应格；若外侧被墙或障碍堵死，边缘会亮起黄暗警戒条纹。"),
  sp("6-c3.json", "常落的格砖", "每回钻进箱子，落脚点总是那面墙正中的同一块砖。走得多了，那块砖仿佛比旁边的暖上半分，每次一踏进去，心里就先稳了下来。", "玩法注解：从四面进入悖论盒都会固定落在内图相对边的中心格，可将这一格作为盒内路线的固定起点。"),
  sp("6-c4.json", "框外的一瞥", "多张房间并排摊开在暗蓝底色里，像几页同时翻开的画册。这边刚迈一步，隔壁那页的小窗也跟着亮了一格，连呼吸都变得同步。", "玩法注解：多地图关卡会自动平铺展示所有活跃地图，可同时观察盒内外物体的相对位置。"),
  sp("6-c5.json", "挤满的小屋", "父箱连着两道克隆的影子，一并挤进通往同一间屋子的窄道里。墙角转不开身，可越是挤在一起，越容易借着彼此的肩膀把自己送进窗里。", "玩法注解：多名角色和箱子可同时位于同一张盒内地图，克隆体与父箱共享盒内空间但各自独立占格。"),
  // 第 7 章 · 主线 2 + 挑战 6
  sp("7-1.json", "留守的空房", "有人走出了那张即将合上的小图，回头看时，里面的旗子早已收好，地板干干净净。空房间安静地暗下去，像晚间随手拉上的灯绳。", "玩法注解：切掉父箱会把目标地图永久记为已切，图内所有动态物体随之隐藏。"),
  sp("7-3.json", "咬住尾巴的环", "一只盒子装进了自己所在的屋子，窗里映着屋子，屋子里又立着同一只盒子，一层套一层缩进深处。看久了有点晕，可脚底的方格依然结实。", "玩法注解：当悖论盒指向自身所在地图时会构成自指包含；父箱本身无法从自指边界向外直接走出，其他物体可照常进出。"),
  sp("7-c1.json", "同归于静", "两扇门系在同一块踏板上。脚一离开，门叶同拍合拢，一只普通箱和一只装着整间屋子的悖论盒在同一瞬散成淡烟，屋里安静下来。", "玩法注解：多扇门可以绑定同一个信号源；同时松开踏板会让门同步闭合，一并触发实体切割与连带切图。"),
  sp("7-c2.json", "多出来的影子", "父箱不在了，留在另一间屋里的克隆体慢慢褪去窗里的微光，变成了一只普普通通的灰蓝方箱。它不再通往别处，却还能老老实实替人压住踏板。", "玩法注解：父箱被切后，其余位置的克隆体会退化为普通箱子；若只切掉克隆体本身，父箱和目标地图不受影响。"),
  sp("7-c3.json", "搬走一间屋", "推着悖论盒穿过走廊，等于把一整间屋子连墙带门一起搬去别处。里面那位站在窗后眨了眨眼，一路上竟连半步也没晃歪。", "玩法注解：移动父箱会改变盒内地图的外部出口位置，判断地图是否存活需结合目标盒是否已被切割。"),
  sp("7-c4.json", "忽然静下来", "那张小图暗掉的一瞬间，原本压在它地板上的踏板也跟着松了劲，主屋里的灯唰地全灭了。原来热闹的电路，静下来只消一拍。", "玩法注解：已被切掉的地图上所有信号源都会立即失效，可利用切图反向关闭原本锁死的灯或门。"),
  sp("7-c5.json", "折回的路标", "先从盒内退回主屋，再借关门收掉身后的那张小图和多余的箱子，绕了一整圈，脚下的格线忽然眼熟起来。走得再远，只要记住来时的转角，归途总还亮着一点边角光。", "玩法注解：本关混合了切割、切图与多条件目标，通关后解锁本收藏，不影响主线解锁进度。", false),
  sp("7-c6.json", "两头为难", "一扇门的开关藏在将要被切掉的盒内屋里，另一只箱子又拦在必经的窄道上。停在岔口想了许久，才明白先切哪一扇门，顺序差一拍便是两条路。", "玩法注解：多条件关卡必须让全部目标在同一时刻同时成立，才会判定通关。"),
  // 第 8 章 · 主线 2 + 挑战 2
  sp("8-1.json", "空白的一页", "五格宽，五格高，正中立着一块灰蓝方柱，四周敞得没有围墙。走进来的一刻，刚才房间里的机关声全都不见了，只剩脚下极轻的回音。", "玩法注解：无穷小（ε）与无穷大（∞）神谕空间均为 5×5、中心有墙的特殊地图，抵达对应空间即可满足神谕条件。"),
  sp("8-3.json", "首尾相接", "往里坠到底是一片空页，往外跨出边是另一片空页。一大一小，一内一外，各自立着一根一模一样的石柱——仿佛极小与极大在尽头悄悄握了握手。", "玩法注解：连续跨图或触发神谕转移期间，后续输入会排队结算，推进时需留意角色最终落定的地图。"),
  sp("8-c1.json", "柱后的阴影", "神谕空页里只有正中一块墙，却足够挡住一道光。绕到石柱背面停了一拍，四周安静得像下过雪，连眨眼的声音都听得清。", "玩法注解：神谕地图内部同样按 5×5 网格寻址，角色从不同边界进入时会落在对应的格位。"),
  sp("8-c2.json", "折界之间", "一只箱子同时搭在向内与向外的临界点上，左跨半步缩进 ε，右跨半步跌进 ∞。最宽阔的地方和最逼仄的地方，中间竟只隔着一条格线。", "玩法注解：在自指与神谕边界试探时可善用撤销，反复确认进入方向与落点。"),
  // 第 9 章 · 主线 2 + 挑战 3
  sp("9-1.json", "上了发条", "箱子刚被推上传送带，便顺着箭头首尾相连地转了起来。咔哒，咔哒，八格绕成一圈，像一只刚拧紧的袖珍发条，从此不再需要谁伸手去推。", "玩法注解：传送带会在动量阶段持续沿出口方向推送物体，形成闭合回路后即进入持续循环。"),
  sp("9-3.json", "对镜的环", "父箱和两道克隆影子彼此照应，绕过门格后，箱子稳稳落回自己的窗内。身旁的传送带四格一圈转着，像一面安放妥当的镜子，把动静都照得清清楚楚。", "玩法注解：本关同时包含自含与传送带循环条件；只有父箱进入自身目标地图，且真循环的每一帧都保持所有目标达成时才会通关。"),
  sp("9-c1.json", "目送一圈", "箱子滑过面前，拐过墙角，又从另一头滑回来。站在带外看着它一圈圈经过，竟然有点安心。至少它每次离开，都是为了再转回这里。", "玩法注解：若陷入未达成通关条件的无限循环，方向键会被锁定，可通过撤销或重置跳出。"),
  sp("9-c2.json", "留下的余温", "藏着旧开关的那张小图暗下去以后，角落里的灯并没有灭。因为另一间盒屋里的开关早就替它接上了光，伴着传送带一圈圈滑过，留下一整段余温。", "玩法注解：灯在「或」模式下，只要尚存地图上仍有激活的绑定开关就能保持点亮；被切掉的地图上的信号源会立即失效。"),
  sp("9-c3.json", "接力的一拍", "第一只箱子把第二只顶上传送带，自己顺势退到墙边。转完一圈回来，又轮到第二只替它推了一把。漫长的路拆成一小段一小段，每段都有人接手。", "玩法注解：循环与切割或开关混合时，真循环内的每一帧都必须同时满足全部非循环条件才会判胜。"),
  // 第 10 章 · 主线 3 + 挑战 2
  sp("10-1.json", "重新上弦", "发条重新拧满，箱子稳稳滑进轨道，两个人站在各自的位置上互相眨了眨眼。不必急着走完，好听的节拍，值得多听两圈。", "玩法注解：旋转克隆体会改变进出盒内地图的相对方向，配合自含与传送带循环即可让箱子稳稳进入轨道。"),
  sp("10-2.json", "借来一刃", "门本来只是用来挡路的，借它的闭合替自己削掉多余的累赘，眼前才忽然敞开。锋利的东西用对了地方，也能替人松开死结。", "玩法注解：本关融合切割、自含与多信号联动，所有通关条件需要同时达成，善用撤销能快速验证关键时机。"),
  sp("10-3.json", "阁楼之上", "穿过光缝上到小阁楼，借门收掉多余的一间旧屋，再把盒子安稳叠进自己的窗框里。传送带在身旁匀速转着，两面旗各自亮起——所有走过的步法，终于在最后一间屋里合为一拍。", "玩法注解：通关最后一关主线「10-3 阁楼」后将直接进入终末之诗，本章印章与通关进度会在此前自动保存。", false),
  sp("10-c1.json", "与影重合", "箱子绕了一大圈，终于亲手把自己推回了自己的窗口里。一瞬间，里面和外面重叠成同一张脸，灯影跟着柔和下来。", "玩法注解：自含条件要求指定悖论盒自身位于其目标地图之内，通常需要借助克隆体或传送门绕入。"),
  sp("10-c2.json", "入夜熄灯", "所有该暗的灯逐一熄灭，最后一面旗在暗蓝里泛着安静的光。夜深了，屋子收拾得整整齐齐，可以安心歇一会儿了。", "玩法注解：混合关卡的亮灯与熄灯条件需同时满足，操作信号源前可先观察各灯座上的对应色条。"),
];

export interface CollectibleLink {
  label: string;
  url: string;
  icon: "github" | "avatar";
  avatarUrl?: string;
  fallbackInitials?: string;
}

export interface CollectibleItem {
  id: string;
  kind: CollectibleKind;
  /** 必须收藏品（主线 + 教程性特殊卡）：随章节解锁入库、首次入章展示须细读完；非必须品（成就 + 非教程特殊卡）点收集即入库 */
  required: boolean;
  chapterId: string;
  chapterIndex: number;
  title: string;
  /** 卡片/档案编号 */
  archiveCode: string;
  segments: LoreSegment[];
  stampText: string;
  stampCaption: string;
  stampEarned: boolean;
  /** 终末之诗藏品卡：展示「重温终末之诗」入口按钮 */
  replayEndPoem?: boolean;
  /** 项目与制作者外链（GitHub 页面与作者主页） */
  links?: readonly CollectibleLink[];
}

/** 终末之诗藏品固定 ID（通关 10-3 后解锁，归类为成就章） */
export const END_POEM_COLLECTIBLE_ID = achievementCollectibleId("end-poem");

/** 章节展示用短名（"第 2 章 · 镜面" → "镜面"）。 */
export function chapterShortTitle(chapter: ChapterInfo): string {
  return chapter.title.split(" · ")[1] ?? chapter.title;
}

export interface CollectibleListInput {
  chapters: readonly ChapterInfo[];
  isChapterUnlocked: (chapterIndex: number) => boolean;
  cleared: Iterable<string>;
  /** 已盖印章的卡片 id 集合（stampEarned 取该集合；已读/未读白灯另由 readCollectibles 决定） */
  stampedIds?: Iterable<string>;
  /** 已读卡片 id 集合（供 hasUnreadCollectibleLamp 等未读统计使用） */
  readIds?: Iterable<string>;
  /** 文件名 → 关卡名（缺省时退回文件名编号） */
  names?: Record<string, string>;
  /** 已解锁的成就 id 集合 */
  achievements?: Iterable<string>;
  /** 已正式入库（入册）的卡片 id 集合：提供后列表严格按库存过滤；省略时退回旧的按解锁/通关推导 */
  acquiredIds?: Iterable<string>;
  /** 已完成初章「获得新收藏品」揭示的章节 id 集合：选关页按钮白灯据此忽略尚在待揭示流程中的章节卡片 */
  chapterSeenIds?: Iterable<string>;
  /** 当前方向键配置（用于成就动态彩蛋文案，如 Vim H/J/K/L） */
  keymap?: DirectionKeymap;
}

/** 全图制霸判定（单一真相）：全部主线关卡与挑战关卡均已通关。 */
export function isAllLevelsCleared(
  chapters: readonly ChapterInfo[],
  cleared: ReadonlySet<string>,
): boolean {
  return (
    chapters.length > 0 &&
    chapters.every(
      (chapter) =>
        chapter.levels.every((file) => cleared.has(levelUrl(file))) &&
        (chapter.challenges ?? []).every((file) => cleared.has(levelUrl(file))),
    )
  );
}

/** 藏册圆满判定（单一真相）：全部主线章、全部特殊事件章及除自身外全部成就章均已盖印。 */
export function isFullCollectionStamped(
  chapters: readonly ChapterInfo[],
  stamped: ReadonlySet<string>,
): boolean {
  return (
    chapters.length > 0 &&
    chapters.every((chapter) => stamped.has(`main:${chapter.id}`)) &&
    SPECIAL_EVENTS.every((spDef) => stamped.has(`special:${spDef.file}`)) &&
    ACHIEVEMENTS.every(
      (def) => def.id === "full-collection" || stamped.has(achievementCollectibleId(def.id)),
    )
  );
}

function mCode(file: string): string {
  const raw = levelName(file);
  const m = /^(\d+)-c(\d+)$/.exec(raw);
  return m ? `★${m[2]}` : raw;
}

/** 教程性（必须）特殊卡判定：未找到条目时按非教程处理 */
export function isTutorialSpecial(file: string): boolean {
  return SPECIAL_EVENTS.find((e) => e.file === file)?.tutorial ?? false;
}

/** 某章全部必须收藏品 id（主线卡 + 本章教程性特殊卡，按库中展示顺序） */
export function chapterRequiredItemIds(chapterId: string): string[] {
  return [
    `main:${chapterId}`,
    ...SPECIAL_EVENTS.filter((e) => e.tutorial && fileChapterId(e.file) === chapterId).map(
      (e) => `special:${e.file}`,
    ),
  ];
}

/** 某关卡对应的非必须特殊收藏品 id（非教程性特殊事件）；若该关无绑定或非必须不适用则返回 null */
export function nonRequiredSpecialIdForFile(file: string): string | null {
  const entry = SPECIAL_EVENTS.find((e) => e.file === file);
  return entry && !entry.tutorial ? `special:${entry.file}` : null;
}

/**
 * 标准进关前必须品阅读计划（所有 startLevel 入口与主菜单「继续」共用）：
 * 目标章必须品尚未在初章阅读窗细读过 → 展示本章全部必须品，完成后把该章记入 collectibleSeen。
 * 非必须品不进入阅读窗，不在此列。
 */
export function planPreLevelReading(
  chapters: readonly ChapterInfo[],
  cleared: Iterable<string>,
  targetUrl: string,
  collectibleSeen: readonly string[] | undefined,
): { ids: string[]; chapterIdToMarkSeen?: string } {
  const normalized = targetUrl.startsWith("/") ? targetUrl : `/${targetUrl}`;
  const chIdx = chapters.findIndex((ch) =>
    [...ch.levels, ...(ch.challenges ?? [])].some((f) => levelUrl(f) === normalized),
  );
  if (chIdx < 0) return { ids: [] };
  const ch = chapters[chIdx];
  if (!isChapterUnlocked(chapters, chIdx, cleared) || (collectibleSeen ?? []).includes(ch.id)) {
    return { ids: [] };
  }
  return { ids: chapterRequiredItemIds(ch.id), chapterIdToMarkSeen: ch.id };
}

/** 全部已解锁章节必须收藏品 id 并集（章节顺序，每章内先主线后特殊） */
export function computeUnlockedChapterRequiredIds(
  chapters: readonly ChapterInfo[],
  cleared: Iterable<string>,
): string[] {
  const out: string[] = [];
  chapters.forEach((ch, i) => {
    if (isChapterUnlocked(chapters, i, cleared)) out.push(...chapterRequiredItemIds(ch.id));
  });
  return out;
}

/**
 * 调和入库集合（不改动盖章/已读）：
 * - 已入库的必须品只要所属章节仍解锁就保留；提供 `seenChapterIds` 时，只为其中已完成初章阅读的已解锁章节
 *   自动补齐必须品（其余章节必须品须等阅读器逐卡扫描完成后才经 addCollectiblesToInventory 入库）；
 *   省略 `seenChapterIds` 时退回「所有已解锁章节必须品自动补齐」。
 * - 剔除已失效（如章节重新锁住、特殊关退通、成就回退）的库存项；
 * `includeEarnedExtras` 用于旧档读取归一化（把已达成但旧表漏记的非必须项一并补齐），运行时不传。
 */
export function reconcileInventoryIds(
  chapters: readonly ChapterInfo[],
  cleared: Iterable<string>,
  achievements: Iterable<string>,
  currentAcquired: readonly string[],
  options: { includeEarnedExtras?: boolean; seenChapterIds?: readonly string[] } = {},
): { acquired: string[]; added: string[] } {
  const done = new Set(cleared);
  const unlockedReq = computeUnlockedChapterRequiredIds(chapters, done);
  const unlockedReqSet = new Set(unlockedReq);
  const seenChapters = options.seenChapterIds ? new Set(options.seenChapterIds) : null;
  const autoReq = seenChapters
    ? chapters
        .filter((ch, i) => isChapterUnlocked(chapters, i, done) && seenChapters.has(ch.id))
        .flatMap((ch) => chapterRequiredItemIds(ch.id))
    : unlockedReq;
  const extras: string[] = [];
  for (const spDef of SPECIAL_EVENTS) {
    if (!spDef.tutorial && done.has(levelUrl(spDef.file))) extras.push(`special:${spDef.file}`);
  }
  const unlockedAch = new Set(achievements);
  if (done.has(levelUrl("10-3.json"))) unlockedAch.add("end-poem");
  for (const id of unlockedAch) extras.push(`achievement:${id}`);

  const extrasSet = new Set(extras);
  const isStillEarned = (id: string): boolean => unlockedReqSet.has(id) || extrasSet.has(id);
  const seen = new Set<string>();
  const kept = currentAcquired.filter((id) => isStillEarned(id) && !seen.has(id) && (seen.add(id), true));
  const added: string[] = [];
  const extraFill = options.includeEarnedExtras
    ? extras.filter((id) => !unlockedReqSet.has(id))
    : [];
  const mustHave = [...autoReq, ...extraFill];
  for (const id of mustHave) {
    if (!seen.has(id)) {
      seen.add(id);
      kept.push(id);
      added.push(id);
    }
  }
  return { acquired: kept, added };
}

/** 库（收藏品列表页）进入焦点：优先「新入库且列表中最靠上」的卡，其次上次退出时的卡，再次本章主线卡或首项。 */
export function resolveLibraryEntryIndex(
  items: readonly { id: string; kind?: CollectibleKind; chapterIndex?: number }[],
  freshIds: readonly string[],
  lastExitId: string | null | undefined,
  fallbackChapterIndex = 0,
): number {
  if (items.length === 0) return 0;
  const freshSet = new Set(freshIds);
  for (let i = 0; i < items.length; i++) {
    if (freshSet.has(items[i].id)) return i;
  }
  if (lastExitId) {
    const idx = items.findIndex((it) => it.id === lastExitId);
    if (idx >= 0) return idx;
  }
  const chapterIdx = items.findIndex(
    (it) => (it.kind ?? "main") === "main" && it.chapterIndex === fallbackChapterIndex,
  );
  return chapterIdx >= 0 ? chapterIdx : 0;
}

/** 全部候选收藏品目录（不按解锁/库存过滤，供获得页按 id 取卡片完整定义）。 */
export function collectibleCatalog(input: CollectibleListInput): CollectibleItem[] {
  const { chapters, names = {} } = input;
  const stampedSet = new Set(input.stampedIds ?? []);
  const specialsByChapter = new Map<string, SpecialEventLore[]>();
  for (const spDef of SPECIAL_EVENTS) {
    const chId = fileChapterId(spDef.file);
    const list = specialsByChapter.get(chId) ?? [];
    list.push(spDef);
    specialsByChapter.set(chId, list);
  }

  const items: CollectibleItem[] = [];
  chapters.forEach((chapter, index) => {
    const loreDef = CHAPTER_COLLECTIBLES[chapter.id];
    const short = chapterShortTitle(chapter);
    items.push({
      id: `main:${chapter.id}`,
      kind: "main",
      required: true,
      chapterId: chapter.id,
      chapterIndex: index,
      title: loreDef?.mainTitle ?? `${short} · 主线档案`,
      archiveCode: loreDef?.archiveCode ?? `档案 ${chapter.id}`,
      segments: loreDef?.segments ?? [lore(`第 ${chapter.id} 章「${short}」主线档案。`)],
      stampText: short.slice(0, 2),
      stampCaption: stampedSet.has(`main:${chapter.id}`) ? "已盖印" : "未盖印",
      stampEarned: stampedSet.has(`main:${chapter.id}`),
    });

    const specials = specialsByChapter.get(chapter.id) ?? [];
    for (const spDef of specials) {
      const rawName = names[spDef.file] ?? levelName(spDef.file);
      items.push({
        id: `special:${spDef.file}`,
        kind: "special",
        required: spDef.tutorial,
        chapterId: chapter.id,
        chapterIndex: index,
        title: `${mCode(spDef.file)} · ${spDef.title}`,
        archiveCode: `事件记录 · 关卡 ${rawName}（${spDef.file.replace(".json", "")}）`,
        segments: spDef.segments,
        stampText: "特别",
        stampCaption: stampedSet.has(`special:${spDef.file}`) ? "已盖印" : "未盖印",
        stampEarned: stampedSet.has(`special:${spDef.file}`),
      });
    }
  });

  const lastChapterId = chapters[chapters.length - 1]?.id ?? "10";
  const lastChapterIndex = Math.max(0, chapters.length - 1);
  for (const def of ACHIEVEMENTS) {
    const itemId = achievementCollectibleId(def.id);
    items.push({
      id: itemId,
      kind: "achievement",
      required: false,
      chapterId: lastChapterId,
      chapterIndex: lastChapterIndex,
      title: def.title,
      archiveCode: def.archiveCode,
      segments: resolveAchievementSegments(def, input.keymap),
      stampText: def.stampText,
      stampCaption: stampedSet.has(itemId) ? "已盖印" : "未盖印",
      stampEarned: stampedSet.has(itemId),
      replayEndPoem: def.replayEndPoem,
      links: def.links,
    });
  }
  return items;
}

/**
 * 库中展示的收藏品列表：提供 `acquiredIds` 时严格只显示已正式入库的卡片（按目录顺序排列）；
 * 省略 `acquiredIds` 时退回按章节解锁/关卡通关推导的可见集合（兼容纯数据工具与旧测试）。
 */
export function listCollectibles(input: CollectibleListInput): CollectibleItem[] {
  const catalog = collectibleCatalog(input);
  if (input.acquiredIds !== undefined) {
    const want = new Set(input.acquiredIds);
    return catalog.filter((it) => want.has(it.id));
  }
  const { chapters, cleared } = input;
  const done = new Set(cleared);
  const unlockedAchievements = new Set<string>(input.achievements ?? []);
  if (done.has(levelUrl("10-3.json"))) unlockedAchievements.add("end-poem");
  if (isAllLevelsCleared(chapters, done)) unlockedAchievements.add("all-levels-cleared");
  if (isFullCollectionStamped(chapters, new Set(input.stampedIds ?? []))) {
    unlockedAchievements.add("full-collection");
  } else {
    unlockedAchievements.delete("full-collection");
  }
  return catalog.filter((it) => {
    if (it.kind === "main") return input.isChapterUnlocked(it.chapterIndex);
    if (it.kind === "special") return done.has(levelUrl(it.id.slice("special:".length)));
    return unlockedAchievements.has(it.id.slice("achievement:".length));
  });
}

/** 盖章条件（只决定能否盖章，与是否已读、是否已收集互相独立）。 */
export interface StampCheckContext {
  chapterMainlineCleared: boolean;
  clearedSet: ReadonlySet<string>;
  achievementsSet?: ReadonlySet<string>;
}

/**
 * 某张卡当前是否满足盖章条件（盖章条件 ≠ 已收集、≠ 已读）：
 * - 主线卡：本章主线全部通关；
 * - 特殊卡（含章节开始发放的必须特殊卡）：它绑定的关卡已通关（如 1-4 特殊卡须 1-4 通关才可盖）；
 * - 成就卡：对应成就已解锁。
 */
export function canStampCollectible(
  item: Pick<CollectibleItem, "kind" | "id">,
  ctx: StampCheckContext,
): boolean {
  if (item.kind === "main") return ctx.chapterMainlineCleared;
  if (item.kind === "special") return ctx.clearedSet.has(levelUrl(item.id.slice("special:".length)));
  const achId = item.id.startsWith("achievement:") ? item.id.slice("achievement:".length) : item.id;
  // 终末之诗成就卡兼容 10-3 已通直接达成盖章条件（避免库存已补入但 achievements 集合未含时的未盖卡死）
  if (achId === "end-poem" && ctx.clearedSet.has(levelUrl("10-3.json"))) return true;
  return ctx.achievementsSet ? ctx.achievementsSet.has(achId) : true;
}

/** 结算盖印过卡候选：只收必须品（主线卡与必须特殊卡，满足各自盖章条件且已入库未盖）；非必须卡与成就不弹过卡窗。 */
export function selectStampPassIds(
  catalogItems: readonly CollectibleItem[],
  acquiredIds: Iterable<string>,
  stampedIds: Iterable<string>,
  ctxFor: (item: CollectibleItem) => StampCheckContext,
): string[] {
  const acquired = new Set(acquiredIds);
  const stamped = new Set(stampedIds);
  return catalogItems
    .filter(
      (it) =>
        it.required &&
        acquired.has(it.id) &&
        !stamped.has(it.id) &&
        canStampCollectible(it, ctxFor(it)),
    )
    .map((it) => it.id);
}

/** 按 id 判断是否非必须收藏品（成就 + 非教程性特殊卡；主分支主线与非教程分支外的教程特殊卡为必须品） */
export function isNonRequiredCollectibleId(id: string): boolean {
  if (id.startsWith("achievement:")) return true;
  if (id.startsWith("special:")) return !isTutorialSpecial(id.slice("special:".length));
  return false;
}

/**
 * 三个互相独立的持久化状态维度（互不写入对方集合）：
 * - 收集/入库：`acquiredCollectibles`（库只展示已收集的卡；点「收集」或章节解锁必须品自动入库）；
 * - 已读：`readCollectibles`（阅读达标写入，未读白灯只看它）；
 * - 盖章：`stampedCollectibles`（盖章动作写入，盖印指示色块与大印章只认它；canStampCollectible 仅表示能否盖章）。
 */
export function isStampIndicatorOn(isStamped: boolean): boolean {
  return isStamped;
}

/**
 * 未读白灯只由「是否已读」（readCollectibles）决定，不再混入盖章/将印未印条件：
 * 已读与盖章状态相互独立（是否已盖印由盖印指示灯 isStampIndicatorOn 表达，能否盖章由 canStampCollectible 判定）。
 */
export function isCollectibleLampOn(isRead: boolean): boolean {
  return !isRead;
}

/**
 * 选关页「收藏品」按钮未读白灯：当前库存中是否存在真正未读的卡片（`readCollectibles` 未收录）。
 * 提供 `chapterSeenIds` 时，尚未走完初章获得揭示的章节卡片不计入（正由获得页展示）。
 */
export function hasUnreadCollectibleLamp(input: CollectibleListInput): boolean {
  const items = listCollectibles(input);
  const readSet = new Set(input.readIds ?? []);
  const seenChapters = input.chapterSeenIds !== undefined ? new Set(input.chapterSeenIds) : null;
  for (const it of items) {
    if (seenChapters && it.kind !== "achievement" && !seenChapters.has(it.chapterId)) continue;
    if (isCollectibleLampOn(readSet.has(it.id))) return true;
  }
  return false;
}

/**
 * 被动弹窗初始选中项下标：
 * 优先「最近一个获得的收藏品」（按首次获得顺序 acquiredIds 从后往前找当前列表里仍可见的）；
 * 没有则退回「上次退出时的收藏品」lastExitId；再找不到退回 fallbackChapterIndex 的主线卡或首项。
 */
export function resolvePassiveItemIndex(
  items: readonly { id: string; kind?: CollectibleKind; chapterIndex?: number }[],
  acquiredIds: readonly string[],
  lastExitId: string | null | undefined,
  fallbackChapterIndex = 0,
): number {
  if (items.length === 0) return 0;
  const indexById = new Map(items.map((it, i) => [it.id, i]));
  for (let i = acquiredIds.length - 1; i >= 0; i--) {
    const idx = indexById.get(acquiredIds[i]);
    if (idx !== undefined) return idx;
  }
  if (lastExitId) {
    const idx = indexById.get(lastExitId);
    if (idx !== undefined) return idx;
  }
  const chapterIdx = items.findIndex(
    (it) => (it.kind ?? "main") === "main" && it.chapterIndex === fallbackChapterIndex,
  );
  return chapterIdx >= 0 ? chapterIdx : 0;
}

function fileChapterId(file: string): string {
  const stem = file.replace(".json", "");
  const dash = stem.indexOf("-");
  return dash > 0 ? stem.slice(0, dash) : stem;
}

/** 挑战计数/统计辅助 */
export function challengeCountFor(chapter: ChapterInfo): number {
  return (chapter.challenges ?? []).length;
}


export interface ChapterDemoData {
  maps: { id: string; tiles: string[] }[];
  objects: Record<string, unknown>[];
  conditions: Record<string, unknown>[];
}

export interface ChapterDemoSpec {
  caption: string;
  data: ChapterDemoData;
  moves: Direction[];
  /** 提供后替代 moves 依次执行（支持缩略图放大/收回、自主随机游走等非方向动作） */
  actions?: readonly DemoScriptAction[];
  /** 是否启用顶部缩略条（非主区图显示为小卡）；含 thumbOpen 动作时自动开启 */
  thumbnails?: boolean;
}

const OPEN7 = ["WWWWWWW", "W.....W", "W.....W", "W.....W", "W.....W", "W.....W", "WWWWWWW"];
const OPEN5 = ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"];
const { South: S, East: E, West: W } = Direction;

/** 10 章规则演示：由真实 GameState 驱动，每章按小剧本循环播放（非视频）。 */
export const CHAPTER_DEMOS: Record<string, ChapterDemoSpec> = {
  "1": {
    caption: CHAPTER_COLLECTIBLES["1"].demoCaption,
    data: {
      maps: [{ id: "m", tiles: OPEN5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 3, y: 1 } },
        { type: "flag", id: "fa", map: "m", position: { x: 1, y: 3 } },
        { type: "flag", id: "fb", map: "m", position: { x: 3, y: 3 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
      ],
    },
    moves: [S, S],
  },
  "2": {
    caption: CHAPTER_COLLECTIBLES["2"].demoCaption,
    data: {
      maps: [{ id: "m", tiles: ["WWWWWWWWW", "W.......W", "W.......W", "W.......W", "WWWWWWWWW"] }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "player", id: "B", map: "m", position: { x: 7, y: 2 }, orientation: { mirrored: true } },
      ],
      conditions: [],
    },
    moves: [E, E, W],
  },
  "3": {
    caption: CHAPTER_COLLECTIBLES["3"].demoCaption,
    data: {
      maps: [{ id: "m", tiles: OPEN7 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 1 } },
        { type: "box", id: "b", map: "m", position: { x: 2, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 3 } },
        { type: "door", id: "d", map: "m", position: { x: 4, y: 2 }, signals: ["pl"] },
        { type: "lamp", id: "l", map: "m", position: { x: 4, y: 4 }, signals: ["pl"] },
      ],
      conditions: [],
    },
    moves: [S, E, E, W],
  },
  "4": {
    caption: CHAPTER_COLLECTIBLES["4"].demoCaption,
    data: {
      maps: [{ id: "m", tiles: OPEN7 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "box", id: "holder", map: "m", position: { x: 3, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 3, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 5, y: 2 }, signals: ["pl"] },
        { type: "box", id: "victim", map: "m", position: { x: 5, y: 2 } },
      ],
      conditions: [],
    },
    moves: [E, W],
  },
  "5": {
    caption: CHAPTER_COLLECTIBLES["5"].demoCaption,
    data: {
      maps: [{ id: "m", tiles: OPEN7 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 3 } },
        {
          type: "portal",
          id: "pt",
          a: { mapId: "m", position: { x: 0, y: 3 }, direction: "east" },
          b: { mapId: "m", position: { x: 6, y: 3 }, direction: "west" },
        },
      ],
      conditions: [],
    },
    moves: [W, W, E, E, E],
  },
  "6": {
    caption: CHAPTER_COLLECTIBLES["6"].demoCaption,
    data: {
      maps: [
        { id: "m", tiles: OPEN5 },
        { id: "t", tiles: [".....", ".....", "..W..", ".....", "....."] },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "parabox", id: "p", map: "m", position: { x: 3, y: 2 }, target: "t" },
        { type: "box", id: "inner", map: "t", position: { x: 2, y: 1 } },
      ],
      conditions: [],
    },
    moves: [E, S, E],
  },
  "7": {
    caption: CHAPTER_COLLECTIBLES["7"].demoCaption,
    data: {
      maps: [
        { id: "m", tiles: OPEN7 },
        { id: "t", tiles: OPEN5 },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "box", id: "holder", map: "m", position: { x: 3, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 3, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 5, y: 2 }, signals: ["pl"] },
        { type: "parabox", id: "p", map: "m", position: { x: 5, y: 2 }, target: "t" },
        { type: "box", id: "inner", map: "t", position: { x: 2, y: 2 } },
      ],
      conditions: [],
    },
    moves: [E, W],
  },
  "8": {
    caption: CHAPTER_COLLECTIBLES["8"].demoCaption,
    data: {
      maps: [{ id: "m", tiles: ["WWWWW", "....W", ".W..W", "....W", "WWWWW"] }],
      objects: [
        { type: "parabox", id: "p", map: "m", position: { x: 0, y: 2 }, target: "m" },
        { type: "clone", id: "pc", of: "p", map: "m", position: { x: 3, y: 3 } },
        { type: "player", id: "A", map: "m", position: { x: 2, y: 3 } },
      ],
      conditions: [],
    },
    moves: [E],
  },
  "9": {
    caption: CHAPTER_COLLECTIBLES["9"].demoCaption,
    data: {
      maps: [{ id: "m", tiles: OPEN7 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 4, y: 2 } },
        { type: "conveyor", id: "c1", map: "m", position: { x: 1, y: 1 }, entrance: "south", exit: "east" },
        { type: "conveyor", id: "c2", map: "m", position: { x: 2, y: 1 }, entrance: "west", exit: "south" },
        { type: "conveyor", id: "c3", map: "m", position: { x: 2, y: 2 }, entrance: "north", exit: "west" },
        { type: "conveyor", id: "c4", map: "m", position: { x: 1, y: 2 }, entrance: "east", exit: "north" },
        { type: "box", id: "b", map: "m", position: { x: 3, y: 2 } },
      ],
      conditions: [],
    },
    moves: [W],
  },
  "10": {
    caption: CHAPTER_COLLECTIBLES["10"].demoCaption,
    data: {
      maps: [{ id: "m", tiles: ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"] }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 5, y: 1 }, orientation: { mirrored: true } },
        { type: "lamp", id: "l", map: "m", position: { x: 3, y: 3 }, signals: ["pl"] },
        { type: "plate", id: "pl", map: "m", position: { x: 3, y: 2 } },
      ],
      conditions: [],
    },
    moves: [S, E],
  },
};

/** 取某章演示（未知章节回退第 1 章演示）。 */
export function chapterDemo(chapterId: string): ChapterDemoSpec {
  return CHAPTER_DEMOS[chapterId] ?? CHAPTER_DEMOS["1"];
}
