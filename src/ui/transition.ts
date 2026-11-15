import * as THREE from "three";
import type { Vec2 } from "../core/direction";

/**
 * 全局转场的黑场遮罩（所有场景切换共用这一套，见 ui/scene.ts）：
 * 高于地板/墙/机关（≤0.03），低于角色（0.05）——场景彻底黑掉时角色
 * 保持常亮，是跨场景的唯一线索。黑场盖满后换岛，角色在黑场中走位，
 * 全员到位后黑场才淡出。
 */
export class Blackout {
  private readonly mat: THREE.MeshBasicMaterial;
  private opacity: number;
  private target: 0 | 1;
  private onSettled: (() => void) | null = null;

  /** w/h 为遮罩覆盖的世界尺寸（格），center 为遮罩中心的世界坐标。 */
  constructor(scene: THREE.Scene, w: number, h: number, center: Vec2, startBlack = false) {
    this.mat = new THREE.MeshBasicMaterial({
      color: 0x0b0e1a,
      transparent: true,
      opacity: startBlack ? 1 : 0,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), this.mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(center.x, 0.04, center.y);
    scene.add(mesh);
    this.opacity = this.target = startBlack ? 1 : 0;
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

  /** 趋近曲线（约 0.5 秒淡到位），按 tick/帧间隔调用。 */
  tick(dt: number): void {
    const ease = 1 - Math.exp(-6 * dt);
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
