import * as THREE from "three";
import { DIRECTION_DELTAS } from "../core/direction";
import type { Direction, Orientation, Vec2 } from "../core/direction";
import type { GameState } from "../core/state";

const COLORS = {
  background: 0x0b0e1a,
  floor: 0x161a2e,
  wall: 0x2a3052,
  box: 0x8b93b8,
  flag: 0xf4f1de,
  eye: 0xf8f8ff,
  pupil: 0x0b0e1a,
  players: [0xffd166, 0x64dfdf], // 角色 A / B 的一对互补色，见 docs/vision.md
};

/** 视野边缘留出的格数 */
const VIEW_PADDING = 1;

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
const GLANCE_FORWARD_CHANCE = 0.35; // 闲置瞥视时正视前方（眼睛回中）的概率
const SHINE_PERIOD = 3.2; // 镜像反光扫过一遍的时长（秒）
const SHINE_RANGE = 0.24;

export function roundedRectGeometry(
  width: number,
  height: number,
  corner: number,
): THREE.ShapeGeometry {
  const hw = width / 2;
  const hh = height / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-hw + corner, -hh);
  shape.lineTo(hw - corner, -hh);
  shape.absarc(hw - corner, -hh + corner, corner, -Math.PI / 2, 0, false);
  shape.lineTo(hw, hh - corner);
  shape.absarc(hw - corner, hh - corner, corner, 0, Math.PI / 2, false);
  shape.lineTo(-hw + corner, hh);
  shape.absarc(-hw + corner, hh - corner, corner, Math.PI / 2, Math.PI, false);
  shape.lineTo(-hw, -hh + corner);
  shape.absarc(-hw + corner, -hh + corner, corner, Math.PI, Math.PI * 1.5, false);
  shape.closePath();
  return new THREE.ShapeGeometry(shape);
}

const PLAYER_BODY_GEOMETRY = roundedRectGeometry(0.72, 0.72, 0.12);
const EYE_GEOMETRY = new THREE.CircleGeometry(0.085, 20);
const PUPIL_GEOMETRY = new THREE.CircleGeometry(0.04, 16);
const SHINE_GEOMETRY = new THREE.PlaneGeometry(0.14, 0.56);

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

/** 2D 俯视渲染：正交相机 + 平面图形。常驻实例：角色 A/B 永不销毁，
 *  场景（菜单岛/关卡岛）切换时实体可增删、世界尺寸可换、旗帜按需重建。 */
export class LevelRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  /** 公开场景以便界面层添加装饰（如菜单选项块），游戏逻辑不要往这里放东西 */
  readonly scene = new THREE.Scene();
  private readonly camera: THREE.OrthographicCamera;
  private readonly entityMeshes = new Map<string, THREE.Object3D>();
  private readonly facingGroups = new Map<string, THREE.Group>();
  private readonly playerRigs = new Map<string, PlayerRig>();
  /** 角色颜色：按加入顺序分配（A/B 互补色，见 docs/vision.md） */
  private readonly playerColors = new Map<string, number>();
  /** 目标点圆环组（随场景重建） */
  private flagsGroup: THREE.Group | null = null;
  private readonly clock = new THREE.Clock();
  private cols: number;
  private rows: number;
  private aspect = 1;
  /** 摄像机视野：中心格子坐标 + 半高（格）。autoFit 时自动适配整张地图 */
  private viewCurrent = { cx: 0, cy: 0, h: 8 };
  private viewTarget = { cx: 0, cy: 0, h: 8 };
  private autoFit = true;
  private readonly frameListeners = new Set<() => void>();
  /** 摄像机运动手感：聚焦趋近速度（越大越快）与平移/缩放限速（格/秒）。
   *  转场时调慢可让镜头始终缓慢运动（见 ui/scene.ts）。 */
  focusSpeed = 3.5;
  maxPanSpeed = 18;
  maxZoomSpeed = 14;

  constructor(container: HTMLElement, cols: number, rows: number) {
    this.cols = cols;
    this.rows = rows;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(COLORS.background);

    this.camera = new THREE.OrthographicCamera();
    // 正俯视：x 向右、网格 y 向下，对准地图中心
    this.camera.position.set(this.cols / 2 - 0.5, 10, this.rows / 2 - 0.5);
    this.camera.up.set(0, 0, -1);
    this.camera.lookAt(this.cols / 2 - 0.5, 0, this.rows / 2 - 0.5);

    const resize = () => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      this.renderer.setSize(width, height);
      this.aspect = width / height;
      if (this.autoFit) this.viewTarget = this.fitView();
    };
    window.addEventListener("resize", resize);
    this.viewCurrent = this.viewTarget = this.fitView();
    resize();

    this.renderer.setAnimationLoop(() => this.animate());
  }

  /** 切换世界尺寸（进入关卡时换成关卡地图大小，autoFit 据此取景）。 */
  setWorld(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    if (this.autoFit) this.viewTarget = this.fitView();
  }

  /** 给定地图尺寸的适配取景（纯计算，不改变当前视野）。 */
  fitFor(cols: number, rows: number): { cx: number; cy: number; h: number } {
    return {
      cx: cols / 2 - 0.5,
      cy: rows / 2 - 0.5,
      h: (Math.max(rows, cols / this.aspect) + VIEW_PADDING * 2) / 2,
    };
  }

  /** 角色颜色（目标圆环按绑定角色分段用）。 */
  playerColor(id: string): number {
    return this.playerColors.get(id) ?? COLORS.flag;
  }

  /** 添加常驻角色（游戏全程不销毁，跨场景连续存在）。 */
  addPlayer(id: string, position: Vec2): void {
    if (this.entityMeshes.has(id)) return;
    const color = COLORS.players[this.playerColors.size % COLORS.players.length];
    this.playerColors.set(id, color);
    // 结构：root 定位/补间 → tilt 放平到地面 → squash 挤压拉伸 → facing 朝向/镜像
    // scale.x = -1 会翻转绕序，角色相关材质都需要双面渲染
    const doubleSided = (c: number, opacity = 1) =>
      new THREE.MeshBasicMaterial({
        color: c,
        side: THREE.DoubleSide,
        transparent: opacity < 1,
        opacity,
      });
    const body = new THREE.Mesh(PLAYER_BODY_GEOMETRY, doubleSided(color));
    const shine = new THREE.Mesh(SHINE_GEOMETRY, doubleSided(0xffffff, 0.22));
    shine.position.z = 0.006;
    shine.visible = false;

    const eyeWhites: THREE.Mesh[] = [];
    const pupils: THREE.Mesh[] = [];
    const eyes = new THREE.Group();
    eyes.position.set(0, 0.12, 0.01); // 中间偏上
    for (const side of [-1, 1]) {
      const white = new THREE.Mesh(EYE_GEOMETRY, doubleSided(COLORS.eye));
      white.position.set(side * 0.135, 0, 0);
      const pupil = new THREE.Mesh(PUPIL_GEOMETRY, doubleSided(COLORS.pupil));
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
    // 角色高于黑场遮罩（y=0.04），场景变暗时保持常亮（见 ui/transition.ts）
    root.position.set(position.x, 0.05, position.y);
    root.userData.pos = { x: position.x, y: position.y };
    this.entityMeshes.set(id, root);
    this.facingGroups.set(id, facing);
    this.playerRigs.set(id, {
      squash,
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

  /** 确保箱子实体存在（不存在则创建在指定格；已存在则不动，避免可见瞬移）。 */
  ensureBox(id: string, position: Vec2): void {
    if (this.entityMeshes.has(id)) return;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.7, 0.7),
      new THREE.MeshBasicMaterial({ color: COLORS.box, transparent: true }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(position.x, 0.03, position.y);
    mesh.userData.pos = { x: position.x, y: position.y };
    this.entityMeshes.set(id, mesh);
    this.scene.add(mesh);
  }

  /** 移除不在保留列表中的箱子（角色常驻永不移除；黑场掩护下调用）。 */
  removeBoxesExcept(keep: ReadonlySet<string>): void {
    for (const [id, mesh] of this.entityMeshes) {
      if (this.playerRigs.has(id) || keep.has(id)) continue;
      this.scene.remove(mesh);
      (mesh as THREE.Mesh).geometry?.dispose();
      ((mesh as THREE.Mesh).material as THREE.Material | undefined)?.dispose();
      this.entityMeshes.delete(id);
    }
  }

  /** 重建目标点圆环：按绑定角色的颜色分段，未绑定的目标为中性色。 */
  setFlags(flags: { position: Vec2; colors: number[] }[]): void {
    if (this.flagsGroup) {
      this.scene.remove(this.flagsGroup);
      this.flagsGroup.traverse((obj) => {
        (obj as THREE.Mesh).geometry?.dispose();
        ((obj as THREE.Mesh).material as THREE.Material | undefined)?.dispose();
      });
    }
    const group = new THREE.Group();
    for (const flag of flags) {
      const segments = Math.max(flag.colors.length, 1);
      const seg = (Math.PI * 2) / segments;
      for (let i = 0; i < segments; i++) {
        const arc = new THREE.Mesh(
          new THREE.RingGeometry(0.24, 0.34, 24, 1, Math.PI / 2 - (i + 0.925) * seg, seg * 0.85),
          new THREE.MeshBasicMaterial({ color: flag.colors[i] ?? COLORS.flag }),
        );
        arc.rotation.x = -Math.PI / 2;
        arc.position.set(flag.position.x, 0.02, flag.position.y);
        group.add(arc);
      }
    }
    this.flagsGroup = group;
    this.scene.add(group);
  }

  private fitView(): { cx: number; cy: number; h: number } {
    // 保证整张地图始终完整可见
    return this.fitFor(this.cols, this.rows);
  }

  /**
   * 摄像机聚焦到某个区域：中心格子坐标 + 视野半高（格），平滑平移/缩放过去。
   * immediate 立即到位（初始化用）。界面/关卡过渡使用。
   */
  focus(center: Vec2, halfHeight: number, immediate = false): void {
    this.autoFit = false;
    this.viewTarget = { cx: center.x, cy: center.y, h: halfHeight };
    if (immediate) {
      this.viewCurrent = { ...this.viewTarget };
      // 立即应用相机，使 cellToScreen 在下一帧前即可用（启动直落依赖）
      this.applyView();
    }
  }

  /** 交还镜头控制权：恢复自动适配整张地图（关卡亮起后镜头缓慢就位）。 */
  releaseView(): void {
    this.autoFit = true;
  }

  /** 显式改变角色的注视方向（移动或挤压时），并重置闲置计时。 */
  private setLook(rig: PlayerRig, dx: number, dy: number): void {
    rig.lookTarget = { x: dx, y: dy };
    rig.lastLookSet = this.clock.elapsedTime;
  }

  /** 状态变化后调用，网格位置会平滑过渡到新状态，朝向/镜像同步更新。 */
  sync(state: GameState): void {
    for (const entity of state.entities) {
      const mesh = this.entityMeshes.get(entity.id);
      const previous = (mesh?.userData.target ?? mesh?.userData.pos) as
        | { x: number; y: number }
        | undefined;
      if (mesh) mesh.userData.target = entity.position;
      const facing = this.facingGroups.get(entity.id);
      if (facing) setFacing(facing, entity.orientation);
      const rig = this.playerRigs.get(entity.id);
      // 眼睛看向实际移动方向并保持
      if (rig && previous) {
        const dx = entity.position.x - previous.x;
        const dy = entity.position.y - previous.y;
        if (dx !== 0 || dy !== 0) this.setLook(rig, dx, -dy);
      }
      if (rig) rig.shine.visible = entity.type === "player" && entity.orientation.mirrored;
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

  /** 立即把实体放到某格（无补间），用于跨区域瞬移。 */
  teleportEntity(id: string, position: Vec2): void {
    const mesh = this.entityMeshes.get(id);
    if (!mesh) return;
    mesh.userData.pos = { x: position.x, y: position.y };
    mesh.userData.target = { x: position.x, y: position.y };
  }

  /** 把格子坐标投影到屏幕像素坐标（用于把 DOM 元素对齐到网格）。 */
  cellToScreen(position: Vec2): { x: number; y: number } {
    const v = new THREE.Vector3(position.x, 0, position.y).project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + ((v.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - v.y) / 2) * rect.height,
    };
  }

  /** 实体的所有基础材质（界面层用来做淡入淡出）。 */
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

  /** 每帧渲染后回调（界面层用它让 DOM 与摄像机严格同步）。 */
  addFrameListener(callback: () => void): void {
    this.frameListeners.add(callback);
  }

  removeFrameListener(callback: () => void): void {
    this.frameListeners.delete(callback);
  }

  /** 把当前取景应用到相机（animate 每帧调用；focus immediate 时同步调用）。 */
  private applyView(): void {
    const v = this.viewCurrent;
    this.camera.position.set(v.cx, 10, v.cy);
    this.camera.lookAt(v.cx, 0, v.cy);
    this.camera.top = v.h;
    this.camera.bottom = -v.h;
    this.camera.left = -v.h * this.aspect;
    this.camera.right = v.h * this.aspect;
    this.camera.updateProjectionMatrix();
  }

  private animate(): void {
    const delta = Math.min(this.clock.getDelta(), 0.05);
    const now = this.clock.elapsedTime;

    // 摄像机平滑聚焦（平移 + 缩放），位移/缩放速率受限，镜头始终缓慢运动
    if (this.autoFit) this.viewTarget = this.fitView();
    const v = this.viewCurrent;
    const tv = this.viewTarget;
    const vk = 1 - Math.exp(-this.focusSpeed * delta);
    let dcx = (tv.cx - v.cx) * vk;
    let dcy = (tv.cy - v.cy) * vk;
    let dh = (tv.h - v.h) * vk;
    const pan = Math.hypot(dcx, dcy);
    const maxPan = this.maxPanSpeed * delta;
    if (pan > maxPan && pan > 0) {
      dcx *= maxPan / pan;
      dcy *= maxPan / pan;
    }
    const maxZoom = this.maxZoomSpeed * delta;
    if (Math.abs(dh) > maxZoom) dh = Math.sign(dh) * maxZoom;
    v.cx += dcx;
    v.cy += dcy;
    v.h += dh;
    if (Math.abs(tv.cx - v.cx) + Math.abs(tv.cy - v.cy) + Math.abs(tv.h - v.h) < 0.001) {
      Object.assign(v, tv);
    }
    this.applyView();

    for (const [id, root] of this.entityMeshes) {
      const pos = root.userData.pos as { x: number; y: number };
      const target = root.userData.target as { x: number; y: number } | undefined;
      let vx = 0;
      let vy = 0;
      if (target) {
        // 帧率无关的指数趋近补间
        const t = 1 - Math.exp(-TWEEN_SPEED * delta);
        const nx = pos.x + (target.x - pos.x) * t;
        const ny = pos.y + (target.y - pos.y) * t;
        vx = (nx - pos.x) / Math.max(delta, 1e-4);
        vy = (ny - pos.y) / Math.max(delta, 1e-4);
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
        rig.squeeze.t += delta / SQUEEZE_DURATION;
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

      // 眼睛：缓动到注视方向，瞳孔偏移更多
      const et = 1 - Math.exp(-EYE_EASE * delta);
      rig.look.x += (rig.lookTarget.x - rig.look.x) * et;
      rig.look.y += (rig.lookTarget.y - rig.look.y) * et;
      rig.eyes.position.x = rig.look.x * EYE_LOOK_OFFSET;
      rig.eyes.position.y = 0.12 + rig.look.y * EYE_LOOK_OFFSET;
      for (const pupil of rig.pupils) {
        pupil.position.x = rig.look.x * PUPIL_LOOK_OFFSET;
        pupil.position.y = rig.look.y * PUPIL_LOOK_OFFSET;
      }

      // 眨眼
      if (now >= rig.nextBlink) {
        rig.blinkT = 0;
        rig.nextBlink = now + 2 + Math.random() * 4;
      }
      if (rig.blinkT >= 0) {
        rig.blinkT += delta / BLINK_DURATION;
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
    this.renderer.render(this.scene, this.camera);
    for (const callback of this.frameListeners) callback();
  }

  dispose(): void {
    this.renderer.setAnimationLoop(null);
    this.frameListeners.clear();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
