import * as THREE from "three";
import type { Rect } from "./geometry";
import { rectCenter, rectHeight, rectWidth } from "./geometry";
import { BACKGROUND_COLOR, LAYER } from "./theme";

/**
 * 全局转场的黑场遮罩（所有场景切换共用这一套，见 ui/scene.ts）：
 * 高于地板/墙/机关，低于角色——场景彻底黑掉时角色保持常亮，是跨场景的
 * 唯一线索。黑场盖满后换岛，角色在黑场中走位，全员到位后黑场才淡出。
 *
 * 地图大小不确定、视野随镜头变焦，遮罩每帧跟随所有镜头视野的并集。
 */
export class Blackout {
  private readonly mat: THREE.MeshBasicMaterial;
  private readonly mesh: THREE.Mesh;
  private opacity: number;
  private target: 0 | 1;
  private onSettled: (() => void) | null = null;

  constructor(scene: THREE.Scene, startBlack = false) {
    this.mat = new THREE.MeshBasicMaterial({
      color: BACKGROUND_COLOR,
      transparent: true,
      opacity: startBlack ? 1 : 0,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.mat);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.position.y = LAYER.blackout;
    scene.add(this.mesh);
    this.opacity = this.target = startBlack ? 1 : 0;
  }

  /** 当前黑场程度（0–1）：平铺投影合成层的遮罩与它保持一致（见 world.ts）。 */
  value(): number {
    return this.opacity;
  }

  /** 立即彻底撤掉黑场并丢弃未完成的渐变回调（自愈/救生即时落地用，不触发旧转场回调）。 */
  forceClear(): void {
    this.opacity = 0;
    this.target = 0;
    this.mat.opacity = 0;
    this.onSettled = null;
  }

  /** 立即彻底黑（从黑场中抵达的入场起点）。 */
  now(): void {
    this.opacity = 1;
    this.target = 1;
    this.mat.opacity = 1;
  }

  /** 淡入（1 = 彻底黑掉）/淡出（0 = 亮起）；淡到位后回调一次。 */
  set(target: 0 | 1, onSettled?: () => void): void {
    this.target = target;
    this.onSettled = onSettled ?? null;
  }

  /** 只重铺遮罩范围、不动淡度与回调：盖满回调（换岛）把镜头快照到新取景后，
   *  当帧就要改盖新视野，否则新视野超出旧遮罩的边带会亮一帧。 */
  cover(rect: Rect): void {
    const center = rectCenter(rect);
    this.mesh.position.x = center.x;
    this.mesh.position.z = center.y;
    this.mesh.scale.set(rectWidth(rect) + 2, rectHeight(rect) + 2, 1);
  }

  /** 每帧：遮罩跟随视野并集，并按趋近曲线（约 1 秒）淡到位。 */
  tick(dt: number, cover: Rect): void {
    this.cover(cover);

    const ease = 1 - Math.exp(-4.2 * dt);
    this.opacity += (this.target - this.opacity) * ease;
    if (Math.abs(this.opacity - this.target) < 0.005) {
      this.opacity = this.target;
      this.mat.opacity = this.opacity;
      const cb = this.onSettled;
      this.onSettled = null;
      cb?.();
    } else {
      this.mat.opacity = this.opacity;
    }
  }
}
