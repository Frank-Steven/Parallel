import * as THREE from "three";
import type { Rect } from "./geometry";

/**
 * 镜头：本质只有一件事——追踪一个矩形，让它合适地位于画面中央。
 *
 * 追踪目标是一个每帧求值的矩形提供者（TrackTarget），因此：
 * - 菜单/关卡适配整张地图：追踪地图边界的矩形；
 * - 跟随所有角色：追踪所有角色包围盒的矩形；
 * - 聚焦某个角色附近：追踪以该角色为中心的小矩形；
 * 三者对镜头而言完全同构，只是矩形来源不同。
 *
 * 镜头运动始终缓慢平滑：趋近速度 + 平移/变焦限速（转场时 SceneManager
 * 会临时调慢，见 ui/scene.ts）。
 */
export type TrackTarget = () => Rect;

/**
 * 取景有效区（归一化到视口，y 自顶向下）：追踪目标被框在这个区域内，
 * 而不是整个视口。虚拟按键（gameboy 模式）占用屏幕时用它把对焦约束在
 * 剩余区域（见 ui/gameboy.ts）；null = 整个视口。
 */
export interface FramingRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CameraMotion {
  /** 趋近速度（指数趋近系数，越大越快） */
  focusSpeed: number;
  /** 平移限速（格/秒） */
  maxPanSpeed: number;
  /** 变焦限速（半高格/秒） */
  maxZoomSpeed: number;
}

export const DEFAULT_MOTION: CameraMotion = { focusSpeed: 3.5, maxPanSpeed: 18, maxZoomSpeed: 14 };
/** 转场时镜头缓慢运动（平静节奏：趋近与限速都比日常更缓） */
export const TRAVEL_MOTION: CameraMotion = { focusSpeed: 2.0, maxPanSpeed: 8, maxZoomSpeed: 6 };
/** 最小追踪范围（格）：目标矩形不足 3×3 时放大到 3×3，避免变焦过猛、画面过大 */
const MIN_TRACK = 3;

export class Camera {
  /** 追踪矩形边缘的留白（格） */
  padding = 1;
  motion: CameraMotion = { ...DEFAULT_MOTION };
  /** 取景有效区：追踪目标被约束在视口的这个区域内（null = 整个视口） */
  framing: FramingRect | null = null;
  /** 当前视野：中心格子坐标 + 半高（格） */
  private view = { cx: 0, cy: 0, h: 8 };
  private target: TrackTarget = () => ({ minX: 0, minY: 0, maxX: 10, maxY: 10 });
  /** 定向取景（非 null 时取代追踪矩形）：多视角平铺由 SlotPlan 逐帧驱动 */
  /** 当前内部视野快照（含有限性自检用）。 */
  viewSnapshot(): { cx: number; cy: number; h: number } {
    return { ...this.view };
  }

  /** 视野含 NaN/Infinity 时清掉定向模式并立即用追踪目标重建视野（Camera.update 累加一旦 NaN 会自锁）。
   *  返回是否执行了恢复。 */
  recoverFiniteView(aspect: number): boolean {
    const v = this.view;
    if (Number.isFinite(v.cx) && Number.isFinite(v.cy) && Number.isFinite(v.h) && v.h > 0) return false;
    this.directed = null;
    const fitted = this.fit(this.target(), aspect);
    this.view =
      Number.isFinite(fitted.cx) && Number.isFinite(fitted.cy) && Number.isFinite(fitted.h) && fitted.h > 0
        ? fitted
        : { cx: 0, cy: 0, h: 10 };
    return true;
  }

  private directed: { cx: number; cy: number; h: number } | null = null;

  /** 更换追踪目标；immediate 立即就位（启动直落用，画面尚未呈现）。 */
  setTarget(target: TrackTarget, immediate = false, aspect = 1): void {
    this.target = target;
    if (immediate) this.view = this.fit(target(), aspect);
  }

  /**
   * 定向取景模式：不再追踪矩形，直接向给定视野平滑趋近（平移/变焦限速
   * 与追踪模式相同）。多视角平铺的槽由 ViewportLayout 的 SlotPlan 驱动
   * （docs/multiview-parabox.md 第八章）；传 null 回到追踪模式。
   */
  direct(view: { cx: number; cy: number; h: number } | null, immediate = false): void {
    this.directed = view;
    if (view && immediate) this.view = { ...view };
  }

  /**
   * 由追踪矩形计算取景：矩形在取景有效区内居中、完整可见（含留白）；
   * 追踪范围不小于 3×3。有效区小于整个视口时，视野按其占视口的比例放大，
   * 镜头中心相应偏移（有效区中心偏离视口中心多少，镜头就反向偏移多少）。
   */
  private fit(target: Rect, aspect: number): { cx: number; cy: number; h: number } {
    const w = Math.max(target.maxX - target.minX + 1, MIN_TRACK);
    const h = Math.max(target.maxY - target.minY + 1, MIN_TRACK);
    const f = this.framing;
    const fw = f?.w ?? 1;
    const fh = f?.h ?? 1;
    const half = Math.max(h / fh, w / (fw * Math.max(aspect, 1e-4))) / 2 + this.padding;
    const tx = (target.minX + target.maxX) / 2;
    const ty = (target.minY + target.maxY) / 2;
    if (!f) return { cx: tx, cy: ty, h: half };
    // 有效区中心的 NDC 偏移：目标中心落在那里（世界 y 随屏幕向上递减，故 cy 同号偏移）
    const nx = (f.x + f.w / 2) * 2 - 1;
    const ny = 1 - (f.y + f.h / 2) * 2;
    return { cx: tx - nx * half * aspect, cy: ty + ny * half, h: half };
  }

  /** 每帧推进：向目标取景（定向模式为给定视野）平滑趋近，平移/变焦限速。 */
  update(dt: number, aspect: number): void {
    const tv = this.directed ?? this.fit(this.target(), aspect);
    const v = this.view;
    const k = 1 - Math.exp(-this.motion.focusSpeed * dt);
    let dcx = (tv.cx - v.cx) * k;
    let dcy = (tv.cy - v.cy) * k;
    let dh = (tv.h - v.h) * k;
    const pan = Math.hypot(dcx, dcy);
    const maxPan = this.motion.maxPanSpeed * dt;
    if (pan > maxPan && pan > 0) {
      dcx *= maxPan / pan;
      dcy *= maxPan / pan;
    }
    const maxZoom = this.motion.maxZoomSpeed * dt;
    if (Math.abs(dh) > maxZoom) dh = Math.sign(dh) * maxZoom;
    v.cx += dcx;
    v.cy += dcy;
    v.h += dh;
    if (Math.abs(tv.cx - v.cx) + Math.abs(tv.cy - v.cy) + Math.abs(tv.h - v.h) < 0.001) {
      Object.assign(v, tv);
    }
  }

  /** 镜头是否已就位到当前目标（定向模式为给定视野）：转场揭示等
   *  「镜头到位」用——取景没就位就揭示，画面会在亮起后继续漂移。 */
  settled(aspect: number): boolean {
    const tv = this.directed ?? this.fit(this.target(), aspect);
    const v = this.view;
    return Math.abs(tv.cx - v.cx) + Math.abs(tv.cy - v.cy) + Math.abs(tv.h - v.h) < 0.01;
  }

  /** 当前视野覆盖的世界矩形（黑场遮罩跟随用）。 */
  viewRect(aspect: number): Rect {
    const v = this.view;
    const hw = v.h * aspect;
    return { minX: v.cx - hw, minY: v.cy - v.h, maxX: v.cx + hw, maxY: v.cy + v.h };
  }

  /** 镜头就位到给定矩形后的视野（转场预先确定揭示后的画面范围，进出场取「画面外」用）。 */
  previewRect(target: Rect, aspect: number): Rect {
    const v = this.fit(target, aspect);
    const hw = v.h * aspect;
    return { minX: v.cx - hw, minY: v.cy - v.h, maxX: v.cx + hw, maxY: v.cy + v.h };
  }

  /** 把当前取景应用到正交相机。 */
  applyTo(camera: THREE.OrthographicCamera, aspect: number): void {
    const v = this.view;
    camera.position.set(v.cx, 10, v.cy);
    camera.up.set(0, 0, -1);
    camera.lookAt(v.cx, 0, v.cy);
    camera.top = v.h;
    camera.bottom = -v.h;
    camera.left = -v.h * aspect;
    camera.right = v.h * aspect;
    camera.updateProjectionMatrix();
  }
}

/** 视口：镜头在画布上占据的归一化矩形（y 自底向上，与 WebGL 一致）。 */
export interface ViewportRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const FULL_VIEWPORT: ViewportRect = { x: 0, y: 0, w: 1, h: 1 };

/**
 * 镜头组用的正交相机：默认相机只看 layer 0，而多视角平铺的录制把地图内容
 * 分派到各自 layer（WorldRenderer）；直渲模式（菜单/转场）需要看到全部图层。
 */
function makeRigCamera(): THREE.OrthographicCamera {
  const camera = new THREE.OrthographicCamera();
  camera.layers.enableAll();
  return camera;
}

/**
 * 镜头组：把若干镜头排列在画布上。当前游戏只有单镜头全屏；
 * 多视角平铺时由 ViewportLayout 输出的 SlotPlan 逐槽驱动（视口 +
 * 定向取景，见 viewport-layout.ts 与 docs/multiview-parabox.md），
 * 渲染与投影随之分视口进行。
 */
export class CameraRig {
  private readonly slots: { camera: Camera; three: THREE.OrthographicCamera; viewport: ViewportRect }[] =
    [];

  constructor() {
    this.slots.push({ camera: new Camera(), three: makeRigCamera(), viewport: FULL_VIEWPORT });
  }

  /** 主镜头（单镜头时期的一切操作都落在它上面）。 */
  get primary(): Camera {
    return this.slots[0].camera;
  }

  /** 所有镜头的取景有效区（null = 整个视口，见 Camera.framing）。 */
  setFraming(framing: FramingRect | null): void {
    for (const slot of this.slots) slot.camera.framing = framing;
  }

  /** 排列镜头：按给定的视口列表裁增镜头（分屏后手）。 */
  arrange(viewports: ViewportRect[]): void {
    while (this.slots.length < viewports.length) {
      this.slots.push({ camera: new Camera(), three: makeRigCamera(), viewport: FULL_VIEWPORT });
    }
    this.slots.length = Math.max(viewports.length, 1);
    viewports.forEach((viewport, i) => {
      this.slots[i].viewport = viewport;
    });
  }

  /** 逐槽定向取景（多视角平铺由 SlotPlan 驱动；传 null 回到追踪模式）。 */
  direct(slotIndex: number, view: { cx: number; cy: number; h: number } | null): void {
    this.slots[slotIndex]?.camera.direct(view);
  }

  /** 每帧推进所有镜头。canvasW/H 为画布像素尺寸。 */
  update(dt: number, canvasW: number, canvasH: number): void {
    for (const slot of this.slots) {
      slot.camera.update(dt, this.aspectOf(slot.viewport, canvasW, canvasH));
    }
  }

  /** 直渲相机对某 layer 的可见性开关（收拢/黑场走位时隐藏不在槽的地图；
   *  录制相机各用自己的 layer，不受影响）。 */
  setLayerVisible(layer: number, visible: boolean): void {
    for (const slot of this.slots) {
      if (visible) slot.three.layers.enable(layer);
      else slot.three.layers.disable(layer);
    }
  }

  /** 重置为全部 layer 可见（换地形/新场景时：layer 池复用编号，不能残留
   *  上一场转场收拢时写下的禁用位）。 */
  resetLayers(): void {
    for (const slot of this.slots) slot.three.layers.enableAll();
  }

  threeCameras(): THREE.OrthographicCamera[] {
    return this.slots.map((s) => s.three);
  }

  /** 逐视口渲染场景。 */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, canvasW: number, canvasH: number): void {
    renderer.setScissorTest(this.slots.length > 1);
    for (const slot of this.slots) {
      const aspect = this.aspectOf(slot.viewport, canvasW, canvasH);
      slot.camera.applyTo(slot.three, aspect);
      const px = this.pixelsOf(slot.viewport, canvasW, canvasH);
      renderer.setViewport(px.x, px.y, px.w, px.h);
      renderer.setScissor(px.x, px.y, px.w, px.h);
      renderer.render(scene, slot.three);
    }
  }

  /** 所有镜头视野的并集（黑场遮罩跟随用）。 */
  viewRect(canvasW: number, canvasH: number): Rect {
    const rects = this.slots.map((slot) =>
      slot.camera.viewRect(this.aspectOf(slot.viewport, canvasW, canvasH)),
    );
    return rects.reduce((a, b) => ({
      minX: Math.min(a.minX, b.minX),
      minY: Math.min(a.minY, b.minY),
      maxX: Math.max(a.maxX, b.maxX),
      maxY: Math.max(a.maxY, b.maxY),
    }));
  }

  /** 把格子坐标投影为画布内像素坐标（DOM 投影用；slot 默认主镜头）。 */
  project(position: { x: number; y: number }, canvasW: number, canvasH: number, slotIndex = 0): { x: number; y: number } {
    const slot = this.slots[Math.min(slotIndex, this.slots.length - 1)];
    const v = new THREE.Vector3(position.x, 0, position.y).project(slot.three);
    const px = this.pixelsOf(slot.viewport, canvasW, canvasH);
    return {
      x: px.x + ((v.x + 1) / 2) * px.w,
      // 视口 y 自底向上，屏幕 y 自顶向下
      y: canvasH - px.y - px.h + ((1 - v.y) / 2) * px.h,
    };
  }

  private aspectOf(viewport: ViewportRect, canvasW: number, canvasH: number): number {
    return (viewport.w * canvasW) / Math.max(viewport.h * canvasH, 1e-4);
  }

  /** 视口的画布像素矩形（y 自底向上，供 setViewport/setScissor）。 */
  private pixelsOf(viewport: ViewportRect, canvasW: number, canvasH: number) {
    return {
      x: viewport.x * canvasW,
      y: viewport.y * canvasH,
      w: viewport.w * canvasW,
      h: viewport.h * canvasH,
    };
  }
}
