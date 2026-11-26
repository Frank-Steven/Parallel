import * as THREE from "three";
import type { Vec2 } from "../core/direction";
import { ACCENT, FLASH_COLOR, LAYER } from "./theme";

/**
 * 显示特效：淡入淡出、闪烁、待交互脉冲、滑动、临时指示器。
 * 这些都是「材质/对象随时间的动画」，与场景内容无关，统一在这里驱动；
 * 全部可打断（共享对象的新动画从当前状态直接转向新的末状态）。
 */

interface Fade {
  mats: THREE.MeshBasicMaterial[];
  objects: THREE.Object3D[];
  entityIds: string[];
  target: 0 | 1;
  onDone: (() => void) | null;
}

/** 特效需要访问实体材质/显隐，由 WorldRenderer 注入（避免相互持有）。 */
export interface EffectsHost {
  scene: THREE.Scene;
  entityMaterials(id: string): THREE.MeshBasicMaterial[];
  setEntityVisible(id: string, visible: boolean): void;
}

export class Effects {
  private readonly fades: Fade[] = [];
  private readonly flashes: { mat: THREE.MeshBasicMaterial; base: THREE.Color; color: THREE.Color; t: number }[] = [];
  private readonly pulses: { mat: THREE.MeshBasicMaterial; base: THREE.Color; t: number }[] = [];
  private readonly slides: { obj: THREE.Object3D; to: { x?: number; z?: number } }[] = [];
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

  /** 本帧是否有进行中的特效（录制缓存用：特效归属不定，活跃时全图重录）。 */
  isActive(): boolean {
    return (
      this.fades.length > 0 ||
      this.flashes.length > 0 ||
      this.pulses.length > 0 ||
      this.slides.length > 0 ||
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
