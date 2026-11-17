import * as THREE from "three";
import { DIRECTION_DELTAS } from "../core/direction";
import type { Direction, Orientation, Vec2 } from "../core/direction";
import type { GameState } from "../core/state";
import { Blackout } from "./blackout";
import { CameraRig } from "./camera";
import { Effects } from "./effects";
import type { Rect } from "./geometry";
import {
  BACKGROUND_COLOR,
  BOX_COLOR,
  EYE_COLOR,
  FLAG_COLOR,
  LAYER,
  PLAYER_COLORS,
  PUPIL_COLOR,
  roundedRectGeometry,
} from "./theme";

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

/**
 * 常驻世界渲染器：2D 俯视（正交相机 + 平面图形）。整个游戏只有一个世界，
 * 场景切换时地形整组换入换出、实体按需增删；角色与镜头常驻。
 * 镜头追踪与多视口排列见 camera.ts；显示特效见 effects.ts；黑场见 blackout.ts。
 */
export class WorldRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly rig = new CameraRig();
  readonly effects: Effects;
  readonly blackout: Blackout;
  private readonly entityMeshes = new Map<string, THREE.Object3D>();
  private readonly facingGroups = new Map<string, THREE.Group>();
  private readonly playerRigs = new Map<string, PlayerRig>();
  /** 角色颜色：按加入顺序从配色表取（A/B 互补色，见 docs/vision.md） */
  private readonly playerColors = new Map<string, number>();
  /** 目标点圆环组（随场景重建） */
  private flagsGroup: THREE.Group | null = null;
  private terrain: THREE.Group | null = null;
  private readonly clock = new THREE.Clock();
  private readonly frameListeners = new Set<() => void>();

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(BACKGROUND_COLOR);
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

  /** 换入新地形（黑场掩护下调用，旧地形整组移除销毁）。 */
  setTerrain(group: THREE.Group | null): void {
    if (this.terrain) {
      this.scene.remove(this.terrain);
      this.terrain.traverse((obj) => {
        (obj as THREE.Mesh).geometry?.dispose();
        ((obj as THREE.Mesh).material as THREE.Material | undefined)?.dispose();
      });
    }
    this.terrain = group;
    if (group) this.scene.add(group);
  }

  /** 镜头追踪目标（矩形提供者），见 camera.ts。 */
  setCameraTarget(target: () => Rect, immediate = false): void {
    this.rig.primary.setTarget(target, immediate, this.aspect());
  }

  private aspect(): number {
    const { width, height } = this.renderer.domElement;
    return width / Math.max(height, 1);
  }

  /** 把格子坐标投影到屏幕像素坐标（DOM 元素对齐网格用）。 */
  cellToScreen(position: Vec2): { x: number; y: number } {
    const canvas = this.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const point = this.rig.project(position, canvas.width / this.renderer.getPixelRatio(), canvas.height / this.renderer.getPixelRatio());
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

  /** 添加常驻角色（存在则不动，避免可见瞬移）。 */
  addPlayer(id: string, position: Vec2): void {
    if (this.entityMeshes.has(id)) return;
    const color = PLAYER_COLORS[this.playerColors.size % PLAYER_COLORS.length];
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

  /** 移除不在保留列表中的角色（场景编制变化时，黑场掩护下调用）。 */
  removePlayersExcept(keep: ReadonlySet<string>): void {
    for (const [id, mesh] of this.entityMeshes) {
      if (!this.playerRigs.has(id) || keep.has(id)) continue;
      // 角色几何体是共享的模块级常量，不能销毁；只销毁各自的材质
      this.scene.remove(mesh);
      mesh.traverse((obj) => {
        ((obj as THREE.Mesh).material as THREE.Material | undefined)?.dispose?.();
      });
      this.entityMeshes.delete(id);
      this.playerRigs.delete(id);
      this.facingGroups.delete(id);
      this.playerColors.delete(id);
    }
  }

  /** 确保箱子实体存在（不存在则创建在指定格；已存在则不动，避免可见瞬移）。 */
  ensureBox(id: string, position: Vec2): void {
    if (this.entityMeshes.has(id)) return;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.7, 0.7),
      new THREE.MeshBasicMaterial({ color: BOX_COLOR, transparent: true }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(position.x, LAYER.device, position.y);
    mesh.userData.pos = { x: position.x, y: position.y };
    this.entityMeshes.set(id, mesh);
    this.scene.add(mesh);
  }

  /** 移除不在保留列表中的箱子（角色常驻不由这里移除；黑场掩护下调用）。 */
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
          new THREE.MeshBasicMaterial({ color: flag.colors[i] ?? FLAG_COLOR }),
        );
        arc.rotation.x = -Math.PI / 2;
        arc.position.set(flag.position.x, LAYER.body, flag.position.y);
        group.add(arc);
      }
    }
    this.flagsGroup = group;
    this.scene.add(group);
  }

  /** 显式改变角色的注视方向（移动或挤压时），并重置闲置计时。 */
  private setLook(rig: PlayerRig, dx: number, dy: number): void {
    rig.lookTarget = { x: dx, y: dy };
    rig.lastLookSet = this.clock.elapsedTime;
  }

  /** 状态变化后调用，网格位置会平滑过渡到新状态，朝向/镜像同步更新。 */
  sync(state: GameState): void {
    for (const entity of state.entities.values()) {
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

  private animate(): void {
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const now = this.clock.elapsedTime;
    const canvas = this.renderer.domElement;
    const w = canvas.width / this.renderer.getPixelRatio();
    const h = canvas.height / this.renderer.getPixelRatio();

    // 镜头：追踪矩形平滑就位，逐视口渲染
    this.rig.update(dt, w, h);
    this.blackout.tick(dt, this.rig.viewRect(w, h));
    this.effects.tick(dt);

    for (const [id, root] of this.entityMeshes) {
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

      // 眼睛：缓动到注视方向，瞳孔偏移更多
      const et = 1 - Math.exp(-EYE_EASE * dt);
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

    this.rig.render(this.renderer, this.scene, w, h);
    for (const callback of this.frameListeners) callback();
  }
}
