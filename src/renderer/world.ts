import * as THREE from "three";
import { DIRECTION_DELTAS, opposite } from "../core/direction";
import type { Direction, Orientation, Vec2 } from "../core/direction";
import type { GameState } from "../core/state";
import type { Entity } from "../core/entity";
import { Background } from "./background";
import type { BackgroundKind } from "./background";
import { Blackout } from "./blackout";
import { CameraRig } from "./camera";
import type { FramingRect } from "./camera";
import { Effects } from "./effects";
import type { Rect } from "./geometry";
import { MAIN_MAP_ID, localToWorld, makeMapView } from "./map-view";
import type { MapView, TerrainSpec } from "./map-view";
import {
  ACCENT,
  BOX_COLOR,
  CONVEYOR_WRAP,
  CONVEYOR_CORNER_PATH,
  EYE_COLOR,
  FLAG_COLOR,
  KEYHOLE_HOLE,
  KNOB_OFF,
  LAYER,
  PLATE_PAD,
  PLATE_PAD_PRESS,
  PLAYER_COLORS,
  PUPIL_COLOR,
  conveyorArcPose,
  makeConveyor,
  makeDoor,
  makeKeyhole,
  makeKeyMesh,
  makeLamp,
  makeParabox,
  makePlate,
  makePortalFace,
  makeSignalLink,
  makeSwitch,
  roundedRectGeometry,
  BLADE_OFF_Z,
  BLADE_ON_Z,
} from "./theme";
import type { ConveyorArc, DoorRig, KeyholeRig, KeyShape, LampRig, ParaboxRig, PlateMats, SignalLinkRig, SwitchMats } from "./theme";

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

// 渲染分辨率：原生 DPR 在高分屏上代价高昂（3x 屏每帧着色 9 倍像素），
// 封顶 2 并按帧耗自动降档/回升，GPU 占用换几乎不可见的清晰度损失
const PIXEL_RATIO_CAP = 2;
const PIXEL_RATIO_STEPS = [2, 1.75, 1.5, 1.25, 1];
const FRAME_BUDGET_MS = 26; // 帧耗 EMA 持续超过 → 降一档
const FRAME_HEADROOM_MS = 13; // 帧耗 EMA 持续低于 → 升一档
const ADJUST_INTERVAL_S = 1.5; // 两次调整的最小间隔（秒）
const TRANSFER_DURATION = 0.36; // 传送钻入/钻出动画时长（秒）
const TRANSFER_SINK = 0.32; // 钻入/钻出时向传送门内/外沉降的距离（格）
const GLANCE_FORWARD_CHANCE = 0.35; // 闲置瞥视时正视前方（眼睛回中）的概率
const SHINE_PERIOD = 2.6; // 镜像反光扫过一遍的时长（秒）
const SHINE_RANGE = 0.24;
const CONVEYOR_SPEED = 1.2; // 传送带条纹滚动速度（格/秒）
const CONVEYOR_END_FADE = 0.16; // 皮带断头处条纹淡入淡出的宽度（格）

const PLAYER_BODY_GEOMETRY = roundedRectGeometry(0.72, 0.72, 0.12);
const EYE_GEOMETRY = new THREE.CircleGeometry(0.085, 20);
const PUPIL_GEOMETRY = new THREE.CircleGeometry(0.04, 16);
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

/** 角色的动画状态。坐标均在 tilt 系（x 向东、y 向北）。 */
interface PlayerRig {
  squash: THREE.Group;
  facing: THREE.Group;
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
}

/** 整组移除并销毁（几何体/材质；挂在视框 group 下的内容随视框一起销毁）。 */
function disposeGroup(group: THREE.Group): void {
  group.removeFromParent();
  group.traverse((obj) => {
    (obj as THREE.Mesh).geometry?.dispose();
    ((obj as THREE.Mesh).material as THREE.Material | undefined)?.dispose();
  });
}

/**
 * 常驻世界渲染器：2D 俯视（正交相机 + 平面图形）。整个游戏只有一个世界，
 * 场景切换时地形整组换入换出、实体按需增删；角色与镜头常驻。
 * 世界内容按地图视框（MapView）组织：地形/机关挂在各图视框的 group 下，
 * 实体按 mapId 过视框变换落到世界坐标（多 map / 平铺 / parabox 的预备，
 * 见 map-view.ts 与 docs/multiview-parabox.md；当前所有视框均为恒等框架）。
 * 镜头追踪与多视口排列见 camera.ts；显示特效见 effects.ts；黑场见 blackout.ts。
 */
export class WorldRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly rig = new CameraRig();
  readonly background: Background;
  readonly effects: Effects;
  readonly blackout: Blackout;
  private readonly entityMeshes = new Map<string, THREE.Object3D>();
  private readonly facingGroups = new Map<string, THREE.Group>();
  private readonly playerRigs = new Map<string, PlayerRig>();
  /** 各实体当前应用的朝向/镜像（sync/setOrientation 时更新；转场判定角色是否为同一个用） */
  private readonly orientations = new Map<string, Orientation>();
  /** 角色颜色：按加入顺序从配色表取（A/B 互补色，见 docs/vision.md） */
  private readonly playerColors = new Map<string, number>();
  /** 地图视框（mapId → 视框；地形/机关挂在各自视框的 group 下） */
  private readonly mapViews = new Map<string, MapView>();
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
  /** parabox/克隆：箱内微缩渲染（观测窗内容随 sync 的目标地图状态更新） */
  private readonly paraboxRigs = new Map<
    string,
    { rig: ParaboxRig; target: string; minis: Map<string, THREE.Mesh>; shinePhase: number }
  >();
  /** 各视框下的信号连线组（源→消费装置的地面虚点，随场景重建） */
  private readonly signalLinkGroups = new Map<string, THREE.Group>();
  /** 信号连线的激活动画（activeT 趋近 active ? 1 : 0；行波在渲染循环推进） */
  private signalLinks: { rig: SignalLinkRig; source: string; activeT: number; active: boolean }[] = [];
  /** 目标点圆环的首段颜色（微缩渲染的迷你圆环取色用），随 setFlags 重建 */
  private flagColors = new Map<string, number>();
  /** 门的开合动画（openT 趋近 open ? 1 : 0） */
  private readonly doorRigs = new Map<string, { rig: DoorRig; openT: number; open: boolean }>();
  /** 压力板的激活动画（activeT 趋近 active ? 1 : 0） */
  private readonly plateRigs = new Map<string, { mats: PlateMats; activeT: number; active: boolean }>();
  /** 开关：刀闸滑动走 effects.slide，这里只记锁存态做颜色切换 */
  private readonly switchRigs = new Map<string, { rig: SwitchMats & { group: THREE.Group }; on: boolean }>();
  /** 灯的亮灭动画（litT 趋近 lit ? 1 : 0） */
  private readonly lampRigs = new Map<string, { rig: LampRig; litT: number; lit: boolean }>();
  /** 钥匙孔的填实/辉光动画（activeT 趋近 active ? 1 : 0） */
  private readonly keyholeRigs = new Map<
    string,
    { rig: KeyholeRig; color: THREE.Color; activeT: number; active: boolean }
  >();
  /** 进行中的传送钻入/钻出动画（见 playTransfer），id → 动画状态 */
  private readonly transferAnims = new Map<
    string,
    { ghost: THREE.Object3D; from: Vec2; to: Vec2; dirIn: Vec2; dirOut: Vec2; t: number }
  >();
  /** 进行中的切割动画（碎块分离 + 粒子烟雾，见 playCut） */
  private readonly cutAnims: {
    t: number;
    duration: number;
    pieces: { obj: THREE.Object3D; mat: THREE.MeshBasicMaterial; base: number; vx: number; vy: number }[];
  }[] = [];
  private readonly clock = new THREE.Clock();
  private readonly frameListeners = new Set<() => void>();
  private readonly container: HTMLElement;
  private pixelRatioIndex: number;
  private frameMsEma = 16;
  private sinceAdjust = 0;

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    const cap = Math.min(window.devicePixelRatio, PIXEL_RATIO_CAP);
    this.pixelRatioIndex = PIXEL_RATIO_STEPS.findIndex((r) => r <= cap);
    if (this.pixelRatioIndex < 0) this.pixelRatioIndex = PIXEL_RATIO_STEPS.length - 1;
    this.renderer.setPixelRatio(PIXEL_RATIO_STEPS[this.pixelRatioIndex]);
    container.appendChild(this.renderer.domElement);

    this.background = new Background(this.scene);
    this.blackout = new Blackout(this.scene);
    this.effects = new Effects({
      scene: this.scene,
      entityMaterials: (id) => this.entityMaterials(id),
      setEntityVisible: (id, visible) => this.setEntityVisible(id, visible),
    });

    const resize = () => {
      this.renderer.setSize(container.clientWidth, container.clientHeight);
    };
    window.addEventListener("resize", resize);
    resize();

    this.renderer.setAnimationLoop(() => this.animate());
  }

  dispose(): void {
    this.renderer.setAnimationLoop(null);
    this.frameListeners.clear();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // ---------- 地形与镜头 ----------

  /** 切换全局背景（纯底色 / 星空 / 纯黑，见 renderer/background.ts）。 */
  setBackground(kind: BackgroundKind): void {
    this.background.setKind(kind);
  }

  /** 取景有效区：对焦目标被约束在视口的该区域内（虚拟按键模式见 ui/gameboy.ts）。 */
  setFraming(framing: FramingRect | null): void {
    this.rig.setFraming(framing);
  }

  /** 整组换入各地图的地形（黑场掩护下调用）：旧视框连同其上的机关整组销毁。 */
  setTerrains(terrains: TerrainSpec[]): void {
    for (const view of this.mapViews.values()) disposeGroup(view.group);
    this.mapViews.clear();
    this.flagsGroups.clear();
    this.conveyorGroups.clear();
    this.conveyorBelts = [];
    this.portalGroups.clear();
    this.portalMarks = [];
    this.signalLinkGroups.clear();
    this.signalLinks = [];
    this.deviceGroups.clear();
    this.doorRigs.clear();
    this.plateRigs.clear();
    this.switchRigs.clear();
    this.lampRigs.clear();
    this.keyholeRigs.clear();
    this.defaultMapId = terrains[0]?.mapId ?? MAIN_MAP_ID;
    for (const { mapId, group } of terrains) {
      const view = makeMapView(mapId);
      view.group.add(group);
      this.mapViews.set(mapId, view);
      this.scene.add(view.group);
    }
  }

  /** 解析 mapId 对应的视框：未指名或找不到时回落到缺省视框。 */
  private mapViewFor(mapId?: string): MapView | undefined {
    return (
      (mapId !== undefined ? this.mapViews.get(mapId) : undefined) ??
      this.mapViews.get(this.defaultMapId) ??
      this.mapViews.values().next().value
    );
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
    return group;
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

  /** 把图内格子坐标投影到屏幕像素坐标（DOM 元素对齐网格用；mapId 缺省为缺省视框）。 */
  cellToScreen(position: Vec2, mapId?: string): { x: number; y: number } {
    const canvas = this.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const point = this.rig.project(this.worldPos(position, mapId), canvas.width / this.renderer.getPixelRatio(), canvas.height / this.renderer.getPixelRatio());
    return { x: rect.left + point.x, y: rect.top + point.y };
  }

  /** 每帧渲染后回调（界面层用它让 DOM 与镜头严格同步）。 */
  addFrameListener(callback: () => void): void {
    this.frameListeners.add(callback);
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
    if (this.entityMeshes.has(id)) return;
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
    root.userData.pos = { x: position.x, y: position.y };
    this.entityMeshes.set(id, root);
    this.facingGroups.set(id, facing);
    this.playerRigs.set(id, {
      squash,
      facing,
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
    });
    this.scene.add(root);
  }

  /** 移除不在保留列表中的角色（启动直落就位用，画面尚未呈现）。 */
  removePlayersExcept(keep: ReadonlySet<string>): void {
    for (const id of [...this.entityMeshes.keys()]) {
      if (this.playerRigs.has(id) && !keep.has(id)) this.removePlayer(id);
    }
  }

  /** 立即移除单个角色（角色走出画面后调用；几何体是共享的模块级常量，只销毁材质）。 */
  removePlayer(id: string): void {
    const mesh = this.entityMeshes.get(id);
    if (!mesh || !this.playerRigs.has(id)) return;
    this.scene.remove(mesh);
    mesh.traverse((obj) => {
      ((obj as THREE.Mesh).material as THREE.Material | undefined)?.dispose?.();
    });
    this.entityMeshes.delete(id);
    this.playerRigs.delete(id);
    this.facingGroups.delete(id);
    this.playerColors.delete(id);
    this.orientations.delete(id);
  }

  /** 实体当前应用的朝向/镜像（未同步过的角色视为不旋转不镜像）。 */
  orientationOf(id: string): Orientation | undefined {
    return this.orientations.get(id);
  }

  /** 应用朝向/镜像：facing 组变换 + 镜像特征（眼睛反色、扫过身体的反光条）。 */
  setOrientation(id: string, orientation: Orientation): void {
    this.orientations.set(id, orientation);
    const facing = this.facingGroups.get(id);
    if (facing) setFacing(facing, orientation);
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
    if (this.entityMeshes.has(id)) return;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.7, 0.7),
      new THREE.MeshBasicMaterial({ color: color ?? BOX_COLOR, transparent: true }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(position.x, LAYER.device, position.y);
    mesh.userData.pos = { x: position.x, y: position.y };
    this.entityMeshes.set(id, mesh);
    this.scene.add(mesh);
  }

  /** 移除不在保留列表中的箱子/钥匙/parabox（角色常驻不由这里移除；黑场掩护下调用）。 */
  removeBoxesExcept(keep: ReadonlySet<string>): void {
    for (const [id, mesh] of this.entityMeshes) {
      if (this.playerRigs.has(id) || keep.has(id)) continue;
      this.scene.remove(mesh);
      mesh.traverse((obj) => {
        (obj as THREE.Mesh).geometry?.dispose();
        ((obj as THREE.Mesh).material as THREE.Material | undefined)?.dispose?.();
      });
      this.entityMeshes.delete(id);
      this.paraboxRigs.delete(id);
    }
  }

  /**
   * 重建箱子层（黑场掩护下调用）：移除不在清单中的、补齐缺失的；
   * 同 id 箱子（连跳时从上一关保留）重着色为新配色并瞬时就位——
   * 箱子应随地图一起亮起，相对地图位置不变，不能可见地滑向新位置或沿用旧配色。
   * position 为图内坐标，按 mapId 过视框变换落到世界。
   */
  setBoxes(boxes: { id: string; position: Vec2; color?: number; mapId?: string }[]): void {
    this.removeBoxesExcept(new Set(boxes.map((box) => box.id)));
    for (const box of boxes) {
      const position = this.worldPos(box.position, box.mapId);
      this.ensureBox(box.id, position, box.color);
      const mesh = this.entityMeshes.get(box.id) as THREE.Mesh | undefined;
      if (!mesh) continue;
      (mesh.material as THREE.MeshBasicMaterial).color.set(box.color ?? BOX_COLOR);
      this.teleportEntity(box.id, position);
    }
  }

  /** 重建传送带视觉：带面按出口方向定向（转角带按入口加转弯环），滚动动画在渲染循环中统一推进。
   *  position 为图内坐标，按 mapId 挂到对应视框下；传送链不跨图（寻址键带所属视框）。 */
  setConveyors(conveyors: { position: Vec2; entrance: Direction; exit: Direction; mapId?: string }[]): void {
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
   * 传送动画：实体在入口侧的标记点里边缩没边钻入，分身同时从出口侧的标记点
   *  钻出并长大到原尺寸（钻进去同时钻出来），结束后原体在出口就位。
   *  from/to 为图内坐标 + mapId（传送前后的位置）。
   */
  playTransfer(
    id: string,
    from: { position: Vec2; mapId?: string },
    to: { position: Vec2; mapId?: string },
  ): void {
    const mesh = this.entityMeshes.get(id);
    if (!mesh) return;
    this.cancelTransfer(id);
    const fromW = this.worldPos(from.position, from.mapId);
    const toW = this.worldPos(to.position, to.mapId);
    const ghost = mesh.clone();
    ghost.scale.setScalar(0.001);
    this.scene.add(ghost);
    mesh.userData.target = toW;
    this.transferAnims.set(id, {
      ghost,
      from: fromW,
      to: toW,
      dirIn: this.portalDirection(fromW, false),
      dirOut: this.portalDirection(toW, true),
      t: 0,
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
    const anim = this.transferAnims.get(id);
    if (!anim) return;
    anim.ghost.removeFromParent();
    const mesh = this.entityMeshes.get(id);
    if (mesh) {
      mesh.scale.setScalar(1);
      mesh.userData.pos = { x: anim.to.x, y: anim.to.y };
      mesh.position.set(anim.to.x, mesh.position.y, anim.to.y);
    }
    this.transferAnims.delete(id);
  }

  /** 重建信号绑定连线：每个信号源到其消费装置的一串地面虚点（常态暗淡，
   *  源激活时点亮成行波流向装置；激活态由 updateDevices 的 sourcesActive 驱动）。 */
  setSignalLinks(links: { from: Vec2; to: Vec2; source: string; mapId?: string }[]): void {
    for (const group of this.signalLinkGroups.values()) disposeGroup(group);
    this.signalLinkGroups.clear();
    this.signalLinks = [];
    for (const link of links) {
      const rig = makeSignalLink(link.from, link.to);
      this.deviceGroup(this.signalLinkGroups, link.mapId).add(rig.group);
      this.signalLinks.push({ rig, source: link.source, activeT: 0, active: false });
    }
  }

  /** 重建目标点圆环：按绑定角色的颜色分段，未绑定的目标为中性色。
   *  position 为图内坐标，按 mapId 挂到对应视框下。 */
  setFlags(flags: { id: string; position: Vec2; colors: number[]; mapId?: string; hidden?: boolean }[]): void {
    for (const group of this.flagsGroups.values()) disposeGroup(group);
    this.flagsGroups.clear();
    this.flagColors.clear();
    for (const flag of flags) this.flagColors.set(flag.id, flag.colors[0] ?? FLAG_COLOR);
    for (const flag of flags) {
      if (flag.hidden) continue; // 只登记取色（微缩渲染用），不全尺寸绘制
      const segments = Math.max(flag.colors.length, 1);
      const seg = (Math.PI * 2) / segments;
      for (let i = 0; i < segments; i++) {
        const arc = new THREE.Mesh(
          new THREE.RingGeometry(0.24, 0.34, 24, 1, Math.PI / 2 - (i + 0.925) * seg, seg * 0.85),
          new THREE.MeshBasicMaterial({ color: flag.colors[i] ?? FLAG_COLOR }),
        );
        arc.rotation.x = -Math.PI / 2;
        arc.position.set(flag.position.x, LAYER.body, flag.position.y);
        this.deviceGroup(this.flagsGroups, flag.mapId).add(arc);
      }
    }
  }

  /** 重建钥匙实体：配对形状的小图形（见 theme.keyShapeGeometry），随状态移动。
   *  与箱子共用实体表（sync 驱动位移、removeBoxesExcept 统一清理）。 */
  setKeys(keys: { id: string; position: Vec2; shape: KeyShape; color: number; mapId?: string }[]): void {
    for (const key of keys) {
      if (this.entityMeshes.has(key.id)) continue;
      const group = makeKeyMesh(key.shape, key.color);
      const position = this.worldPos(key.position, key.mapId);
      group.position.set(position.x, 0, position.y);
      group.userData.pos = { x: position.x, y: position.y };
      this.entityMeshes.set(key.id, group);
      this.scene.add(group);
    }
  }

  /** 重建 parabox/克隆实体：边框 + 观测窗，窗内微缩绘制目标地图（地形已随构造 baked，
   *  窗内实体标记由 sync 动态维护）。与箱子共用实体表（sync 驱动位移、removeBoxesExcept 清理）。 */
  setParaboxes(
    boxes: { id: string; position: Vec2; target: string; tiles: string[]; clone?: boolean; mapId?: string }[],
  ): void {
    for (const box of boxes) {
      if (this.entityMeshes.has(box.id)) continue;
      const rig = makeParabox(box.tiles, box.clone ?? false);
      const position = this.worldPos(box.position, box.mapId);
      rig.group.position.set(position.x, 0, position.y);
      rig.group.userData.pos = { x: position.x, y: position.y };
      this.entityMeshes.set(box.id, rig.group);
      this.paraboxRigs.set(box.id, {
        rig,
        target: box.target,
        minis: new Map(),
        shinePhase: Math.random() * SHINE_PERIOD,
      });
      this.scene.add(rig.group);
    }
  }

  /** 窗内实体标记：按类型简化绘制（嵌套深度 ≥1 的代理呈现，见 docs/multiview-parabox.md §7.4；
   *  内图中的 parabox 不再递归开窗，只是色块）。 */
  private makeMini(entity: Entity): THREE.Mesh {
    const flat = (geometry: THREE.BufferGeometry, color: THREE.ColorRepresentation, y: number) => {
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color }));
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = y;
      return mesh;
    };
    switch (entity.type) {
      case "player":
        return flat(new THREE.PlaneGeometry(0.55, 0.55), this.playerColors.get(entity.id) ?? PLAYER_COLORS[0], 0.042);
      case "box":
      case "key": {
        const full = this.entityMeshes.get(entity.id);
        let color: THREE.ColorRepresentation = BOX_COLOR;
        full?.traverse((obj) => {
          const mat = (obj as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
          if (mat?.isMeshBasicMaterial) color = mat.color.getHex();
        });
        return flat(new THREE.PlaneGeometry(0.5, 0.5), color, 0.04);
      }
      case "parabox":
      case "clone":
        return flat(new THREE.PlaneGeometry(0.6, 0.6), 0x3a4166, 0.04);
      case "flag":
        return flat(new THREE.RingGeometry(0.14, 0.24, 12), this.flagColors.get(entity.id) ?? FLAG_COLOR, 0.038);
      case "door": {
        const bar = flat(new THREE.PlaneGeometry(0.9, 0.24), 0x1d2340, 0.038);
        if (entity.orientation.rotation % 2 === 1) bar.rotation.z = Math.PI / 2;
        return bar;
      }
      case "conveyor":
        return flat(new THREE.PlaneGeometry(0.4, 0.4), KNOB_OFF, 0.038);
      case "plate":
        return flat(new THREE.RingGeometry(0.12, 0.2, 12), KNOB_OFF, 0.038);
      case "switch":
        return flat(new THREE.PlaneGeometry(0.3, 0.3), KNOB_OFF, 0.038);
      case "lamp":
        return flat(new THREE.CircleGeometry(0.18, 12), KNOB_OFF, 0.038);
      case "keyhole":
        return flat(new THREE.CircleGeometry(0.14, 12), 0x3a4166, 0.038);
    }
  }

  /** 重建静态机关层（门/压力板/开关/灯/钥匙孔；位置不变、状态由 updateDevices 驱动）。
   *  门/灯带信号模式：或（any）任一源即开、与（all）全部源齐备才开，样式有区分（见 theme）。 */
  setDevices(spec: {
    doors?: { id: string; position: Vec2; rotation?: number; mode?: "any" | "all"; mapId?: string }[];
    plates?: { id: string; position: Vec2; mapId?: string }[];
    switches?: { id: string; position: Vec2; mapId?: string }[];
    lamps?: { id: string; position: Vec2; mode?: "any" | "all"; mapId?: string }[];
    keyholes?: { id: string; position: Vec2; shape: KeyShape; color: number; mapId?: string }[];
  }): void {
    for (const group of this.deviceGroups.values()) disposeGroup(group);
    this.deviceGroups.clear();
    this.doorRigs.clear();
    this.plateRigs.clear();
    this.switchRigs.clear();
    this.lampRigs.clear();
    this.keyholeRigs.clear();
    for (const door of spec.doors ?? []) {
      const rig = makeDoor(door.rotation ?? 0, door.mode ?? "any");
      rig.group.position.set(door.position.x, 0, door.position.y);
      this.deviceGroup(this.deviceGroups, door.mapId).add(rig.group);
      this.doorRigs.set(door.id, { rig, openT: 0, open: false });
    }
    for (const plate of spec.plates ?? []) {
      const made = makePlate();
      made.group.position.set(plate.position.x, 0, plate.position.y);
      this.deviceGroup(this.deviceGroups, plate.mapId).add(made.group);
      this.plateRigs.set(plate.id, { mats: made, activeT: 0, active: false });
    }
    for (const sw of spec.switches ?? []) {
      const rig = makeSwitch(false);
      rig.group.position.set(sw.position.x, 0, sw.position.y);
      this.deviceGroup(this.deviceGroups, sw.mapId).add(rig.group);
      this.switchRigs.set(sw.id, { rig, on: false });
    }
    for (const lamp of spec.lamps ?? []) {
      const rig = makeLamp(lamp.mode ?? "any");
      rig.group.position.set(lamp.position.x, 0, lamp.position.y);
      this.deviceGroup(this.deviceGroups, lamp.mapId).add(rig.group);
      this.lampRigs.set(lamp.id, { rig, litT: 0, lit: false });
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
      });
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
      /** 当前激活的信号源 id（信号连线的点亮/行波） */
      sourcesActive?: ReadonlySet<string>;
    },
    snap = false,
  ): void {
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
    for (const link of this.signalLinks) {
      link.active = state.sourcesActive?.has(link.source) ?? link.active;
      if (snap) link.activeT = link.active ? 1 : 0;
    }
  }

  /** 切割视觉：物体裂成两半向两侧分离淡出，伴随一小团粒子烟雾（见 docs/vision.md）。
   *  原实体立即隐藏（状态恢复时由界面层重新置为可见）；delay 用于连锁切割的错拍播放。 */
  playCut(id: string, delay = 0): void {
    const mesh = this.entityMeshes.get(id);
    if (!mesh || !mesh.visible) return;
    const pos = mesh.userData.pos as Vec2;
    let color = this.playerColors.get(id) ?? BOX_COLOR;
    if (!this.playerColors.has(id)) {
      mesh.traverse((obj) => {
        const mat = (obj as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
        if (mat?.isMeshBasicMaterial) color = mat.color.getHex();
      });
    }
    mesh.visible = false;
    const pieces: { obj: THREE.Object3D; mat: THREE.MeshBasicMaterial; base: number; vx: number; vy: number }[] = [];
    const halfGeometry = new THREE.PlaneGeometry(0.34, 0.66);
    for (const side of [-1, 1]) {
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide });
      const half = new THREE.Mesh(halfGeometry, mat);
      half.rotation.x = -Math.PI / 2;
      half.position.set(pos.x + side * 0.17, LAYER.player, pos.y);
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
      this.scene.add(puff);
      const angle = Math.random() * Math.PI * 2;
      const speed = 0.9 + Math.random() * 1.4;
      pieces.push({ obj: puff, mat, base: 0.65, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed });
    }
    this.cutAnims.push({ t: -delay, duration: 0.45, pieces });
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
   *  实体位置为图内坐标（Cell），按其 mapId 的视框变换落到世界。 */
  sync(state: GameState): void {
    for (const entity of state.entities.values()) {
      const mesh = this.entityMeshes.get(entity.id);
      const previous = (mesh?.userData.target ?? mesh?.userData.pos) as
        | { x: number; y: number }
        | undefined;
      const world = this.worldPos(entity.position, entity.mapId);
      if (mesh) mesh.userData.target = world;
      this.setOrientation(entity.id, entity.orientation);
      const rig = this.playerRigs.get(entity.id);
      // 眼睛看向实际移动方向并保持
      if (rig && previous) {
        const dx = world.x - previous.x;
        const dy = world.y - previous.y;
        if (dx !== 0 || dy !== 0) this.setLook(rig, dx, -dy);
      }
    }
    // parabox 观测窗：目标地图内的实体微缩标记随状态增删/移动
    if (this.paraboxRigs.size > 0) {
      const byMap = new Map<string, Entity[]>();
      for (const entity of state.entities.values()) {
        const list = byMap.get(entity.mapId) ?? [];
        list.push(entity);
        byMap.set(entity.mapId, list);
      }
      for (const parabox of this.paraboxRigs.values()) {
        const seen = new Set<string>();
        for (const entity of byMap.get(parabox.target) ?? []) {
          seen.add(entity.id);
          let mini = parabox.minis.get(entity.id);
          if (!mini) {
            mini = this.makeMini(entity);
            parabox.rig.window.add(mini);
            parabox.minis.set(entity.id, mini);
          }
          mini.position.x = entity.position.x;
          mini.position.z = entity.position.y;
        }
        for (const [id, mini] of [...parabox.minis]) {
          if (seen.has(id)) continue;
          mini.removeFromParent();
          mini.geometry.dispose();
          (mini.material as THREE.Material).dispose();
          parabox.minis.delete(id);
        }
      }
    }
  }

  /** 移动被阻挡时的视觉反馈：向挤压方向挤出（缩短/拉长/位移）再弹回。 */
  nudge(id: string, direction: Direction): void {
    const rig = this.playerRigs.get(id);
    if (!rig) return;
    const delta = DIRECTION_DELTAS[direction];
    rig.squeeze = { x: delta.x, y: -delta.y, t: 0 };
    this.setLook(rig, delta.x, -delta.y);
  }

  /** 直接设置实体的目标位置并看向移动方向（菜单等非规则场景使用）。 */
  moveEntity(id: string, position: Vec2): void {
    const mesh = this.entityMeshes.get(id);
    if (!mesh) return;
    const current = (mesh.userData.target ?? mesh.userData.pos) as Vec2;
    mesh.userData.target = { x: position.x, y: position.y };
    const rig = this.playerRigs.get(id);
    const dx = position.x - current.x;
    const dy = position.y - current.y;
    if (rig && (dx !== 0 || dy !== 0)) this.setLook(rig, dx, -dy);
  }

  /** 立即把实体放到某格（无补间），用于黑场掩护下的就位。 */
  teleportEntity(id: string, position: Vec2): void {
    const mesh = this.entityMeshes.get(id);
    if (!mesh) return;
    mesh.userData.pos = { x: position.x, y: position.y };
    mesh.userData.target = { x: position.x, y: position.y };
  }

  /** 实体的所有基础材质（特效层做淡入淡出用）。 */
  entityMaterials(id: string): THREE.MeshBasicMaterial[] {
    const mesh = this.entityMeshes.get(id);
    if (!mesh) return [];
    const mats: THREE.MeshBasicMaterial[] = [];
    mesh.traverse((obj) => {
      const mat = (obj as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
      if (mat?.isMeshBasicMaterial) mats.push(mat);
    });
    return mats;
  }

  /** 显示/隐藏实体（淡出后彻底移除出画面用）。 */
  setEntityVisible(id: string, visible: boolean): void {
    const mesh = this.entityMeshes.get(id);
    if (mesh) mesh.visible = visible;
  }

  /** 实体的当前渲染位置（经补间后的实际画面位置）。 */
  entityPosition(id: string): Vec2 | undefined {
    const mesh = this.entityMeshes.get(id);
    return mesh ? (mesh.userData.pos as Vec2) : undefined;
  }

  // ---------- 渲染循环 ----------

  /** 应用当前像素比档位（setSize 让画布缓冲随之重建）。 */
  private applyPixelRatio(): void {
    this.renderer.setPixelRatio(PIXEL_RATIO_STEPS[this.pixelRatioIndex]);
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
  }

  /** 帧耗 EMA 驱动像素比降档/回升：慢则降、富余则升，间隔受限防抖。 */
  private adaptPixelRatio(rawDt: number): void {
    this.frameMsEma = this.frameMsEma * 0.94 + Math.min(rawDt, 0.1) * 1000 * 0.06;
    this.sinceAdjust += rawDt;
    if (this.sinceAdjust < ADJUST_INTERVAL_S) return;
    if (this.frameMsEma > FRAME_BUDGET_MS && this.pixelRatioIndex < PIXEL_RATIO_STEPS.length - 1) {
      this.pixelRatioIndex++;
      this.applyPixelRatio();
      this.sinceAdjust = 0;
      this.frameMsEma = 16;
    } else if (
      this.frameMsEma < FRAME_HEADROOM_MS &&
      this.pixelRatioIndex > 0 &&
      PIXEL_RATIO_STEPS[this.pixelRatioIndex - 1] <= Math.min(window.devicePixelRatio, PIXEL_RATIO_CAP)
    ) {
      this.pixelRatioIndex--;
      this.applyPixelRatio();
      this.sinceAdjust = 0;
      this.frameMsEma = 16;
    }
  }

  private animate(): void {
    const rawDt = this.clock.getDelta();
    const dt = Math.min(rawDt, 0.05);
    const now = this.clock.elapsedTime;
    const canvas = this.renderer.domElement;
    const w = canvas.width / this.renderer.getPixelRatio();
    const h = canvas.height / this.renderer.getPixelRatio();
    this.adaptPixelRatio(rawDt);

    // 镜头：追踪矩形平滑就位，逐视口渲染
    this.rig.update(dt, w, h);
    const view = this.rig.viewRect(w, h);
    this.blackout.tick(dt, view);
    this.background.tick(now, view, canvas.height);
    this.effects.tick(dt);

    for (const [id, root] of this.entityMeshes) {
      if (this.transferAnims.has(id)) continue; // 传送动画接管位置与缩放
      const pos = root.userData.pos as { x: number; y: number };
      const target = root.userData.target as { x: number; y: number } | undefined;
      let vx = 0;
      let vy = 0;
      if (target) {
        // 帧率无关的指数趋近补间
        const t = 1 - Math.exp(-TWEEN_SPEED * dt);
        const nx = pos.x + (target.x - pos.x) * t;
        const ny = pos.y + (target.y - pos.y) * t;
        vx = (nx - pos.x) / Math.max(dt, 1e-4);
        vy = (ny - pos.y) / Math.max(dt, 1e-4);
        pos.x = nx;
        pos.y = ny;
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

      // 眼睛：缓动到注视方向（tilt 系），瞳孔偏移更多
      const et = 1 - Math.exp(-EYE_EASE * dt);
      rig.look.x += (rig.lookTarget.x - rig.look.x) * et;
      rig.look.y += (rig.lookTarget.y - rig.look.y) * et;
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

      // 眨眼
      if (now >= rig.nextBlink) {
        rig.blinkT = 0;
        rig.nextBlink = now + 2 + Math.random() * 4;
      }
      if (rig.blinkT >= 0) {
        rig.blinkT += dt / BLINK_DURATION;
        let scaleY = 1;
        if (rig.blinkT >= 1) {
          rig.blinkT = -1;
        } else {
          scaleY = 1 - 0.85 * Math.sin(Math.PI * rig.blinkT);
        }
        for (const white of rig.eyeWhites) white.scale.y = scaleY;
      }

      // 镜像反光：纵向亮条缓慢水平扫过
      if (rig.shine.visible) {
        const phase = ((now + rig.shinePhase) % SHINE_PERIOD) / SHINE_PERIOD;
        rig.shine.position.x = -SHINE_RANGE + phase * SHINE_RANGE * 2;
      }
    }

    // 传送带条纹滚动：整格周期回绕，同向相邻带相位一致、跨格连续（条纹可略微探出格缘）；
    // 皮带断头的端点处条纹淡入淡出，不突兀地凭空出现/消失。
    // 转角带的人字沿整条转角路径（入口直道→圆弧→出口直道）恒速推进，
    // 走出出口格缘后隐藏待命，由下游带的人字接管。
    const beltOffset = now * CONVEYOR_SPEED;
    for (const stripe of this.conveyorBelts) {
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

    // 克隆的镜像反光条：缓慢扫过观测窗
    for (const parabox of this.paraboxRigs.values()) {
      const shine = parabox.rig.shine;
      if (!shine) continue;
      const phase = ((now + parabox.shinePhase) % SHINE_PERIOD) / SHINE_PERIOD;
      shine.position.x = -0.26 + phase * 0.52;
    }

    // 传送钻入/钻出：原体在入口标记点缩没，分身同时从出口标记点长出（见 playTransfer）
    for (const [id, anim] of [...this.transferAnims]) {
      anim.t += dt / TRANSFER_DURATION;
      const k = Math.min(anim.t, 1);
      const ease = k * k * (3 - 2 * k);
      const mesh = this.entityMeshes.get(id);
      if (!mesh) {
        anim.ghost.removeFromParent();
        this.transferAnims.delete(id);
        continue;
      }
      // 层叠高度（y）保持原值：角色在黑场之上、机关在地板之上，补间只写 x/z
      mesh.position.set(
        anim.from.x + anim.dirIn.x * TRANSFER_SINK * ease,
        mesh.position.y,
        anim.from.y + anim.dirIn.y * TRANSFER_SINK * ease,
      );
      mesh.scale.setScalar(Math.max(1 - ease, 0.001));
      anim.ghost.position.set(
        anim.to.x - anim.dirOut.x * TRANSFER_SINK * (1 - ease),
        anim.ghost.position.y,
        anim.to.y - anim.dirOut.y * TRANSFER_SINK * (1 - ease),
      );
      anim.ghost.scale.setScalar(Math.max(ease, 0.001));
      if (anim.t >= 1) {
        anim.ghost.removeFromParent();
        mesh.scale.setScalar(1);
        mesh.userData.pos = { x: anim.to.x, y: anim.to.y };
        mesh.position.set(anim.to.x, mesh.position.y, anim.to.y);
        this.transferAnims.delete(id);
      }
    }

    // 机关状态动画：开合/激活参数指数趋近目标，材质随参数插值
    const deviceEase = 1 - Math.exp(-10 * dt);
    for (const door of this.doorRigs.values()) {
      door.openT += ((door.open ? 1 : 0) - door.openT) * deviceEase;
      const [left, right] = door.rig.halves;
      left.position.x = -0.25 - door.openT * 0.38;
      right.position.x = 0.25 + door.openT * 0.38;
      const opacity = 1 - door.openT * 0.85;
      door.rig.mats[0].opacity = opacity;
      door.rig.mats[1].opacity = opacity;
      door.rig.seamMat.opacity = 1 - door.openT;
    }
    for (const plate of this.plateRigs.values()) {
      plate.activeT += ((plate.active ? 1 : 0) - plate.activeT) * deviceEase;
      plate.mats.padMat.color.copy(PLATE_PAD).lerp(PLATE_PAD_PRESS, plate.activeT);
    }
    for (const lamp of this.lampRigs.values()) {
      lamp.litT += ((lamp.lit ? 1 : 0) - lamp.litT) * deviceEase;
      lamp.rig.coreMat.color.copy(KNOB_OFF).lerp(ACCENT, lamp.litT);
      lamp.rig.glowMat.opacity = lamp.litT * 0.4;
    }
    for (const keyhole of this.keyholeRigs.values()) {
      keyhole.activeT += ((keyhole.active ? 1 : 0) - keyhole.activeT) * deviceEase;
      keyhole.rig.fillMat.color.copy(KEYHOLE_HOLE).lerp(keyhole.color, keyhole.activeT);
      keyhole.rig.glowMat.opacity = keyhole.activeT * 0.35;
    }
    // 信号连线：常态暗淡；源激活时点亮，行波沿连线流向消费装置
    for (const link of this.signalLinks) {
      link.activeT += ((link.active ? 1 : 0) - link.activeT) * deviceEase;
      for (const dot of link.rig.dots) {
        const frac = dot.userData.frac as number;
        const wave = Math.max(0, Math.sin((frac - now * 0.6) * Math.PI * 2)) ** 2;
        (dot.material as THREE.MeshBasicMaterial).opacity =
          0.1 + link.activeT * (0.15 + 0.55 * wave);
      }
    }

    // 切割动画：碎块分离加速淡出，烟雾四散
    for (let i = this.cutAnims.length - 1; i >= 0; i--) {
      const anim = this.cutAnims[i];
      anim.t += dt;
      if (anim.t < 0) continue;
      const p = Math.min(anim.t / anim.duration, 1);
      const fade = 1 - p * p; // 加速淡出
      for (const piece of anim.pieces) {
        piece.obj.position.x += piece.vx * dt;
        piece.obj.position.z += piece.vy * dt;
        piece.mat.opacity = piece.base * fade;
      }
      if (p >= 1) {
        for (const piece of anim.pieces) {
          piece.obj.removeFromParent();
          (piece.obj as THREE.Mesh).geometry?.dispose();
          piece.mat.dispose();
        }
        this.cutAnims.splice(i, 1);
      }
    }

    this.rig.render(this.renderer, this.scene, w, h);
    for (const callback of this.frameListeners) callback();
  }
}
