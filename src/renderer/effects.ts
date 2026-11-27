import * as THREE from "three";
import type { Cell } from "../core/cell";
import { cellKey } from "../core/cell";
import type { Vec2 } from "../core/direction";
import { ACCENT, CONFLICT_RED, FLASH_COLOR, LAYER } from "./theme";

/**
 * 显示特效：淡入淡出、闪烁、待交互脉冲、滑动、临时指示器、冲突格红叉。
 * 这些都是「材质/对象随时间的动画」，与场景内容无关，统一在这里驱动；
 * 全部可打断（共享对象的新动画从当前状态直接转向新的末状态）。
 */

/** 冲突格红叉的淡出时长（秒）：与实体闪红同拍，稍长一点便于看清 */
const CONFLICT_MARK_DURATION = 0.5;
/** 红叉贴片边长（格）：叉形收在格内 */
const CONFLICT_MARK_SIZE = 0.72;

/** 红叉纹理：两臂在离屏画布上合成一次再贴到单个面片——
 *  若用两个半透明面片叠画，交叉处 alpha 会叠两层，淡出时中心明显更深。 */
let conflictMarkTexture: THREE.CanvasTexture | null = null;

function getConflictMarkTexture(): THREE.CanvasTexture {
  if (conflictMarkTexture) return conflictMarkTexture;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 20;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(30, 30);
  ctx.lineTo(98, 98);
  ctx.moveTo(98, 30);
  ctx.lineTo(30, 98);
  ctx.stroke();
  conflictMarkTexture = new THREE.CanvasTexture(canvas);
  return conflictMarkTexture;
}

interface ConflictMark {
  /** 格键：同一格逐帧反复触发时刷新计时，不叠层 */
  key: string;
  group: THREE.Group;
  mat: THREE.MeshBasicMaterial;
  t: number;
}

interface Fade {
  mats: THREE.MeshBasicMaterial[];
  objects: THREE.Object3D[];
  entityIds: string[];
  target: 0 | 1;
  onDone: (() => void) | null;
}

/** 特效需要访问实体材质/显隐与地图视框，由 WorldRenderer 注入（避免相互持有）。 */
export interface EffectsHost {
  scene: THREE.Scene;
  entityMaterials(id: string): THREE.MeshBasicMaterial[];
  setEntityVisible(id: string, visible: boolean): void;
  /** 把临时对象挂到地图视框下（随图变换、与图同 layer）；找不到该图时返回 false */
  attachToMap(object: THREE.Object3D, mapId: string): boolean;
}

export class Effects {
  private readonly fades: Fade[] = [];
  private readonly flashes: { mat: THREE.MeshBasicMaterial; base: THREE.Color; color: THREE.Color; t: number }[] = [];
  private readonly pulses: { mat: THREE.MeshBasicMaterial; base: THREE.Color; t: number }[] = [];
  private readonly slides: { obj: THREE.Object3D; to: { x?: number; z?: number } }[] = [];
  private readonly conflictMarks: ConflictMark[] = [];
  private indicator: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; t: number } | null = null;

  constructor(private readonly host: EffectsHost) {}

  /** 让材质闪一下（默认闪白；传 color 可闪别的颜色，如冲突闪红）。
   *  同一材质同时只有一条闪烁：高频触发时重置进度而非叠加——否则后压入的条目
   *  会把「已被染红」的中间色当作基色，结束后颜色停在红色褪不掉。 */
  flash(mat: THREE.MeshBasicMaterial, color: THREE.ColorRepresentation = FLASH_COLOR): void {
    const existing = this.flashes.find((f) => f.mat === mat);
    if (existing) {
      existing.color.set(color);
      existing.t = 0;
      return;
    }
    this.flashes.push({ mat, base: mat.color.clone(), color: new THREE.Color(color), t: 0 });
  }

  /** 取消材质上进行中的闪烁（状态刷新覆盖颜色时调用，避免闪烁结束后把颜色恢复成过期状态）。 */
  cancelFlash(mat: THREE.MeshBasicMaterial): void {
    const index = this.flashes.findIndex((f) => f.mat === mat);
    if (index >= 0) this.flashes.splice(index, 1);
  }

  /** 待交互状态：材质在基础色与强调色之间脉冲，直到 stopPulse。 */
  startPulse(mat: THREE.MeshBasicMaterial): void {
    if (this.pulses.some((p) => p.mat === mat)) return;
    this.pulses.push({ mat, base: mat.color.clone(), t: 0 });
  }

  stopPulse(mat: THREE.MeshBasicMaterial): void {
    const index = this.pulses.findIndex((p) => p.mat === mat);
    if (index < 0) return;
    const [pulse] = this.pulses.splice(index, 1);
    pulse.mat.color.copy(pulse.base);
  }

  isPulsing(mat: THREE.MeshBasicMaterial): boolean {
    return this.pulses.some((p) => p.mat === mat);
  }

  private collectMats(objects: THREE.Object3D[]): THREE.MeshBasicMaterial[] {
    const mats: THREE.MeshBasicMaterial[] = [];
    for (const obj of objects) {
      obj.traverse((o) => {
        const mat = (o as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
        if (mat?.isMeshBasicMaterial) mats.push(mat);
      });
    }
    return mats;
  }

  /** 一组场景对象/实体一起淡入（1）或淡出（0），到位后回调一次。 */
  fade(
    targets: { objects?: THREE.Object3D[]; entityIds?: string[] },
    target: 0 | 1,
    onDone?: () => void,
  ): void {
    const objects = targets.objects ?? [];
    const entityIds = targets.entityIds ?? [];
    const objectSet = new Set(objects);
    const entitySet = new Set(entityIds);
    for (let i = this.fades.length - 1; i >= 0; i--) {
      const fade = this.fades[i];
      if (
        fade.objects.some((o) => objectSet.has(o)) ||
        fade.entityIds.some((id) => entitySet.has(id))
      ) {
        this.fades.splice(i, 1);
      }
    }
    const mats = [...this.collectMats(objects), ...entityIds.flatMap((id) => this.host.entityMaterials(id))];
    if (target > 0) {
      for (const obj of objects) obj.visible = true;
      for (const id of entityIds) this.host.setEntityVisible(id, true);
    }
    this.fades.push({ mats, objects, entityIds, target, onDone: onDone ?? null });
  }

  /** 让对象在若干材质上的透明度立即就位（初始化用）。 */
  setFadeNow(objects: THREE.Object3D[], opacity: number): void {
    for (const mat of this.collectMats(objects)) mat.opacity = opacity;
    for (const obj of objects) obj.visible = opacity > 0;
  }

  /** 对象的滑动动画（铡刀刀闸等）。 */
  slide(obj: THREE.Object3D, to: { x?: number; z?: number }): void {
    for (let i = this.slides.length - 1; i >= 0; i--) {
      if (this.slides[i].obj === obj) this.slides.splice(i, 1);
    }
    this.slides.push({ obj, to });
  }

  /** 临时指示器：点击后角色还没到位时，在目标位置显示脉冲光圈。 */
  showIndicator(cell: Vec2): void {
    this.hideIndicator();
    const mat = new THREE.MeshBasicMaterial({
      color: ACCENT.clone(),
      transparent: true,
      opacity: 0.5,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.44, 28), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(cell.x, LAYER.blackout - 0.005, cell.y);
    this.host.scene.add(mesh);
    this.indicator = { mesh, mat, t: 0 };
  }

  hideIndicator(): void {
    if (!this.indicator) return;
    this.host.scene.remove(this.indicator.mesh);
    this.indicator.mesh.geometry.dispose();
    this.indicator.mat.dispose();
    this.indicator = null;
  }

  /**
   * 冲突格红叉：在落点仲裁的格子上压一个红叉，与实体闪红同步淡出。
   * 标记挂在地图视框下（随图变换与平铺录制，被箱子/角色压住时不外露）；
   * 同一格逐帧反复触发时刷新计时，不叠层。
   * @param cells - 本轮触发落点仲裁的格子
   * @param color - 红叉颜色（默认冲突红）
   */
  markConflicts(cells: readonly Cell[], color: THREE.ColorRepresentation = CONFLICT_RED): void {
    for (const cell of cells) {
      const key = cellKey(cell);
      const existing = this.conflictMarks.find((mark) => mark.key === key);
      if (existing) {
        existing.t = 0;
        continue;
      }
      const mat = new THREE.MeshBasicMaterial({
        color,
        map: getConflictMarkTexture(),
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const geometry = new THREE.PlaneGeometry(CONFLICT_MARK_SIZE, CONFLICT_MARK_SIZE);
      geometry.rotateX(-Math.PI / 2);
      const group = new THREE.Group();
      group.position.set(cell.position.x, LAYER.flag + 0.001, cell.position.y);
      group.add(new THREE.Mesh(geometry, mat));
      if (!this.host.attachToMap(group, cell.mapId)) {
        geometry.dispose();
        mat.dispose();
        continue;
      }
      this.conflictMarks.push({ key, group, mat, t: 0 });
    }
  }

  /**
   * 场景切换：结束全部特效并把被动画的材质恢复到静止状态。
   * 淡入淡出直接落位到目标；闪红/脉冲把材质恢复基色；红叉与指示器就地销毁。
   * 共享的红叉纹理保留（module 级缓存，下一场景继续用）。
   *
   * 淡入淡出的完成回调仍补发一次：设置页用它解除子页面忙状态，丢弃会让
   * 页面永久卡在 busy。先把旧条目整体摘下再回调——回调里重新登记的特效
   * 属于新场景，不能被这次清理一并吞掉。回调异常单独隔离，不打断换场。
   */
  clear(): void {
    const flashes = this.flashes.splice(0);
    const pulses = this.pulses.splice(0);
    const fades = this.fades.splice(0);
    const marks = this.conflictMarks.splice(0);
    for (const flash of flashes) flash.mat.color.copy(flash.base);
    for (const pulse of pulses) pulse.mat.color.copy(pulse.base);
    for (const fade of fades) {
      for (const mat of fade.mats) mat.opacity = fade.target;
      if (fade.target === 0) {
        for (const obj of fade.objects) obj.visible = false;
        for (const id of fade.entityIds) this.host.setEntityVisible(id, false);
      }
    }
    this.slides.length = 0;
    this.hideIndicator();
    for (const mark of marks) {
      mark.group.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.isMesh) mesh.geometry.dispose();
      });
      mark.mat.dispose();
      mark.group.removeFromParent();
    }
    for (const fade of fades) {
      try {
        fade.onDone?.();
      } catch (error) {
        console.error("[Effects] 淡入淡出完成回调异常（已隔离，换场继续）", error);
      }
    }
  }

  /** 本帧是否有进行中的特效（录制缓存用：特效归属不定，活跃时全图重录）。 */
  isActive(): boolean {
    return (
      this.fades.length > 0 ||
      this.flashes.length > 0 ||
      this.pulses.length > 0 ||
      this.slides.length > 0 ||
      this.conflictMarks.length > 0 ||
      this.indicator !== null
    );
  }

  /** 每帧推进（dt 秒）。 */
  tick(dt: number): void {
    // 淡入淡出
    const fadeEase = 1 - Math.exp(-8 * dt);
    for (let i = this.fades.length - 1; i >= 0; i--) {
      const fade = this.fades[i];
      let settled = true;
      for (const mat of fade.mats) {
        mat.opacity += (fade.target - mat.opacity) * fadeEase;
        if (Math.abs(mat.opacity - fade.target) > 0.02) settled = false;
        else mat.opacity = fade.target;
      }
      if (settled) {
        if (fade.target === 0) {
          for (const obj of fade.objects) obj.visible = false;
          for (const id of fade.entityIds) this.host.setEntityVisible(id, false);
        }
        this.fades.splice(i, 1);
        fade.onDone?.();
      }
    }

    // 滑动
    const slideEase = 1 - Math.exp(-12 * dt);
    for (let i = this.slides.length - 1; i >= 0; i--) {
      const tween = this.slides[i];
      const pos = tween.obj.position;
      if (tween.to.x !== undefined) pos.x += (tween.to.x - pos.x) * slideEase;
      if (tween.to.z !== undefined) pos.z += (tween.to.z - pos.z) * slideEase;
      const doneX = tween.to.x === undefined || Math.abs(tween.to.x - pos.x) < 0.01;
      const doneZ = tween.to.z === undefined || Math.abs(tween.to.z - pos.z) < 0.01;
      if (doneX && doneZ) {
        if (tween.to.x !== undefined) pos.x = tween.to.x;
        if (tween.to.z !== undefined) pos.z = tween.to.z;
        this.slides.splice(i, 1);
      }
    }

    // 待交互脉冲
    for (const pulse of this.pulses) {
      pulse.t += dt;
      pulse.mat.color.copy(pulse.base).lerp(ACCENT, 0.5 + 0.5 * Math.sin(pulse.t * 4));
    }

    // 临时指示器
    if (this.indicator) {
      this.indicator.t += dt;
      const wave = Math.sin(this.indicator.t * 5);
      this.indicator.mat.opacity = 0.45 + 0.3 * wave;
      const scale = 1 + 0.08 * wave;
      this.indicator.mesh.scale.set(scale, scale, scale);
    }

    // 冲突格红叉：快速亮起、淡出后移除
    for (let i = this.conflictMarks.length - 1; i >= 0; i--) {
      const mark = this.conflictMarks[i];
      mark.t += dt;
      const k = Math.min(mark.t / CONFLICT_MARK_DURATION, 1);
      mark.mat.opacity = 0.95 * (1 - k * k);
      const scale = 1 + 0.12 * (1 - k);
      mark.group.scale.set(scale, 1, scale);
      if (k >= 1) {
        mark.group.traverse((object) => {
          const mesh = object as THREE.Mesh;
          if (mesh.isMesh) mesh.geometry.dispose();
        });
        mark.mat.dispose();
        mark.group.removeFromParent();
        this.conflictMarks.splice(i, 1);
      }
    }

    // 闪烁
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const flash = this.flashes[i];
      flash.t += dt / 0.4;
      const t = Math.min(flash.t, 1);
      flash.mat.color.copy(flash.base).lerp(flash.color, Math.sin(Math.PI * t));
      // 结束时精确还原基色（sin(π) 不严格为 0，且还原必须不依赖插值精度）
      if (flash.t >= 1) {
        flash.mat.color.copy(flash.base);
        this.flashes.splice(i, 1);
      }
    }
  }
}
