import * as THREE from "three";
import { emitHealthEvent, errorText } from "../health/events";
import {
  DIRECTION_DELTAS,
  IDENTITY_ORIENTATION,
  inverseOrientation,
  opposite,
} from "../core/direction";
import type { Direction, Orientation, Vec2 } from "../core/direction";
import { isActiveClone } from "../core/queries";
import type { GameState } from "../core/state";
import { Background } from "./background";
import type { BackgroundKind } from "./background";
import { Blackout } from "./blackout";
import { CameraRig } from "./camera";
import type { FramingRect, ViewportRect } from "./camera";
import { devWarn } from "./dev-warn";
import { Effects } from "./effects";
import type { Rect } from "./geometry";
import { rectHeight } from "./geometry";
import { MAIN_MAP_ID, localToWorld, makeMapView } from "./map-view";
import { LayerPool } from "./layer-pool";
import { ViewportLayout } from "./viewport-layout";
import type { SlotPlan, ViewportRequest } from "./viewport-layout";
import type { MapView, TerrainSpec } from "./map-view";
import {
  ACCENT,
  BOX_COLOR,
  CONVEYOR_WRAP,
  CONVEYOR_CORNER_PATH,
  EYE_COLOR,
  FLAG_COLOR,
  KNOB_OFF,
  LAYER,
  PARABOX_WINDOW,
  PLATE_PAD,
  PLATE_PAD_PRESS,
  PLAYER_COLORS,
  PUPIL_COLOR,
  conveyorArcPose,
  makeConveyor,
  makeDoor,
  makeEdgeCordons,
  makeKeyhole,
  makeKeyMesh,
  makeLamp,
  LAMP_MULTI_COLOR,
  makeOracleMark,
  makeParabox,
  makePlate,
  makePortalFace,
  makeSourceLamp,
  makeSwitch,
  roundedRectGeometry,
  tintedFloor,
  tintedWall,
  BLADE_OFF_Z,
  BLADE_ON_Z,
} from "./theme";
import type { ConveyorArc, DoorRig, KeyholeRig, KeyShape, LampRig, ParaboxRig, PlateMats, SignalStripRig, SourceLampRig, SwitchMats } from "./theme";

// 运动手感（Q 弹，见 docs/vision.md 角色造型）
const TWEEN_SPEED = 20; // 位移趋近速度，越大越利落
const STRETCH_MAX = 0.16; // 移动中沿运动方向的拉伸上限
const SQUEEZE_DURATION = 0.3; // 挤压动画时长（秒）
const SQUEEZE_OFFSET = 0.16; // 挤出位移幅度（格）
const SQUEEZE_SQUASH = 0.28; // 挤压方向缩短幅度
const SQUEEZE_STRETCH = 0.2; // 垂直方向拉长幅度
const EYE_EASE = 14; // 眼睛偏移的趋近速度
const EYE_LOOK_OFFSET = 0.045; // 眼睛整体向运动方向的偏移
const PUPIL_LOOK_OFFSET = 0.035; // 瞳孔在眼白内的额外偏移
const BLINK_DURATION = 0.16;
const IDLE_LOOK_DELAY = 3; // 静止多久后眼睛开始随机游移（秒）
const GLANCE_MIN = 0.6; // 两次随机瞥视的最短间隔（秒）
const GLANCE_SPAN = 1.6; // 间隔的随机部分

// 渲染分辨率：原生 DPR 封顶 2，按帧耗保守降档/积极回升以优先保住清晰度。
// 档位只取整数 2x/1x：非整数像素比（1.25/1.5/1.75）的再采样在移动端
// WebView 上会产生明显模糊；掉 1x 门槛放到持续低于 25fps（EMA > 40ms），
// 回升门槛放宽到 24ms（1x 下约 40fps 即升回 2x），避免 Retina 屏长期卡死在 1x 模糊态
const PIXEL_RATIO_CAP = 2;
/** 默认地图录制纹理每格最大像素数上限（高于屏幕需求靠 mipmap 三线性缩小保证锐利无走样） */
const DEFAULT_RECORDER_MAX_TEXEL = 512;
/** 录制每格像素数向上取整步长：纹理像素数恒不低于屏幕需求且避免连续缩放抖动反复重建 */
const RECORDER_TEXEL_STEP = 16;

/** 计算录制每格像素数（纯函数便于单测）：向上按步长取整、受上限与 GPU 最大纹理尺寸预算约束。 */
export function computeRecorderTexel(
  rawTexel: number,
  maxTexel: number,
  maxTextureSize: number,
  maxCells: number,
): number {
  const budgetCap = Math.max(16, Math.floor(maxTextureSize / Math.max(1, maxCells)));
  const cap = Math.max(16, Math.min(maxTexel, budgetCap));
  const clamped = Math.max(32, Math.min(cap, Math.max(1, rawTexel)));
  return Math.min(cap, Math.ceil(clamped / RECORDER_TEXEL_STEP) * RECORDER_TEXEL_STEP);
}
/** 传送钻入/钻出动画时长（秒）；关卡页据此阻塞进出 parabox 期间的操作 */
export interface WorldRendererOptions {
  /** 自定义像素比提供器：设置后按它计算缓冲像素比并禁用自适应降档（如弹窗 transform 缩放下的高清超采样） */
  pixelRatioProvider?: () => number;
  /** 地图录制纹理每格最大像素数上限（默认 512） */
  recorderMaxTexel?: number;
  /** 渲染帧率上限（默认 60；120Hz 高刷屏不跑双倍满帧功耗；设 <=0 或非有限值表示不限） */
  maxFps?: number;
}

function recorderTargetOptions(): THREE.RenderTargetOptions {
  return {
    samples: 4,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
  };
}

function applyRecorderTextureQuality(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget): void {
  target.texture.minFilter = THREE.LinearMipmapLinearFilter;
  target.texture.magFilter = THREE.LinearFilter;
  target.texture.generateMipmaps = true;
  target.texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
}

export const TRANSFER_DURATION = 0.36;

/** 传送动画落点收尾时的补间目标结算：若传送期间已收到更新的目标（位置不同）则保留它继续补间，否则清目标停稳。 */
export function settleTransferRestTarget(
  pendingTarget: Vec2 | undefined,
  landedPos: Vec2,
  eps = 1e-3,
): Vec2 | undefined {
  if (!pendingTarget) return undefined;
  if (Math.abs(pendingTarget.x - landedPos.x) < eps && Math.abs(pendingTarget.y - landedPos.y) < eps) {
    return undefined;
  }
  return pendingTarget;
}
const TRANSFER_SINK = 0.32; // 钻入/钻出时向传送门内/外沉降的距离（格）
const DIVE_THROUGH = 3; // 进无穷小：录制相机推过观测窗的倍率（加速深入直到看不清）
const GLANCE_FORWARD_CHANCE = 0.35; // 闲置瞥视时正视前方（眼睛回中）的概率
// 补间到位吸附阈值（亚像素）：指数趋近只渐近收敛，残差低于阈值即落位——
// 位置精确，且录制缓存的「安静」判定有一个可到达的终点
const TWEEN_ARRIVE_EPS = 1e-3;
const EYE_ARRIVE_EPS = 1e-3;
const DEVICE_ARRIVE_EPS = 0.002;
// 录制缓存：连续跳过重录达到该帧数后兜底重录一次——任何漏标的视觉变化
// 最多滞留这么久（保险丝；正常路径不靠它）
const RECORD_REFRESH_FRAMES = 300;
const SHINE_PERIOD = 2.6; // 镜像反光扫过一遍的时长（秒）
const SHINE_RANGE = 0.24;
const CONVEYOR_SPEED = 1.2; // 传送带条纹滚动速度（格/秒）
const CONVEYOR_END_FADE = 0.16; // 皮带断头处条纹淡入淡出的宽度（格）
const MAP_STRIP_GAP = 3; // 世界排布中相邻地图的间隔（格）
/** 未入槽地图的停放位置（世界格）：直渲阶段（揭示运镜/黑场走位）镜头再宽
 *  也扫不到；录制相机按视框原点取景，停放不影响录制 */
const PARK_ORIGIN_X = 100000;
const PARK_ORIGIN_GAP = 1000;

/** 顶部缩略条的一项：一张图的整图实时纹理 + 屏幕矩形（归一化，y 自底向上）。 */
export interface ThumbnailPlan {
  mapId: string;
  rect: ViewportRect;
  /** 卡片边框色（地图 tint）；缺省用该图的地板色。 */
  tint?: number;
  /** 是否绘制；主/缩略交接期间保留卡位但隐藏卡片 */
  visible?: boolean;
}

/** 缩略卡在合成层的四边形（地图纹理 + 边框底板）。 */
interface ThumbnailQuad {
  map: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  frame: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  mapId: string;
  /** 当前呈现矩形（屏幕 px，原点左下、y 向上——与合成层坐标一致；向 target 补间） */
  rect: ViewportRect;
  target: ViewportRect;
  visible: boolean;
}

/** 缩略卡矩形/布局切换的趋近速度（指数趋近，与槽位补间同量级） */
const THUMBNAIL_TWEEN_SPEED = 9;
/** 缩略卡边框（tint 底板）每边的屏幕 px */
const THUMBNAIL_BORDER = 2;
/** 缩略卡放大预览补间速度与收回兜底时长（秒） */
const THUMBNAIL_OVERLAY_TWEEN_SPEED = 16;
const THUMBNAIL_OVERLAY_CLOSE_SECONDS = 0.4;
const THUMBNAIL_OVERLAY_BACKDROP_OPACITY = 0.45;

/** 缩略卡放大预览叠加层：独立高清录制纹理 + tint 边框 + 地图纹理四边形。 */
interface ThumbnailOverlay {
  mapId: string;
  tint?: number;
  map: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  frame: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  /** 放大预览专属的高清录制目标（不挤占缩略条共享纹理的分辨率） */
  renderTarget: THREE.WebGLRenderTarget;
  camera: THREE.OrthographicCamera;
  color: THREE.Color;
  /** 当前呈现矩形（合成层 px，左下原点） */
  rect: ViewportRect;
  open: boolean;
  /** 放大目标（归一化 y 自底向上）与收回时的条卡目标 */
  target: ViewportRect;
  returnRect: ViewportRect;
  alpha: number;
  closeElapsed: number;
}

/** 缩略卡被切：左右两半分离 + 红色切线，屏幕空间效果。
 *  每半由地图纹理（半张）与其下的 tint 边框/背板平板组成——切割开始时
 *  正常卡的 frame 立即由碎片接替，不出现「边框先消失再出碎片」的闪烁。 */
interface ThumbnailCutAnim {
  mapId: string;
  t: number;
  duration: number;
  slash: { mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>; mat: THREE.MeshBasicMaterial };
  pieces: {
    mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
    mat: THREE.MeshBasicMaterial;
    frame: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
    frameMat: THREE.MeshBasicMaterial;
    vx: number;
    base: number;
  }[];
}

/** 实体切割：原体隐藏，碎块向两侧分离、烟雾四散并加速淡出。 */
interface CutAnim {
  t: number;
  duration: number;
  pieces: { obj: THREE.Object3D; mat: THREE.MeshBasicMaterial; base: number; vx: number; vy: number }[];
  mapId: string | undefined;
}

const PLAYER_BODY_GEOMETRY = roundedRectGeometry(0.72, 0.72, 0.12);
// 段数取高：开场特写里眼睛几乎充满屏幕，低段数会露出正多边形棱角
const EYE_GEOMETRY = new THREE.CircleGeometry(0.085, 64);
const PUPIL_GEOMETRY = new THREE.CircleGeometry(0.04, 48);
const SHINE_GEOMETRY = new THREE.PlaneGeometry(0.2, 0.62);

/**
 * 按朝向/镜像设置 facing 组的变换。tilt 组已把 local +x/+y 映射为东/北，
 * 因此顺时针旋转 r 次对应 rotation.z = -r·90°；镜像时先翻转 local x 再反向旋转，
 * 与 core/direction.ts 的 applyOrientation（先旋转后镜像）严格一致。
 */
function setFacing(group: THREE.Group, orientation: Orientation): void {
  group.rotation.z = (orientation.mirrored ? 1 : -1) * orientation.rotation * (Math.PI / 2);
  group.scale.x = orientation.mirrored ? -1 : 1;
}

/** 传送/进出悖论缩放期间 facing 组的旋转角与 x 缩放插值：
 *  首尾端点严格等于 setFacing 的结果（parabox 观测窗面按其逆朝向公式），镜像翻转平滑穿过 0。 */
export function transferFacingPose(
  fromO: Orientation,
  toO: Orientation,
  ease: number,
  paraboxFacing = false,
): { rotZ: number; scaleX: number } {
  const f0 = paraboxFacing ? inverseOrientation(fromO) : fromO;
  const f1 = paraboxFacing ? inverseOrientation(toO) : toO;
  const angleOf = (o: Orientation) => (o.mirrored ? 1 : -1) * o.rotation * (Math.PI / 2);
  const a0 = angleOf(f0);
  const a1 = angleOf(f1);
  let delta = a1 - a0;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta <= -Math.PI) delta += Math.PI * 2;
  const e = Math.min(Math.max(ease, 0), 1);
  const sx0 = f0.mirrored ? -1 : 1;
  const sx1 = f1.mirrored ? -1 : 1;
  return {
    rotZ: a0 + delta * e,
    scaleX: sx0 + (sx1 - sx0) * e,
  };
}

/** 传送动画两侧各自的朝向区间：mesh 为源侧缩没原体，ghost 为目标侧钻出分身。 */
export interface TransferOrientationSpec {
  mesh: { from: Orientation; to: Orientation };
  ghost: { from: Orientation; to: Orientation };
}

/** 传送动画统一朝向规则（关卡与所有演示组件共用）：
 *  源侧缩没原体全程保持源朝向 prevO，目标侧钻出分身直接以末态朝向 toO 长出并全程保持。
 *  进出悖论箱、旋转/镜像容器、传送门与跨图跳变都不在动画过程中做额外旋转或镜像翻转，
 *  分身结束时本身已是 toO，与落定 setOrientation(toO) 完全一致（零跳变）。 */
export function transferOrientationsFor(prevO: Orientation, toO: Orientation): TransferOrientationSpec {
  return {
    mesh: { from: prevO, to: prevO },
    ghost: { from: toO, to: toO },
  };
}

function objectPathFrom(root: THREE.Object3D, target: THREE.Object3D | undefined): number[] | null {
  if (!target) return null;
  const path: number[] = [];
  let cur: THREE.Object3D | null = target;
  while (cur && cur !== root) {
    const parent: THREE.Object3D | null = cur.parent;
    if (!parent) return null;
    path.unshift(parent.children.indexOf(cur));
    cur = parent;
  }
  return cur === root ? path : null;
}

function objectAtPath(root: THREE.Object3D, path: number[] | null): THREE.Object3D | undefined {
  if (!path) return undefined;
  let cur: THREE.Object3D | undefined = root;
  for (const i of path) {
    if (!cur || i < 0 || i >= cur.children.length) return undefined;
    cur = cur.children[i];
  }
  return cur;
}

/** 角色的动画状态。坐标均在 tilt 系（x 向东、y 向北）。 */
interface PlayerRig {
  squash: THREE.Group;
  facing: THREE.Group;
  body: THREE.Mesh;
  eyes: THREE.Group;
  eyeWhites: THREE.Mesh[];
  pupils: THREE.Mesh[];
  shine: THREE.Mesh;
  shinePhase: number;
  /** 眼睛当前的偏移方向（已缓动） */
  look: { x: number; y: number };
  lookTarget: { x: number; y: number };
  /** 最近一次因移动/挤压显式改变注视方向的时刻（秒） */
  lastLookSet: number;
  /** 下一次闲置随机瞥视的时刻（秒） */
  nextGlance: number;
  /** 进行中的挤压动画，t 为 0–1 的相位 */
  squeeze: { x: number; y: number; t: number } | null;
  nextBlink: number;
  /** 眨眼相位，-1 表示不在眨眼 */
  blinkT: number;
  /** 眼睛开合覆盖（开场「睁眼」）：接管眼白纵向缩放、暂停日常眨眼 */
  eyeOverride: boolean;
  /** 覆盖下的当前开度与目标开度（0 = 闭合，1 = 全开；趋近动画在 tick 中推进） */
  eyeOpen: number;
  eyeOpenTarget: number;
}

/** 实体登记项：网格与它的逻辑位置/补间目标。位置协议的类型化收口——
 *  取代 mesh.userData.pos/target 的隐式约定（docs/renderer-robustness.md 2.2），
 *  所有读写经记录进行，坐标均为世界格。 */
type EntityKind = "player" | "box" | "key" | "parabox" | "clone";

interface EntityEntry {
  object: THREE.Object3D;
  kind: EntityKind;
  /** 当前渲染位置（经补间后的实际画面位置） */
  pos: Vec2;
  /** 补间目标（undefined = 静止在 pos） */
  target?: Vec2;
}

/** 整组移除并销毁（几何体/材质；挂在视框 group 下的内容随视框一起销毁）。 */
export function disposeGroup(group: THREE.Group): void {
  group.removeFromParent();
  group.traverse((obj) => {
    (obj as THREE.Mesh).geometry?.dispose();
    ((obj as THREE.Mesh).material as THREE.Material | undefined)?.dispose();
  });
}

/** 一张地图的录制器：录制相机精确取景整张地图（只含本图 layer 的内容），
 *  输出到离屏纹理；投影阶段纹理贴上屏幕空间的槽四边形。 */
interface MapRecorder {
  target: THREE.WebGLRenderTarget;
  /** 自指箱（map 内含 target === mapId 的 parabox/clone）按需分配的双缓冲，
   *  写入 backTarget 时观测窗安全采样 target.texture，避免 WebGL 反馈环渲染黑块 */
  backTarget?: THREE.WebGLRenderTarget;
  camera: THREE.OrthographicCamera;
  layer: number;
  cells: { w: number; h: number };
  /** 当前纹理的每格像素数（显示尺寸变化超阈值时重建） */
  texel: number;
  /** 清屏色（染色的地板色；地板不透明，正常不可见） */
  color: THREE.Color;
  /** 新建/重建的纹理：首帧必录（录制缓存跳过的例外） */
  fresh: boolean;
  /** 上次实际写入录制纹理的墙钟毫秒（次级观测窗限频用） */
  lastRecordAt?: number;
}

/** 录制内黑场的共享几何（各图一面，缩放/定位随图；材质各自独立调透明度） */
const BLACKOUT_PLANE = new THREE.PlaneGeometry(1, 1);

/**
 * 常驻世界渲染器：2D 俯视（正交相机 + 平面图形）。整个游戏只有一个世界，
 * 场景切换时地形整组换入换出、实体按需增删；角色与镜头常驻。
 * 世界内容按地图视框（MapView）组织：地形/机关挂在各图视框的 group 下，
 * 实体按 mapId 过视框变换落到世界坐标。各地图沿 +x 依次排开（互不重叠）。
 *
 * 呈现分两种模式（docs/multiview-parabox.md 第八章）：
 * - 直渲（菜单/转场）：单镜头渲染整个场景，星空/黑场都在世界里；
 * - 录制/投影（关卡内多视角平铺）：每张有槽的图（及 parabox 目标图）由各自
 *   的录制相机按 layer 单独录制成纹理——录制只含地图与图上的物体；随后
 *   投影合成：屏幕空间依次绘制背景（星空/纯色）→ 各槽的地图纹理四边形
 *   （投影位置随布局平滑移动）→ DOM。parabox 观测窗贴目标图的录制纹理，
 *   窗内动画实时呈现。
 */
export class WorldRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly rig = new CameraRig();
  readonly background: Background;
  readonly effects: Effects;
  readonly blackout: Blackout;
  private readonly entities = new Map<string, EntityEntry>();
  private readonly facingGroups = new Map<string, THREE.Group>();
  private readonly playerRigs = new Map<string, PlayerRig>();
  /** 各实体当前应用的朝向/镜像（sync/setOrientation 时更新；转场判定角色是否为同一个用） */
  private readonly orientations = new Map<string, Orientation>();
  /** 角色颜色：按加入顺序从配色表取（A/B 互补色，见 docs/vision.md） */
  private readonly playerColors = new Map<string, number>();
  /** 实体所属地图（录制分 layer、parabox 依赖排序用，sync/创建时维护） */
  private readonly entityMap = new Map<string, string>();
  /** 地图视框（mapId → 视框；地形/机关挂在各自视框的 group 下） */
  private readonly mapViews = new Map<string, MapView>();
  /** 平铺布局器（多视角平铺：视口请求 → 各槽有效框，docs/multiview-parabox.md） */
  private readonly layout = new ViewportLayout();
  /** 多视角平铺是否生效（LevelPage 驱动；菜单类场景保持单镜头追踪直渲） */
  private tiling = false;
  /** 最近一帧的槽方案（DOM 反查屏幕位置用，见 cellToScreen） */
  private lastPlans: SlotPlan[] = [];
  /** 世界排布游标：各地图沿 +x 依次排开的世界位置（格） */
  private stripCursor = 0;
  /** 取景有效区（gameboy 模式）：平铺布局的空间分配在其内部求解 */
  private framing: FramingRect | null = null;
  /** 缺省视框 id：未指名 mapId 的内容归入（菜单类场景为 MAIN_MAP_ID） */
  private defaultMapId = MAIN_MAP_ID;
  /** 各视框下的目标点圆环组（随场景重建） */
  private flagsGroups = new Map<string, THREE.Group>();
  /** 各视框下的传送带组（随场景重建） */
  private conveyorGroups = new Map<string, THREE.Group>();
  /** 各传送带的条纹（滚动动画每帧逐根回绕推进） */
  private conveyorBelts: THREE.Mesh[] = [];
  /** 各视框下的静态机关组（门/压力板/开关/灯/钥匙孔，随场景重建） */
  private readonly deviceGroups = new Map<string, THREE.Group>();
  /** 各视框下的传送门组（块的四边标记 + 显式通道端点的面标记，随场景重建） */
  private readonly portalGroups = new Map<string, THREE.Group>();
  /** 传送门标记点（世界坐标；传送钻入/钻出动画的方向判定用，见 playTransfer） */
  private portalMarks: Vec2[] = [];
  /** parabox/克隆：观测窗贴目标地图的录制纹理（每帧维护 windowMat.map） */
  private readonly paraboxRigs = new Map<string, { rig: ParaboxRig; target: string }>();
  /** 克隆体的静态外观参数（用于父箱被切退化/撤销恢复时原地换壳） */
  private readonly cloneSpecs = new Map<string, { target: string; color?: number }>();
  private readonly degradedClones = new Set<string>();
  /** 信号源角落小灯（源 id → 灯；亮起/黯淡由 updateDevices 的 sourcesActive 驱动） */
  private readonly sourceLamps = new Map<
    string,
    { rig: SourceLampRig; activeT: number; active: boolean; mapId: string | undefined }
  >();
  /** 消费装置的条状指示器（门/灯 id → 灯带；逐段/逐条亮暗由 sourcesActive 驱动） */
  private readonly signalStrips = new Map<
    string,
    {
      rig: SignalStripRig;
      signals: string[];
      targets: boolean[];
      ts: number[];
      mapId: string | undefined;
    }
  >();
  /** 录制/投影：每张需要呈现的图一个录制器（离屏纹理 + 精确取景整图的相机） */
  private readonly recorders = new Map<string, MapRecorder>();
  /** 录制缓存：本帧有视觉活动的图（animate 中 markMapActive 逐源收集）；
   *  安静图沿用录制纹理跳过重录（GPU 占用的大头在逐图离屏渲染） */
  private readonly recordActiveMaps = new Set<string>();
  /** 本帧全图重录（结构性变更/特效/黑场变化等无法归属单图的活动） */
  private recordAllMaps = true;
  /** 全图强制重录的剩余帧数（变更入口 invalidateRecordings 置位） */
  private recordForceFrames = 0;
  /** 各图连续跳过重录的帧数（满 RECORD_REFRESH_FRAMES 兜底重录一次） */
  private readonly recordIdle = new Map<string, number>();
  /** 上一帧录制时的黑场值（平铺中黑场变化 → 遮罩透明度变 → 全图重录） */
  private lastRecordBlackout = -1;
  /** layer → 地图反查（传送动画的目标图定位；applyLayers 重建） */
  private layerToMap = new Map<number, string>();
  /** 地图 → three.js layer（录制相机按 layer 只录本图内容；池化回收——
   *  单调分配会在 32 层掩码回绕后把新图录进错误纹理，见 layer-pool.ts） */
  private readonly mapLayers = new LayerPool();
  /** 地图尺寸（格数，地形放置时记录）与清屏色（染色的地板色） */
  private readonly mapCells = new Map<string, { w: number; h: number }>();
  private readonly mapColors = new Map<string, THREE.Color>();
  /** 各地图的边缘警戒线（parabox 内图「开口但无法退出」的边；逐边显隐，
   *  见 updateDevices 的 sealedEdges） */
  private readonly mapCordons = new Map<string, Map<Direction, THREE.Object3D>>();
  /** 地形/机关内容变化后置位：下一帧重刷各图视框下内容的 layer */
  private layersDirty = false;
  /** 投影合成：屏幕空间场景（背景 → 各槽地图纹理四边形），相机逐帧对齐画布像素 */
  private readonly compositeScene = new THREE.Scene();
  private readonly compositeCamera = new THREE.OrthographicCamera();
  private readonly compositeBg: Background;
  private readonly quads = new Map<string, THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>>();
  /** 顶部缩略条：当前要显示的整图卡片计划（归一化矩形，LevelPage 驱动；
   *  四边形本身在 sync 时换算成屏幕 px 补间） */
  private thumbnailPlans: readonly ThumbnailPlan[] = [];
  private readonly thumbnailQuads = new Map<string, ThumbnailQuad>();
  /** 缩略卡整体不透明度倍率（0–1，供关卡 HUD 与缩略图同步淡入淡出） */
  private thumbnailFade = 1;
  /** 放大预览叠加层列表：切换时旧实例收回、新实例同时放大，可有短暂两个并存 */
  private thumbnailOverlays: ThumbnailOverlay[] = [];
  private thumbnailOverlayBackdrop: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null;
  /** 正在播缩略卡切割的图：正常卡先隐藏，碎片/切线在 composite 上播 */
  private readonly thumbnailCutting = new Set<string>();
  private readonly thumbnailCuts: ThumbnailCutAnim[] = [];
  /** 关卡顶部保留带（px）：主图取景从这条带下方开始 */
  private contentInsetTop = 0;
  /** 各图录制内的黑场遮罩（平铺时主场景黑场不入镜）：高于地形/机关、低于角色，
   *  角色跨场景常亮（docs/multiview-parabox.md 6.6）；合成层背景由 compositeBg.setDim 匹配 */
  private readonly mapBlackouts = new Map<
    string,
    THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
  >();
  /** 门的开合动画（openT 趋近 open ? 1 : 0） */
  private readonly doorRigs = new Map<
    string,
    { rig: DoorRig; openT: number; open: boolean; mapId: string | undefined }
  >();
  /** 压力板的激活动画（activeT 趋近 active ? 1 : 0） */
  private readonly plateRigs = new Map<
    string,
    { mats: PlateMats; activeT: number; active: boolean; mapId: string | undefined }
  >();
  /** 开关：刀闸滑动走 effects.slide，这里只记锁存态做颜色切换 */
  private readonly switchRigs = new Map<string, { rig: SwitchMats & { group: THREE.Group }; on: boolean }>();
  /** 灯的亮灭动画（litT 趋近 lit ? 1 : 0） */
  private readonly lampRigs = new Map<
    string,
    { rig: LampRig; litT: number; lit: boolean; mapId: string | undefined }
  >();
  /** 钥匙孔的填实/辉光动画（activeT 趋近 active ? 1 : 0） */
  private readonly keyholeRigs = new Map<
    string,
    { rig: KeyholeRig; color: THREE.Color; activeT: number; active: boolean; mapId: string | undefined }
  >();
  /** 进行中的传送钻入/钻出动画（见 playTransfer），id → 动画状态。
   *  原体从 meshFrom 移到 meshTo 并缩没，分身从 ghostFrom 移到 ghostTo 并长大；
   *  echoes 是本体/克隆同族箱格上的复制动画（纯视觉，随所属部分同步缩放）。 */
  private readonly transferAnims = new Map<
    string,
    {
      ghost: THREE.Object3D;
      echoes: { obj: THREE.Object3D; ox: number; oy: number; grow: boolean; facing?: THREE.Object3D }[];
      meshFrom: Vec2;
      meshTo: Vec2;
      ghostFrom: Vec2;
      ghostTo: Vec2;
      t: number;
      fromLayer: number;
      toLayer: number;
      meshFromO: Orientation;
      meshToO: Orientation;
      ghostFromO: Orientation;
      ghostToO: Orientation;
      paraboxFacing: boolean;
      meshFacing?: THREE.Object3D;
      ghostFacing?: THREE.Object3D;
    }
  >();
  /** 钻箱变焦（docs/multiview-parabox.md 7.3/7.8）：
   *  normal：箱所在图的录制相机向观测窗推近（in）/拉回（out）——悖论与所在空间
   *    相对位置尺寸不变；叠加层贴目标图（in）/来源图（out）的录制纹理，逐帧精确
   *    盖住观测窗的屏幕矩形（纹理按槽级 texel 录制，缩放保持清晰）；
   *  magnify（进无穷小）：zoom=录制相机加速推过观测窗深入（自嵌套递归反馈直到
   *    看不清）；否则叠加层以源图纹理绕窗口中心加速放大爆散、淡出交棒；
   *  shrink（进无穷大）：叠加层以源图纹理向出界格加速缩没。 */
  private readonly diveAnims: {
    key: string;
    boxMap: string;
    box: Vec2;
    overlayMap: string;
    direction: "in" | "out";
    kind: "normal" | "magnify" | "shrink";
    /** magnify 专用：true=录制相机推入（单角色图，递归可见）；false=叠加层爆散 */
    zoom: boolean;
    /** shrink 专用：收缩终点（源图内坐标） */
    exit?: Vec2;
    /** normal 专用：容器自身朝向（叠加层从旋转后的观测窗顺滑旋正到整槽） */
    orientation?: Orientation;
    /** 时长（秒，由 LevelPage 按种类给） */
    duration: number;
    t: number;
    /** 本动画的叠加四边形（合成空间；按需创建，动画收尾时回收）——按动画
     *  调和而非共享单例：并发变焦时每个动画都有可见叠加层 */
    quad?: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  }[] = [];
  /** 钻箱变焦的录制取景覆盖（boxMap → 本帧取景矩形，世界坐标；ensureRecorder 应用） */
  private readonly diveZooms = new Map<string, { cx: number; cy: number; hw: number; hh: number }>();
  /** 进行中的切割动画（碎块分离 + 粒子烟雾，见 playCut） */
  private readonly cutAnims: CutAnim[] = [];
  /** 直渲下单图平滑淡出（终末之诗切地图用，见 fadeOutMap） */
  private mapFades: { mapId: string; elapsed: number; duration: number; materials: THREE.Material[] }[] = [];
  /** 位移补间最大速度（格/秒，null = 不限速；转场走位限速用） */
  private entitySpeedLimit: number | null = null;
  private readonly clock = new THREE.Clock();
  private paused = false;
  private disposed = false;
  private lastRenderWallMs = 0;
  private loopBeat = 0;
  private loopErrorStreak = 0;
  private readonly animationLoop = (): void => {
    this.loopBeat++;
    try {
      this.animate(false);
      this.loopErrorStreak = 0;
    } catch (error) {
      this.loopErrorStreak++;
      console.error("[WorldRenderer] 主渲染帧异常（已拦截，渲染循环保持调度）", error);
      emitHealthEvent({ kind: "loop-error", ...errorText(error), count: this.loopErrorStreak });
      if (this.loopErrorStreak >= 5) {
        // 连续异常说明当前画面逻辑持续损坏，停掉 three 调度防报错风暴，交给 health 编排器做 L2/L3 恢复
        this.renderer.setAnimationLoop(null);
      }
    }
  };
  private readonly frameListeners = new Map<() => void, { failures: number; tripped: boolean }>();
  private container: HTMLElement;
  private readonly worldOpts: WorldRendererOptions;
  /** 近帧间隔滑窗（毫秒）：估算 p95 判断负载是否超预算 */
  private readonly frameMsWindow: number[] = [];
  private frameSeq = 0;
  /** p95 帧间隔超 22ms 时为 true：先压次级观测窗刷新率而不动主画布像素比 */
  private recordThrottled = false;
  /** 窗口 resize 拖动期间延后录制纹理 texel 重录（拖动停稳后再一次对齐） */
  private recorderResizeHoldUntil = 0;
  /** 容器尺寸监听：ResizeObserver 覆盖非窗口事件的布局变化（CSS/分栏等），
   *  window resize 作兜底；两者都在 dispose 时摘除 */
  private readonly onResize = (): void => {
    this.recorderResizeHoldUntil = performance.now() + 120;
    this.applyPixelRatio();
    this.updateLayoutArea();
  };
  private resizeObserver: ResizeObserver | null = null;
  /** WebGL 上下文丢失（移动端 GPU 压力）：preventDefault 才允许恢复，
   *  恢复后 three 自动重建 GPU 资源，这里重新应用尺寸/像素比 */
  private readonly onContextLost = (event: Event): void => {
    event.preventDefault();
  };
  private readonly onContextRestored = (): void => {
    this.applyPixelRatio();
    if (this.paused) this.renderNow();
  };

  constructor(container: HTMLElement, opts: WorldRendererOptions = {}) {
    this.container = container;
    this.worldOpts = opts;
    // 双 GPU 设备（集显/独显）上请求高性能 GPU：本作的负载（多路离屏录制 +
    // 高分屏 MSAA）值得独占GPU调度，浏览器仍可按策略忽略
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(this.effectivePixelRatio());
    container.appendChild(this.renderer.domElement);

    this.background = new Background(this.scene);
    this.blackout = new Blackout(this.scene);
    // 投影合成的背景：与主背景同种（setBackground 两边同步），只在平铺投影时呈现；
    // flat 屏幕空间模式——星星独立于各槽的投影画面，直接铺满画布
    this.compositeBg = new Background(this.compositeScene, this.background.current(), { flat: true });
    this.compositeCamera.position.z = 1;
    this.compositeCamera.near = 0.1;
    this.compositeCamera.far = 10;
    this.effects = new Effects({
      scene: this.scene,
      entityMaterials: (id) => this.entityMaterials(id),
      setEntityVisible: (id, visible) => this.setEntityVisible(id, visible),
      attachToMap: (object, mapId) => this.attachToMap(object, mapId),
    });

    window.addEventListener("resize", this.onResize);
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(this.onResize);
      this.resizeObserver.observe(container);
    }
    this.onResize();
    const canvas = this.renderer.domElement;
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);

    this.renderer.setAnimationLoop(this.animationLoop);
  }

  /** 暂停/恢复渲染循环（暂停保留最后呈现帧；恢复时扣除暂停时长，避免传送带/时钟类动画跳步）。 */
  setPaused(paused: boolean): void {
    if (this.disposed || this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.renderer.setAnimationLoop(null);
    } else {
      const skipped = this.clock.getDelta();
      this.clock.elapsedTime -= skipped;
      this.lastRenderWallMs = 0;
      this.renderer.setAnimationLoop(this.animationLoop);
    }
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  /** 池化复用时把同一 WebGLRenderer 挂载到新容器并迁移尺寸监听与像素比策略。 */
  reattach(container: HTMLElement, pixelRatioProvider?: () => number): void {
    if (this.disposed) return;
    this.container = container;
    if (pixelRatioProvider) this.worldOpts.pixelRatioProvider = pixelRatioProvider;
    container.appendChild(this.renderer.domElement);
    this.resizeObserver?.disconnect();
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver ??= new ResizeObserver(this.onResize);
      this.resizeObserver.observe(container);
    }
    this.onResize();
  }

  /** 提前编译当前场景与投影合成层在相机下的材质着色器，摊平后续首帧或转场揭示时的编译尖峰。 */
  prewarmMaterials(): void {
    if (this.disposed) return;
    const mainCam = this.rig.threeCameras()[0];
    if (mainCam) this.renderer.compile(this.scene, mainCam);
    this.renderer.compile(this.compositeScene, this.compositeCamera);
  }

  /** 暂停期间立即补渲一帧（如初始静态预览、尺寸变化或完成后定格，防缓冲被清黑屏）。 */
  renderNow(): void {
    if (this.disposed) return;
    this.animate(true);
  }

  dispose(): void {
    this.disposed = true;
    this.paused = false;
    this.renderer.setAnimationLoop(null);
    this.frameListeners.clear();
    window.removeEventListener("resize", this.onResize);
    this.resizeObserver?.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("webglcontextlost", this.onContextLost);
    canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
    for (const rec of this.recorders.values()) {
      rec.target.dispose();
      rec.backTarget?.dispose();
    }
    this.recorders.clear();
    this.mapFades = [];
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // ---------- 地形与镜头 ----------

  /** 切换全局背景（纯底色 / 星空 / 纯黑，见 renderer/background.ts）。
   *  直渲时呈现在主场景；平铺投影时呈现在合成层（录制里永远没有背景）。 */
  setBackground(kind: BackgroundKind): void {
    this.background.setKind(kind);
    this.compositeBg.setKind(kind);
  }

  /** 取景有效区：对焦目标被约束在视口的该区域内（虚拟按键模式见 ui/gameboy.ts）。
   *  平铺布局的空间分配也在其内部求解。 */
  setFraming(framing: FramingRect | null): void {
    this.framing = framing;
    this.updateCameraFraming();
    this.updateLayoutArea();
  }

  /**
   * 关卡顶部保留带（屏幕 px）：HUD/缩略条占用的高度。主图的平铺有效区与
   * 直渲镜头取景都从其下方开始；与 gameboy framing 叠加。
   * 在转场黑场盖满后由 LevelPage 设置，使揭示时的平铺与初始排列同源；
   * 换出到非关卡场景时由 SceneManager 归零（见 scene.ts swapScene）。
   */
  setContentInset(top: number): void {
    const next = Math.max(0, top);
    if (Math.abs(next - this.contentInsetTop) < 0.01) return;
    this.contentInsetTop = next;
    this.updateCameraFraming();
    if (this.layoutFrozen) {
      // 新场景在黑场中换入：冻结的旧布局也按新顶部带重算，揭示后不再跳。
      // 旧场景此时已被黑场盖住，重排不可见。
      const w = this.container.clientWidth || 1;
      const h = this.container.clientHeight || 1;
      this.frozenArea = this.computeLayoutArea();
      this.layout.resize(w, h, this.frozenArea);
    } else {
      this.updateLayoutArea();
    }
  }

  /** 不受布局冻结影响的当前有效区（含顶部保留带）：关卡初始槽位排列预求解用。 */
  contentArea(): { x: number; y: number; w: number; h: number } {
    return this.computeLayoutArea();
  }

  /** 指定顶部保留带时的有效区（不改变当前场景状态）：初始排列在换场前
   *  先按新关卡的 HUD/缩略条高度求解，避免揭示后再跳。 */
  contentAreaWithInset(top: number): { x: number; y: number; w: number; h: number } {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    return this.layoutAreaWithInset(top, w, h);
  }

  /** 把顶部保留带叠加到基础 framing 上，供 CameraRig 使用（归一化，y 自顶向下）。 */
  private updateCameraFraming(): void {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    const area = this.layoutAreaWithInset(this.contentInsetTop, w, h);
    this.rig.setFraming({ x: area.x / w, y: area.y / h, w: area.w / w, h: area.h / h });
  }

  private layoutAreaWithInset(
    top: number,
    w: number,
    h: number,
  ): { x: number; y: number; w: number; h: number } {
    const f = this.framing;
    const base = f
      ? { x: f.x * w, y: f.y * h, w: f.w * w, h: f.h * h }
      : { x: 0, y: 0, w, h };
    const inset = Math.max(0, Math.min(top, Math.max(base.h - 1, 0)));
    return {
      x: base.x,
      y: base.y + inset,
      w: Math.max(base.w, 1),
      h: Math.max(base.h - inset, 1),
    };
  }

  /** 转场期间冻结平铺布局（ui/scene.ts）：resize/framing 变化暂不重排，
   *  solveTiling/collapseFrame/槽位求解都沿用冻结时的有效屏幕区，转场
   *  衔接不受窗口尺寸变化影响；解冻后一次性重排，槽位平滑滑动到新布局。 */
  private layoutFrozen = false;
  private frozenArea: { x: number; y: number; w: number; h: number } | null = null;

  /** 冻结/解冻平铺布局：冻结时记下当前有效屏幕区并忽略后续尺寸变化；
   *  解冻时按最新尺寸一次性重排（槽矩形/格宽由 tick 平滑趋近）。 */
  setLayoutFrozen(frozen: boolean): void {
    if (frozen === this.layoutFrozen) return;
    this.layoutFrozen = frozen;
    if (frozen) {
      this.frozenArea = this.computeLayoutArea();
    } else {
      this.frozenArea = null;
      this.updateLayoutArea();
    }
  }

  /** 平铺布局的画布尺寸与有效屏幕区（framing 之内；无 framing 为全画布）。
   *  冻结期间忽略尺寸变化（转场结束解冻时一次性应用）。 */
  private updateLayoutArea(): void {
    if (this.layoutFrozen) return;
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.layout.resize(w, h, this.computeLayoutArea());
  }

  /** 有效屏幕区（px，y 自顶向下）：冻结期间返回冻结值，否则按 framing
   *  即时计算（无 framing 为全画布）。 */
  private layoutArea(): { x: number; y: number; w: number; h: number } {
    return this.frozenArea ?? this.computeLayoutArea();
  }

  /** 当前有效屏幕区（framing 之内；无 framing 为全画布）：供 UI 元素
   *  避让虚拟按键等专属区（如底部按键提示的可用宽，见 ui/page.ts）。 */
  effectiveArea(): { x: number; y: number; w: number; h: number } {
    return this.layoutArea();
  }

  private computeLayoutArea(): { x: number; y: number; w: number; h: number } {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    return this.layoutAreaWithInset(this.contentInsetTop, w, h);
  }

  /** 整组换入各地图的地形（黑场掩护下调用）：旧视框连同其上的机关整组销毁。
   *  各地图先沿 +x 依次排开（首图原点为 0）；关卡场景随后在 onSwapIn 里用
   *  arrangeMaps 把各图改排到「镜像最终槽位布局」的世界原点（docs 6.6）。
   *  换地形同时结束平铺（退回直渲）——关卡会在自己的 onSwapIn 里重新开张，
   *  因此转场期间地图排列保持到黑场盖满为止（docs/multiview-parabox.md 6.6）。 */
  setTerrains(terrains: TerrainSpec[], options?: { offscreen?: boolean }): void {
    this.invalidateRecordings();
    this.mapFades = [];
    devWarn(
      !options?.offscreen && this.mapViews.size > 0 && this.blackout.value() < 0.98,
      "setTerrains 在黑场未盖满时换地形（旧内容会被看见拆解）",
    );
    // 先清跨场景的展示层临时对象：缩略卡/切割碎片引用的录制纹理随后会被
    // 回收或重建，残留物会指向旧纹理；特效材质也要在旧视框销毁前恢复基色
    this.clearScreenEffects();
    this.endTiling();
    // layer 池复用编号：旧图的禁用位不得残留到新图（见 hideUnslottedFromPrimary）
    this.rig.resetLayers();
    for (const view of this.mapViews.values()) disposeGroup(view.group);
    this.mapViews.clear();
    this.flagsGroups.clear();
    this.conveyorGroups.clear();
    this.conveyorBelts = [];
    this.portalGroups.clear();
    this.portalMarks = [];
    this.sourceLamps.clear();
    this.signalStrips.clear();
    this.deviceGroups.clear();
    this.doorRigs.clear();
    this.plateRigs.clear();
    this.switchRigs.clear();
    this.lampRigs.clear();
    this.keyholeRigs.clear();
    this.mapCordons.clear();
    this.defaultMapId = terrains[0]?.mapId ?? MAIN_MAP_ID;
    this.stripCursor = 0;
    // 录制器按地图存续：撤下的图连同其纹理/layer 记录一起回收
    const keep = new Set(terrains.map((t) => t.mapId));
    for (const [mapId, rec] of [...this.recorders]) {
      if (keep.has(mapId)) continue;
      rec.target.dispose();
      rec.backTarget?.dispose();
      this.recorders.delete(mapId);
      this.recordIdle.delete(mapId);
    }
    for (const [mapId, mask] of [...this.mapBlackouts]) {
      if (keep.has(mapId)) continue;
      mask.removeFromParent();
      mask.material.dispose();
      this.mapBlackouts.delete(mapId);
    }
    for (const key of [...this.mapLayers.keys()]) {
      if (!keep.has(key)) {
        this.mapLayers.release(key);
        this.mapCells.delete(key);
        this.mapColors.delete(key);
      }
    }
    for (const spec of terrains) this.placeTerrain(spec);
  }

  /** 运行时补建地形（Oracle map 首次进入平铺成员时）：排到世界条带末尾。 */
  addTerrain(mapId: string, group: THREE.Group, tint?: number): void {
    this.invalidateRecordings();
    if (this.mapViews.has(mapId)) return;
    this.placeTerrain({ mapId, group, tint });
  }

  /** 地形挂到（新建的）视框下，沿 +x 排在已有地图之后，留固定间隔。
   *  同时登记录制品：尺寸（格数）、layer 与清屏色。 */
  private placeTerrain(spec: TerrainSpec): void {
    const { mapId, group } = spec;
    const bounds = new THREE.Box3().setFromObject(group);
    const width = Math.max(bounds.max.x - bounds.min.x, 1);
    const view = makeMapView(mapId, { origin: { x: this.stripCursor, y: 0 } });
    view.group.add(group);
    this.mapViews.set(mapId, view);
    this.scene.add(view.group);
    this.stripCursor += width + MAP_STRIP_GAP;
    this.mapLayers.acquire(mapId);
    const cells = {
      w: Math.max(Math.round(width), 1),
      h: Math.max(Math.round(bounds.max.z - bounds.min.z), 1),
    };
    this.mapCells.set(mapId, cells);
    this.mapColors.set(mapId, tintedFloor(spec.tint));
    // 边缘警戒线（parabox 内图用，默认隐藏；显隐由 updateDevices 按状态驱动）
    const cordons = makeEdgeCordons(cells.w, cells.h);
    view.group.add(cordons.group);
    this.mapCordons.set(mapId, cordons.sides);
    // 神谕空间（无穷大/无穷小）：地面中央画一个巨大的 ∞/ε 水印
    if (mapId.startsWith("oracle:")) {
      view.group.add(
        makeOracleMark(mapId.endsWith(":epsilon") ? "ε" : "∞", tintedWall(spec.tint), {
          w: Math.max(Math.round(width), 1),
          h: Math.max(Math.round(bounds.max.z - bounds.min.z), 1),
        }),
      );
    }
    this.layersDirty = true;
  }

  /** 视框下内容的 layer 刷新（新地形/新机关后一帧执行一次）。 */
  private applyLayers(): void {
    if (!this.layersDirty) return;
    this.layersDirty = false;
    this.layerToMap = new Map<number, string>();
    for (const [mapId, view] of this.mapViews) {
      const layer = this.mapLayers.get(mapId) ?? 0;
      this.layerToMap.set(layer, mapId);
      view.group.traverse((obj) => obj.layers.set(layer));
    }
  }

  /** 地图的 layer（录制分派用；未知图归 layer 0——直渲恒可见）。 */
  private layerOf(mapId?: string): number {
    return this.mapLayers.get(mapId ?? this.defaultMapId) ?? 0;
  }

  /** 录制缓存：标记某图本帧有视觉活动（需重录），并沿观测窗依赖向上传播——
   *  本图重录会改变引用本图的 parabox 观测窗内容，父图若跳过重录，窗面就会
   *  一直停留在旧帧直到 RECORD_REFRESH_FRAMES 兜底。传播键与 recordMaps 的
   *  visit 拓扑排序一致（parabox 的 entityMap），保证父图在目标图之后录制。
   *  归属不明时宁可全图重录，也不冒纹理滞留的风险。 */
  private markMapActive(mapId: string | undefined): void {
    if (mapId === undefined) {
      this.recordAllMaps = true;
      return;
    }
    if (this.recordActiveMaps.has(mapId)) return;
    this.recordActiveMaps.add(mapId);
    for (const [id, parabox] of this.paraboxRigs) {
      if (parabox.target === mapId) this.markMapActive(this.entityMap.get(id));
    }
  }

  /** 结构性视觉变更（换地形/换位/朝向/机关重建等）：强制全图重录两帧——
   *  变更发生在帧外，覆盖本帧与下一帧，确保任何连带变化都落进纹理。 */
  private invalidateRecordings(): void {
    this.recordForceFrames = 2;
  }

  /** 实体分派到所属地图的 layer（场景根的实体不参与视框刷新，逐个维护）。 */
  private setEntityLayer(id: string, mapId: string): void {
    const mesh = this.entities.get(id)?.object;
    this.entityMap.set(id, mapId);
    if (!mesh) return;
    const layer = this.layerOf(mapId);
    mesh.traverse((obj) => obj.layers.set(layer));
  }

  /** 按世界坐标判定实体所在地图并分派 layer（转场进场角色在规则同步之外
   *  直接落位时用：平铺只呈现各槽的录制纹理，未分派 layer 的实体揭示后不
   *  在任何槽内，直到下一次 sync 才出现——读作闪烁）。不在任何图内时归
   *  缺省图。直渲不受影响（主相机渲染所有 layer）。 */
  assignEntityLayerAt(id: string, pos: Vec2): void {
    for (const [mapId, view] of this.mapViews) {
      const cells = this.mapCells.get(mapId);
      if (!cells) continue;
      if (
        pos.x >= view.origin.x - 0.5 &&
        pos.x <= view.origin.x + cells.w - 0.5 &&
        pos.y >= view.origin.y - 0.5 &&
        pos.y <= view.origin.y + cells.h - 0.5
      ) {
        this.setEntityLayer(id, mapId);
        return;
      }
    }
    this.setEntityLayer(id, this.defaultMapId);
  }

  /** 多视角平铺：驱动各槽的有效框与取景（null 退回单镜头追踪模式）。
   *  冷启动（直渲 → 平铺，关卡揭示）槽直接落在最终布局——开张在黑场
   *  掩护下进行，地图亮出时已排在最终位置。 */
  setViewportRequests(
    requests: ViewportRequest[] | null,
    exits?: ReadonlyMap<string, ViewportRect>,
  ): void {
    this.invalidateRecordings();
    if (requests === null) {
      this.endTiling();
      return;
    }
    devWarn(
      !this.tiling && !this.layoutFrozen && !this.cameraSettled(),
      "镜头未就位时开张平铺（非转场冻结期）——模式切换可能跳变",
    );
    this.tiling = true;
    this.layout.setRequests(requests, exits);
  }

  /** 顶部缩略条：LevelPage 传入当前卡片（归一化屏幕矩形；空数组/ null 隐藏）。 */
  setThumbnailPlans(plans: readonly ThumbnailPlan[] | null): void {
    this.thumbnailPlans = plans ? [...plans] : [];
  }

  /** 设置缩略卡整体不透明度倍率（0 时不显示也不混入画面，1 为正常显示）。 */
  setThumbnailFade(value: number): void {
    this.thumbnailFade = Math.max(0, Math.min(1, value));
  }

  /** 渲染层当前持有的缩略卡计划条数（供调用方在 setTerrains/endTiling 清场后自检并重发）。 */
  thumbnailPlanCount(): number {
    return this.thumbnailPlans.length;
  }

  /** 某图缩略卡当前呈现的归一化矩形（补间中的实际屏幕位置；无卡时 undefined）。
   *  主区交接/切割的起点取观众实际看到的卡片位置，而不是新布局的目标矩形。 */
  thumbnailCardRect(mapId: string): ViewportRect | undefined {
    const quad = this.thumbnailQuads.get(mapId);
    if (!quad) return undefined;
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    return { x: quad.rect.x / w, y: quad.rect.y / h, w: quad.rect.w / w, h: quad.rect.h / h };
  }

  /** 屏幕 client 坐标命中的可见缩略卡 mapId（按当前呈现矩形，跳过隐藏/切割中的卡）。 */
  thumbnailCardAt(clientX: number, clientY: number): string | undefined {
    const canvas = this.renderer.domElement;
    const bounds = canvas.getBoundingClientRect();
    const h = canvas.height / this.renderer.getPixelRatio();
    const px = clientX - bounds.left;
    const py = h - (clientY - bounds.top);
    for (const [mapId, quad] of [...this.thumbnailQuads.entries()].reverse()) {
      if (!quad.visible || !quad.map.visible || this.thumbnailCutting.has(mapId)) continue;
      const r = quad.rect;
      if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) return mapId;
    }
    return undefined;
  }

  /** 打开缩略卡放大预览：已在放大的其它实例立即转入收回，新实例从 sourceRect
   *  平滑长大到 rect（切换时原图缩回、新图放大同时进行）。 */
  openThumbnailOverlay(
    mapId: string,
    rect: ViewportRect,
    sourceRect: ViewportRect,
    tint?: number,
  ): void {
    this.closeThumbnailOverlay();
    const color = this.mapColors.get(mapId)?.clone() ?? new THREE.Color(0x161a2e);
    const map = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }),
    );
    const frame = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85, depthWrite: false }),
    );
    const cells = this.mapCells.get(mapId) ?? { w: 1, h: 1 };
    const texel = this.thumbnailOverlayTexel(rect, this.cssSize().w, this.cssSize().h, cells);
    const renderTarget = new THREE.WebGLRenderTarget(
      Math.max(1, Math.round(cells.w * texel)),
      Math.max(1, Math.round(cells.h * texel)),
      recorderTargetOptions(),
    );
    applyRecorderTextureQuality(this.renderer, renderTarget);
    const camera = new THREE.OrthographicCamera();
    this.compositeScene.add(frame, map);
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.thumbnailOverlays.push({
      mapId,
      tint,
      map,
      frame,
      renderTarget,
      camera,
      color,
      rect: {
        x: sourceRect.x * w,
        y: sourceRect.y * h,
        w: sourceRect.w * w,
        h: sourceRect.h * h,
      },
      open: true,
      target: { ...rect },
      returnRect: { ...sourceRect },
      alpha: 0,
      closeElapsed: 0,
    });
    if (!this.thumbnailOverlayBackdrop) {
      this.thumbnailOverlayBackdrop = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({
          color: 0x0b0e1a,
          transparent: true,
          opacity: 0,
          depthWrite: false,
        }),
      );
      this.compositeScene.add(this.thumbnailOverlayBackdrop);
    }
  }

  private cssSize(): { w: number; h: number } {
    const canvas = this.renderer.domElement;
    return {
      w: canvas.width / this.renderer.getPixelRatio(),
      h: canvas.height / this.renderer.getPixelRatio(),
    };
  }

  /** 放大预览高清录制的每格像素数：对齐放大目标的实际屏幕像素（含像素比），限制在 64–256。 */
  private thumbnailOverlayTexel(
    target: ViewportRect,
    w: number,
    h: number,
    cells: { w: number; h: number },
  ): number {
    const pixelRatio = this.renderer.getPixelRatio();
    const pxW = (target.w * w * pixelRatio) / Math.max(cells.w, 1);
    const pxH = (target.h * h * pixelRatio) / Math.max(cells.h, 1);
    return Math.min(512, Math.max(96, Math.ceil(Math.max(pxW, pxH))));
  }

  /** 更新打开放大预览的目标/收回矩形（resize 或条卡移动时逐帧跟随）。 */
  setThumbnailOverlayTarget(
    target: ViewportRect,
    returnRect: ViewportRect,
  ): void {
    for (const ov of this.thumbnailOverlays) {
      if (!ov.open) continue;
      ov.target = { ...target };
      ov.returnRect = { ...returnRect };
    }
  }

  /** 收回所有仍在放大的预览（平滑缩回条卡当前位置后销毁）。 */
  closeThumbnailOverlay(returnRect?: ViewportRect): void {
    for (const ov of this.thumbnailOverlays) {
      if (returnRect) ov.returnRect = { ...returnRect };
      if (ov.open) {
        ov.open = false;
        ov.closeElapsed = 0;
      }
    }
  }

  private disposeThumbnailOverlay(ov: ThumbnailOverlay): void {
    for (const mesh of [ov.map, ov.frame]) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    ov.renderTarget.dispose();
  }

  private disposeThumbnailOverlayBackdrop(): void {
    const backdrop = this.thumbnailOverlayBackdrop;
    if (!backdrop) return;
    backdrop.removeFromParent();
    backdrop.geometry.dispose();
    backdrop.material.dispose();
    this.thumbnailOverlayBackdrop = null;
  }

  private syncThumbnailOverlay(w: number, h: number, dt: number): void {
    if (this.thumbnailOverlays.length === 0) {
      this.disposeThumbnailOverlayBackdrop();
      return;
    }
    const k = 1 - Math.exp(-THUMBNAIL_OVERLAY_TWEEN_SPEED * dt);
    const previousBg = this.scene.background;

    for (let i = this.thumbnailOverlays.length - 1; i >= 0; i--) {
      const ov = this.thumbnailOverlays[i];
      const view = this.mapViews.get(ov.mapId);
      const cells = this.mapCells.get(ov.mapId);
      const color = this.mapColors.get(ov.mapId);
      if (!view || !cells || !color) {
        this.disposeThumbnailOverlay(ov);
        this.thumbnailOverlays.splice(i, 1);
        continue;
      }

      // 专属高清录制：按最终放大目标像素尺寸维护 target，取景精确覆盖本图
      const texel = this.thumbnailOverlayTexel(ov.target, w, h, cells);
      const rtW = Math.max(1, Math.round(cells.w * texel));
      const rtH = Math.max(1, Math.round(cells.h * texel));
      if (
        Math.abs(ov.renderTarget.width - rtW) > rtW * 0.15 ||
        Math.abs(ov.renderTarget.height - rtH) > rtH * 0.15
      ) {
        ov.renderTarget.setSize(rtW, rtH);
      }
      const half = (cells.h / 2) * view.scale;
      const aspect = cells.w / cells.h;
      const center = localToWorld(view, { x: (cells.w - 1) / 2, y: (cells.h - 1) / 2 });
      const cam = ov.camera;
      cam.position.set(center.x, 10, center.y);
      cam.up.set(0, 0, -1);
      cam.lookAt(center.x, 0, center.y);
      cam.top = half;
      cam.bottom = -half;
      cam.left = -half * aspect;
      cam.right = half * aspect;
      cam.layers.set(this.layerOf(ov.mapId));
      cam.updateProjectionMatrix();

      this.scene.background = ov.color;
      this.renderer.setRenderTarget(ov.renderTarget);
      this.renderer.render(this.scene, cam);
      this.renderer.setRenderTarget(null);
      this.scene.background = previousBg;

      const cardQuad = this.thumbnailQuads.get(ov.mapId);
      const cardRectPx =
        cardQuad && cardQuad.visible && cardQuad.map.visible ? cardQuad.rect : undefined;
      if (cardRectPx) {
        ov.returnRect = {
          x: cardRectPx.x / w,
          y: cardRectPx.y / h,
          w: cardRectPx.w / w,
          h: cardRectPx.h / h,
        };
      }
      const goalNorm = ov.open ? ov.target : cardRectPx ? undefined : ov.returnRect;
      const goal = goalNorm
        ? { x: goalNorm.x * w, y: goalNorm.y * h, w: goalNorm.w * w, h: goalNorm.h * h }
        : cardRectPx!;

      ov.rect.x += (goal.x - ov.rect.x) * k;
      ov.rect.y += (goal.y - ov.rect.y) * k;
      ov.rect.w += (goal.w - ov.rect.w) * k;
      ov.rect.h += (goal.h - ov.rect.h) * k;
      ov.alpha += ((ov.open ? 1 : 0) - ov.alpha) * k;

      if (!ov.open) {
        ov.closeElapsed += dt;
        const residual =
          Math.abs(goal.x - ov.rect.x) +
          Math.abs(goal.y - ov.rect.y) +
          Math.abs(goal.w - ov.rect.w) +
          Math.abs(goal.h - ov.rect.h);
        if (residual < 1.5 || ov.alpha < 0.01 || ov.closeElapsed >= THUMBNAIL_OVERLAY_CLOSE_SECONDS) {
          this.disposeThumbnailOverlay(ov);
          this.thumbnailOverlays.splice(i, 1);
          continue;
        }
      }

      const rect = ov.rect;
      const cx = rect.x + rect.w / 2;
      const cy = rect.y + rect.h / 2;
      ov.frame.position.set(cx, cy, 0.09);
      ov.frame.scale.set(rect.w + THUMBNAIL_BORDER * 2, rect.h + THUMBNAIL_BORDER * 2, 1);
      ov.frame.material.color.copy(this.thumbnailFrameColor(ov.mapId, ov.tint));
      ov.map.position.set(cx, cy, 0.1);
      ov.map.scale.set(Math.max(rect.w, 1), Math.max(rect.h, 1), 1);
      if (ov.map.material.map !== ov.renderTarget.texture) {
        ov.map.material.map = ov.renderTarget.texture;
        ov.map.material.needsUpdate = true;
      }
    }

    const backdrop = this.thumbnailOverlayBackdrop;
    if (backdrop) {
      const maxAlpha = this.thumbnailOverlays.reduce((m, ov) => Math.max(m, ov.alpha), 0);
      backdrop.visible = maxAlpha > 0.005;
      // z 0.03：在主图槽四边形（0）之上、缩略条小卡（0.04/0.05）之下——只压暗主可视区，小图不被遮罩盖住
      backdrop.position.set(w / 2, h / 2, 0.03);
      backdrop.scale.set(w, h, 1);
      backdrop.material.opacity = THUMBNAIL_OVERLAY_BACKDROP_OPACITY * maxAlpha;
    }
    if (this.thumbnailOverlays.length === 0) this.disposeThumbnailOverlayBackdrop();
  }

  /** 缩略卡的边框/背板色：显式 tint 优先，否则取地图地板色提亮一点。 */
  private thumbnailFrameColor(mapId: string, tint?: number): THREE.Color {
    return tint !== undefined
      ? new THREE.Color(tint)
      : (this.mapColors.get(mapId)?.clone() ?? new THREE.Color(0x161a2e)).lerp(
          new THREE.Color(0xffffff),
          0.22,
        );
  }

  /**
   * 缩略卡被切：在卡片当前呈现位置播放左右两半（地图纹理 + tint 边框/背板）
   * 分离 + 红色切线，随后淡出。正常缩略卡先隐藏；效果在 composite 层，
   * 不占布局槽位。卡片正在横竖重排/缩放时以当前屏幕 px 矩形为准。
   */
  playThumbnailCut(mapId: string, rect: ViewportRect, tint?: number): void {
    if (this.thumbnailCutting.has(mapId)) return;
    this.thumbnailCutting.add(mapId);
    const normal = this.thumbnailQuads.get(mapId);
    if (normal) {
      normal.map.visible = false;
      normal.frame.visible = false;
    }
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    // 有卡时用补间中的实际 px 矩形；没有卡时按传入的归一化矩形换算
    const card = normal
      ? { x: normal.rect.x, y: normal.rect.y, w: normal.rect.w, h: normal.rect.h }
      : { x: rect.x * w, y: rect.y * h, w: rect.w * w, h: rect.h * h };
    if (card.w < 1 || card.h < 1) {
      this.thumbnailCutting.delete(mapId);
      return;
    }
    const cx = card.x + card.w / 2;
    const cy = card.y + card.h / 2;
    const texture = this.recorders.get(mapId)?.target.texture ?? null;
    const color = this.thumbnailFrameColor(mapId, tint);
    const pieces: ThumbnailCutAnim["pieces"] = [];
    for (const side of [-1, 1] as const) {
      const geometry = new THREE.PlaneGeometry(1, 1);
      const uv = geometry.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) {
        const u = uv.getX(i);
        uv.setX(i, side < 0 ? u * 0.5 : 0.5 + u * 0.5);
      }
      uv.needsUpdate = true;
      const mat = new THREE.MeshBasicMaterial({
        map: texture ?? undefined,
        color: texture ? 0xffffff : color,
        transparent: true,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geometry, mat);
      mesh.position.set(cx + (side * card.w) / 4, cy, 0.06);
      mesh.scale.set(card.w / 2, card.h, 1);
      // 卡片 tint 边框/背板：每半取正常卡边框的一半宽（外缘各留 2px），
      // 两半拼起来恰好是切割前的整张边框，分离时随碎片一起走
      const frameMat = new THREE.MeshBasicMaterial({
        color: color.clone(),
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
      });
      const frame = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), frameMat);
      frame.position.set(cx + (side * card.w) / 4, cy, 0.055);
      frame.scale.set(card.w / 2 + THUMBNAIL_BORDER, card.h + THUMBNAIL_BORDER * 2, 1);
      this.compositeScene.add(frame, mesh);
      pieces.push({ mesh, mat, frame, frameMat, vx: side * card.w * 1.4, base: 1 });
    }
    const slashMat = new THREE.MeshBasicMaterial({
      color: 0xf94144,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
    });
    const slash = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), slashMat);
    slash.position.set(cx, cy, 0.07);
    slash.scale.set(Math.max(2, card.w * 0.035), card.h * 1.02, 1);
    this.compositeScene.add(slash);
    this.thumbnailCuts.push({
      mapId,
      t: 0,
      duration: 0.45,
      slash: { mesh: slash, mat: slashMat },
      pieces,
    });
  }

  private tickThumbnailCuts(dt: number): void {
    for (let i = this.thumbnailCuts.length - 1; i >= 0; i--) {
      const anim = this.thumbnailCuts[i];
      anim.t += dt;
      const p = Math.min(anim.t / anim.duration, 1);
      const fade = 1 - p * p;
      for (const piece of anim.pieces) {
        const dx = piece.vx * dt;
        piece.mesh.position.x += dx;
        piece.frame.position.x += dx;
        piece.mat.opacity = piece.base * fade;
        piece.frameMat.opacity = 0.85 * fade;
      }
      anim.slash.mat.opacity = Math.max(0, 0.95 * (1 - p * 4));
      if (p >= 1) {
        this.disposeThumbnailCut(anim);
        this.thumbnailCutting.delete(anim.mapId);
        this.thumbnailCuts.splice(i, 1);
      }
    }
  }

  /** 回收一次缩略卡切割的碎片与切线（播完/场景清理时调用）。 */
  private disposeThumbnailCut(anim: ThumbnailCutAnim): void {
    for (const piece of anim.pieces) {
      piece.mesh.removeFromParent();
      piece.mesh.geometry.dispose();
      piece.mat.dispose();
      piece.frame.removeFromParent();
      piece.frame.geometry.dispose();
      piece.frameMat.dispose();
    }
    anim.slash.mesh.removeFromParent();
    anim.slash.mesh.geometry.dispose();
    anim.slash.mat.dispose();
  }

  /** 跨场景特效统一清理：缩略卡/切割碎片/全部特效（在黑场掩护下调用）。
   *  缩略条隐藏、卡片引用的录制纹理即将被回收或重建，残留物会指向旧纹理。 */
  private clearScreenEffects(): void {
    this.clearThumbnailEffects();
    for (const anim of this.cutAnims) this.disposeCutAnim(anim);
    this.cutAnims.length = 0;
    this.effects.clear();
  }

  /** 立即清空缩略卡与缩略图放大预览（演示组件重置/卸载时无残留切换）。 */
  clearThumbnails(): void {
    this.invalidateRecordings();
    this.clearThumbnailEffects();
  }

  /** 清掉缩略卡与切割碎片（缩略条整组消失时调用；特效另由 Effects.clear 处理）。 */
  private clearThumbnailEffects(): void {
    for (const ov of this.thumbnailOverlays) this.disposeThumbnailOverlay(ov);
    this.thumbnailOverlays = [];
    this.disposeThumbnailOverlayBackdrop();
    this.thumbnailPlans = [];
    this.thumbnailCutting.clear();
    for (const quad of this.thumbnailQuads.values()) {
      quad.map.removeFromParent();
      quad.frame.removeFromParent();
      quad.map.geometry.dispose();
      quad.map.material.dispose();
      quad.frame.geometry.dispose();
      quad.frame.material.dispose();
    }
    this.thumbnailQuads.clear();
    for (const anim of this.thumbnailCuts) this.disposeThumbnailCut(anim);
    this.thumbnailCuts.length = 0;
  }

  /** 某图当前是否仍有主区槽（含正在退出、尚未移除的槽）。缩略卡在交接
   *  期间据此让位，避免同一张图短暂出现两次。 */
  hasViewportSlot(mapId: string): boolean {
    return this.lastPlans.some((plan) => plan.mapId === mapId);
  }

  /** 某图当前主区槽的矩形（归一化；无槽时 undefined），交接动画取起点/终点用。 */
  viewportSlotRect(mapId: string): ViewportRect | undefined {
    return this.lastPlans.find((plan) => plan.mapId === mapId)?.rect;
  }

  /** 平铺是否开张中（转场在黑场掩护下拆/装平铺时需要知道）。 */
  isTiling(): boolean {
    return this.tiling;
  }

  /** 渲染层是否还有未播完的传送钻入/钻出动画（供关卡层闸门以真实动画进度为准，不靠估算定时器）。 */
  hasActiveTransfers(): boolean {
    return this.transferAnims.size > 0;
  }

  /** 主镜头是否已就位到当前追踪目标（开平铺前等「镜头到位」用：该取景
   *  下直渲与槽视图逐像素一致，模式切换零跳变）。 */
  cameraSettled(): boolean {
    const canvas = this.renderer.domElement;
    return this.rig.primary.settled(canvas.width / Math.max(canvas.height, 1));
  }

  /**
   * 静态求解一组视口请求的最终槽位布局，并把槽位换算成世界排布
   * （docs/multiview-parabox.md 6.6「排布镜像槽位布局」）：
   * - origins：各图视框的世界原点（格，可带小数）——地图按此排布后，直渲
   *   视图与揭示后的平铺槽视图逐像素一致；
   * - frame：等效取景框（世界格坐标）——主镜头以 padding 0 追踪
   *   insetRect(frame, 0.5) 时，1 世界格恰好等于 scale px（见 Camera.fit）。
   */
  solveTiling(
    requests: ViewportRequest[],
    areaOverride?: { x: number; y: number; w: number; h: number },
  ): { frame: Rect; scale: number; origins: Map<string, Vec2> } | null {
    const area = areaOverride ?? this.layoutArea();
    const solved = ViewportLayout.solve(
      requests.map((request) => ({
        key: request.slotKey,
        cells: request.cells,
        order: request.order,
      })),
      area,
    );
    if (!solved) return null;
    const s = solved.scale;
    const origins = new Map<string, Vec2>();
    for (const request of requests) {
      const rect = solved.rects.get(request.slotKey);
      // 槽矩形左边是地图边缘（图内 −0.5），视框原点是 (0,0) 格中心——内移半格；
      // 这样直渲（世界 w ↔ clientX = rect.left + w·s）与平铺槽（录制纹理 UV
      // 含 +0.5 格心约定）对同一世界坐标的投影逐像素一致
      if (rect) origins.set(request.mapId, { x: rect.x / s + 0.5, y: rect.y / s + 0.5 });
    }
    const frame = {
      minX: area.x / s,
      minY: area.y / s,
      maxX: (area.x + area.w) / s,
      maxY: (area.y + area.h) / s,
    };
    // 前后网格中心对齐：黑场走位在公共网格上进行，新排布默认锚在有效区
    // 左上角换算的世界坐标——与旧排布的位置无关，留任角色要长途迁徙。
    // 把整组排布（取景框 + 各图原点）平移到新旧内容并集的中心对齐；整组
    // 同平移保持「排布镜像槽位布局」的逐像素不变式（相对关系不变）
    const before = this.contentCenter();
    if (before) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const request of requests) {
        const origin = origins.get(request.mapId);
        if (!origin) continue;
        minX = Math.min(minX, origin.x);
        minY = Math.min(minY, origin.y);
        maxX = Math.max(maxX, origin.x + request.cells.w - 1);
        maxY = Math.max(maxY, origin.y + request.cells.h - 1);
      }
      if (Number.isFinite(minX)) {
        const dx = before.x - (minX + maxX) / 2;
        const dy = before.y - (minY + maxY) / 2;
        if (dx !== 0 || dy !== 0) {
          frame.minX += dx;
          frame.maxX += dx;
          frame.minY += dy;
          frame.maxY += dy;
          for (const origin of origins.values()) {
            origin.x += dx;
            origin.y += dy;
          }
        }
      }
    }
    return { frame, scale: s, origins };
  }

  /** 当前世界内容的并集中心（旧排布各图占据的格区；停放到远处的图不计——
   *  它不在任何取景内，会把中心带偏）。换地形前调用才有意义（旧图还在）。 */
  private contentCenter(): Vec2 | null {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [mapId, view] of this.mapViews) {
      if (view.origin.x >= PARK_ORIGIN_X) continue;
      const cells = this.mapCells.get(mapId) ?? { w: 1, h: 1 };
      minX = Math.min(minX, view.origin.x);
      minY = Math.min(minY, view.origin.y);
      maxX = Math.max(maxX, view.origin.x + cells.w - 1);
      maxY = Math.max(maxY, view.origin.y + cells.h - 1);
    }
    return Number.isFinite(minX) ? { x: (minX + maxX) / 2, y: (minY + maxY) / 2 } : null;
  }

  /** 把各地图按求解出的世界原点排布（镜像最终槽位布局；scale 归 1）。
   *  黑场掩护下、地形换入后调用（makeMapView 只在构造时落位，需手动同步）。
   *  未入槽的图（Oracle 空间等）停放到远处：直渲阶段镜头再宽也扫不到。 */
  arrangeMaps(origins: ReadonlyMap<string, Vec2>): void {
    devWarn(this.mapViews.size === 0, "arrangeMaps 在没有任何地形时调用");
    let parkX = PARK_ORIGIN_X;
    for (const [mapId, view] of this.mapViews) {
      const parked = !origins.has(mapId);
      const origin = origins.get(mapId) ?? { x: parkX, y: 0 };
      if (parked) parkX += PARK_ORIGIN_GAP;
      view.origin = { ...origin };
      view.scale = 1;
      view.group.position.set(origin.x, 0, origin.y);
      view.group.scale.set(1, 1, 1);
    }
  }

  /**
   * 把在槽地图的世界排布重新镜像到当前槽位布局（转场收拢前调用，见
   *  ui/scene.ts go）：游玩中平铺成员是动态的（地图腾空离席/焦点切换会
   *  重排槽位、改变格宽），而世界排布只在换入时镜像一次——漂移会破坏
   *  收拢反投影（collapseFrame）依赖的「排布镜像槽位」不变式，把角色锚到
   *  错误的网格位置（黑场中长途走位，读作飞场）。
   *  按恒等式 origin = rect/s + 0.5 重排后槽投影 ≡ 直渲投影：地图与实体的
   *  世界坐标同位移，屏幕内容逐像素不变（槽位本身不动）。返回各地图的
   *  位移（舞台角色的逻辑位置按所属图平移用，见 Stage.translateCharsByMap）。
   */
  remirrorToSlots(): Map<string, Vec2> {
    const deltas = new Map<string, Vec2>();
    if (!this.tiling) return deltas;
    const canvas = this.renderer.domElement;
    const w = canvas.width / this.renderer.getPixelRatio();
    const h = canvas.height / this.renderer.getPixelRatio();
    for (const slot of this.layout.targetSlots()) {
      const view = this.mapViews.get(slot.mapId);
      if (!view || slot.scale <= 0) continue;
      // 槽矩形 y 自底向上 → 布局 px（y 自顶向下），与 solveTiling 的 origin 恒等式一致
      const origin = {
        x: (slot.rect.x * w) / slot.scale + 0.5,
        y: ((1 - slot.rect.y - slot.rect.h) * h) / slot.scale + 0.5,
      };
      const delta = { x: origin.x - view.origin.x, y: origin.y - view.origin.y };
      if (Math.abs(delta.x) < 1e-6 && Math.abs(delta.y) < 1e-6) continue;
      deltas.set(slot.mapId, delta);
      view.origin = { ...origin };
      view.group.position.set(origin.x, 0, origin.y);
    }
    // 不在槽的图对直渲相机隐藏（收拢/黑场走位不再出现幽灵地图）——与是否
    // 发生位移无关，每次重镜像都按当前槽位重评（重新入槽的图随之恢复可见）
    this.hideUnslottedFromPrimary();
    if (deltas.size === 0) return deltas;
    this.invalidateRecordings();
    // 场景根实体不随视框组移动：随所属图同步平移（pos 与补间目标同位移，
    // 两端点相同 ⇒ 补间全程屏幕位置不变）
    for (const [id, entry] of this.entities) {
      const delta = deltas.get(this.entityMap.get(id) ?? "");
      if (!delta) continue;
      entry.pos.x += delta.x;
      entry.pos.y += delta.y;
      if (entry.target) {
        entry.target.x += delta.x;
        entry.target.y += delta.y;
      }
    }
    return deltas;
  }

  /** 平铺拆回直渲时的等效取景框（世界格坐标）与格宽（px/格）：按 live 布局
   *  的目标格宽与当前有效屏幕区换算——收拢反投影用它，主镜头格宽与槽格宽
   *  连续，角色尺寸不跳变。非平铺或无槽时为 null。 */
  collapseFrame(): { frame: Rect; scale: number } | null {
    const s = this.layout.targetScale();
    if (s === null || s <= 0) return null;
    const area = this.layoutArea();
    return {
      frame: {
        minX: area.x / s,
        minY: area.y / s,
        maxX: (area.x + area.w) / s,
        maxY: (area.y + area.h) / s,
      },
      scale: s,
    };
  }

  /** 平铺无缝收拢为直渲（黑场之外的收拢，如终末之诗开场）：等效取景框在
   *  拆平铺之前取出（endTiling 会清掉布局），调用方随后按它重锚角色。
   *  非平铺时为 null。 */
  collapseTiling(): { frame: Rect; scale: number } | null {
    if (!this.tiling) return null;
    const cf = this.collapseFrame();
    this.endTiling();
    return cf;
  }

  /** 屏幕（client）位置按等效取景框反投影到世界格坐标（收拢用；世界排布
   *  镜像槽位布局时逐像素精确，不像 screenToWorld 那样受全画布取景影响）。 */
  screenToWorldFrame(point: { x: number; y: number }, frame: Rect, scale: number): Vec2 {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const area = this.layoutArea();
    return {
      x: frame.minX + (point.x - rect.left - area.x) / scale,
      y: frame.minY + (point.y - rect.top - area.y) / scale,
    };
  }

  /** 各地图（指定 id 集合）在世界里占据的格区并集（镜头整带取景用）；
   *  尚未放置任何相关地形时为 undefined。 */
  stripBounds(mapIds: string[]): Rect | undefined {
    let out: Rect | undefined;
    for (const mapId of mapIds) {
      const view = this.mapViews.get(mapId);
      if (!view) continue;
      const cells = this.mapCells.get(mapId) ?? { w: 1, h: 1 };
      const rect: Rect = {
        minX: view.origin.x,
        minY: view.origin.y,
        maxX: view.origin.x + cells.w - 1,
        maxY: view.origin.y + cells.h - 1,
      };
      out = out
        ? {
            minX: Math.min(out.minX, rect.minX),
            minY: Math.min(out.minY, rect.minY),
            maxX: Math.max(out.maxX, rect.maxX),
            maxY: Math.max(out.maxY, rect.maxY),
          }
        : rect;
    }
    return out;
  }

  /** 平铺中各实体的屏幕（client）位置：经所属槽的方案换算；不在任何槽
   *  录制范围内的实体（图间空隙）跳过——它们本就不可见，无需保持连续。 */
  entityScreenPositions(ids: string[]): Map<string, { x: number; y: number }> {
    const out = new Map<string, { x: number; y: number }>();
    if (!this.tiling) return out;
    for (const id of ids) {
      const mapId = this.entityMap.get(id);
      const pos = this.entityPosition(id);
      const view = mapId ? this.mapViews.get(mapId) : undefined;
      const cells = mapId ? this.mapCells.get(mapId) : undefined;
      if (!mapId || !pos || !view || !cells) continue;
      if (!this.lastPlans.some((p) => p.mapId === mapId)) continue;
      const local = {
        x: (pos.x - view.origin.x) / view.scale,
        y: (pos.y - view.origin.y) / view.scale,
      };
      if (local.x < -0.5 || local.x > cells.w - 0.5 || local.y < -0.5 || local.y > cells.h - 0.5)
        continue;
      out.set(id, this.cellToScreen(local, mapId));
    }
    return out;
  }

  /** 屏幕（client）位置反投影到世界格坐标（缺省主镜头当前视野；可指定视野
   *  ——平铺拆回直渲时按「揭示后的最终取景」反投影，角色在最终平铺排列中
   *  的实际屏幕位置就近匹配新场景网格，黑场中连续走位、揭示时精确对齐）。 */
  screenToWorld(point: { x: number; y: number }, view?: Rect): Vec2 {
    const canvas = this.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const w = canvas.width / this.renderer.getPixelRatio();
    const h = canvas.height / this.renderer.getPixelRatio();
    const v = view ?? this.rig.viewRect(w, h);
    // 相机 up=(0,0,-1)：屏幕上沿对应世界 minY（世界 +y 朝屏幕下方，
    // 与 project()/cellToScreen 的约定一致）
    return {
      x: v.minX + ((point.x - rect.left) / Math.max(w, 1)) * (v.maxX - v.minX),
      y: v.minY + ((point.y - rect.top) / Math.max(h, 1)) * (v.maxY - v.minY),
    };
  }

  /** 世界坐标 → 屏幕（client）位置（直渲主镜头投影；衔接点锚点捕获用，
   *  与 screenToWorld 互为反投影）。 */
  worldToScreen(point: Vec2): { x: number; y: number } {
    const canvas = this.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const w = canvas.width / this.renderer.getPixelRatio();
    const h = canvas.height / this.renderer.getPixelRatio();
    const p = this.rig.project(point, w, h);
    return { x: rect.left + p.x, y: rect.top + p.y };
  }

  /** 屏幕（client）位置反投影到槽内世界坐标（平铺开张后角色重锚用；
   *  该图不在任何槽内时返回 null——图间空隙本就不可见，无需保持连续）。 */
  screenToWorldSlot(point: { x: number; y: number }, mapId: string): Vec2 | null {
    const plan = this.lastPlans.find((p) => p.mapId === mapId);
    const cells = this.mapCells.get(mapId);
    const view = this.mapViews.get(mapId);
    if (!plan || !cells || !view) return null;
    const canvas = this.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const w = canvas.width / this.renderer.getPixelRatio();
    const h = canvas.height / this.renderer.getPixelRatio();
    // cellToScreen 的逆变换（槽矩形 y 自底向上；图内 y 自顶向下）
    const u = ((point.x - rect.left) / w - plan.rect.x) / plan.rect.w;
    const v = ((point.y - rect.top) / h - (1 - plan.rect.y - plan.rect.h)) / plan.rect.h;
    return localToWorld(view, { x: u * cells.w - 0.5, y: v * cells.h - 0.5 });
  }

  /** 实体所属地图（平铺重锚用）。 */
  mapOf(id: string): string | undefined {
    return this.entityMap.get(id);
  }

  /** 不在槽的图对直渲相机隐藏：游玩中被腾空离席的图停在原世界位置，收拢/
   *  黑场走位的直渲里（主相机渲染所有 layer）会成为幽灵地图叠加。录制相机
   *  各用自己的 layer，parabox 观测窗的实时纹理不受影响；layer 0 是场景
   *  默认层（星空/黑场/未分派实体），永不隐藏。 */
  private hideUnslottedFromPrimary(): void {
    const slotted = new Set(this.layout.targetSlots().map((slot) => slot.mapId));
    for (const mapId of this.mapViews.keys()) {
      const layer = this.mapLayers.get(mapId);
      if (!layer) continue;
      this.rig.setLayerVisible(layer, slotted.has(mapId));
    }
  }

  /** 全部地图内容对直渲相机隐藏（终末之诗落幕：角色与镜头平移回选关岛旁时，
   *  留在原地的关卡地形不会闪回画面）。exceptEntityIds 中的实体（场上角色）
   *  转回默认 layer 0，保持常亮可见。 */
  hideAllMaps(exceptEntityIds: readonly string[] = []): void {
    for (const mapId of this.mapViews.keys()) {
      const layer = this.mapLayers.get(mapId);
      if (layer) this.rig.setLayerVisible(layer, false);
    }
    for (const id of exceptEntityIds) {
      const mesh = this.entities.get(id)?.object;
      mesh?.traverse((obj) => obj.layers.set(0));
    }
  }

  /** 结束平铺：退回直渲，清掉槽四边形、缩略卡/切割碎片与钻箱叠加层
   *  （黑场掩护下调用）。 */
  private endTiling(): void {
    this.tiling = false;
    this.hideUnslottedFromPrimary();
    this.layout.clear();
    this.lastPlans = [];
    this.clearThumbnailEffects();
    for (const anim of this.diveAnims) this.disposeDiveQuad(anim);
    this.diveAnims.length = 0;
    this.diveZooms.clear();
    for (const [key, quad] of [...this.quads]) {
      quad.removeFromParent();
      quad.geometry.dispose();
      quad.material.dispose();
      this.quads.delete(key);
    }
    this.rig.arrange([{ x: 0, y: 0, w: 1, h: 1 }]);
    this.rig.direct(0, null);
  }

  /** 地图视框（只读；平铺取景需要图内坐标 → 世界坐标的变换）。 */
  mapView(mapId: string): MapView | undefined {
    return this.mapViews.get(mapId);
  }

  /** 把临时视觉对象挂到地图视框下：随图变换/平铺录制，layer 与图一致。 */
  attachToMap(object: THREE.Object3D, mapId: string): boolean {
    const view = this.mapViews.get(mapId);
    if (!view) return false;
    const layer = this.layerOf(mapId);
    object.traverse((child) => child.layers.set(layer));
    view.group.add(object);
    return true;
  }

  /** 图内坐标 → 世界坐标（界面层把状态位置换算成世界坐标用）。 */
  mapToWorld(position: Vec2, mapId?: string): Vec2 {
    return this.worldPos(position, mapId);
  }

  /** 某图内一格的屏幕位置（DOM 投影用）。平铺时经槽方案换算（录制纹理的
   *  UV → 槽矩形），直渲时走主镜头投影。 */
  cellToScreen(position: Vec2, mapId?: string): { x: number; y: number } {
    const canvas = this.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const w = canvas.width / this.renderer.getPixelRatio();
    const h = canvas.height / this.renderer.getPixelRatio();
    if (this.tiling) {
      const id = mapId ?? this.defaultMapId;
      const plan = this.lastPlans.find((p) => p.mapId === id);
      const cells = this.mapCells.get(id);
      if (plan && cells) {
        const u = (position.x + 0.5) / cells.w;
        const v = (position.y + 0.5) / cells.h;
        return {
          x: rect.left + (plan.rect.x + u * plan.rect.w) * w,
          // 槽矩形 y 自底向上；图内 y 自顶向下
          y: rect.top + (1 - plan.rect.y - plan.rect.h + v * plan.rect.h) * h,
        };
      }
    }
    const point = this.rig.project(this.worldPos(position, mapId), w, h);
    return { x: rect.left + point.x, y: rect.top + point.y };
  }

  /** 解析 mapId 对应的视框：未指名或找不到时回落到缺省视框（指名却找不到
   *  属于契约破坏——机关会挂错图，dev 报出）。 */
  private mapViewFor(mapId?: string): MapView | undefined {
    const named = mapId !== undefined ? this.mapViews.get(mapId) : undefined;
    devWarn(mapId !== undefined && !named, `找不到地图 ${mapId} 的视框，回落到缺省视框`);
    return named ?? this.mapViews.get(this.defaultMapId) ?? this.mapViews.values().next().value;
  }

  /** 图内坐标 → 世界坐标（实体挂在场景根，需手动过视框变换）。 */
  private worldPos(position: Vec2, mapId?: string): Vec2 {
    const view = this.mapViewFor(mapId);
    return view ? localToWorld(view, position) : position;
  }

  /** 取（或建）某视框下的机关子组：flagsGroups / conveyorGroups 通用。 */
  private deviceGroup(store: Map<string, THREE.Group>, mapId?: string): THREE.Group {
    const view = this.mapViewFor(mapId);
    const key = view?.mapId ?? this.defaultMapId;
    let group = store.get(key);
    if (!group) {
      group = new THREE.Group();
      (view?.group ?? this.scene).add(group);
      store.set(key, group);
    }
    this.layersDirty = true;
    return group;
  }

  /** 设置实体位移补间的最大速度（格/秒；传 null 恢复默认不限速指数趋近）。 */
  setEntitySpeedLimit(cellsPerSecond: number | null): void {
    this.entitySpeedLimit = cellsPerSecond;
  }

  /** 镜头追踪目标（矩形提供者），见 camera.ts。 */
  setCameraTarget(target: () => Rect, immediate = false): void {
    this.rig.primary.setTarget(target, immediate, this.aspect());
  }

  private aspect(): number {
    const { width, height } = this.renderer.domElement;
    return width / Math.max(height, 1);
  }

  /** 当前镜头视野覆盖的世界矩形（黑场遮罩跟随用）。 */
  currentViewRect(): Rect {
    const canvas = this.renderer.domElement;
    return this.rig.viewRect(
      canvas.width / this.renderer.getPixelRatio(),
      canvas.height / this.renderer.getPixelRatio(),
    );
  }

  /** 镜头就位到给定矩形后的视野（转场编排预先确定「画面外」：揭示完成时超出它的角色不可见）。 */
  previewViewRect(target: Rect): Rect {
    return this.rig.primary.previewRect(target, this.aspect());
  }

  /** 每帧渲染后回调（界面层用它让 DOM 与镜头严格同步）。 */
  addFrameListener(callback: () => void): void {
    if (!this.frameListeners.has(callback)) this.frameListeners.set(callback, { failures: 0, tripped: false });
  }

  /** 主相机当前内部视野（有限性检查用）。 */
  cameraViewSnapshot(): { cx: number; cy: number; h: number } {
    return this.rig.primary.viewSnapshot();
  }

  /** 主相机视野 NaN 恢复（先清定向视野再以追踪目标立即重建）：返回是否执行了恢复。 */
  recoverCameraView(): boolean {
    return this.rig.primary.recoverFiniteView(this.aspect());
  }

  /** 主循环健康快照（自检心跳与异常计数用）。 */
  healthLoopSnapshot(): { beat: number; errorStreak: number; paused: boolean; blackout: number } {
    return { beat: this.loopBeat, errorStreak: this.loopErrorStreak, paused: this.paused, blackout: this.blackout.value() };
  }

  /** 主循环心跳停滞/停排后的 L1 重启尝试（保留游戏主动暂停状态，不强行解除暂停）。 */
  kickAnimationLoop(): void {
    if (this.disposed || this.paused) return;
    this.loopErrorStreak = 0;
    this.renderer.setAnimationLoop(null);
    this.renderer.setAnimationLoop(this.animationLoop);
  }

  removeFrameListener(callback: () => void): void {
    this.frameListeners.delete(callback);
  }

  // ---------- 实体 ----------

  /** 角色颜色（目标圆环按绑定角色分段用）。 */
  playerColor(id: string): number {
    return this.playerColors.get(id) ?? FLAG_COLOR;
  }

  /** 添加常驻角色（存在则不动，避免可见瞬移）；color 缺省按加入顺序从配色表取。 */
  addPlayer(id: string, position: Vec2, color?: number): void {
    this.invalidateRecordings();
    if (this.entities.has(id)) return;
    const playerColor =
      color ?? this.playerColors.get(id) ?? PLAYER_COLORS[this.playerColors.size % PLAYER_COLORS.length];
    this.playerColors.set(id, playerColor);
    // 结构：root 定位/补间 → tilt 放平到地面 → squash 挤压拉伸 → facing 朝向/镜像
    // scale.x = -1 会翻转绕序，角色相关材质都需要双面渲染
    const doubleSided = (c: number, opacity = 1) =>
      new THREE.MeshBasicMaterial({
        color: c,
        side: THREE.DoubleSide,
        transparent: opacity < 1,
        opacity,
      });
    const body = new THREE.Mesh(PLAYER_BODY_GEOMETRY, doubleSided(playerColor));
    const shine = new THREE.Mesh(SHINE_GEOMETRY, doubleSided(0xffffff, 0.45));
    shine.position.z = 0.006;
    shine.visible = false;

    const eyeWhites: THREE.Mesh[] = [];
    const pupils: THREE.Mesh[] = [];
    const eyes = new THREE.Group();
    eyes.position.set(0, 0.12, 0.01); // 中间偏上
    for (const side of [-1, 1]) {
      const white = new THREE.Mesh(EYE_GEOMETRY, doubleSided(EYE_COLOR));
      white.position.set(side * 0.135, 0, 0);
      const pupil = new THREE.Mesh(PUPIL_GEOMETRY, doubleSided(PUPIL_COLOR));
      pupil.position.z = 0.005;
      white.add(pupil);
      eyeWhites.push(white);
      pupils.push(pupil);
      eyes.add(white);
    }

    const facing = new THREE.Group();
    facing.add(body, shine, eyes);

    const squash = new THREE.Group();
    squash.add(facing);
    const tilt = new THREE.Group();
    tilt.rotation.x = -Math.PI / 2;
    tilt.add(squash);
    const root = new THREE.Group();
    root.add(tilt);
    // 角色高于黑场遮罩，场景变暗时保持常亮（见 blackout.ts）
    root.position.set(position.x, LAYER.player, position.y);
    this.entities.set(id, { object: root, kind: "player", pos: { x: position.x, y: position.y } });
    this.facingGroups.set(id, facing);
    this.playerRigs.set(id, {
      squash,
      facing,
      body,
      eyes,
      eyeWhites,
      pupils,
      shine,
      shinePhase: Math.random() * SHINE_PERIOD,
      look: { x: 0, y: 0 },
      lookTarget: { x: 0, y: 0 },
      lastLookSet: 0,
      nextGlance: 0,
      squeeze: null,
      nextBlink: 1.5 + Math.random() * 3,
      blinkT: -1,
      eyeOverride: false,
      eyeOpen: 1,
      eyeOpenTarget: 1,
    });
    this.scene.add(root);
  }

  /**
   * 眼睛开合覆盖（开场「睁眼」，见 ui/opening.ts）：0 = 闭合，1 = 全开，
   * 开度在 tick 中平滑趋近；传 null 交还日常眨眼。immediate 立即就位
   * （启动直落用：首帧前闭合并 stay，避免可见的闭眼动作）。
   */
  setEyeOpen(id: string, open: number | null, immediate = false): void {
    const rig = this.playerRigs.get(id);
    if (!rig) return;
    if (open === null) {
      rig.eyeOverride = false;
      rig.eyeOpen = rig.eyeOpenTarget = 1;
      for (const white of rig.eyeWhites) white.scale.y = 1;
      return;
    }
    rig.eyeOverride = true;
    rig.eyeOpenTarget = open;
    if (immediate) {
      rig.eyeOpen = open;
      for (const white of rig.eyeWhites) white.scale.y = Math.max(open, 0.02);
    }
  }

  /**
   * 角色身体（眼睛除外）的显隐（开场：眼睛先在黑暗中睁开，身体随后亮起）。
   * 显示时身体从透明 0 待命——淡入由调用方经 effects.fade(playerBody) 驱动。
   */
  setPlayerBodyHidden(id: string, hidden: boolean): void {
    const rig = this.playerRigs.get(id);
    if (!rig) return;
    const mat = rig.body.material as THREE.MeshBasicMaterial;
    if (hidden) {
      rig.body.visible = false;
    } else {
      mat.transparent = true;
      mat.opacity = 0;
      rig.body.visible = true;
    }
  }

  /** 角色身体网格（开场身体淡入的目标，见 ui/opening.ts）。 */
  playerBody(id: string): THREE.Object3D | undefined {
    return this.playerRigs.get(id)?.body;
  }

  /**
   * 脚本化注视方向（开场「张望」，见 ui/opening.ts）：方向内部归一化，
   * 零向量回中（正视前方）。注视缓动与日常同一套（tilt 系：x 东、y 北）。
   */
  lookToward(id: string, dx: number, dy: number): void {
    const rig = this.playerRigs.get(id);
    if (!rig) return;
    if (Math.hypot(dx, dy) < 1e-6) rig.lookTarget = { x: 0, y: 0 };
    else this.setLook(rig, dx, dy);
    rig.lastLookSet = this.clock.elapsedTime;
  }

  /** 移除不在保留列表中的角色（启动直落就位用，画面尚未呈现）。 */
  removePlayersExcept(keep: ReadonlySet<string>): void {
    this.invalidateRecordings();
    for (const id of [...this.entities.keys()]) {
      if (this.playerRigs.has(id) && !keep.has(id)) this.removePlayer(id);
    }
  }

  /** 立即移除单个角色（角色走出画面后调用；几何体是共享的模块级常量，只销毁材质）。 */
  removePlayer(id: string): void {
    this.invalidateRecordings();
    const mesh = this.entities.get(id)?.object;
    if (!mesh || !this.playerRigs.has(id)) return;
    this.scene.remove(mesh);
    mesh.traverse((obj) => {
      ((obj as THREE.Mesh).material as THREE.Material | undefined)?.dispose?.();
    });
    this.entities.delete(id);
    this.playerRigs.delete(id);
    this.facingGroups.delete(id);
    this.playerColors.delete(id);
    this.orientations.delete(id);
    this.entityMap.delete(id);
  }

  /** 复用同一渲染器切换全新演示场景前调用：清掉上一场景全部角色、动态物体、
   *  传送/钻箱/切割特效与残留映射，保留 WebGL 上下文、地形池与着色器程序缓存。 */
  resetForReuse(): void {
    this.invalidateRecordings();
    for (const id of [...this.transferAnims.keys()]) this.cancelTransfer(id);
    this.removePlayersExcept(new Set());
    this.clearLevelObjects();
    this.entityMap.clear();
    this.playerColors.clear();
    this.orientations.clear();
    this.facingGroups.clear();
    this.clearScreenEffects();
    this.setViewportRequests([]);
    this.setPaused(false);
  }

  /**
   * 改实体 id（换角色的新旧实例同时在场用：旧实例改名让位，新实例以原 id
   * 立即进场，走位并发）。所有按 id 键控的状态一并换键，画面无任何变化。
   */
  renameEntity(from: string, to: string): void {
    if (from === to || !this.entities.has(from)) return;
    const rekey = <V>(map: Map<string, V>) => {
      const value = map.get(from);
      if (value === undefined) return;
      map.delete(from);
      map.set(to, value);
    };
    rekey(this.entities);
    rekey(this.facingGroups);
    rekey(this.playerRigs);
    rekey(this.orientations);
    rekey(this.playerColors);
    rekey(this.entityMap);
  }

  /** 实体当前应用的朝向/镜像（未同步过的角色视为不旋转不镜像）。 */
  orientationOf(id: string): Orientation | undefined {
    return this.orientations.get(id);
  }

  /** 应用朝向/镜像：facing 组变换 + 镜像特征（眼睛反色、扫过身体的反光条）。
   *  parabox/clone 的观测窗呈现内图在外的朝向，按容器朝向的逆变换旋正/镜像。 */
  setOrientation(id: string, orientation: Orientation): void {
    this.invalidateRecordings();
    this.orientations.set(id, orientation);
    const facing = this.facingGroups.get(id);
    if (facing) setFacing(facing, orientation);
    const parabox = this.paraboxRigs.get(id);
    if (parabox) setFacing(parabox.rig.facing, inverseOrientation(orientation));
    const rig = this.playerRigs.get(id);
    if (!rig) return;
    rig.shine.visible = orientation.mirrored;
    // 镜像角色是「镜中的另一个角色」：眼睛反色（深色眼白 + 亮色瞳孔）
    const eyeColor = orientation.mirrored ? PUPIL_COLOR : EYE_COLOR;
    const pupilColor = orientation.mirrored ? EYE_COLOR : PUPIL_COLOR;
    for (const white of rig.eyeWhites) {
      (white.material as THREE.MeshBasicMaterial).color.set(eyeColor);
    }
    for (const pupil of rig.pupils) {
      (pupil.material as THREE.MeshBasicMaterial).color.set(pupilColor);
    }
  }

  /** 确保箱子实体存在（不存在则创建在指定格；已存在则不动，避免可见瞬移）。
   *  color：区分色（与绑定目标圆环同色），缺省中性灰蓝。 */
  ensureBox(id: string, position: Vec2, color?: number): void {
    this.invalidateRecordings();
    const existing = this.entities.get(id);
    // 跨关同名但类型不同（如上一关 parabox q、下一关普通箱 q）：旧对象必须移除重建
    if (existing && existing.kind !== "box") this.removeNonPlayerEntity(id);
    else if (existing) return;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.7, 0.7),
      new THREE.MeshBasicMaterial({ color: color ?? BOX_COLOR, transparent: true }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(position.x, LAYER.movable, position.y);
    this.entities.set(id, { object: mesh, kind: "box", pos: { x: position.x, y: position.y } });
    this.scene.add(mesh);
  }

  /** 清理所有关卡动态/静态物体（箱子/钥匙/parabox/旗帜/传送带/传送门/机关），
   *  保留常驻角色（终末之诗卸载迷你演出岛时用）。 */
  clearLevelObjects(): void {
    this.invalidateRecordings();
    this.mapFades = [];
    this.removeBoxesExcept(new Set());
    for (const group of this.flagsGroups.values()) disposeGroup(group);
    this.flagsGroups.clear();
    for (const group of this.conveyorGroups.values()) disposeGroup(group);
    this.conveyorGroups.clear();
    this.conveyorBelts = [];
    for (const group of this.portalGroups.values()) disposeGroup(group);
    this.portalGroups.clear();
    this.portalMarks = [];
    this.sourceLamps.clear();
    this.signalStrips.clear();
    for (const group of this.deviceGroups.values()) disposeGroup(group);
    this.deviceGroups.clear();
    this.doorRigs.clear();
    this.plateRigs.clear();
    this.switchRigs.clear();
    this.lampRigs.clear();
    this.keyholeRigs.clear();
  }

  /** 控制单张地图对直渲主相机的可见性（不影响 parabox 独立录制相机）。 */
  setMapPrimaryVisible(mapId: string, visible: boolean): void {
    const layer = this.mapLayers.get(mapId);
    if (layer !== undefined) this.rig.setLayerVisible(layer, visible);
  }

  /** 直渲下单图平滑淡出：目标图内所有材质渐变至透明，结束后对主相机隐藏其 layer。 */
  fadeOutMap(mapId: string, durationMs = 500): void {
    const view = this.mapViews.get(mapId);
    if (!view) return;
    if (this.mapFades.some((f) => f.mapId === mapId)) return;
    const materials: THREE.Material[] = [];
    const seen = new Set<THREE.Material>();
    view.group.traverse((obj) => {
      const mat = (obj as THREE.Mesh).material;
      if (!mat) return;
      const list = Array.isArray(mat) ? mat : [mat];
      for (const m of list) {
        if (seen.has(m)) continue;
        seen.add(m);
        m.transparent = true;
        materials.push(m);
      }
    });
    this.mapFades.push({
      mapId,
      elapsed: 0,
      duration: Math.max(durationMs / 1000, 0.01),
      materials,
    });
  }

  private tickMapFades(dt: number): void {
    if (this.mapFades.length === 0) return;
    this.mapFades = this.mapFades.filter((fade) => {
      fade.elapsed += dt;
      const progress = Math.min(1, fade.elapsed / fade.duration);
      const opacity = 1 - progress;
      for (const m of fade.materials) m.opacity = opacity;
      if (progress >= 1) {
        const layer = this.mapLayers.get(fade.mapId);
        if (layer !== undefined) this.rig.setLayerVisible(layer, false);
        return false;
      }
      return true;
    });
  }

  /** 移除单个非角色动态实体（普通箱/钥匙/悖论箱/克隆）并释放其网格资源。 */
  private removeNonPlayerEntity(id: string): void {
    const entry = this.entities.get(id);
    if (!entry || this.playerRigs.has(id)) return;
    this.invalidateRecordings();
    this.scene.remove(entry.object);
    entry.object.traverse((obj) => {
      (obj as THREE.Mesh).geometry?.dispose();
      const mat = (obj as THREE.Mesh).material as THREE.Material | undefined;
      mat?.dispose?.();
    });
    this.entities.delete(id);
    this.paraboxRigs.delete(id);
    this.cloneSpecs?.delete(id);
    this.degradedClones?.delete(id);
    this.orientations?.delete(id);
  }

  /** 移除不在保留列表中的箱子/钥匙/parabox（角色常驻不由这里移除；黑场掩护下调用）。 */
  removeBoxesExcept(keep: ReadonlySet<string>): void {
    this.invalidateRecordings();
    for (const id of [...this.entities.keys()]) {
      if (this.playerRigs.has(id) || keep.has(id)) continue;
      this.removeNonPlayerEntity(id);
    }
  }

  /**
   * 重建箱子层（黑场掩护下调用）：移除不在清单中的、补齐缺失的；
   * 同 id 箱子（连跳时从上一关保留）重着色为新配色并瞬时就位——
   * 箱子应随地图一起亮起，相对地图位置不变，不能可见地滑向新位置或沿用旧配色。
   * position 为图内坐标，按 mapId 过视框变换落到世界。
   */
  setBoxes(boxes: { id: string; position: Vec2; color?: number; mapId?: string }[]): void {
    this.invalidateRecordings();
    this.removeBoxesExcept(new Set(boxes.map((box) => box.id)));
    for (const box of boxes) {
      const position = this.worldPos(box.position, box.mapId);
      this.ensureBox(box.id, position, box.color);
      const mesh = this.entities.get(box.id)?.object;
      if (!mesh || !(mesh as THREE.Mesh).isMesh) continue;
      ((mesh as THREE.Mesh).material as THREE.MeshBasicMaterial).color.set(box.color ?? BOX_COLOR);
      this.teleportEntity(box.id, position);
    }
  }

  /** 重建传送带视觉：带面按出口方向定向（转角带按入口加转弯环），滚动动画在渲染循环中统一推进。
   *  position 为图内坐标，按 mapId 挂到对应视框下；传送链不跨图（寻址键带所属视框）。 */
  setConveyors(conveyors: { position: Vec2; entrance: Direction; exit: Direction; mapId?: string }[]): void {
    this.invalidateRecordings();
    for (const group of this.conveyorGroups.values()) disposeGroup(group);
    this.conveyorGroups.clear();
    this.conveyorBelts = [];
    const items = conveyors.map((c) => ({
      ...c,
      map: this.mapViewFor(c.mapId)?.mapId ?? this.defaultMapId,
    }));
    const keyOf = (c: { map: string; position: Vec2 }) => `${c.map}:${c.position.x},${c.position.y}`;
    const at = new Map(items.map((c) => [keyOf(c), c]));
    const lengthOf = (c: { entrance: Direction; exit: Direction }) =>
      c.entrance !== opposite(c.exit) ? CONVEYOR_CORNER_PATH : 1;
    const continuing = (
      c: { map: string; position: Vec2; entrance: Direction; exit: Direction },
      direction: Direction,
      match: (other: { entrance: Direction; exit: Direction }) => boolean,
    ) => {
      const delta = DIRECTION_DELTAS[direction];
      const other = at.get(`${c.map}:${c.position.x + delta.x},${c.position.y + delta.y}`);
      return other && match(other) ? other : undefined;
    };
    const upstream = (c: { map: string; position: Vec2; entrance: Direction; exit: Direction }) =>
      continuing(c, c.entrance, (other) => other.exit === opposite(c.entrance));
    const downstream = (c: { map: string; position: Vec2; entrance: Direction; exit: Direction }) =>
      continuing(c, c.exit, (other) => other.entrance === opposite(c.exit));
    // 沿传送链累计路径长度 S（转角路径约 0.86 格 < 1 格周期）：条纹相位取 −S，
    // 全链条的人字严格保持 1/3 格均匀间距，转角出口与下游带的衔接不错位
    const chainStart = new Map<string, number>();
    for (const c of items) {
      if (chainStart.has(keyOf(c))) continue;
      let head = c;
      const seen = new Set<string>([keyOf(c)]);
      for (;;) {
        const up = upstream(head);
        if (!up || chainStart.has(keyOf(up)) || seen.has(keyOf(up))) break;
        seen.add(keyOf(up));
        head = up;
      }
      let s = 0;
      let cur: (typeof items)[number] | undefined = head;
      if (chainStart.has(keyOf(head))) {
        s = chainStart.get(keyOf(head))! + lengthOf(head);
        cur = downstream(head);
      }
      while (cur && !chainStart.has(keyOf(cur))) {
        chainStart.set(keyOf(cur), s);
        s += lengthOf(cur);
        cur = downstream(cur);
      }
    }
    for (const conveyor of items) {
      const made = makeConveyor(conveyor.entrance, conveyor.exit);
      const delta = DIRECTION_DELTAS[conveyor.exit];
      // 局部 +x 旋转到出口方向（视框局部 z 即格子 y）
      made.group.rotation.y = Math.atan2(-delta.y, delta.x);
      made.group.position.set(conveyor.position.x, 0, conveyor.position.y);
      // 端头衔接：上游/下游仍是接续的传送带时条纹连续滚过；到头的端点
      // 条纹淡入淡出（不再突兀地消失/出现）
      const fadeIn = !upstream(conveyor);
      const fadeOut = !downstream(conveyor);
      const phase = ((-chainStart.get(keyOf(conveyor))!) % 1 + 1) % 1;
      for (const stripe of made.stripes) {
        stripe.userData.fadeIn = fadeIn;
        stripe.userData.fadeOut = fadeOut;
        stripe.userData.phase = phase;
        stripe.userData.mapId = conveyor.mapId;
      }
      this.conveyorBelts.push(...made.stripes);
      this.deviceGroup(this.conveyorGroups, conveyor.mapId).add(made.group);
    }
  }

  /** 重建传送门视觉：不做格内造型，只有边标记——每个端点在表面与工作格之间
   *  画一条同色光缝；一对一种颜色，颜色即传送门对的身份标识。
   *  position 为图内坐标，按 mapId 挂到对应视框下。 */
  setPortals(spec: {
    ends?: { id: string; position: Vec2; direction: Direction; color: number; mapId?: string }[];
  }): void {
    this.invalidateRecordings();
    for (const group of this.portalGroups.values()) disposeGroup(group);
    this.portalGroups.clear();
    this.portalMarks = [];
    for (const end of spec.ends ?? []) {
      const made = makePortalFace(end.color);
      const delta = DIRECTION_DELTAS[end.direction];
      // 局部 +x 旋转到端点的外法线方向（光缝贴在表面与工作格之间）
      made.group.rotation.y = Math.atan2(-delta.y, delta.x);
      made.group.position.set(end.position.x, 0, end.position.y);
      this.deviceGroup(this.portalGroups, end.mapId).add(made.group);
      this.portalMarks.push(this.worldPos(end.position, end.mapId));
    }
  }

  /**
   * 传送动画：原体从 from 移向 meshTo（缺省沿传送门方向沉降）边缩没，
   *  分身同时从 ghostFrom（缺省出口标记点外侧）移向 to 边长大——移动与缩放
   *  同时进行（钻进去同时钻出来），结束后原体在 to 就位。
   *  from/to 为图内坐标 + mapId（传送前后的位置）；parabox 进出经 anchor 锚定
   *  观测窗内的映射点（内图坐标 → 箱图内窗面位置，由调用方换算）：进入时原体
   *  移动到窗内落点映射处缩没，离开时分身从窗内原位置映射处长出走到落点（docs 7.3）。
   *  跨图时原体与分身同时挂两端地图的 layer（两份录制里都能看到钻入/钻出）。
   *  echo：本体/克隆同族的其余箱格——同一段动画在那些箱格的窗内对应映射点上
   *  同步复制呈现（本体/克隆是同一个箱子，动画同步；纯视觉，不影响状态）。
   */
  playTransfer(
    id: string,
    from: { position: Vec2; mapId?: string },
    to: { position: Vec2; mapId?: string },
    anchor?: {
      /** 原体缩没的移动终点（parabox 进入：观测窗内落点映射处）；缺省 = from + 传送门方向沉降 */
      mesh?: { position: Vec2; mapId?: string };
      /** 分身钻出的起点（parabox 离开：观测窗内原位置映射处）；缺省 = to − 出口方向沉降 */
      ghost?: { position: Vec2; mapId?: string };
    },
    echo?: { position: Vec2; mapId?: string }[],
    orientations?: TransferOrientationSpec,
  ): void {
    this.invalidateRecordings();
    const entry = this.entities.get(id);
    if (!entry) return;
    const mesh = entry.object;
    this.cancelTransfer(id);
    const fallbackO = this.orientations.get(id) ?? IDENTITY_ORIENTATION;
    const meshSpec = orientations?.mesh ?? { from: fallbackO, to: fallbackO };
    const ghostSpec = orientations?.ghost ?? { from: fallbackO, to: fallbackO };
    const paraboxFacing = this.paraboxRigs.has(id);
    const sourceFacing = this.facingGroups.get(id) ?? this.paraboxRigs.get(id)?.rig.facing;
    const facingPath = sourceFacing ? objectPathFrom(mesh, sourceFacing) : null;
    const fromW = this.worldPos(from.position, from.mapId);
    const toW = this.worldPos(to.position, to.mapId);
    const dirIn = this.portalDirection(fromW, false);
    const dirOut = this.portalDirection(toW, true);
    const meshTo = anchor?.mesh
      ? this.worldPos(anchor.mesh.position, anchor.mesh.mapId)
      : { x: fromW.x + dirIn.x * TRANSFER_SINK, y: fromW.y + dirIn.y * TRANSFER_SINK };
    const ghostFrom = anchor?.ghost
      ? this.worldPos(anchor.ghost.position, anchor.ghost.mapId)
      : { x: toW.x - dirOut.x * TRANSFER_SINK, y: toW.y - dirOut.y * TRANSFER_SINK };
    const ghost = mesh.clone();
    ghost.scale.setScalar(0.001);
    this.scene.add(ghost);
    // 本体/克隆同族箱格上的复制动画（纯视觉）：跟随所属部分（缩没/长出）平移缩放
    const echoes: { obj: THREE.Object3D; ox: number; oy: number; grow: boolean; facing?: THREE.Object3D }[] = [];
    for (const cell of echo ?? []) {
      const eW = this.worldPos(cell.position, cell.mapId);
      const grow = anchor?.ghost !== undefined;
      const base = grow ? ghostFrom : meshTo;
      const start = grow ? ghostFrom : fromW;
      const obj = mesh.clone();
      const echoMask = 1 << this.layerOf(cell.mapId);
      obj.traverse((o) => (o.layers.mask = echoMask));
      obj.position.set(start.x + eW.x - base.x, mesh.position.y, start.y + eW.y - base.y);
      obj.scale.setScalar(grow ? 0.001 : 1);
      this.scene.add(obj);
      echoes.push({ obj, ox: eW.x - base.x, oy: eW.y - base.y, grow, facing: objectAtPath(obj, facingPath) });
    }
    entry.target = { x: toW.x, y: toW.y };
    const toLayer = this.layerOf(to.mapId);
    const fromLayer = this.layerOf(from.mapId);
    const mask = (1 << fromLayer) | (1 << toLayer);
    mesh.traverse((obj) => (obj.layers.mask = mask));
    ghost.traverse((obj) => (obj.layers.mask = mask));
    const meshFacing = objectAtPath(mesh, facingPath);
    const ghostFacing = objectAtPath(ghost, facingPath);
    const startMeshPose = transferFacingPose(meshSpec.from, meshSpec.to, 0, paraboxFacing);
    const startGhostPose = transferFacingPose(ghostSpec.from, ghostSpec.to, 0, paraboxFacing);
    for (const f of [meshFacing, ...echoes.filter((e) => !e.grow).map((e) => e.facing)]) {
      if (!f) continue;
      f.rotation.z = startMeshPose.rotZ;
      f.scale.x = startMeshPose.scaleX;
    }
    for (const f of [ghostFacing, ...echoes.filter((e) => e.grow).map((e) => e.facing)]) {
      if (!f) continue;
      f.rotation.z = startGhostPose.rotZ;
      f.scale.x = startGhostPose.scaleX;
    }
    this.transferAnims.set(id, {
      ghost,
      echoes,
      meshFrom: fromW,
      meshTo,
      ghostFrom,
      ghostTo: toW,
      t: 0,
      fromLayer,
      toLayer,
      meshFromO: meshSpec.from,
      meshToO: meshSpec.to,
      ghostFromO: ghostSpec.from,
      ghostToO: ghostSpec.to,
      paraboxFacing,
      meshFacing,
      ghostFacing,
    });
  }

  /** 最近的传送门标记点给出的钻入/钻出方向（取轴向）；没有标记点时不动。 */
  private portalDirection(point: Vec2, outward: boolean): Vec2 {
    let best: Vec2 | null = null;
    let bestDist = Infinity;
    for (const mark of this.portalMarks) {
      const dist = (mark.x - point.x) ** 2 + (mark.y - point.y) ** 2;
      if (dist < bestDist) {
        bestDist = dist;
        best = mark;
      }
    }
    if (!best) return { x: 0, y: 0 };
    const dx = best.x - point.x;
    const dy = best.y - point.y;
    const axis: Vec2 =
      Math.abs(dx) > Math.abs(dy) ? { x: Math.sign(dx), y: 0 } : { x: 0, y: Math.sign(dy) };
    return outward ? { x: -axis.x, y: -axis.y } : axis;
  }

  /** 连续传送/场景切换：收掉进行中的动画，原体直接落到出口。 */
  private cancelTransfer(id: string): void {
    this.invalidateRecordings();
    const anim = this.transferAnims.get(id);
    if (!anim) return;
    anim.ghost.removeFromParent();
    for (const echo of anim.echoes) echo.obj.removeFromParent();
    const entry = this.entities.get(id);
    if (entry) {
      entry.object.scale.setScalar(1);
      entry.pos = { x: anim.ghostTo.x, y: anim.ghostTo.y };
      entry.object.position.set(anim.ghostTo.x, entry.object.position.y, anim.ghostTo.y);
      entry.object.traverse((obj) => obj.layers.set(anim.toLayer));
    }
    this.transferAnims.delete(id);
    this.setOrientation(id, anim.ghostToO);
  }

  /** 重建目标点圆环：按绑定角色的颜色分段，未绑定的目标为中性色。
   *  position 为图内坐标，按 mapId 挂到对应视框下。 */
  setFlags(flags: { id: string; position: Vec2; colors: number[]; mapId?: string }[]): void {
    this.invalidateRecordings();
    for (const group of this.flagsGroups.values()) disposeGroup(group);
    this.flagsGroups.clear();
    flags.forEach((flag, flagIndex) => {
      // 目标圆环层（装置之上、可动物之下）：被踏板/门压住的目标仍然可见。
      // 同格多目标按声明序微量抬升，避免共面闪烁（segments 同 flag 共享高度）
      const y = LAYER.flag + flagIndex * 0.0004;
      const segments = Math.max(flag.colors.length, 1);
      const seg = (Math.PI * 2) / segments;
      for (let i = 0; i < segments; i++) {
        const arc = new THREE.Mesh(
          new THREE.RingGeometry(0.24, 0.34, 24, 1, Math.PI / 2 - (i + 0.925) * seg, seg * 0.85),
          new THREE.MeshBasicMaterial({ color: flag.colors[i] ?? FLAG_COLOR }),
        );
        arc.rotation.x = -Math.PI / 2;
        arc.position.set(flag.position.x, y, flag.position.y);
        this.deviceGroup(this.flagsGroups, flag.mapId).add(arc);
      }
    });
  }

  /** 重建钥匙实体：配对形状的小图形（见 theme.keyShapeGeometry），随状态移动。
   *  与箱子共用实体表（sync 驱动位移、removeBoxesExcept 统一清理）。 */
  setKeys(keys: { id: string; position: Vec2; shape: KeyShape; color: number; mapId?: string }[]): void {
    this.invalidateRecordings();
    for (const key of keys) {
      const existing = this.entities.get(key.id);
      // 同名跨类型直接重建；同 id 钥匙跨关形状/配色可能变化，也按新声明重建（setKeys 仅换场景时调用）
      if (existing) this.removeNonPlayerEntity(key.id);
      const group = makeKeyMesh(key.shape, key.color);
      const position = this.worldPos(key.position, key.mapId);
      group.position.set(position.x, 0, position.y);
      this.entities.set(key.id, { object: group, kind: "key", pos: { x: position.x, y: position.y } });
      this.setEntityLayer(key.id, this.mapViewFor(key.mapId)?.mapId ?? this.defaultMapId);
      this.scene.add(group);
    }
  }

  /** 重建 parabox/克隆实体：箱面即观测窗（与普通箱子等大、无边框），观测窗贴
   *  目标地图的实时录制纹理（windowMat.map 每帧由渲染循环维护，窗内动画随录制
   *  实时呈现）；克隆整体发白以示区分。与箱子共用实体表（sync 驱动位移、
   *  removeBoxesExcept 清理）。 */
  setParaboxes(
    boxes: {
      id: string;
      position: Vec2;
      target: string;
      clone?: boolean;
      color?: number;
      mapId?: string;
      orientation?: Orientation;
    }[],
  ): void {
    this.invalidateRecordings();
    for (const box of boxes) {
      const expectedKind: EntityKind = box.clone ? "clone" : "parabox";
      const existing = this.entities.get(box.id);
      if (
        existing &&
        (existing.kind !== expectedKind ||
          this.paraboxRigs.get(box.id)?.target !== box.target ||
          this.degradedClones?.has(box.id))
      ) {
        this.removeNonPlayerEntity(box.id);
      }
      if (box.clone) this.cloneSpecs?.set(box.id, { target: box.target, color: box.color });
      else this.cloneSpecs?.delete(box.id);
      if (this.entities.has(box.id)) {
        this.setOrientation(box.id, box.orientation ?? IDENTITY_ORIENTATION);
        continue;
      }
      const rig = makeParabox(box.clone ?? false, box.color);
      const position = this.worldPos(box.position, box.mapId);
      rig.group.position.set(position.x, 0, position.y);
      this.entities.set(box.id, { object: rig.group, kind: expectedKind, pos: { x: position.x, y: position.y } });
      this.paraboxRigs.set(box.id, { rig, target: box.target });
      this.setOrientation(box.id, box.orientation ?? IDENTITY_ORIENTATION);
      this.setEntityLayer(box.id, this.mapViewFor(box.mapId)?.mapId ?? this.defaultMapId);
      this.scene.add(rig.group);
    }
  }

  /** 重建静态机关层（门/压力板/开关/灯/钥匙孔；位置不变、状态由 updateDevices 驱动）。
   *  信号系统（docs/vision.md）：信号源（压力板/开关/钥匙孔）带 signalColor 时在格内
   *  右上角放一粒身份色小灯（亮起/黯淡指示输出状态）；门/灯带 signals 时在身上放
   *  条状指示器（门缝/灯底；且 = 分段串联、或 = 全长度细带并联，逐段/逐条随源亮暗）。 */
  setDevices(spec: {
    doors?: {
      id: string;
      position: Vec2;
      rotation?: number;
      mode?: "any" | "all";
      signals?: { id: string; color: number }[];
      mapId?: string;
    }[];
    plates?: { id: string; position: Vec2; signalColor?: number; mapId?: string }[];
    switches?: { id: string; position: Vec2; signalColor?: number; mapId?: string }[];
    lamps?: {
      id: string;
      position: Vec2;
      mode?: "any" | "all";
      signals?: { id: string; color: number }[];
      mapId?: string;
    }[];
    keyholes?: { id: string; position: Vec2; shape: KeyShape; color: number; signalColor?: number; mapId?: string }[];
  }): void {
    this.invalidateRecordings();
    for (const group of this.deviceGroups.values()) disposeGroup(group);
    this.deviceGroups.clear();
    this.doorRigs.clear();
    this.plateRigs.clear();
    this.switchRigs.clear();
    this.lampRigs.clear();
    this.keyholeRigs.clear();
    this.sourceLamps.clear();
    this.signalStrips.clear();
    const addSourceLamp = (id: string, position: Vec2, color: number | undefined, mapId?: string): void => {
      if (color === undefined) return;
      const rig = makeSourceLamp(color);
      // 格内右上角：物体占格时箱子居中压不到角落
      rig.group.position.set(position.x + 0.4, 0, position.y - 0.4);
      this.deviceGroup(this.deviceGroups, mapId).add(rig.group);
      this.sourceLamps.set(id, { rig, activeT: 0, active: false, mapId });
    };
    for (const door of spec.doors ?? []) {
      const signals = door.signals ?? [];
      const rig = makeDoor(door.rotation ?? 0, door.mode ?? "any", signals.map((s) => s.color));
      rig.group.position.set(door.position.x, 0, door.position.y);
      this.deviceGroup(this.deviceGroups, door.mapId).add(rig.group);
      this.doorRigs.set(door.id, { rig, openT: 0, open: false, mapId: door.mapId });
      if (rig.strip) {
        this.signalStrips.set(door.id, {
          rig: rig.strip,
          signals: signals.map((s) => s.id),
          targets: signals.map(() => false),
          ts: signals.map(() => 0),
          mapId: door.mapId,
        });
      }
    }
    for (const plate of spec.plates ?? []) {
      const made = makePlate();
      made.group.position.set(plate.position.x, 0, plate.position.y);
      this.deviceGroup(this.deviceGroups, plate.mapId).add(made.group);
      this.plateRigs.set(plate.id, { mats: made, activeT: 0, active: false, mapId: plate.mapId });
      addSourceLamp(plate.id, plate.position, plate.signalColor, plate.mapId);
    }
    for (const sw of spec.switches ?? []) {
      const rig = makeSwitch(false);
      rig.group.position.set(sw.position.x, 0, sw.position.y);
      this.deviceGroup(this.deviceGroups, sw.mapId).add(rig.group);
      this.switchRigs.set(sw.id, { rig, on: false });
      addSourceLamp(sw.id, sw.position, sw.signalColor, sw.mapId);
    }
    for (const lamp of spec.lamps ?? []) {
      const signals = lamp.signals ?? [];
      // 灯泡颜色规则：单信号随信号色；多信号聚合（或无信号）用统一暖白
      const bulbColor = signals.length === 1 ? signals[0].color : LAMP_MULTI_COLOR;
      const rig = makeLamp(bulbColor, lamp.mode ?? "any", signals.map((s) => s.color));
      rig.group.position.set(lamp.position.x, 0, lamp.position.y);
      this.deviceGroup(this.deviceGroups, lamp.mapId).add(rig.group);
      this.lampRigs.set(lamp.id, { rig, litT: 0, lit: false, mapId: lamp.mapId });
      if (rig.strip) {
        this.signalStrips.set(lamp.id, {
          rig: rig.strip,
          signals: signals.map((s) => s.id),
          targets: signals.map(() => false),
          ts: signals.map(() => 0),
          mapId: lamp.mapId,
        });
      }
    }
    for (const keyhole of spec.keyholes ?? []) {
      const rig = makeKeyhole(keyhole.shape, keyhole.color);
      rig.group.position.set(keyhole.position.x, 0, keyhole.position.y);
      this.deviceGroup(this.deviceGroups, keyhole.mapId).add(rig.group);
      this.keyholeRigs.set(keyhole.id, {
        rig,
        color: new THREE.Color(keyhole.color),
        activeT: 0,
        active: false,
        mapId: keyhole.mapId,
      });
      addSourceLamp(keyhole.id, keyhole.position, keyhole.signalColor, keyhole.mapId);
    }
  }

  /** 驱动机关的开合/激活状态；snap 时立即就位（黑场掩护下），否则平滑过渡。 */
  updateDevices(
    state: {
      doorsOpen?: ReadonlySet<string>;
      platesActive?: ReadonlySet<string>;
      switchesActive?: ReadonlySet<string>;
      lampsLit?: ReadonlySet<string>;
      keyholesActive?: ReadonlySet<string>;
      /** 当前激活的信号源 id（信号源小灯与条状指示器的亮暗） */
      sourcesActive?: ReadonlySet<string>;
      /** parabox 内图「开口但无法退出」的边（core/queries.sealedEdges；
       *  边缘警戒线逐边显隐；未提供的地图全部隐藏） */
      sealedEdges?: ReadonlyMap<string, ReadonlySet<Direction>>;
    },
    snap = false,
  ): void {
    this.invalidateRecordings();
    for (const [id, door] of this.doorRigs) {
      door.open = state.doorsOpen?.has(id) ?? door.open;
      if (snap) door.openT = door.open ? 1 : 0;
    }
    for (const [id, plate] of this.plateRigs) {
      plate.active = state.platesActive?.has(id) ?? plate.active;
      if (snap) plate.activeT = plate.active ? 1 : 0;
    }
    for (const [id, sw] of this.switchRigs) {
      const on = state.switchesActive?.has(id) ?? sw.on;
      if (on !== sw.on || snap) {
        sw.on = on;
        sw.rig.bladeMat.color.copy(on ? ACCENT : KNOB_OFF);
        if (snap) sw.rig.blade.position.z = on ? BLADE_ON_Z : BLADE_OFF_Z;
        else this.effects.slide(sw.rig.blade, { z: on ? BLADE_ON_Z : BLADE_OFF_Z });
      }
    }
    for (const [id, lamp] of this.lampRigs) {
      lamp.lit = state.lampsLit?.has(id) ?? lamp.lit;
      if (snap) lamp.litT = lamp.lit ? 1 : 0;
    }
    for (const [id, keyhole] of this.keyholeRigs) {
      keyhole.active = state.keyholesActive?.has(id) ?? keyhole.active;
      if (snap) keyhole.activeT = keyhole.active ? 1 : 0;
    }
    for (const [id, lamp] of this.sourceLamps) {
      lamp.active = state.sourcesActive?.has(id) ?? lamp.active;
      if (snap) lamp.activeT = lamp.active ? 1 : 0;
    }
    for (const strip of this.signalStrips.values()) {
      strip.signals.forEach((source, i) => {
        const active = state.sourcesActive?.has(source);
        if (active !== undefined) strip.targets[i] = active;
      });
      if (snap) strip.ts = strip.targets.map((t) => (t ? 1 : 0));
    }
    // 边缘警戒线：开口但出不去的边亮起（随父箱位置/被切动态变化）
    for (const [mapId, sides] of this.mapCordons) {
      const sealed = state.sealedEdges?.get(mapId);
      for (const [direction, side] of sides) {
        side.visible = sealed?.has(direction) ?? false;
      }
    }
  }

  /** 切割视觉：物体裂成两半向两侧分离淡出，伴随一小团粒子烟雾（见 docs/vision.md）。
   *  原实体立即隐藏（状态恢复时由界面层重新置为可见）；delay 用于连锁切割的错拍播放。 */
  playCut(id: string, delay = 0): void {
    this.invalidateRecordings();
    const entry = this.entities.get(id);
    if (!entry || !entry.object.visible) return;
    const mesh = entry.object;
    const pos = entry.pos;
    let color = this.playerColors.get(id) ?? BOX_COLOR;
    if (!this.playerColors.has(id)) {
      mesh.traverse((obj) => {
        const mat = (obj as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
        if (mat?.isMeshBasicMaterial) color = mat.color.getHex();
      });
    }
    mesh.visible = false;
    const layerMask = mesh.layers.mask; // 碎块/烟雾留在原图的录制里
    const pieces: { obj: THREE.Object3D; mat: THREE.MeshBasicMaterial; base: number; vx: number; vy: number }[] = [];
    const halfGeometry = new THREE.PlaneGeometry(0.34, 0.66);
    for (const side of [-1, 1]) {
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide });
      const half = new THREE.Mesh(halfGeometry, mat);
      half.rotation.x = -Math.PI / 2;
      half.position.set(pos.x + side * 0.17, LAYER.player, pos.y);
      half.layers.mask = layerMask;
      this.scene.add(half);
      pieces.push({ obj: half, mat, base: 1, vx: side * 1.4, vy: 0 });
    }
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x8b93b8,
        transparent: true,
        side: THREE.DoubleSide,
      });
      const puff = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.12), mat);
      puff.rotation.x = -Math.PI / 2;
      puff.rotation.z = Math.random() * Math.PI;
      puff.position.set(pos.x, LAYER.player - 0.005, pos.y);
      puff.layers.mask = layerMask;
      this.scene.add(puff);
      const angle = Math.random() * Math.PI * 2;
      const speed = 0.9 + Math.random() * 1.4;
      pieces.push({ obj: puff, mat, base: 0.65, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed });
    }
    this.cutAnims.push({ t: -delay, duration: 0.45, pieces, mapId: this.entityMap.get(id) });
  }

  /** 回收一次切割动画的碎块/烟雾（播完/场景清理时调用）。 */
  private disposeCutAnim(anim: CutAnim): void {
    for (const piece of anim.pieces) {
      piece.obj.removeFromParent();
      (piece.obj as THREE.Mesh).geometry?.dispose();
      piece.mat.dispose();
    }
  }

  /** 显式改变角色的注视方向（移动或挤压时），并重置闲置计时。 */
  private setLook(rig: PlayerRig, dx: number, dy: number): void {
    const length = Math.hypot(dx, dy);
    if (length < 1e-6) return;
    // 只取方向：重置/撤销时位置可能跨多格，不归一化眼睛会飞出身体
    rig.lookTarget = { x: dx / length, y: dy / length };
    rig.lastLookSet = this.clock.elapsedTime;
  }

  /** 状态变化后调用，网格位置会平滑过渡到新状态，朝向/镜像同步更新。
   *  实体位置为图内坐标（Cell），按其 mapId 的视框变换落到世界；
   *  实体的 layer 随所属地图分派（录制只录本图内容）。 */
  sync(state: GameState, options?: { skipPlayers?: boolean }): void {
    this.invalidateRecordings();
    const skipPlayers = options?.skipPlayers ?? false;
    for (const entity of state.entities.values()) {
      if (skipPlayers && entity.type === "player") continue;
      if (entity.type === "clone") this.syncCloneContainer(state, entity.id, entity.mapId, entity.orientation);
      const entry = this.entities.get(entity.id);
      const previous = entry?.target ?? entry?.pos;
      const world = this.worldPos(entity.position, entity.mapId);
      const prevMapId = this.entityMap.get(entity.id);
      const crossMapWithoutAnim = prevMapId !== undefined && prevMapId !== entity.mapId && !this.transferAnims.has(entity.id);
      if (entry) {
        if (crossMapWithoutAnim) {
          // 未由传送动画接管的跨图位置跳变直接落位：跨地图世界原点不同，补间会斜穿画面
          entry.pos = { x: world.x, y: world.y };
          entry.target = undefined;
          entry.object.position.set(world.x, entry.object.position.y, world.y);
        } else {
          entry.target = world;
        }
      }
      // 传送动画期间双 layer 掩码与朝向插值由动画持有，落定后归还目标图/目标朝向
      if (!this.transferAnims.has(entity.id)) {
        this.setEntityLayer(entity.id, entity.mapId);
        this.setOrientation(entity.id, entity.orientation);
      } else {
        this.entityMap.set(entity.id, entity.mapId);
      }
      const rig = this.playerRigs.get(entity.id);
      // 眼睛看向实际移动方向并保持
      if (rig && previous) {
        const dx = world.x - previous.x;
        const dy = world.y - previous.y;
        if (dx !== 0 || dy !== 0) this.setLook(rig, dx, -dy);
      }
    }
  }

  /** 父箱被切时克隆体退化为普通灰蓝箱（撤掉观测窗/白纱，露出实心方箱）；
   *  父箱恢复（撤销）时换回原观测窗克隆外观。位置补间、可见性与所属图保持不变。 */
  private syncCloneContainer(
    state: GameState,
    id: string,
    fallbackMapId: string,
    orientation: Orientation,
  ): void {
    const spec = this.cloneSpecs?.get(id);
    const entry = this.entities.get(id);
    if (!spec || !entry) return;
    const entity = state.entities.get(id);
    if (!entity) return;
    const active = isActiveClone(state, entity);
    const degraded = this.degradedClones?.has(id) ?? false;
    if (active !== degraded) return;
    if (this.transferAnims.has(id)) return;

    const oldObj = entry.object;
    const x = entry.pos.x;
    const z = entry.pos.y;
    this.scene.remove(oldObj);
    if (!active) {
      this.paraboxRigs.delete(id);
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(0.7, 0.7),
        new THREE.MeshBasicMaterial({ color: BOX_COLOR, transparent: true }),
      );
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(x, LAYER.movable, z);
      entry.object = mesh;
      this.degradedClones?.add(id);
    } else {
      const rig = makeParabox(true, spec.color);
      rig.group.position.set(x, 0, z);
      entry.object = rig.group;
      this.paraboxRigs.set(id, { rig, target: spec.target });
      this.degradedClones?.delete(id);
    }
    entry.object.visible = oldObj.visible;
    oldObj.traverse((obj) => {
      (obj as THREE.Mesh).geometry?.dispose();
      const mat = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) for (const m of mat) m.dispose();
      else mat?.dispose();
    });
    this.scene.add(entry.object);
    this.setEntityLayer(id, this.entityMap.get(id) ?? fallbackMapId);
    this.setOrientation(id, orientation);
    this.invalidateRecordings();
  }

  /** 移动被阻挡时的视觉反馈：向挤压方向挤出（缩短/拉长/位移）再弹回。 */
  nudge(id: string, direction: Direction): void {
    this.invalidateRecordings();
    const rig = this.playerRigs.get(id);
    if (!rig) return;
    const delta = DIRECTION_DELTAS[direction];
    rig.squeeze = { x: delta.x, y: -delta.y, t: 0 };
    this.setLook(rig, delta.x, -delta.y);
  }

  /** 直接设置实体的目标位置并看向移动方向（菜单等非规则场景使用）。 */
  moveEntity(id: string, position: Vec2): void {
    this.invalidateRecordings();
    const entry = this.entities.get(id);
    if (!entry) return;
    const current = entry.target ?? entry.pos;
    entry.target = { x: position.x, y: position.y };
    const rig = this.playerRigs.get(id);
    const dx = position.x - current.x;
    const dy = position.y - current.y;
    if (rig && (dx !== 0 || dy !== 0)) this.setLook(rig, dx, -dy);
  }

  /** 立即把实体放到某格（无补间），用于黑场掩护下的就位。 */
  teleportEntity(id: string, position: Vec2): void {
    this.invalidateRecordings();
    const entry = this.entities.get(id);
    if (!entry) return;
    entry.pos = { x: position.x, y: position.y };
    entry.target = undefined;
  }

  /** 实体的所有基础材质（特效层做淡入淡出用）。 */
  entityMaterials(id: string): THREE.MeshBasicMaterial[] {
    const object = this.entities.get(id)?.object;
    if (!object) return [];
    const mats: THREE.MeshBasicMaterial[] = [];
    object.traverse((obj) => {
      const mat = (obj as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
      if (mat?.isMeshBasicMaterial) mats.push(mat);
    });
    return mats;
  }

  /** 显示/隐藏实体（淡出后彻底移除出画面用）。 */
  setEntityVisible(id: string, visible: boolean): void {
    this.invalidateRecordings();
    const object = this.entities.get(id)?.object;
    if (object) object.visible = visible;
  }

  /** 实体的当前渲染位置（经补间后的实际画面位置）。 */
  entityPosition(id: string): Vec2 | undefined {
    return this.entities.get(id)?.pos;
  }

  // ---------- 渲染循环 ----------

  /** 画布像素比固定取原生 devicePixelRatio（上限 PIXEL_RATIO_CAP）——不再因瞬时掉帧降到 1x 导致关卡整体发糊。 */
  private effectivePixelRatio(): number {
    if (this.worldOpts.pixelRatioProvider) {
      const pr = this.worldOpts.pixelRatioProvider();
      if (Number.isFinite(pr) && pr > 0) return pr;
    }
    return Math.min(window.devicePixelRatio || 1, PIXEL_RATIO_CAP);
  }

  /** 应用当前像素比档位（setSize 让画布缓冲随之重建）。 */
  private applyPixelRatio(): void {
    this.renderer.setPixelRatio(this.effectivePixelRatio());
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
  }

  /** 统计近 45 帧间隔 p95：超过 22ms 视为掉帧压力，触发次级录制限频档。 */
  private trackFrameBudget(rawDt: number): void {
    if (rawDt <= 0 || rawDt > 0.25) return;
    this.frameMsWindow.push(rawDt * 1000);
    if (this.frameMsWindow.length > 45) this.frameMsWindow.shift();
    if (++this.frameSeq % 15 !== 0 || this.frameMsWindow.length < 20) return;
    const sorted = [...this.frameMsWindow].sort((a, b) => a - b);
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
    this.recordThrottled = p95 > 22;
  }

  private animate(force: boolean): void {
    if (this.disposed) return;
    const maxFps = this.worldOpts.maxFps ?? 60;
    if (!force && maxFps > 0 && Number.isFinite(maxFps)) {
      const wallNow = performance.now();
      // 阈值略小于半周期防 60fps 边界抖动掉帧（59.9Hz 下也能稳定每两拍一帧）
      if (this.lastRenderWallMs !== 0 && wallNow - this.lastRenderWallMs < 1000 / maxFps - 2) return;
      this.lastRenderWallMs = wallNow;
    }
    const rawDt = this.clock.getDelta();
    this.trackFrameBudget(rawDt);
    const dt = Math.min(rawDt, 0.05);
    const now = this.clock.elapsedTime;
    // 原生像素比或自定义 provider 变化（如跨显示器拖动）时同步刷新画布缓冲
    const targetPr = this.effectivePixelRatio();
    if (Math.abs(targetPr - this.renderer.getPixelRatio()) > 0.01) this.applyPixelRatio();
    const canvas = this.renderer.domElement;
    const w = canvas.width / this.renderer.getPixelRatio();
    const h = canvas.height / this.renderer.getPixelRatio();
    this.applyLayers();

    // 镜头：追踪矩形平滑就位（平铺时主镜头仍追随目标——切回直渲无缝衔接）
    this.rig.update(dt, w, h);
    let view = this.rig.viewRect(w, h);
    this.blackout.tick(dt, view);
    // 黑场盖满的「换岛」回调在 tick 内同步执行，可能把镜头快照到新取景——
    // 遮罩必须立即改盖新视野，否则换场帧新视野超出旧遮罩的边带会亮一帧
    const settledView = this.rig.viewRect(w, h);
    if (
      settledView.minX !== view.minX ||
      settledView.minY !== view.minY ||
      settledView.maxX !== view.maxX ||
      settledView.maxY !== view.maxY
    ) {
      this.blackout.cover(settledView);
      view = settledView;
    }
    // 录制内黑场（透明度打孔系数）与全局黑场同值；直渲时撤销（主场景黑场
    // 平面接管，避免双层叠加）
    const maskOpacity = this.tiling ? this.blackout.value() : 0;
    for (const mask of this.mapBlackouts.values()) mask.material.opacity = maskOpacity;
    this.effects.tick(dt);
    this.tickThumbnailCuts(dt);
    this.tickMapFades(dt);

    // 平铺：逐槽方案 → 各图录制（只含地图内容）→ 投影合成（背景 + 槽四边形）；
    // 直渲：主场景背景随镜头视野推进
    let tilingPlans: SlotPlan[] | null = null;
    if (this.tiling) {
      const plans = this.layout.tick(dt);
      this.lastPlans = plans;
      if (plans.length > 0) tilingPlans = plans;
    }
    // 两个背景每帧同步推进（同一时钟）：平铺期间主背景不渲染但时钟不能冻结，
    // 否则切回直渲时星星位置按漂移量 × 冻结时长跳变；直渲期间合成层同理
    this.background.tick(now, view, canvas.height);
    this.compositeBg.tick(now, { minX: 0, minY: 0, maxX: w, maxY: h }, canvas.height);

    // 录制缓存：帧首重置活跃集。强制额度（变更入口）/特效/平铺黑场变化/
    // 钻箱变焦无法归属单图或跨图，直接全图重录；逐图源在下方各动画循环标记
    this.recordActiveMaps.clear();
    this.recordAllMaps = this.recordForceFrames > 0;
    if (this.effects.isActive()) this.recordAllMaps = true;
    const blackoutNow = this.blackout.value();
    if (this.tiling && Math.abs(blackoutNow - this.lastRecordBlackout) > 1e-4) {
      this.recordAllMaps = true;
    }
    this.lastRecordBlackout = blackoutNow;
    for (const anim of this.diveAnims) {
      this.markMapActive(anim.boxMap);
      this.markMapActive(anim.overlayMap);
    }

    for (const [id, entry] of this.entities) {
      if (this.transferAnims.has(id)) continue; // 传送动画接管位置与缩放
      const root = entry.object;
      if (root.scale.x !== 1 || root.scale.y !== 1 || root.scale.z !== 1) {
        // 非传送态 root scale 恒为 1：任何被中断的缩放残留都当帧纠正并触发重录，绝不卡在压缩态
        root.scale.setScalar(1);
        this.markMapActive(this.entityMap.get(id));
      }
      const pos = entry.pos;
      const target = entry.target;
      let vx = 0;
      let vy = 0;
      if (target) {
        // 到位吸附：指数补间只会渐近收敛，残差进入亚像素后落位并清除目标——
        // 位置精确（录制缓存的安静判定依赖「无事发生」可被达到）
        if (Math.abs(target.x - pos.x) < TWEEN_ARRIVE_EPS && Math.abs(target.y - pos.y) < TWEEN_ARRIVE_EPS) {
          pos.x = target.x;
          pos.y = target.y;
          entry.target = undefined;
        } else {
          // 帧率无关的指数趋近补间；设限速时单帧位移不超过 limit·dt（消除大步初速爆发）
          const t = 1 - Math.exp(-TWEEN_SPEED * dt);
          const nx = pos.x + (target.x - pos.x) * t;
          const ny = pos.y + (target.y - pos.y) * t;
          let stepX = nx - pos.x;
          let stepY = ny - pos.y;
          if (this.entitySpeedLimit !== null) {
            const len = Math.hypot(stepX, stepY);
            const maxLen = this.entitySpeedLimit * dt;
            if (len > maxLen && len > 1e-9) {
              stepX = (stepX / len) * maxLen;
              stepY = (stepY / len) * maxLen;
            }
          }
          pos.x += stepX;
          pos.y += stepY;
          vx = stepX / Math.max(dt, 1e-4);
          vy = stepY / Math.max(dt, 1e-4);
          this.markMapActive(this.entityMap.get(id));
        }
      }
      root.position.x = pos.x;
      root.position.z = pos.y;

      const rig = this.playerRigs.get(id);
      if (!rig) continue;

      // 挤压：正弦相位，挤出后弹回
      let sx = 1;
      let sy = 1;
      let ox = 0;
      let oy = 0;
      if (rig.squeeze) {
        this.markMapActive(this.entityMap.get(id));
        rig.squeeze.t += dt / SQUEEZE_DURATION;
        if (rig.squeeze.t >= 1) {
          rig.squeeze = null;
        } else {
          const amp = Math.sin(Math.PI * rig.squeeze.t);
          ox = rig.squeeze.x * SQUEEZE_OFFSET * amp;
          oy = rig.squeeze.y * SQUEEZE_OFFSET * amp;
          if (rig.squeeze.x !== 0) {
            sx = 1 - SQUEEZE_SQUASH * amp;
            sy = 1 + SQUEEZE_STRETCH * amp;
          } else {
            sx = 1 + SQUEEZE_STRETCH * amp;
            sy = 1 - SQUEEZE_SQUASH * amp;
          }
        }
      }
      // 移动中沿运动方向拉伸，停下后随速度衰减自动回弹
      const speed = Math.hypot(vx, vy);
      if (speed > 0.5) {
        const amp = Math.min(speed * 0.08, STRETCH_MAX);
        if (Math.abs(vx) > Math.abs(vy)) {
          sx *= 1 + amp;
          sy *= 1 - amp * 0.7;
        } else {
          sx *= 1 - amp * 0.7;
          sy *= 1 + amp;
        }
      }
      rig.squash.scale.set(sx, sy, 1);
      rig.squash.position.set(ox, oy, 0);

      // 静止一段时间后，眼睛开始随机瞥向各个方向，或正视前方
      if (now - rig.lastLookSet > IDLE_LOOK_DELAY && now >= rig.nextGlance) {
        if (Math.random() < GLANCE_FORWARD_CHANCE) {
          rig.lookTarget = { x: 0, y: 0 };
        } else {
          const angle = Math.random() * Math.PI * 2;
          rig.lookTarget = { x: Math.cos(angle), y: Math.sin(angle) };
        }
        rig.nextGlance = now + GLANCE_MIN + Math.random() * GLANCE_SPAN;
      }

      // 眼睛：缓动到注视方向（tilt 系），瞳孔偏移更多；到位吸附（渐近收敛
      // 永不精确相等，安静判定需要一个可到达的终点）
      const lookDx = rig.lookTarget.x - rig.look.x;
      const lookDy = rig.lookTarget.y - rig.look.y;
      if (Math.abs(lookDx) < EYE_ARRIVE_EPS && Math.abs(lookDy) < EYE_ARRIVE_EPS) {
        rig.look.x = rig.lookTarget.x;
        rig.look.y = rig.lookTarget.y;
      } else {
        const et = 1 - Math.exp(-EYE_EASE * dt);
        rig.look.x += lookDx * et;
        rig.look.y += lookDy * et;
        this.markMapActive(this.entityMap.get(id));
      }
      // 注视方向定义在 tilt 系，而眼睛在 facing 组（带朝向旋转/镜像翻转）内：
      // 直接写局部坐标会让镜像角色的眼睛偏向与行走方向相反，需变换到 facing 局部系
      const theta = rig.facing.rotation.z;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      const lookX = rig.facing.scale.x * (rig.look.x * cos + rig.look.y * sin);
      const lookY = rig.look.y * cos - rig.look.x * sin;
      rig.eyes.position.x = lookX * EYE_LOOK_OFFSET;
      rig.eyes.position.y = 0.12 + lookY * EYE_LOOK_OFFSET;
      for (const pupil of rig.pupils) {
        pupil.position.x = lookX * PUPIL_LOOK_OFFSET;
        pupil.position.y = lookY * PUPIL_LOOK_OFFSET;
      }

      // 眨眼（眼睛开合被覆盖时暂停：开场「睁眼」由覆盖值驱动）
      if (!rig.eyeOverride && now >= rig.nextBlink) {
        rig.blinkT = 0;
        rig.nextBlink = now + 2 + Math.random() * 4;
      }
      if (rig.blinkT >= 0) {
        this.markMapActive(this.entityMap.get(id));
        rig.blinkT += dt / BLINK_DURATION;
        let scaleY = 1;
        if (rig.blinkT >= 1) {
          rig.blinkT = -1;
        } else {
          scaleY = 1 - 0.85 * Math.sin(Math.PI * rig.blinkT);
        }
        for (const white of rig.eyeWhites) white.scale.y = scaleY;
      }
      // 眼睛开合覆盖：趋近目标开度（0 = 闭合，1 = 全开）
      if (rig.eyeOverride) {
        this.markMapActive(this.entityMap.get(id));
        rig.eyeOpen += (rig.eyeOpenTarget - rig.eyeOpen) * (1 - Math.exp(-6 * dt));
        if (Math.abs(rig.eyeOpenTarget - rig.eyeOpen) < 0.01) rig.eyeOpen = rig.eyeOpenTarget;
        for (const white of rig.eyeWhites) white.scale.y = Math.max(rig.eyeOpen, 0.02);
      }

      // 镜像反光：纵向亮条缓慢水平扫过；反光是地图特效而非角色本体——
      // 随黑场一起淡入淡出（角色本体跨场景常亮，见 docs/multiview-parabox.md 6.6）
      if (rig.shine.visible) {
        // 反光扫动是持续动画：所在图保持录制活跃
        this.markMapActive(this.entityMap.get(id));
        const phase = ((now + rig.shinePhase) % SHINE_PERIOD) / SHINE_PERIOD;
        rig.shine.position.x = -SHINE_RANGE + phase * SHINE_RANGE * 2;
        (rig.shine.material as THREE.MeshBasicMaterial).opacity = 0.45 * (1 - this.blackout.value());
      }
    }

    // 传送带条纹滚动：整格周期回绕，同向相邻带相位一致、跨格连续（条纹可略微探出格缘）；
    // 皮带断头的端点处条纹淡入淡出，不突兀地凭空出现/消失。
    // 转角带的人字沿整条转角路径（入口直道→圆弧→出口直道）恒速推进，
    // 走出出口格缘后隐藏待命，由下游带的人字接管。
    const beltOffset = now * CONVEYOR_SPEED;
    for (const stripe of this.conveyorBelts) {
      // 条纹持续滚动：所在图保持录制活跃
      this.markMapActive(stripe.userData.mapId as string | undefined);
      const phase = (stripe.userData.phase as number | undefined) ?? 0;
      const raw = (stripe.userData.baseX as number) + beltOffset + phase + CONVEYOR_WRAP / 2;
      const x = ((raw % CONVEYOR_WRAP) + CONVEYOR_WRAP) % CONVEYOR_WRAP - CONVEYOR_WRAP / 2;
      const arc = stripe.userData.arc as ConveyorArc | undefined;
      if (arc) {
        const pose = conveyorArcPose(arc, x + CONVEYOR_WRAP / 2);
        stripe.position.set(pose.x, stripe.position.y, -pose.y);
        stripe.rotation.z = pose.rot;
        stripe.visible = pose.onPath;
        let alpha = pose.onPath ? 1 : 0;
        if (pose.onPath) {
          if (stripe.userData.fadeOut) {
            alpha = Math.min(alpha, (CONVEYOR_CORNER_PATH - pose.d) / CONVEYOR_END_FADE);
          }
          if (stripe.userData.fadeIn) alpha = Math.min(alpha, pose.d / CONVEYOR_END_FADE);
        }
        (stripe.material as THREE.MeshBasicMaterial).opacity = Math.max(0, Math.min(1, alpha));
        continue;
      }
      stripe.position.x = x;
      let alpha = 1;
      if (stripe.userData.fadeOut) alpha = Math.min(alpha, (CONVEYOR_WRAP / 2 - x) / CONVEYOR_END_FADE);
      if (stripe.userData.fadeIn) alpha = Math.min(alpha, (x + CONVEYOR_WRAP / 2) / CONVEYOR_END_FADE);
      (stripe.material as THREE.MeshBasicMaterial).opacity = Math.max(0, Math.min(1, alpha));
    }

    // 传送钻入/钻出：原体移向缩没点边移动边缩没，分身从钻出点边移动边长大（见 playTransfer）
    for (const [id, anim] of [...this.transferAnims]) {
      // 动画跨图：源图与目标图都保持录制活跃（漏标源图 = 观测窗内原体缩没
      // 动画冻结，结束时突兀消失）
      this.markMapActive(this.entityMap.get(id));
      this.markMapActive(this.layerToMap.get(anim.fromLayer));
      this.markMapActive(this.layerToMap.get(anim.toLayer));
      anim.t += dt / TRANSFER_DURATION;
      const k = Math.min(anim.t, 1);
      const ease = k * k * (3 - 2 * k);
      const meshPose = transferFacingPose(anim.meshFromO, anim.meshToO, ease, anim.paraboxFacing);
      const ghostPose = transferFacingPose(anim.ghostFromO, anim.ghostToO, ease, anim.paraboxFacing);
      if (anim.meshFacing) {
        anim.meshFacing.rotation.z = meshPose.rotZ;
        anim.meshFacing.scale.x = meshPose.scaleX;
      }
      if (anim.ghostFacing) {
        anim.ghostFacing.rotation.z = ghostPose.rotZ;
        anim.ghostFacing.scale.x = ghostPose.scaleX;
      }
      for (const echo of anim.echoes) {
        if (!echo.facing) continue;
        const p = echo.grow ? ghostPose : meshPose;
        echo.facing.rotation.z = p.rotZ;
        echo.facing.scale.x = p.scaleX;
      }
      const entry = this.entities.get(id);
      if (!entry) {
        anim.ghost.removeFromParent();
        for (const echo of anim.echoes) echo.obj.removeFromParent();
        this.transferAnims.delete(id);
        continue;
      }
      const mesh = entry.object;
      // 层叠高度（y）保持原值：角色在黑场之上、机关在地板之上，补间只写 x/z
      mesh.position.set(
        anim.meshFrom.x + (anim.meshTo.x - anim.meshFrom.x) * ease,
        mesh.position.y,
        anim.meshFrom.y + (anim.meshTo.y - anim.meshFrom.y) * ease,
      );
      mesh.scale.setScalar(Math.max(1 - ease, 0.001));
      anim.ghost.position.set(
        anim.ghostFrom.x + (anim.ghostTo.x - anim.ghostFrom.x) * ease,
        anim.ghost.position.y,
        anim.ghostFrom.y + (anim.ghostTo.y - anim.ghostFrom.y) * ease,
      );
      anim.ghost.scale.setScalar(Math.max(ease, 0.001));
      // 本体/克隆同族箱格上的复制动画：与所属部分同步（纯视觉）
      for (const echo of anim.echoes) {
        const from = echo.grow ? anim.ghostFrom : anim.meshFrom;
        const to = echo.grow ? anim.ghostTo : anim.meshTo;
        echo.obj.position.set(
          from.x + (to.x - from.x) * ease + echo.ox,
          echo.obj.position.y,
          from.y + (to.y - from.y) * ease + echo.oy,
        );
        echo.obj.scale.setScalar(Math.max(echo.grow ? ease : 1 - ease, 0.001));
      }
      if (anim.t >= 1) {
        anim.ghost.removeFromParent();
        for (const echo of anim.echoes) echo.obj.removeFromParent();
        mesh.scale.setScalar(1);
        entry.pos = { x: anim.ghostTo.x, y: anim.ghostTo.y };
        entry.target = settleTransferRestTarget(entry.target, anim.ghostTo);
        mesh.position.set(anim.ghostTo.x, mesh.position.y, anim.ghostTo.y);
        const latestMapId = this.entityMap.get(id);
        mesh.traverse((obj) =>
          obj.layers.set(latestMapId !== undefined ? this.layerOf(latestMapId) : anim.toLayer),
        );
        this.transferAnims.delete(id);
        this.setOrientation(id, anim.ghostToO);
      }
    }

    // 机关状态动画：开合/激活参数指数趋近目标（到位吸附，见实体补间），
    // 材质随参数插值；过渡中的图保持录制活跃
    const deviceEase = 1 - Math.exp(-10 * dt);
    const deviceSettle = (current: number, goal: number, mapId: string | undefined): number => {
      if (Math.abs(goal - current) < DEVICE_ARRIVE_EPS) return goal;
      this.markMapActive(mapId);
      return current + (goal - current) * deviceEase;
    };
    for (const door of this.doorRigs.values()) {
      door.openT = deviceSettle(door.openT, door.open ? 1 : 0, door.mapId);
      // 门闸滑入墙体收回（不淡入淡出）：纯色平面按格界收拢缩放呈现，与裁剪视觉
      // 等价——滑出格界（x=±0.5）的部分即「进入墙体的部分」，不显示
      const slide = door.openT * 0.49;
      const w = Math.max((0.49 - slide) / 0.48, 0.0001);
      const [left, right] = door.rig.halves;
      left.scale.x = w;
      left.position.x = -0.255 - slide / 2;
      right.scale.x = w;
      right.position.x = 0.255 + slide / 2;
      // 条状指示器：保持显示，跟随一侧（右）门闸的内缘移动；滑入墙体的部分
      // 不裁剪（灰色长条打底保持可读，见 theme.makeSignalStrip）
      if (door.rig.strip) {
        door.rig.strip.group.position.x = 0.01 + slide;
      }
    }
    for (const plate of this.plateRigs.values()) {
      plate.activeT = deviceSettle(plate.activeT, plate.active ? 1 : 0, plate.mapId);
      plate.mats.padMat.color.copy(PLATE_PAD).lerp(PLATE_PAD_PRESS, plate.activeT);
    }
    for (const lamp of this.lampRigs.values()) {
      lamp.litT = deviceSettle(lamp.litT, lamp.lit ? 1 : 0, lamp.mapId);
      // 灯泡发光：熄灭是大幅压暗的本色，亮起恢复本色并带同色辉光
      lamp.rig.coreMat.color.copy(lamp.rig.dim).lerp(lamp.rig.color, lamp.litT);
      lamp.rig.glowMat.opacity = lamp.litT * 0.4;
    }
    for (const keyhole of this.keyholeRigs.values()) {
      keyhole.activeT = deviceSettle(keyhole.activeT, keyhole.active ? 1 : 0, keyhole.mapId);
      keyhole.rig.fillMat.color.copy(keyhole.rig.dim).lerp(keyhole.color, keyhole.activeT);
    }
    // 信号源角落小灯：亮起 = 信号输出激活（颜色即源的身份色）
    for (const lamp of this.sourceLamps.values()) {
      lamp.activeT = deviceSettle(lamp.activeT, lamp.active ? 1 : 0, lamp.mapId);
      lamp.rig.lampMat.color.copy(lamp.rig.dim).lerp(lamp.rig.color, lamp.activeT);
      lamp.rig.glowMat.opacity = lamp.activeT * 0.45;
    }
    // 条状指示器：逐段（且=串联）/逐条（或=并联）随对应信号源亮暗；
    // 保持显示（门的指示器跟随门闸移动，滑入墙体部分由裁剪面隐藏，见门循环）
    for (const strip of this.signalStrips.values()) {
      strip.rig.bars.forEach((mat, i) => {
        strip.ts[i] = deviceSettle(strip.ts[i] ?? 0, strip.targets[i] ? 1 : 0, strip.mapId);
        mat.color.copy(strip.rig.dims[i]).lerp(strip.rig.colors[i], strip.ts[i]);
        // 暗淡态也是近实心深条（0.9）：半透明会把暗色洗成与浅灰打底相近的
        // 中灰，对比度尽失；亮暗差异主要由颜色（压黑 ↔ 本色）表达
        mat.opacity = 0.9 + 0.1 * strip.ts[i];
      });
    }

    // 切割动画：碎块分离加速淡出，烟雾四散
    for (let i = this.cutAnims.length - 1; i >= 0; i--) {
      const anim = this.cutAnims[i];
      anim.t += dt;
      if (anim.t < 0) continue;
      this.markMapActive(anim.mapId);
      const p = Math.min(anim.t / anim.duration, 1);
      const fade = 1 - p * p; // 加速淡出
      for (const piece of anim.pieces) {
        piece.obj.position.x += piece.vx * dt;
        piece.obj.position.z += piece.vy * dt;
        piece.mat.opacity = piece.base * fade;
      }
      if (p >= 1) {
        this.disposeCutAnim(anim);
        this.cutAnims.splice(i, 1);
      }
    }

    // parabox 观测窗：贴目标地图的实时录制纹理（录制器未就位时露出深色背板）
    for (const parabox of this.paraboxRigs.values()) {
      const tex = this.recorders.get(parabox.target)?.target.texture ?? null;
      if (parabox.rig.windowMat.map !== tex) {
        parabox.rig.windowMat.map = tex;
        parabox.rig.windowMat.needsUpdate = true;
      }
      parabox.rig.windowMesh.visible = tex !== null;
    }

    if (tilingPlans) {
      this.renderTiling(tilingPlans, w, h, dt);
    } else {
      // 直渲：parabox 目标图照常录制——转场（揭示/黑场走位）走直渲，
      // 观测窗内容因此与地图同时亮出、全程实时（docs/multiview-parabox.md 6.6）
      if (this.paraboxRigs.size > 0) {
        const needed = new Set<string>();
        for (const parabox of this.paraboxRigs.values()) needed.add(parabox.target);
        const physCellPx = (this.renderer.domElement.height || h) / Math.max(rectHeight(view), 1e-3);
        this.recordMaps(needed, (mapId) => {
          const cells = this.mapCells.get(mapId);
          const perCell = (physCellPx * PARABOX_WINDOW) / Math.max(cells?.w ?? 1, 1);
          return Math.max(perCell, 64);
        });
      }
      this.rig.render(this.renderer, this.scene, w, h);
    }
    for (const [callback, state] of this.frameListeners) {
      if (state.tripped) continue;
      // 单次异常隔离；同一监听器连续失败 3 次则熔断（防带半截状态每帧续跑污染游戏），交由 health 编排器升级处理
      try {
        callback();
        state.failures = 0;
      } catch (error) {
        state.failures++;
        console.error("[WorldRenderer] 帧回调异常（已隔离）", error);
        if (state.failures >= 3) {
          state.tripped = true;
          emitHealthEvent({ kind: "listener-circuit", ...errorText(error), count: state.failures });
        }
      }
    }
    // 录制缓存：帧尾扣减强制重录额度（帧首已按它置位 recordAllMaps）
    if (this.recordForceFrames > 0) this.recordForceFrames--;
  }

  // ---------- 录制 / 投影（多视角平铺） ----------

  /**
   * 平铺渲染：先把每张需要呈现的图录制成纹理（只含本图内容——录制位置即
   * 地图范围，星空/黑场/HUD 一律不入镜；parabox 目标图依赖先录，观测窗
   * 因此拿到实时画面），再做投影合成——屏幕空间绘制背景（星空/纯色）与
   * 各槽的地图纹理四边形（投影位置随布局方案平滑移动）。
   */
  private renderTiling(plans: SlotPlan[], w: number, h: number, dt: number): void {
    const pixelRatio = this.renderer.getPixelRatio();
    const wanted = new Map(plans.map((plan) => [plan.mapId, plan.scale * pixelRatio]));
    // 变焦叠加层贴图的图按槽级 texel 录制（放大铺满槽时保持清晰）
    for (const anim of this.diveAnims) {
      const plan = plans.find((p) => p.key === anim.key);
      if (plan) wanted.set(anim.overlayMap, plan.scale * pixelRatio);
    }
    const needed = new Set(plans.map((plan) => plan.mapId));
    const thumbnailTexel = new Map<string, number>();
    for (const plan of this.thumbnailPlans) {
      if (plan.visible === false) continue;
      const cells = this.mapCells.get(plan.mapId);
      const mapHeightCells = Math.max(cells?.h ?? 1, 1);
      thumbnailTexel.set(
        plan.mapId,
        (plan.rect.h * h * pixelRatio) / mapHeightCells,
      );
      needed.add(plan.mapId);
    }
    // 悖论盒观测窗所需的每格像素数：窗在屏幕上显示的物理宽/高对应整张目标图，按目标格数折算
    const paraboxTexel = new Map<string, number>();
    for (const [boxId, rig] of this.paraboxRigs) {
      const boxMap = this.entityMap.get(boxId);
      const slotScale = boxMap !== undefined ? plans.find((p) => p.mapId === boxMap)?.scale : undefined;
      const parentCellPhysPx =
        (slotScale ?? this.recorders.get(boxMap ?? "")?.texel ?? 96) * pixelRatio;
      const winPhysPx = parentCellPhysPx * PARABOX_WINDOW;
      const tCells = this.mapCells.get(rig.target);
      const tw = Math.max(tCells?.w ?? 1, 1);
      const th = Math.max(tCells?.h ?? 1, 1);
      const perCell = winPhysPx / Math.max(1, Math.min(tw, th));
      // 至少 64 texel/格：小窗内微缩实体/眼睛有足够源像素供 mipmap 干净三线性采样
      const prev = paraboxTexel.get(rig.target) ?? 0;
      paraboxTexel.set(rig.target, Math.max(prev, perCell, 64));
    }
    for (const parabox of this.paraboxRigs.values()) needed.add(parabox.target);
    this.applyDives(dt);
    this.recordMaps(needed, (mapId) =>
      Math.max(
        wanted.get(mapId) ?? 0,
        thumbnailTexel.get(mapId) ?? 0,
        paraboxTexel.get(mapId) ?? 0,
        32,
      ),
    );

    this.syncQuads(plans, w, h);
    this.syncThumbnailQuads(w, h, dt);
    this.renderDiveOverlays(plans, w, h);
    this.syncThumbnailOverlay(w, h, dt);
    // 合成层黑场：地图纹理经录制内的透明度打孔随黑场淡出（星空从地图
    // 区域透出，角色保持常亮），这里只淡化合成层背景（星空）与全局黑场
    // 同值——地图排列保持到遮满
    this.compositeBg.setDim(this.blackout.value());
    const cam = this.compositeCamera;
    cam.left = 0;
    cam.right = w;
    cam.top = h;
    cam.bottom = 0;
    cam.updateProjectionMatrix();
    this.renderer.render(this.compositeScene, cam);
  }

  /** 录制一组图：依赖序（parabox 的目标图先录，父图录制时观测窗采到本帧的
   *  子图纹理；循环引用（自指箱）按访问标记截断，滞后一帧不可察觉）。
   *  texelOf 给出各图期望的每格像素数。 */
  private recordMaps(needed: ReadonlySet<string>, texelOf: (mapId: string) => number): void {
    const order: string[] = [];
    const visited = new Set<string>();
    const visit = (mapId: string) => {
      if (visited.has(mapId) || !needed.has(mapId)) return;
      visited.add(mapId);
      for (const [id, parabox] of this.paraboxRigs) {
        if (this.entityMap.get(id) === mapId) visit(parabox.target);
      }
      order.push(mapId);
    };
    for (const mapId of needed) visit(mapId);

    this.renderer.setScissorTest(false);
    const previousBg = this.scene.background;
    let bgSet = false;
    const wallNow = performance.now();
    const primaryMaps = new Set(this.lastPlans.map((p) => p.mapId));
    for (const p of this.thumbnailPlans) {
      if (p.visible !== false) primaryMaps.add(p.mapId);
    }

    for (const mapId of order) {
      const rec = this.ensureRecorder(mapId, texelOf(mapId));
      if (!rec) continue;
      // 次级观测窗（不在主槽/缩略卡，仅出现在悖论盒小窗内）：限频录制 ~33Hz，
      // p95 超预算时降到 ~21Hz；新纹理首帧与钻箱变焦覆盖图不限频
      if (!primaryMaps.has(mapId) && !rec.fresh && !this.diveZooms.has(mapId)) {
        const minInterval = this.recordThrottled ? 48 : 30;
        if (wallNow - (rec.lastRecordAt ?? 0) < minInterval) continue;
      }
      // 录制缓存：安静图沿用纹理跳过重录（本帧无活动、非新建/重建纹理）。
      // 跳过的前提是「最后录制的纹理 = 最后活动帧的结束状态」——活跃源在
      // animate 各动画循环逐帧标记，漏标由定期兜底重录兜底
      const active = this.recordAllMaps || this.recordActiveMaps.has(mapId);
      if (!active && !rec.fresh) {
        const idle = (this.recordIdle.get(mapId) ?? 0) + 1;
        if (idle < RECORD_REFRESH_FRAMES) {
          this.recordIdle.set(mapId, idle);
          continue;
        }
      }
      this.recordIdle.set(mapId, 0);
      const wasFresh = rec.fresh;
      rec.fresh = false;
      rec.lastRecordAt = wallNow;
      this.scene.background = rec.color;
      bgSet = true;

      const selfRefRigs: ParaboxRig[] = [];
      for (const [id, parabox] of this.paraboxRigs) {
        if (parabox.target === mapId && this.entityMap.get(id) === mapId) {
          selfRefRigs.push(parabox.rig);
        }
      }

      if (selfRefRigs.length === 0) {
        this.renderer.setRenderTarget(rec.target);
        this.renderer.render(this.scene, rec.camera);
      } else {
        // 自指箱双缓冲（ping-pong）：写入 backTarget、窗面采样 front(target)，杜绝
        // WebGL2 帧缓冲与采样纹理同绑的反馈环（否则 ANGLE/Metal 采样出纯黑块）。
        // 新建/重建纹理时连跑 3 趟预热（首趟隐藏自指窗露出底板），立刻填满多层嵌套
        if (!rec.backTarget) {
          rec.backTarget = new THREE.WebGLRenderTarget(
            rec.target.width,
            rec.target.height,
            recorderTargetOptions(),
          );
          applyRecorderTextureQuality(this.renderer, rec.backTarget);
        } else if (
          rec.backTarget.width !== rec.target.width ||
          rec.backTarget.height !== rec.target.height
        ) {
          rec.backTarget.setSize(rec.target.width, rec.target.height);
        }
        const passes = wasFresh ? 3 : 1;
        for (let pass = 0; pass < passes; pass++) {
          if (wasFresh && pass === 0) {
            for (const rig of selfRefRigs) rig.windowMesh.visible = false;
          }
          this.renderer.setRenderTarget(rec.backTarget);
          this.renderer.render(this.scene, rec.camera);
          const nextFront = rec.backTarget;
          rec.backTarget = rec.target;
          rec.target = nextFront;
          for (const parabox of this.paraboxRigs.values()) {
            if (parabox.target !== mapId) continue;
            parabox.rig.windowMat.map = rec.target.texture;
            parabox.rig.windowMat.needsUpdate = true;
            parabox.rig.windowMesh.visible = true;
          }
        }
      }
    }
    if (bgSet) this.scene.background = previousBg;
    this.renderer.setRenderTarget(null);
  }

  /** 取（或按需重建）一张图的录制器：录制相机精确取景整张地图（录制位置 =
   *  地图范围）；texel 为期望的每格像素数，偏差超阈值才重建纹理。 */
  private ensureRecorder(mapId: string, texel: number): MapRecorder | undefined {
    const view = this.mapViews.get(mapId);
    const cells = this.mapCells.get(mapId);
    const layer = this.mapLayers.get(mapId);
    const color = this.mapColors.get(mapId);
    if (!view || !cells || layer === undefined || !color) return undefined;
    let wanted = computeRecorderTexel(
      texel,
      this.worldOpts.recorderMaxTexel ?? DEFAULT_RECORDER_MAX_TEXEL,
      this.renderer.capabilities.maxTextureSize,
      Math.max(cells.w, cells.h),
    );
    const recExisting = this.recorders.get(mapId);
    // resize 拖动未停稳且地图格数未变：先沿用当前录制纹理 texel，避免拖动中反复重分配 FBO
    if (
      recExisting &&
      recExisting.cells.w === cells.w &&
      recExisting.cells.h === cells.h &&
      performance.now() < this.recorderResizeHoldUntil
    ) {
      wanted = recExisting.texel;
    }
    let rec = recExisting;
    const sizeChanged = rec !== undefined && (rec.cells.w !== cells.w || rec.cells.h !== cells.h);
    // 不对称滞回：分辨率不足立即补建（绝不让贴图低于屏幕需求），富余较多时才缩小避免抖动重建
    const texelChanged = rec !== undefined && (rec.texel < wanted * 0.98 || rec.texel > wanted * 1.6);
    if (rec && (sizeChanged || texelChanged || !rec.color.equals(color))) {
      // 就地 setSize 复用 RenderTarget 与 Texture 引用：免 dispose/new、免换绑 windowMat.map
      // （setSize 内部仅在尺寸确实变化时重建 GPU 附件，纯变色走 copy 零重分配）
      const rtW = Math.max(1, Math.round(cells.w * wanted));
      const rtH = Math.max(1, Math.round(cells.h * wanted));
      rec.target.setSize(rtW, rtH);
      rec.backTarget?.setSize(rtW, rtH);
      rec.cells = { w: cells.w, h: cells.h };
      rec.texel = wanted;
      rec.color.copy(color);
      rec.fresh = true;
      rec.layer = layer;
      rec.camera.layers.set(layer);
    }
    if (!rec) {
      const target = new THREE.WebGLRenderTarget(
        Math.max(1, Math.round(cells.w * wanted)),
        Math.max(1, Math.round(cells.h * wanted)),
        recorderTargetOptions(),
      );
      applyRecorderTextureQuality(this.renderer, target);
      const camera = new THREE.OrthographicCamera();
      camera.layers.set(layer);
      rec = {
        target,
        camera,
        layer,
        cells: { w: cells.w, h: cells.h },
        texel: wanted,
        color: color.clone(),
        fresh: true,
      };
      this.recorders.set(mapId, rec);
      // 新建纹理后立即重绑引用本图的观测窗（就地 setSize 复用则 texture 引用未变无需换绑）
      for (const parabox of this.paraboxRigs.values()) {
        if (parabox.target !== mapId) continue;
        parabox.rig.windowMat.map = target.texture;
        parabox.rig.windowMat.needsUpdate = true;
        parabox.rig.windowMesh.visible = true;
      }
    } else if (rec.layer !== layer) {
      rec.layer = layer;
      rec.camera.layers.set(layer);
    }
    const half = (cells.h / 2) * view.scale;
    const aspect = cells.w / cells.h;
    const center = localToWorld(view, { x: (cells.w - 1) / 2, y: (cells.h - 1) / 2 });
    // 录制内黑场 = 透明度打孔：遮罩不改颜色，只把纹理 alpha 乘上
    // (1 − 黑场值)——投影四边形（transparent）因此整体淡出，星空从地图
    // 区域透出来，而不是地图单独变暗成一块没有星星的纯黑；遮罩平面高于
    // 地形/机关、低于角色（深度测试），角色的 alpha 保持 1——转场常亮
    let mask = this.mapBlackouts.get(mapId);
    if (!mask) {
      const material = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: this.tiling ? this.blackout.value() : 0,
        depthWrite: false,
      });
      // RGB 保持（dst.rgb 不变），alpha 相乘：dst.a *= 1 − src.a
      material.blending = THREE.CustomBlending;
      material.blendSrc = THREE.ZeroFactor;
      material.blendDst = THREE.OneFactor;
      material.blendEquationAlpha = THREE.AddEquation;
      material.blendSrcAlpha = THREE.ZeroFactor;
      material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
      mask = new THREE.Mesh(BLACKOUT_PLANE, material);
      mask.rotation.x = -Math.PI / 2;
      mask.layers.set(layer);
      this.scene.add(mask);
      this.mapBlackouts.set(mapId, mask);
    }
    if (mask.layers.mask !== (1 << layer)) mask.layers.set(layer);
    // 位置/尺寸每帧跟随录制取景：地图视框变化（重排/缩放）后遮罩若停在
    // 旧位置，黑场只盖住录制帧的一部分，淡出出现半亮半暗的硬边
    mask.position.set(center.x, LAYER.blackout, center.y);
    mask.scale.set((cells.w + 2) * view.scale, (cells.h + 2) * view.scale, 1);
    const cam = rec.camera;
    cam.position.set(center.x, 10, center.y);
    cam.up.set(0, 0, -1);
    cam.lookAt(center.x, 0, center.y);
    cam.top = half;
    cam.bottom = -half;
    cam.left = -half * aspect;
    cam.right = half * aspect;
    // 钻箱变焦：录制取景覆盖（向观测窗推近/拉回），槽四边形不动——
    // 悖论与所在空间一起缩放，相对位置尺寸不变（applyDives 逐帧给出）
    const zoom = this.diveZooms.get(mapId);
    if (zoom) {
      cam.position.set(zoom.cx, 10, zoom.cy);
      cam.lookAt(zoom.cx, 0, zoom.cy);
      cam.top = zoom.hh;
      cam.bottom = -zoom.hh;
      cam.left = -zoom.hw;
      cam.right = zoom.hw;
    }
    cam.updateProjectionMatrix();
    return rec;
  }

  /** 钻箱变焦（docs/multiview-parabox.md 7.3/7.8）：登记一次变焦动画。
   *  key 为槽标识（进出共用一槽）；duration 秒。 */
  playDive(spec: {
    key: string;
    boxMap: string;
    box: Vec2;
    overlayMap: string;
    direction: "in" | "out";
    kind: "normal" | "magnify" | "shrink";
    zoom: boolean;
    exit?: Vec2;
    orientation?: Orientation;
    duration: number;
  }): void {
    this.invalidateRecordings();
    devWarn(this.diveAnims.length > 0, "并发登记多个钻箱变焦（契约：同一时刻至多一个）");
    this.diveAnims.push({ ...spec, t: 0 });
  }

  /** 变焦逐帧推进（renderTiling 内、录制之前调用）：推进补间并给出本帧的
   *  录制取景覆盖——箱所在图的录制相机向观测窗推近/拉回，悖论与所在空间
   *  相对位置尺寸不变；magnify 推过观测窗 DIVE_THROUGH 倍（加速深入递归）。 */
  private applyDives(dt: number): void {
    for (const anim of this.diveAnims) {
      anim.t += dt / anim.duration;
      if (!anim.zoom) continue;
      const view = this.mapViews.get(anim.boxMap);
      const cells = this.mapCells.get(anim.boxMap);
      if (!view || !cells) continue;
      const k = Math.min(Math.max(anim.t, 0), 1);
      // magnify 用加速曲线（越来越快）；normal 用 smoothstep
      const ease = anim.kind === "magnify" ? k * k : k * k * (3 - 2 * k);
      const scale = view.scale;
      const mapC = localToWorld(view, { x: (cells.w - 1) / 2, y: (cells.h - 1) / 2 });
      const mapHH = (cells.h / 2) * scale;
      const mapHW = (cells.w / 2) * scale;
      const winC = localToWorld(view, anim.box);
      const winH = (PARABOX_WINDOW / 2) * scale;
      const targetH = anim.kind === "magnify" ? winH / DIVE_THROUGH : winH;
      // in：整图 → 窗口（magnify 越过窗口深入）；out：窗口 → 整图
      const f = anim.direction === "in" ? ease : 1 - ease;
      this.diveZooms.set(anim.boxMap, {
        cx: mapC.x + (winC.x - mapC.x) * f,
        cy: mapC.y + (winC.y - mapC.y) * f,
        hw: mapHW + (targetH - mapHW) * f,
        hh: mapHH + (targetH - mapHH) * f,
      });
    }
  }

  /** 箱格观测窗的本帧屏幕矩形：由录制取景矩形（变焦中）与槽矩形推出——
   *  窗口在录制纹理中的 UV 随变焦连续变化，叠加层据此精确盖住窗口。 */
  private diveWindowRect(
    anim: { boxMap: string; box: Vec2 },
    plan: SlotPlan,
  ): { x: number; y: number; w: number; h: number } | null {
    const view = this.mapViews.get(anim.boxMap);
    const cells = this.mapCells.get(anim.boxMap);
    if (!view || !cells) return null;
    const scale = view.scale;
    const zoom = this.diveZooms.get(anim.boxMap);
    const c = zoom ?? {
      ...(() => {
        const mapC = localToWorld(view, { x: (cells.w - 1) / 2, y: (cells.h - 1) / 2 });
        return { cx: mapC.x, cy: mapC.y };
      })(),
      hw: (cells.w / 2) * scale,
      hh: (cells.h / 2) * scale,
    };
    const winC = localToWorld(view, anim.box);
    const winH = (PARABOX_WINDOW / 2) * scale;
    const su0 = (winC.x - winH - (c.cx - c.hw)) / (2 * c.hw);
    const su1 = (winC.x + winH - (c.cx - c.hw)) / (2 * c.hw);
    const sv0 = (winC.y - winH - (c.cy - c.hh)) / (2 * c.hh);
    const sv1 = (winC.y + winH - (c.cy - c.hh)) / (2 * c.hh);
    return {
      x: plan.rect.x + su0 * plan.rect.w,
      y: plan.rect.y + (1 - sv1) * plan.rect.h,
      w: (su1 - su0) * plan.rect.w,
      h: (sv1 - sv0) * plan.rect.h,
    };
  }

  /** 回收一个钻箱动画的叠加四边形（动画收尾/拆台时调用）。 */
  private disposeDiveQuad(anim: { quad?: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> }): void {
    if (!anim.quad) return;
    anim.quad.removeFromParent();
    anim.quad.geometry.dispose();
    anim.quad.material.dispose();
    anim.quad = undefined;
  }

  /** 钻箱变焦叠加层的逐帧呈现（renderTiling 内、录制与槽四边形之后调用）。
   *  叠加层按动画调和：每个动画一面四边形，并发变焦互不覆盖。 */
  private renderDiveOverlays(plans: SlotPlan[], w: number, h: number): void {
    for (let i = this.diveAnims.length - 1; i >= 0; i--) {
      const anim = this.diveAnims[i];
      const plan = plans.find((p) => p.key === anim.key);
      const rec = this.recorders.get(anim.overlayMap);
      // 槽锁定类（normal 进入 / magnify 推入）：槽换图后叠加层与槽内容一致即收尾
      // （宽限到 1.5 倍时长防止计时器抖动）；out/shrink/爆散：补间完成即收尾；
      // 槽消失/录制缺失等异常直接收尾
      const holdTillSwap =
        (anim.kind === "normal" && anim.direction === "in") ||
        (anim.kind === "magnify" && anim.zoom);
      const done =
        !plan ||
        !rec ||
        anim.t >= (holdTillSwap ? 1.5 : 1) ||
        (holdTillSwap && plan.mapId !== anim.boxMap);
      if (done) {
        this.diveZooms.delete(anim.boxMap);
        this.disposeDiveQuad(anim);
        this.diveAnims.splice(i, 1);
        continue;
      }
      const k = Math.min(Math.max(anim.t, 0), 1);
      let rect: { x: number; y: number; w: number; h: number } | null = null;
      let opacity = 1;
      if (anim.kind === "normal") {
        // 叠加层逐帧精确盖住观测窗的屏幕矩形（随变焦连续放大/缩小）
        rect = this.diveWindowRect(anim, plan);
      } else if (anim.kind === "shrink") {
        // 进无穷大：源图纹理向出界格加速缩没（越来越快）
        const cells = this.mapCells.get(anim.overlayMap);
        if (!cells || !anim.exit) {
          this.disposeDiveQuad(anim);
          this.diveAnims.splice(i, 1);
          continue;
        }
        const ease = k * k;
        const px = plan.rect.x + ((anim.exit.x + 0.5) / cells.w) * plan.rect.w;
        const py = plan.rect.y + (1 - (anim.exit.y + 0.5) / cells.h) * plan.rect.h;
        rect = {
          x: plan.rect.x + (px - plan.rect.x) * ease,
          y: plan.rect.y + (py - plan.rect.y) * ease,
          w: plan.rect.w * (1 - ease),
          h: plan.rect.h * (1 - ease),
        };
      } else if (!anim.zoom) {
        // 多角色图的进无穷小：源图纹理绕窗口中心加速放大爆散，淡出交棒给新槽
        const win = this.diveWindowRect(anim, plan);
        if (win) {
          const ease = k * k;
          const grow = 1 + 2.4 * ease; // 加速放大至 3 倍以上（直到看不清）
          const cx = win.x + win.w / 2;
          const cy = win.y + win.h / 2;
          rect = { x: cx - (win.w * grow) / 2, y: cy - (win.h * grow) / 2, w: win.w * grow, h: win.h * grow };
          opacity = 1 - ease;
        }
      } else {
        continue; // magnify 推入：无叠加层（录制相机深入递归反馈，直到看不清）
      }
      if (!rect) {
        this.diveZooms.delete(anim.boxMap);
        this.disposeDiveQuad(anim);
        this.diveAnims.splice(i, 1);
        continue;
      }
      anim.quad ??= new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide }),
      );
      if (!anim.quad.parent) this.compositeScene.add(anim.quad);
      const quad = anim.quad;
      if (quad.material.map !== rec.target.texture) {
        quad.material.map = rec.target.texture;
        quad.material.needsUpdate = true;
      }
      quad.material.opacity = opacity;
      quad.position.set((rect.x + rect.w / 2) * w, (rect.y + rect.h / 2) * h, 0.2);
      // 旋转/镜像容器的 normal 钻箱：在观测窗端与旋转窗面对齐，在满槽端回归正向
      let rotZ = 0;
      let flipX = 1;
      if (anim.kind === "normal" && anim.orientation) {
        const inv = inverseOrientation(anim.orientation);
        if (inv.rotation !== 0 || inv.mirrored) {
          const ease = k * k * (3 - 2 * k);
          const windowWeight = anim.direction === "in" ? 1 - ease : ease;
          let targetAngle = (inv.mirrored ? 1 : -1) * inv.rotation * (Math.PI / 2);
          while (targetAngle > Math.PI) targetAngle -= Math.PI * 2;
          while (targetAngle <= -Math.PI) targetAngle += Math.PI * 2;
          rotZ = targetAngle * windowWeight;
          if (inv.mirrored) flipX = 1 - 2 * windowWeight;
        }
      }
      quad.rotation.z = rotZ;
      quad.scale.set(rect.w * w * flipX, rect.h * h, 1);
    }
  }

  /** 顶部缩略条：每张卡一面贴本图录制纹理的屏幕空间四边形，外加一圈地图
   *  tint 边框。卡片位置由 LevelPage 计算（弱版本重排），这里只做呈现。
   *  补间在屏幕 px 上进行：画布尺寸变化时当前矩形保持不变（留在观众的
   *  原屏幕位置），目标换算成新 px 后继续滑动，不随 w/h 比例瞬移。 */
  private syncThumbnailQuads(w: number, h: number, dt: number): void {
    const seen = new Set<string>();
    const k = 1 - Math.exp(-THUMBNAIL_TWEEN_SPEED * dt);
    for (const plan of this.thumbnailPlans) {
      if (seen.has(plan.mapId)) continue;
      // 正在切割的卡交给 playThumbnailCut 的屏幕碎片，正常卡让位
      if (this.thumbnailCutting.has(plan.mapId)) continue;
      seen.add(plan.mapId);
      const target = {
        x: plan.rect.x * w,
        y: plan.rect.y * h,
        w: plan.rect.w * w,
        h: plan.rect.h * h,
      };
      let quad = this.thumbnailQuads.get(plan.mapId);
      const wasNew = !quad;
      if (!quad) {
        const map = new THREE.Mesh(
          new THREE.PlaneGeometry(1, 1),
          new THREE.MeshBasicMaterial({ transparent: true }),
        );
        const frame = new THREE.Mesh(
          new THREE.PlaneGeometry(1, 1),
          new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85 }),
        );
        this.compositeScene.add(frame, map);
        quad = {
          map,
          frame,
          mapId: plan.mapId,
          rect: { ...target },
          target: { ...target },
          visible: true,
        };
        this.thumbnailQuads.set(plan.mapId, quad);
      }
      const visible = plan.visible !== false && this.thumbnailFade > 0.004;
      const wasVisible = quad.visible;
      quad.visible = visible;
      quad.target = { ...target };
      // 新建/重新出现/隐藏中的卡不做形变：直接落在目标；可见卡向新目标补间
      if (wasNew || !wasVisible || !visible) {
        quad.rect = { ...quad.target };
      } else {
        const rect = quad.rect;
        const targetRect = quad.target;
        rect.x += (targetRect.x - rect.x) * k;
        rect.y += (targetRect.y - rect.y) * k;
        rect.w += (targetRect.w - rect.w) * k;
        rect.h += (targetRect.h - rect.h) * k;
      }
      quad.map.visible = visible;
      quad.frame.visible = visible;
      if (!visible) continue;
      const rec = this.recorders.get(plan.mapId);
      const rect = quad.rect;
      const pxW = rect.w;
      const pxH = rect.h;
      const cx = rect.x + pxW / 2;
      const cy = rect.y + pxH / 2;
      quad.frame.position.set(cx, cy, 0.04);
      quad.frame.scale.set(pxW + THUMBNAIL_BORDER * 2, pxH + THUMBNAIL_BORDER * 2, 1);
      quad.frame.material.color.copy(this.thumbnailFrameColor(plan.mapId, plan.tint));
      quad.frame.material.opacity = 0.85 * this.thumbnailFade;
      quad.map.material.opacity = this.thumbnailFade;
      quad.map.visible = rec !== undefined;
      if (rec) {
        quad.map.position.set(cx, cy, 0.05);
        quad.map.scale.set(Math.max(pxW, 1), Math.max(pxH, 1), 1);
        if (quad.map.material.map !== rec.target.texture) {
          quad.map.material.map = rec.target.texture;
          quad.map.material.needsUpdate = true;
        }
      }
    }
    for (const [mapId, quad] of [...this.thumbnailQuads]) {
      if (seen.has(mapId)) continue;
      quad.map.removeFromParent();
      quad.frame.removeFromParent();
      quad.map.geometry.dispose();
      quad.map.material.dispose();
      quad.frame.geometry.dispose();
      quad.frame.material.dispose();
      this.thumbnailQuads.delete(mapId);
    }
  }

  /** 槽四边形与槽方案调和：每个槽一面贴本图录制纹理的屏幕空间四边形，
   *  位置/尺寸随布局方案逐帧平滑移动（投影位置）。 */
  private syncQuads(plans: SlotPlan[], w: number, h: number): void {
    const seen = new Set<string>();
    for (const plan of plans) {
      seen.add(plan.key);
      let quad = this.quads.get(plan.key);
      if (!quad) {
        quad = new THREE.Mesh(
          new THREE.PlaneGeometry(1, 1),
          new THREE.MeshBasicMaterial({ transparent: true }),
        );
        this.compositeScene.add(quad);
        this.quads.set(plan.key, quad);
      }
      const rec = this.recorders.get(plan.mapId);
      quad.visible = rec !== undefined;
      if (rec && quad.material.map !== rec.target.texture) {
        quad.material.map = rec.target.texture;
        quad.material.needsUpdate = true;
      }
      quad.material.opacity = plan.alpha;
      quad.position.set((plan.rect.x + plan.rect.w / 2) * w, (plan.rect.y + plan.rect.h / 2) * h, 0);
      quad.scale.set(plan.rect.w * w, plan.rect.h * h, 1);
    }
    for (const [key, quad] of [...this.quads]) {
      if (seen.has(key)) continue;
      quad.removeFromParent();
      quad.geometry.dispose();
      quad.material.dispose();
      this.quads.delete(key);
    }
  }
}
