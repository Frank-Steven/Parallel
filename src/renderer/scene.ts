import * as THREE from "three";
import { DIRECTION_DELTAS } from "../core/direction";
import type { Direction, Orientation, Vec2 } from "../core/direction";
import type { LevelData } from "../core/level";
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

/** 2D 俯视渲染：正交相机 + 平面图形，把 GameState 画出来，位置变化用补间动画过渡。 */
export class LevelRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  /** 公开场景以便界面层添加装饰（如菜单选项块），游戏逻辑不要往这里放东西 */
  readonly scene = new THREE.Scene();
  /** 环境材质（地板、墙），用于调暗环境而保留角色 */
  private readonly envMaterials: THREE.MeshBasicMaterial[] = [];
  private readonly camera: THREE.OrthographicCamera;
  private readonly entityMeshes = new Map<string, THREE.Object3D>();
  private readonly facingGroups = new Map<string, THREE.Group>();
  private readonly playerRigs = new Map<string, PlayerRig>();
  private readonly clock = new THREE.Clock();
  private readonly cols: number;
  private readonly rows: number;
  private state: GameState;
  private aspect = 1;
  /** 摄像机视野：中心格子坐标 + 半高（格）。autoFit 时自动适配整张地图 */
  private viewCurrent = { cx: 0, cy: 0, h: 8 };
  private viewTarget = { cx: 0, cy: 0, h: 8 };
  private autoFit = true;
  private readonly frameListeners = new Set<() => void>();
  /** 摄像机运动手感：聚焦趋近速度（越大越快）与平移/缩放限速（格/秒）。
   *  转场时调慢可让镜头始终缓慢运动（见 ui/menu.ts）。 */
  focusSpeed = 3.5;
  maxPanSpeed = 18;
  maxZoomSpeed = 14;

  constructor(
    container: HTMLElement,
    level: LevelData,
    state: GameState,
    options?: { drawTerrain?: boolean },
  ) {
    this.state = state;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(COLORS.background);

    const map = level.maps[0];
    this.rows = map.tiles.length;
    this.cols = map.tiles[0].length;
    this.camera = new THREE.OrthographicCamera();
    // 正俯视：x 向右、网格 y 向下，对准地图中心
    this.camera.position.set(this.cols / 2 - 0.5, 10, this.rows / 2 - 0.5);
    this.camera.up.set(0, 0, -1);
    this.camera.lookAt(this.cols / 2 - 0.5, 0, this.rows / 2 - 0.5);

    // 菜单等自定义场景可以跳过地板/墙的绘制，由界面层按岛屿自行搭建
    if (options?.drawTerrain !== false) {
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(this.cols, this.rows),
        new THREE.MeshBasicMaterial({ color: COLORS.floor, transparent: true }),
      );
      floor.rotation.x = -Math.PI / 2;
      floor.position.set(this.cols / 2 - 0.5, 0, this.rows / 2 - 0.5);
      this.scene.add(floor);
      this.envMaterials.push(floor.material as THREE.MeshBasicMaterial);

      const wallGeometry = new THREE.PlaneGeometry(1, 1);
      const wallMaterial = new THREE.MeshBasicMaterial({ color: COLORS.wall, transparent: true });
      this.envMaterials.push(wallMaterial);
      map.tiles.forEach((row, y) => {
        for (let x = 0; x < row.length; x++) {
          if (row[x] !== "W") continue;
          const wall = new THREE.Mesh(wallGeometry, wallMaterial);
          wall.rotation.x = -Math.PI / 2;
          wall.position.set(x, 0.01, y);
          this.scene.add(wall);
        }
      });
    }

    // 角色颜色按 entities 顺序分配；目标与角色的绑定由 match 通关条件表达，
    // 圆环按绑定角色的颜色分段，未绑定的目标为中性色
    const playerColors = new Map<string, number>();
    let playerIndex = 0;
    for (const entity of state.entities) {
      if (entity.type === "player") {
        playerColors.set(entity.id, COLORS.players[playerIndex++ % COLORS.players.length]);
      }
    }

    for (const flag of state.flags) {
      const bound = level.conditions
        .filter((c) => c.type === "match" && c.flag === flag.id)
        .map((c) => playerColors.get(c.player))
        .filter((c): c is number => c !== undefined);
      const segments = Math.max(bound.length, 1);
      const seg = (Math.PI * 2) / segments;
      for (let i = 0; i < segments; i++) {
        const arc = new THREE.Mesh(
          new THREE.RingGeometry(0.24, 0.34, 24, 1, Math.PI / 2 - (i + 0.925) * seg, seg * 0.85),
          new THREE.MeshBasicMaterial({ color: bound[i] ?? COLORS.flag }),
        );
        arc.rotation.x = -Math.PI / 2;
        arc.position.set(flag.position.x, 0.02, flag.position.y);
        this.scene.add(arc);
      }
    }

    for (const entity of state.entities) {
      if (entity.type === "player") {
        const color = playerColors.get(entity.id)!;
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
        shine.visible = entity.orientation.mirrored;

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
        setFacing(facing, entity.orientation);

        const squash = new THREE.Group();
        squash.add(facing);
        const tilt = new THREE.Group();
        tilt.rotation.x = -Math.PI / 2;
        tilt.add(squash);
        const root = new THREE.Group();
        root.add(tilt);
        // 角色高于调暗遮罩（y=0.04），场景变暗时保持常亮（见 ui/menu.ts 的转场）
        root.position.set(entity.position.x, 0.05, entity.position.y);
        root.userData.pos = { x: entity.position.x, y: entity.position.y };
        this.entityMeshes.set(entity.id, root);
        this.facingGroups.set(entity.id, facing);
        this.playerRigs.set(entity.id, {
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
      } else {
        const mesh = new THREE.Mesh(
          new THREE.PlaneGeometry(0.7, 0.7),
          new THREE.MeshBasicMaterial({ color: COLORS.box, transparent: true }),
        );
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.set(entity.position.x, 0.03, entity.position.y);
        mesh.userData.pos = { x: entity.position.x, y: entity.position.y };
        this.entityMeshes.set(entity.id, mesh);
        this.scene.add(mesh);
      }
    }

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

  private fitView(): { cx: number; cy: number; h: number } {
    // 保证整张地图始终完整可见
    return {
      cx: this.cols / 2 - 0.5,
      cy: this.rows / 2 - 0.5,
      h: (Math.max(this.rows, this.cols / this.aspect) + VIEW_PADDING * 2) / 2,
    };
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
      // 立即应用相机，使 cellToScreen/screenToCell 在下一帧前即可用（转场衔接依赖）
      this.applyView();
    }
  }

  /** 交还镜头控制权：恢复自动适配整张地图（场景亮起后镜头缓慢就位）。 */
  releaseView(): void {
    this.autoFit = true;
  }

  /** 镜头是否已到达目标取景（转场衔接：到位后才交接）。 */
  viewSettled(): boolean {
    const v = this.viewCurrent;
    const t = this.viewTarget;
    return Math.abs(v.cx - t.cx) + Math.abs(v.cy - t.cy) + Math.abs(v.h - t.h) < 0.01;
  }

  /** 当前取景（中心格子坐标 + 半高）。 */
  currentView(): { cx: number; cy: number; h: number } {
    return { ...this.viewCurrent };
  }

  /** 当前视野下每格的像素数（衔接两端一致，角色大小不突变）。 */
  cellPx(): number {
    return this.renderer.domElement.getBoundingClientRect().height / (2 * this.viewCurrent.h);
  }

  /** 画布在页面中的矩形。 */
  canvasRect(): DOMRect {
    return this.renderer.domElement.getBoundingClientRect();
  }

  /** 隐藏/显示画布（转场衔接时新画布先藏在旧画布下）。 */
  setCanvasHidden(hidden: boolean): void {
    this.renderer.domElement.style.visibility = hidden ? "hidden" : "";
  }

  /** 屏幕像素坐标反投影为格子坐标（cellToScreen 的逆）。 */
  screenToCell(px: { x: number; y: number }): Vec2 {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector3(
      ((px.x - rect.left) / rect.width) * 2 - 1,
      1 - ((px.y - rect.top) / rect.height) * 2,
      0,
    );
    v.unproject(this.camera);
    return { x: v.x, y: v.z };
  }

  /** 显式改变角色的注视方向（移动或挤压时），并重置闲置计时。 */
  private setLook(rig: PlayerRig, dx: number, dy: number): void {
    rig.lookTarget = { x: dx, y: dy };
    rig.lastLookSet = this.clock.elapsedTime;
  }

  /** 状态变化后调用，网格位置会平滑过渡到新状态，朝向/镜像同步更新。 */
  sync(state: GameState): void {
    this.state = state;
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

  /** 调暗/恢复环境（地板与墙），角色不受影响；菜单转场使用。 */
  setEnvironmentOpacity(opacity: number): void {
    for (const material of this.envMaterials) material.opacity = opacity;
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

    for (const entity of this.state.entities) {
      const root = this.entityMeshes.get(entity.id);
      if (!root) continue;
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

      const rig = this.playerRigs.get(entity.id);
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
