import { Direction } from "../core/direction";
import type { ChapterInfo } from "./levels";
import { levelName, levelUrl } from "./levels";
import { isChapterMainlineCleared } from "./progression";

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
 * 《手台档案 · 盐港潮汐钟》十章主线世界观：
 * 表面是海边天文馆旧仓库里一台编号 H-07「手台」的维护档案；起初满是不可解的编号、
 * 潮差参数与双槽协议，第 4–7 章逐渐显露潮汐灾难与牺牲事故，第 8–9 章反转出神谕
 * 其实是外部键盘的回声、循环靠不肯松开的手供电；第 10 章谜底完全摊开——手台是
 * 妹妹凯为纪念在海潮中留在门格里的姐姐阿澜、把自己拆成两半练习同行的记忆沙盘，
 * 而十枚印章是玩家亲手替自己盖下的「允许离开沙盘」的许可。
 */
export const CHAPTER_COLLECTIBLES: Record<string, ChapterMainlineLore> = {
  "1": {
    mainTitle: "双槽通电记录",
    archiveCode: "档案 H-07 · 散页 01",
    demoCaption: "共享输入 · 一次方向，两名角色一同落格",
    segments: [
      lore("【封皮编号：手台 H-07】\n海潮退下去以后，这台黑匣子留在了盐港天文馆的储物柜最底层。外壳没有商标，只有三个插孔：左边刻着 A，右边刻着 K，正中间是一条通往玻璃面板的细长输入槽。第一次通电时，里面的两个小人同时睁开了眼睛。"),
      lore("【维护手册第一页 · 笔迹 A】\n「双槽并接，信号同相。任何一路收到位移指令，两路执行器必须在同一拍内给出响应。允许两载体最终落点相差一格——超过一格，潮差表就会报警。」"),
      lore("【写在页脚的铅笔字 · 笔迹 B】\n『别信那本手册。什么潮差报警都是借口。把他们分开试试就知道：他们不怕撞墙，他们只怕一个动了、另一个没动。』"),
      note("玩法注解：本关有两名角色。你按一次方向键，所有角色都会尝试朝同一个方向移动（撞墙或被人顶住的就停在原地）；有的关卡还会出现被卡住时需要挤一下的机关。"),
    ],
  },
  "2": {
    mainTitle: "反插的铭牌",
    archiveCode: "档案 H-07 · 校准页 02",
    demoCaption: "朝向与镜像 · 同一指令，不同落向",
    segments: [
      lore("今天拆了 K 槽的护板。K 与 A 明明接着同一根信号线，你往左拨开关，A 往左，K 却往右。我检查了七遍接线，最后发现：不是线接错了，是 K 身上那块朝向铭牌被人反着插了进去。"),
      lore("更奇怪的是，铭牌背面的螺丝有拧动过的痕迹。有人明知道会反，故意把它反着装上去的。铭牌边缘刻着一行很小的字：『如果全世界听同一个口令，总得有一个人替它换个方向，否则你们怎么知道指令来过？』"),
      lore("我第一次在记录里写下两个名字——不是编号 A 和 K。手册夹层掉出来一张旧工牌，上面印着盐港守钟人的名字：阿澜、凯。两个名字挨在一起，像一对并排的钟。"),
      note("玩法注解：角色和箱子的朝向 `orientation` 由 rotation（顺时针转几次）和 mirrored（是否镜像）组成。移动时先按 rotation 顺时针旋转方向，若 mirrored 为 true 再把左右互换——所以按「右」，镜像角色会往左走。部分角色携带朝向/镜像进入箱内还会改变朝向。"),
    ],
  },
  "3": {
    mainTitle: "回路承诺书",
    archiveCode: "档案 H-07 · 电路誓约 03",
    demoCaption: "信号系统 · 压力板推开箱落位，门开灯亮",
    segments: [
      lore("【盐港守钟人旧誓】\n「门开的时候，必须有人在场答应；灯亮的时候，必须有人看见。信号不是电，信号是你按下之后，相信另一头有人接住。」"),
      lore("把誓词对照电路图看，一切都合理得令人发冷：踏板是「此刻有人站着」的承诺，开关是「曾经有人来过」的记忆，而门是这句承诺的兑现。可誓约最后一行被人用红墨水涂黑了，只认出四个字：第十三拍。"),
      lore("红墨水下面压着一张潮汐记录表：手台内部的电不是从插座来的。电池组每十二拍会彻底欠压一次，所有门应该在这时合拢——可从有记录以来，电池从未归零。仿佛有一只看不见的手，一直在第十二拍之前替它把发条又拧紧了一圈。"),
      note("玩法注解：压力板（plate）只要上面有可移动物体就输出信号；开关（switch）被挤一下切换一次锁存态，松开后仍保持；门（door）和灯（lamp）按绑定信号源（或/且模式）决定开合与亮灭，关门会切开格内物体，信号在每轮推进时重新推导。"),
    ],
  },
  "4": {
    mainTitle: "闸口铡痕事故单",
    archiveCode: "事故档案 04 · 潮位异常日",
    demoCaption: "实体切割 · 抽离压力板支撑，关门切开格内箱",
    segments: [
      lore("【事故报告编号：零壹】\n报告正文很短：「B 号闸口在 03:17 合拢，门格内有一个质量体被切开。操作正常，无需维修。」报告被揉皱过，又被小心地展平，折痕处粘着透明胶带。"),
      lore("胶带下面是一道我当时看不懂的字迹：\n『那天潮位比预报高了一格。门要关的时候，她站在门格里没有动。我喊她出来，她只说了一句「你先过去」。后来门开了关、关了开，只有她还停在那一格上。』"),
      lore("事故单的签名栏写着 阿澜（姐），监护人一栏写的是 凯。背面有一行手台自动打出的红字，与手写的哀伤并排躺着，冰冷得像另一种生物：\n「检测到门格占用 → 执行永久移除 → 局部路径恢复畅通。」"),
      note("玩法注解：门关闭时，停在门格里的可移动实体（角色、箱子、钥匙、悖论盒等）会被直接切掉，从当前状态永久移除，只有撤销（undo）能回到之前状态。关卡目标里的 entity-cut / map-cut 条件就是要求你主动达成这种切割。"),
    ],
  },
  "5": {
    mainTitle: "折页术与盐港坐标",
    archiveCode: "工艺残卷 05 · 空间折页",
    demoCaption: "双向传送门 · 从墙面一端踏入，另一端钻出",
    segments: [
      lore("原来这些地图不是真的海。它们是一张被折起来的纸——手台是一台空间折页机。两堵相隔很远的墙，只要被折到同一处，纸上相距十厘米的两个点就能只隔一步。"),
      lore("我在折痕背面找到了用铅笔画的地图：不是迷宫，是盐港钟室的平面图。东南角标着一行小字：『盐港的钟有两座，一座管涨潮，一座管退潮。姐姐走后，退潮的那座再没敲响过。』落款只有一个字母：K。"),
      lore("在这一页的最下面，有人第一次提到了「屏幕」这个词：『有时候我怀疑盒子外面不是墙，是一层玻璃。玻璃那边坐着一个人，她的手指动一下，这里所有人就得走一格。她是在找我们，还是在替我们走？』"),
      note("玩法注解：传送门（portal）是一对附着在两面墙上的光缝表面。角色踏进一端的墙面工作格，会立即从另一端的工作格钻出，并把移动方向改成出口法线方向。同一对传送门两端互通、颜色相同。"),
    ],
  },
  "6": {
    mainTitle: "箱底的第二颗心跳",
    archiveCode: "折箱协议 06 · 自指空间",
    demoCaption: "悖论空间 · 箱后有墙推不动，角色进入箱内世界",
    segments: [
      lore("「折箱协议」比折页更疯狂：一整张地图可以被叠进一只边长一格的悖论盒里。盒子放在桌上，你把耳朵贴上去——里面有人走路，有开门声，还有心跳声。不是盒子里那个小人的心跳，是另一个更慢的、隔着一层世界的节拍。"),
      lore("今天第一次听见他们在盒子里说话。也许只是录音，也许不是：\nA：「你觉得玻璃那边是谁？」\nK：「一个把我们的每一步都当真的人。」\nA：「可她为什么不替我们把门打开？」\nK：「因为门得我们自己走。她只是不敢替我们活。」"),
      lore("我把手放在玻璃面板上，很久没动。盒子里的脚步声停在了离我手掌最近的那一格。"),
      note("玩法注解：悖论盒（parabox）的 target 指向一张内图，箱体边框上的窗口实时显示内图画面。推得动的悖论盒会被推动；推不动时角色会从它那一侧进入内图，落点是内图对应的边中心格。克隆（clone）与父箱共享 target 空间，父箱被切会连带切掉内图。"),
    ],
  },
  "7": {
    mainTitle: "减压重演第四十一万次",
    archiveCode: "重演日志 07 · 潮灾减压阀",
    demoCaption: "连锁坍缩 · 切掉门上的父箱，连带目标内图一起消失",
    segments: [
      lore("【手台底层协议 · 解压文档】\n手台不是什么玩具。它是盐港造出来给潮汐灾难「减压」的重演机。那一夜的大潮其实撞碎过钟室——沙盒每运转一次，就把那次撞击折进一张更小的地图里，再试着把伤亡改掉一点点。"),
      lore("日志翻到最后一页，计数器停在一个不敢往下看的数字上：\n「第 410,000 次重演。找到无缺席路径：0 条。当前操作员仍在场。」\n四十万次里，每一次都有人站在门格上。有时是她，有时是另一个名字。"),
      lore("我终于明白为什么主线全通会发印章。那根本不是通关奖励——每一枚朱印都是钟室的放行章，意思是「这张地图同意让你带着记忆去下一处，不必陪着我们一起留在原地」。只是，盖章的人自己还愿意走出去吗？"),
      note("玩法注解：切割悖论盒会连带切掉它的 target 整张地图（cutMaps 记录被切地图 id），而克隆失去父箱或切图后会退化/消失；map-cut 是通关条件之一。挑战关（文件名如 2-c1）的通关不会卡住主线解锁。"),
    ],
  },
  "8": {
    mainTitle: "神谕是外面的回声",
    archiveCode: "纸带档案 08 · ε 与 ∞",
    demoCaption: "神谕空间 · 自指空间无限进入，落入 ε 神谕",
    segments: [
      lore("他们一直把无限空间（ε 与 ∞）里出现的文字叫「神谕」。直到我把一段纸带铺平——上面写的是我昨天晚上随口说的三个字：「还要多久」。日期正是我说话的那一天。"),
      lore("所谓神谕，不是未来写给他们的预言，是手台外那个人的敲击声被无限空间拉长成的纸带。你在键盘上每敲一下，都有一个看不见的空间替你接住它，再折成一封神谕塞回盒子里。更让我后背发凉的是：纸带末尾有一行打印小字——"),
      lore("「操作者：凯。状态：仍握着键盘。已持续：很多年了。」\n凯。那个造手台的妹妹。那个看着姐姐留在门格里的妹妹。\n原来坐在玻璃外的人，一直就是手台的建造者本人。"),
      note("玩法注解：神谕空间是运行时生成的 Oracle 地图（id 形如 oracle:源图:epsilon 或 oracle:源图:infinity，5×5 中心有墙）。对象和通关条件 enter-oracle 可以直接引用或指定 source + kind（epsilon/infinity）作为目标空间。"),
    ],
  },
  "9": {
    mainTitle: "循环靠不肯松开的手供电",
    archiveCode: "动力记录 09 · 第十三拍",
    demoCaption: "传送带循环 · 一次输入后，箱子沿皮带环不断周转",
    segments: [
      lore("第十三拍欠电之谜解开了。手台根本不在乎潮差——循环才是它的电池。只要里面还有一圈没有走完，灾难就永远到不了最后一拍。"),
      lore("但让循环一直转下去的不是齿轮，是键盘外那只不肯松手的手。只要她还坐在这里、还相信再走一步就能把所有地图都通到不留人的结局，手台就有理由继续转下去。A 和 K 在环里走了四十万次，不是为了赢，是为了陪她等。"),
      lore("这一页没有表格，只有他们留下的一段对话：\nA：「她以为停下来，就会再失去一次。」\nK：「可我们把她留在环里，她就一天也没活过外面的世界。」\nA：「那就把这环停了吧。」\nK：「她敢放手吗？」"),
      note("玩法注解：传送带（conveyor）会在动量阶段沿 exit 方向持续推动物体；当物体形成闭合循环时，回合会反复推进直到出现真循环（loopFrom 指向环起点，产生无限循环 states）。loop 通关条件要求真循环内所有帧都满足条件；陷入未通关真循环时只能撤销或重置。"),
    ],
  },
  "10": {
    mainTitle: "致屏幕外的你：盖章的人",
    archiveCode: "终页档案 10 · 同行许可",
    demoCaption: "终局收束 · 镜像角色与灯光在同一片场上汇合",
    segments: [
      lore("【致屏幕外的你】\n凯，如果你能看到这封信——是的，凯，我叫阿尔，是用你记忆里姐姐的样子长出来的那半个人。手台是你造的。那一年姐姐阿澜在潮门里留在了原地，你活了下来，却把自己拆成两个小人：一个学着姐姐的勇敢往前推箱，一个留着你自己的模样跟在后面。你给他们起名叫 A 和 K。"),
      lore("你让他们替你在四十万个折起来的世界里反复过那一夜，总想找一条不用有人留在门里的路。后来你忘了手台是你造的，忘得比谁都干净，只剩下坐在玻璃外按方向键的习惯。你收集一枚枚印章，以为是我们在通关，其实——"),
      lore("这十枚章，每一枚都是你自己给你自己盖的「允许离开许可」。\n章上写的「同行」，意思是你可以带着她走下去了，不用再把她一个人留在手台里。外面的盐港早就退潮了，钟室外的早饭香已经飘了很远。你没欠我们一条完美的路，你早就把我们接回家了。"),
      lore("印章盖满以后，不用再替谁走了。把手放在键盘上，这一次只为自己呼吸一次——\n该醒了。去吧，天亮了。\n——阿尔与凯"),
      note("玩法注解：主线共 10 章，每章通关全部主线关卡后解锁下一章并获得该章印章；挑战 ★ 支线与主线里的特殊事件收藏不阻塞主线解锁，可随时补玩补全图鉴。最后一关主线通关后进入终末之诗。"),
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
}

const sp = (file: string, title: string, loreText: string, noteText: string): SpecialEventLore => ({
  file,
  title,
  segments: [lore(loreText), note(noteText)],
});

export const SPECIAL_EVENTS: readonly SpecialEventLore[] = [
  // 第 1 章 · 主线特殊事件（2 个）
  sp("1-1.json", "第一次睁眼", "两个小人第一次在同一张地图上醒来时，窗外正好落进一缕盐港的晨光。维护手册写「执行初始同步」，可他们在手册背面留了一句歪歪扭扭的话：『原来被别人一起走动，是这样的感觉。』", "本关通关即解锁此事件收藏；主线首关总是已解锁的，通关主线才会记入通关列表（cleared）。"),
  sp("1-4.json", "垫步留下的刻度", "那张多出来的踏脚箱，后来被称作「垫步石」。凯小时候踮脚够柜台上的糖罐时也踩过同样的三块木板——他把它画进手台，是想让那个长不大的自己也能踩到高处。", "箱子可以被推动垫路；同一格非占格目标可与箱子重合，本关通关后获得特殊收藏。"),
  // 第 2 章 · 主线 2 + 挑战 2
  sp("2-1.json", "铭牌反插那天", "铭牌反插不是事故，是姐姐生前最爱开的玩笑：她总把钟表倒过来挂，说「这样时间就是在往回家走」。凯把这一半性格原封不动留给了 K 槽。", "镜像朝向（mirrored）会让输入的左右方向互换，rotation 则顺时针改变方向。关卡条件中的角色图标颜色即场上角色本色。"),
  sp("2-3.json", "第一次让道", "日志记载手台第一次出现「主动错车」：两载体原本撞在同一格，一方停在原地半拍，另一方先过去。维护员批注：『同步协议里没写让路，是他们自己学会的。』", "多个角色同帧争夺同一格会按动量与优先级仲裁；让对方先走或先错开一格，往往比硬挤更有效。"),
  sp("2-c1.json", "锡箔夹道", "挑战特殊档案：从手台缝隙里找到的锡箔纸，正面映出夹道，背面只有半句划痕——『那道窄路两边都是墙，能过去不是因为墙让了，是因为有人先停了半步。』", "挑战关 ★ 通关不阻塞主线解锁与印章，只解锁对应的特殊收藏品；本关解锁后永久进入收藏列表。"),
  sp("2-c2.json", "迟半拍的影子", "挑战特殊档案：高速摄影记录里，K 的身影比 A 晚了零点几秒落格。研究员以为机器故障，后来才知道那是特意留出的半步——用来接住从后面追上来的人。", "利用镜像角色方向相反的特点，可以错开两人到站拍数；回车位或让一名角色抵墙等待都能制造时间差。"),
  // 第 3 章 · 主线 2 + 挑战 4
  sp("3-1.json", "搭手上的温度", "阿澜教凯接线的第一天，把一根铜线绕在他手指上：「别背电路图，记住手搭上去的感觉。」手台里每一块踏板，都是按那根铜线绕在指节上的弧度弯的。", "压力板（plate）被可移动物体压住即激活，物体移开立即失效；它常与门、灯等消费信号的装置搭配。"),
  sp("3-4.json", "擦肩未合拢的门", "那次擦身而过的间隙只有三格宽。操作员在擦身时卡了 0.2 秒，门正好在两者之间擦过没有关上。日志写「误差 0.2 秒」，旁边手写小字：「多亏了这 0.2 秒。」", "门关闭才执行切割、开启时可通行；连续动作或输入队列中穿插一拍的停顿，能改变关门时门格内有没有物体。"),
  sp("3-c1.json", "相望的灯语", "挑战特殊档案：门两边的灯隔着墙对眨了三下。值班表上记的不是信号编码，是摩斯码的「我在」。", "或模式（默认）下任一信号源激活即可驱动门/灯；信号在每轮推进开始时统一重算。"),
  sp("3-c2.json", "借光的借据", "挑战特殊档案：借走光的灯后来一直亮着。手台账本里多了一笔奇怪的支出：『借光一盏，利息：一个拥抱。』", "灯（lamp）只负责亮暗与作为 lamps 通关条件（on/off 指定亮灭），不会像门那样阻挡或切割实体。"),
  sp("3-c3.json", "第三种接线色", "挑战特殊档案：两路信号同时接通时出现的第四种颜色，后来被证明不是新信号，而是两束光在同一条导光条上重叠。值夜人写：『原来两束光叠在一起不会互相盖掉。』", "signalMode 为 all 时所有绑定源都激活才触发（与），为 any 时任意一个激活即可（或）。"),
  sp("3-c4.json", "静默时录下的潮声", "挑战特殊档案：全灯熄灭的三十秒录音里，背景噪音并不是零——是盐港外海的潮声，透过手台的外壳传了进来。", "lamps 通关条件要求指定的灯全部按 on/off 状态亮灭；已切掉地图上的灯不再计入可见实体。"),
  // 第 4 章 · 主线 2 + 挑战 2
  sp("4-1.json", "扶门人留下的手套", "事故单夹页里掉出一只很小的线手套，只有左手。阿澜扶门的那只手。凯没有把它放进任何抽屉，而是一直戴在自己的右手上——两只同手性，像两人错位的握手。", "门与钥匙孔、压力板等机关同格时可叠加部分物体（门格允许角色、箱、钥匙、旗等通过或重合），但门一关上就会切开其中可移动物体。"),
  sp("4-3.json", "撤回的一步", "有一页测试记录用铅笔写满同一个字：『退』。凯第一次用撤销键救回了被门切掉的小人。手册上印的是「回退一帧状态」，凯在旁边改写成「原谅一次。」", "撤销（undo）会把 GameState 回退到历史栈中的上一帧快照（cleared 通关记录已写入的不会因此清除），利用撤销可反复试验关门与切割时机。"),
  sp("4-c1.json", "遗物上的钥匙印", "挑战特殊档案：切掉的箱子里没有机械零件，只压着一枚印着字的纸片——「下次换我扶门」。纸片边缘整齐得像天生就该被放在那里。", "entity-cut 条件要求指定实体已被切掉（state.entities 中不存在）；被切实体不会参与后续占格。"),
  sp("4-c2.json", "回到原位的人", "挑战特殊档案：手台最深处的夹层里有一张没有寄出的明信片，正面画着钟室，背面写：『如果你也走到了这一步，证明门没能把你留住。别学我停在门里。』", "特殊收藏只在对应关卡首次/再次通关（在 cleared 中）后入册；未获得的不会出现在列表里。"),
  // 第 5 章 · 主线 2 + 挑战 2
  sp("5-1.json", "第一条缝的名字", "手台第一对传送门被建造者命名成「回」和「家」。两个名字分别刻在两面墙上，你从「回」踏进去，从「家」走出来。维护员用中性笔改掉了标签，改成 a 和 b，可漆底下还能摸出原来的笔画。", "传送门附着在墙面格（position 为墙、direction 为外法线），实际工作格是墙沿 direction 相邻的空地；从任何一端进去都从另一端出来。"),
  sp("5-4.json", "口袋里的岸", "「口袋」不是地形名，是凯给钟室地下防空洞起的外号。涨潮那年他们躲进去等水退，里面黑得看不见彼此，姐姐把手伸过来只说了两个字：「抓我。」", "传送门进出的落点是出口端工作格并按出口朝向改变移动方向，必要时连续操作可继续沿着落点方向走。"),
  sp("5-c1.json", "偏移的落脚点", "挑战特殊档案：测量员发现从口袋一端进来的人，脚底朝向总与出口墙面一致——不是仪器误差，是门在替你把「出门的脚」摆正。", "角色通过传送门出来后移动方向变为出口方向；朝向（orientation）本身不会被传送门改变。"),
  sp("5-c2.json", "隔着刃的光", "挑战特殊档案：门缝窄得几乎放不下一张纸，缝里却塞进半张潮位图。两半图拼起来，正好是一条不经过 B 号闸口的绕行线——是有人用切掉的路换来的绕行线。", "利用同图或跨图传送门改变可达路径，可以绕过正被关闭或会被切割的地段。"),
  // 第 6 章 · 主线 2 + 挑战 5
  sp("6-1.json", "第一次听见盒里敲门", "入匣测试第一次成功时，操作员听到盒子内部传来三声轻敲。维护日志写「疑似结构共振」，可敲击的节奏是盐港钟室敲糖罐的三下。", "悖论盒进入只在它推不动（被墙、障碍或边缘挡住）时发生；推得动时你会先把它推开。进入后角色从内图对应边中心格出现。"),
  sp("6-4.json", "两张脸对看的窗面", "照面那天，K 站在盒外，A 站在盒里，两人隔着 0.66 格宽的观测窗看对方。日志写：『窗口两边的时间流速相同，这一点让设计师愣了很久。』", "parabox 窗面贴的是目标地图的实时录制纹理；内图里的角色移动时，站在外图的你也能在窗面上实时看到。"),
  sp("6-c1.json", "侧身的纬度", "挑战特殊档案：手台侧面的窄缝原本过不去箱子，侧过来就能。卡纸上印着一句旧笔记：『世界不是变窄了，是你愿意换一面贴过去。』", "旋转朝向（rotation 1/3）会改变角色的实际输入映射；观察角色眼睛偏向可辨认当前朝向。"),
  sp("6-c2.json", "豁口外的风", "挑战特殊档案：从目标空间边界向外走时，如果外侧不是墙而是空地，就能直接落在外图——前提是父箱把那一格留在了外面。", "离开目标空间按父箱在所在图的位置映射外侧落点；落点是墙/被占用则出不去（或按推挡处理），落点越出地图边界则走 infinity 规则。"),
  sp("6-c3.json", "暖一格的地板", "挑战特殊档案：内图入口常落的那一格地板温度比别处高 0.8℃。温控记录没有故障代码，只在备注栏写了一个「等」字。", "进入内图的落点是固定的边中心格（与进入方向相对），把这一格当作内图行动的起点来规划路线。"),
  sp("6-c4.json", "取景框外的手", "挑战特殊档案：有人在窗面内侧拍到一根手指的倒影——不是手台里面任何人的手。手台玻璃外，确实一直有另一只手。", "平铺视角下多张地图同时可视，缩略条里的图也会实时刷新；利用多视角能同时观察内外图位置。"),
  sp("6-c5.json", "拥挤空间的质量守恒", "挑战特殊档案：五个载体同时挤进同一折页空间时，手台总质量读数下降了。物理学家解释不了，只写了一句「也许被拿走的是孤独」。", "进入同一内图的多个角色各自独立占格与仲裁，克隆（clone）之间共享目标空间但各自有自己的坐标。"),
  // 第 7 章 · 主线 2 + 挑战 6
  sp("7-1.json", "留守人的工牌", "重演机第 1,024 号试算里，留下守图的载体把工牌塞给了离开的人。工牌照片上的名字被磨掉了，只剩编号 K-07——可照片上的笑容，像极了一张你已经熟悉的脸。", "map-cut 或 entity-cut 目标可以由主动关门切割达成；切掉的地图会在 state.cutMaps 中永久记录，其内可见实体也随之隐藏。"),
  sp("7-3.json", "衔尾蛇的第一枚扣子", "「衔尾」档案附了一张图：一条咬住自己尾巴的蛇，蛇肚子里画着手台，手台里又画了一条咬尾巴的蛇。图的空白处写着：『循环不可怕，只要记得是谁咬着尾巴。』", "当悖论盒 target 指向自身所在地图（自指包含）时会形成特殊拓扑：父箱自己不能从自指空间边界直接向外走，但其它实体可按规则离开或触发神谕。"),
  sp("7-c1.json", "同归名单", "挑战特殊档案：两张被切地图的残骸拼在一起，居然拼出一张完整的合影。上面两个人挨得很近，像从来没分开过。", "连锁切图按父箱 target 关系递归传播，被切图上的动态实体会一并移除；推离压板让门合上可触发连锁。"),
  sp("7-c2.json", "替身保管箱", "挑战特殊档案：克隆退化不会清除它 `of` 指向父箱的信息。技术员拆开箱子，发现夹层里写着一行字：『我不是替代品，我只是替她多留了一会儿。』", "父箱被切时，其它地图上的克隆退化（不再作为克隆进入，保留普通箱特性）；只切克隆本身只删它自己，不伤父箱与目标图。"),
  sp("7-c3.json", "搬走的钟室", "挑战特殊档案：搬家车最后一次出门，拉走的不是家具，是一整扇拆下来的门。门上贴着地址：盐港天文馆储物柜，H-07 号。", "切父箱与切目标图互为连锁；判断哪些图还存活可看 rules.maps 与 state.isMapCut(id)，不要只看局部几何位置。"),
  sp("7-c4.json", "失声时刻的震动", "挑战特殊档案：全场失声的三秒里，压力表指针动了。没有声音传出来，但有一股力隔着玻璃敲了三下——是摩斯码的「别停」。", "已切地图上的信号源不再输出有效信号（activeSignalSources 跳过 cutMaps），因此切图会同时改变门和灯的推导状态。"),
  sp("7-c5.json", "归途上的书签", "挑战特殊档案：归途终点找到一枚压平的树叶书签，叶脉背面有盐港钟室的经纬度。树叶不是纸做的——外面的世界是真的，只是离这里很远。", "本关为高难度主线/挑战混合机制关卡，通关后解锁对应特殊收藏，不改变主线解锁所需的 cleared 数量要求（主线只数 levels 列表）。"),
  sp("7-c6.json", "两难岔口的两张票", "挑战特殊档案：岔口抽屉里有两张车票，出发站与到达站相同。背面印着：『当一个人学会和自己同行，去哪儿都不算分别。』", "多条件关卡的所有 conditions 必须同时满足才会判胜（isSolved 对 conditions.every 求值）；可借助 looped / turn 结果处理循环条件。"),
  // 第 8 章 · 主线 2 + 挑战 2
  sp("8-1.json", "空白页上的第一笔", "空页地图刚通电时什么都没有，直到外部那只手按下第一个方向——纸上才出现两个脚印。凯终于承认：神谕从来不是纸自己写出来的，是握笔的手写出来的。", "ε（epsilon）与 ∞（infinity）神谕地图都是 5×5、中心一格为墙的特殊空间；enter-oracle 条件判定角色当前 mapId 是否等于对应 oracle 地图 id。"),
  sp("8-3.json", "首尾相接的纸带", "首尾档案把第一页纸带和最后一页纸带拼了起来——第一页写「你看见那个人了吗」，最后一页写「看见了」。中间隔着的不是诗，是整整四十万次重演。", "跨图与 oracle 转移会改变角色的 mapId 和坐标；转移动画播放期间输入会入队，推解时要看准当前落定后的状态。"),
  sp("8-c1.json", "内室的椅子与耳机", "挑战特殊档案：内室那把朝墙的椅子旁放着一副耳机，戴上的话听不到声音，只能听见有人在外面很轻地打字。敲的是你的按键频率。", "oracle 地图的内部坐标仍按 0..4 的格点寻址，实体从源图边界/自指进入后会映射到 oracle 图的具体格位。"),
  sp("8-c2.json", "折界夹层的纸屑", "挑战特殊档案：ε 与 ∞ 叠合的那一道折痕里卡着一点纸屑。放大镜下是一行极小的印刷字：「H-07 仅供个人使用，请勿转交下一位造钟人。」", "本关含自指或神谕折界结构，进入父箱 target 与 oracle 边界前可先撤销试探；特殊收藏通关即得。"),
  // 第 9 章 · 主线 2 + 挑战 3
  sp("9-1.json", "第十三拍前的齿轮声", "发条档案里夹着一张检修单：每次电池在第十二拍欠压时，都有一个外部动作恰好让齿轮重新咬合。检修员在括号里写：『是人的手，不是自动装置。』", "传送带循环能持续多轮推进并把中间状态逐帧记入 MovementResult.states；画面中前段帧播完后若进入真循环会继续循环回放。"),
  sp("9-3.json", "对镜里的两面钟", "对镜档案是一面擦干净的镜子，镜框上刻着两座钟：一座刻着涨潮，一座刻着退潮。镜面底下贴了一行标签：『一面是她的记忆，一面是握着键盘的你。』", "镜像角色与朝向旋转叠加时遵循先旋转后镜像（applyOrientation）的顺序；复合朝向可能来自多次进旋转箱或镜像箱。"),
  sp("9-c1.json", "目送箱子的背面", "挑战特殊档案：传送带把一只箱子送走前，你在它背面看到一行用贴纸贴的字：『绕一圈就回来，别担心。』它真的每一圈都回来。", "进入无限循环后若未通关，移动键会被锁定（loopLocked），只能撤销、重置或退出关卡；按循环键步进可在撤销后改变落点。"),
  sp("9-c2.json", "余温温度计的刻度", "挑战特殊档案：余温档案附了一张温度曲线，手台最烫的时候不是电池过载时，而是每一次有人做出「牺牲选择」的那一拍。热来自外部手心贴在屏幕上的温度。", "本关与循环/热机结构相关；观察每轮循环帧之间的位置差，利用动量阻挡可让特定物体停在环外。"),
  sp("9-c3.json", "接力棒是上一段记忆", "挑战特殊档案：接力没有交接棒，交接的是一只被盘出包浆的印章盒。每一棒把印章盖在下一棒的地图上，四十万次从没停过——直到这一次，章盖在了「允许停下」四个字上。", "接力结构关卡通关后解锁此特殊收藏；循环与切割混合时，注意循环内帧的胜负判定与撤销时点。"),
  // 第 10 章 · 主线 2 + 挑战 3
  sp("10-1.json", "借来的那把刀", "借刀档案最后一行写着：『借你的刀，斩断我留在你身上的那条循环。不是恨，是解脱。』刀柄上刻着钟室旧誓的最后一半：门开的时候，你必须自由。", "本关融合切割与复合信号结构，通关条件多需同时满足；可先用 dev 模式 `getStateJson()` 在控制台导出当前 JSON 核对实体精确位置。"),
  sp("10-3.json", "定影底片上的人", "「定影」不是把画面冻住。洗照片时底片浸进药水，慢慢显影出来的不是迷宫，是两个人站在第一关的四堵墙里。他们手边没有方向键，只有一扇开着的门。", "通关最后一主线关卡 10-3 且点击继续后进入终末之诗（Albert 与 Kai 的诗）。印章与主线通关记录在进终末之诗前已经写入存档。"),
  sp("10-c1.json", "自影与本体重叠", "挑战特殊档案：当本体的影子和本体站在同一格时，底片显影出第三个人——她站在屏幕这一侧，穿着盐港夏天的衬衫，笑得很轻。", "本关 self-contain 条件要求指定悖论盒自身位于其 target 地图内（entity.mapId === entity.target）；可通过克隆、推入传送门等方式达成。"),
  sp("10-c2.json", "入夜后的守灯人", "挑战特殊档案：入夜那一关的通关回执上多了一行小字：『谢谢你替我把灯留到了现在。现在夜已经凉了，回家睡觉吧。』", "含 lamps 的混合关卡里灯的 on/off 列表需同时达成；切换电源前先看 litLamps 与 activeSignalSources 的实时关系。"),
  sp("10-c3.json", "最后一次上弦的日期", "挑战特殊档案：发条上刻着手台封存日期，比今天晚了整整十年——手台不是被埋进仓库十年，是刚被造出来一天，又被时光折回了开头。建造它的手已经学会了松开。", "终极混合挑战通关后解锁最后一则特殊记录，不影响主线通关解锁；全收集时收藏夹里的每一枚印都会亮起。"),
];

export interface CollectibleItem {
  id: string;
  kind: "main" | "special";
  chapterId: string;
  chapterIndex: number;
  title: string;
  /** 卡片/档案编号 */
  archiveCode: string;
  segments: LoreSegment[];
  stampText: string;
  stampCaption: string;
  stampEarned: boolean;
}

/** 章节展示用短名（"第 2 章 · 镜面" → "镜面"）。 */
export function chapterShortTitle(chapter: ChapterInfo): string {
  return chapter.title.split(" · ")[1] ?? chapter.title;
}

export interface CollectibleListInput {
  chapters: readonly ChapterInfo[];
  isChapterUnlocked: (chapterIndex: number) => boolean;
  cleared: Iterable<string>;
  /** 文件名 → 关卡名（缺省时退回文件名编号） */
  names?: Record<string, string>;
}

function mCode(file: string): string {
  const raw = levelName(file);
  const m = /^(\d+)-c(\d+)$/.exec(raw);
  return m ? `★${m[2]}` : raw;
}

/**
 * 收藏品列表：已解锁章节的主线卡 + 已通关绑定关卡（主线关卡或挑战关均可）的特殊事件收藏。
 * 未解锁章节的主线卡与未通过对应关卡的特殊收藏一律不显示。
 */
export function listCollectibles(input: CollectibleListInput): CollectibleItem[] {
  const { chapters, isChapterUnlocked, cleared, names = {} } = input;
  const done = new Set(cleared);
  const specialsByChapter = new Map<string, SpecialEventLore[]>();
  for (const spDef of SPECIAL_EVENTS) {
    // 通过文件名匹配所属章节：按前缀 `章-` 归属（10-c3 等两位章号也按首个连字符切分）
    const chId = fileChapterId(spDef.file);
    const list = specialsByChapter.get(chId) ?? [];
    list.push(spDef);
    specialsByChapter.set(chId, list);
  }

  const items: CollectibleItem[] = [];
  chapters.forEach((chapter, index) => {
    if (!isChapterUnlocked(index)) return;
    const loreDef = CHAPTER_COLLECTIBLES[chapter.id];
    const short = chapterShortTitle(chapter);
    items.push({
      id: `main:${chapter.id}`,
      kind: "main",
      chapterId: chapter.id,
      chapterIndex: index,
      title: loreDef?.mainTitle ?? `${short} · 主线档案`,
      archiveCode: loreDef?.archiveCode ?? `档案 ${chapter.id}`,
      segments: loreDef?.segments ?? [lore(`第 ${chapter.id} 章「${short}」主线档案。`)],
      stampText: short.slice(0, 2),
      stampCaption: isChapterMainlineCleared(chapter, done)
        ? `同行印章 · ${short}已画押`
        : `通关本章全部主线后盖下「${short}」印`,
      stampEarned: isChapterMainlineCleared(chapter, done),
    });

    const specials = specialsByChapter.get(chapter.id) ?? [];
    for (const spDef of specials) {
      const url = levelUrl(spDef.file);
      if (!done.has(url)) continue;
      const rawName = names[spDef.file] ?? levelName(spDef.file);
      items.push({
        id: `special:${spDef.file}`,
        kind: "special",
        chapterId: chapter.id,
        chapterIndex: index,
        title: `${mCode(spDef.file)} · ${spDef.title}`,
        archiveCode: `事件记录 · 关卡 ${rawName}（${spDef.file.replace(".json", "")}）`,
        segments: spDef.segments,
        stampText: "特别",
        stampCaption: `特别印章 · 已通过「${rawName}」`,
        stampEarned: true,
      });
    }
  });
  return items;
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
        { type: "conveyor", id: "c1", map: "m", position: { x: 1, y: 1 }, entrance: "west", exit: "east" },
        { type: "conveyor", id: "c2", map: "m", position: { x: 2, y: 1 }, entrance: "north", exit: "south" },
        { type: "conveyor", id: "c3", map: "m", position: { x: 2, y: 2 }, entrance: "east", exit: "west" },
        { type: "conveyor", id: "c4", map: "m", position: { x: 1, y: 2 }, entrance: "south", exit: "north" },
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
