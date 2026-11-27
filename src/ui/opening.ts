import type { CameraMotion } from "../renderer/camera";
import { unionRects } from "../renderer/geometry";
import { audio } from "../audio";
import type { CharacterSpec } from "./character";
import type { SceneManager } from "./scene";
import type { Stage } from "./stage";
import { setGameboySuspended } from "./gameboy";

/**
 * 开场动画（游戏启动 → 主菜单；开发深链不经过这里，见 main.ts）：
 * 0. 黑屏启动（纯黑背景——"black" 背景的首个触发入口；无岛无星，虚拟按键暂停）；
 * 1. 一个角色（黄 A）的眼睛在黑暗中睁开：眼睛特写取景（定向取景绕过最小
 *    追踪范围），眼睛在保持完整的情况下几乎充满屏幕——「充满边」（眼睛包围盒
 *    按比例放大后恰好撑满的那条屏幕边）两侧各留 1/5 边长的边距，即眼睛占
 *    充满边的 0.6；
 * 2. 张望：眼睛向左、向右各看一会儿（向右看停留在右——预告接下来的走向）；
 * 3. 亮起与拉远同时：身体淡入、黄色角色出现，镜头缓慢拉远（回到追踪
 *    模式、对焦角色），随后黄角色开始向右走；
 * 4. A..B 集结：蓝 B 自屏幕外入场，两人各就各位站成「A..B」（间隔两格）；
 * 5. 套用转场后半段流程进入主菜单：直接调用 SceneManager.go（当前场景为
 *    null，黑场盖满换岛、两人走向菜单站位、揭示淡出全部由转场机制
 *    完成，见 ui/scene.ts runTransition 的五~七步）。
 */

/** 开场镜头：比转场更缓——变焦限速压低，拉远从容连贯；平移仍跟得上走位 */
const OPENING_MOTION: CameraMotion = { focusSpeed: 2.0, maxPanSpeed: 6, maxZoomSpeed: 1.8 };

/** 时序（毫秒，各段依次累加） */
const BLACK_HOLD_MS = 900; // 黑屏停留后睁眼
const EYES_OPEN_MS = 1100; // 睁眼看着前方，安静片刻（开度趋近约 0.8 秒到位）
const GLANCE_LEFT_MS = 900; // 张望：先看左
const GLANCE_RIGHT_MS = 1100; // 再看右（目光停留在右，预告走向）
const PULLBACK_MS = 700; // 亮起拉远后黄角色起步
const WALK_PHASE_MS = 1400; // 右走一段后进入 A..B 集结
const AB_HOLD_MS = 800; // A..B 就位后停留，再进主菜单转场

/** A..B 站位（间隔两格）：A 右走的落点，B 自屏幕外入场走到 A 右侧 */
const A_STATION = { x: 5, y: 0 };
const B_STATION = { x: 8, y: 0 };

/** 眼睛包围盒（facing 局部系，与 world.ts addPlayer 的眼白布局一致：
 *  眼白中心 ±0.135、半径 0.085、眼睛组中心高 0.12） */
const EYES_HALF_W = 0.22;
const EYES_HALF_H = 0.085;
const EYES_CENTER_Y = 0.12;
/** 眼睛占「充满边」的比例：边距为该边边长的 1/5（两侧各 1/5） */
const EYES_FILL = 0.6;

/** 眼睛特写的定向取景：眼睛包围盒中心 + 半高（格）。 */
function eyeShot() {
  const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
  // 充满边 = 包围盒撑满屏幕的那条边；眼睛占其 0.6，反推镜头半高
  const h = Math.max(EYES_HALF_W / aspect, EYES_HALF_H) / EYES_FILL;
  return { cx: 0, cy: -EYES_CENTER_Y, h };
}

export function playOpening(stage: Stage, manager: SceneManager): void {
  const world = stage.world;
  // 0. 黑屏启动：纯黑背景；开场期间隐藏虚拟按键、恢复全屏取景（进菜单转场前复位）
  world.setBackground("black");
  setGameboySuspended(true);
  // 黄 A 独自在黑暗中：身体隐藏、眼睛闭合（首帧前就位，无可见闭眼动作）
  stage.setBounds({ minX: -20, minY: -20, maxX: 20, maxY: 20 });
  stage.clearWalls();
  stage.placeCharacters([
    {
      id: "A",
      spawn: { x: 0, y: 0 },
      target: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      region: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    },
  ]);
  world.setPlayerBodyHidden("A", true);
  world.setEyeOpen("A", 0, true);
  // 1. 眼睛特写（窗口尺寸变化时重算取景，保持充满边与边距规格）
  let eyePhase = true;
  const refocus = () => world.rig.primary.direct(eyeShot(), true);
  const onResize = () => {
    if (eyePhase) refocus();
  };
  window.addEventListener("resize", onResize);
  refocus();

  // 编排：各段按时序累加（at 的参数是本段时长）
  let at = 0;
  const later = (ms: number, fn: () => void) => {
    at += ms;
    stage.later(fn, at);
  };
  later(BLACK_HOLD_MS, () => {
    // 1. 眼睛睁开（开度平滑趋近，见 world.ts 的眼睛开合覆盖）
    world.setEyeOpen("A", 1);
  });
  later(EYES_OPEN_MS, () => {
    // 2. 张望：先看左
    world.lookToward("A", -1, 0);
  });
  later(GLANCE_LEFT_MS, () => {
    // 再看右（目光停留在右——随后身体亮起、向右走去）
    world.lookToward("A", 1, 0);
  });
  later(GLANCE_RIGHT_MS, () => {
    // 3. 亮起与拉远同时：身体淡入、黄色角色出现，镜头缓慢离开特写
    // （取景目标连续，画面无跳变），眼睛交还日常眨眼
    world.setPlayerBodyHidden("A", false);
    const body = world.playerBody("A");
    if (body) stage.effects.fade({ objects: [body] }, 1);
    world.setEyeOpen("A", null);
    eyePhase = false;
    window.removeEventListener("resize", onResize);
    world.rig.primary.direct(null);
    world.rig.primary.motion = { ...OPENING_MOTION };
    world.setCameraTarget(() => stage.charactersRect());
  });
  later(PULLBACK_MS, () => {
    // 黄角色开始向右走，BGM 同步起奏（主菜单曲目：转场接管时同曲目
    // 不重播，音乐连续进主菜单，见 audio playMusic）
    audio.playMusic("p001");
    stage.walkToTargets(
      [
        {
          id: "A",
          spawn: { x: 0, y: 0 },
          target: { minX: A_STATION.x, minY: 0, maxX: A_STATION.x, maxY: 0 },
          region: { minX: 0, minY: 0, maxX: A_STATION.x, maxY: 0 },
        },
      ],
      [],
    );
  });
  later(WALK_PHASE_MS, () => {
    // 4. A..B 集结（间隔两格）：编制差分登记蓝 B（待进场），A 走位到站，
    //    B 自屏幕外入场走到 A 右侧两格——与转场同一套 roster/入场机制
    const specs: CharacterSpec[] = [
      {
        id: "A",
        spawn: { ...A_STATION },
        target: { minX: A_STATION.x, minY: 0, maxX: A_STATION.x, maxY: 0 },
        region: { minX: 0, minY: 0, maxX: B_STATION.x, maxY: 0 },
      },
      {
        id: "B",
        spawn: { ...B_STATION },
        target: { minX: B_STATION.x, minY: 0, maxX: B_STATION.x, maxY: 0 },
        region: { minX: 0, minY: 0, maxX: B_STATION.x, maxY: 0 },
      },
    ];
    stage.planRoster(specs);
    stage.applyRoster();
    stage.walkToTargets(specs, []);
    // 入场「屏幕外」基准：当前视野 ∪ 镜头就位到含 B 站位后的视野
    const view = unionRects(
      world.currentViewRect(),
      world.previewViewRect(stage.charactersRect()),
    );
    stage.releaseEntrances(view, []);
    // 5. 两人就位后停留片刻，套用转场后半段流程进入主菜单（A/B 均留任，
    //    走向菜单站位；转场镜头参数由 SceneManager 接管，见 scene.ts go）
    stage.whenIdle(() => {
      stage.later(() => {
        setGameboySuspended(false);
        manager.goTo("menu");
      }, AB_HOLD_MS);
    });
  });
}
