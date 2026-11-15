import * as THREE from "three";

/**
 * 跨场景角色衔接：转场黑场中角色是唯一线索，永不消失/瞬移。
 * 离开的一方在黑场彻底盖上时交出角色的屏幕位置与每格像素；
 * 进入的一方据此让角色出现在完全相同的屏幕位置（大小也一致），
 * 然后镜头再缓慢就位——黑场两端的角色是同两个。
 */
export interface Handoff {
  /** 各角色在屏幕上的像素位置（按角色顺序） */
  playerScreens: { x: number; y: number }[];
  /** 每格像素（衔接两端一致，角色大小不突变） */
  cellPx: number;
}

/** 主菜单视野半高（格）：关卡退出时镜头先对齐到这个角色大小再交接 */
export const MENU_VIEW_H = 6.5;

/** 黑场颜色，菜单与关卡一致 */
export const DARK = 0x0b0e1a;

/**
 * 3D 黑场遮罩：高于地板/墙/机关（≤0.03），低于角色（0.05）——场景彻底
 * 黑掉时角色保持常亮，是跨场景的唯一线索。菜单（Stage）与关卡共用同一套，
 * 保证所有转场（菜单↔菜单、菜单↔关卡）的黑场是同一种动画。
 */
export class Blackout {
  private readonly mat: THREE.MeshBasicMaterial;
  private opacity: number;
  private target: 0 | 1;
  private onSettled: (() => void) | null = null;

  /** w/h 为遮罩覆盖的世界尺寸（格），startBlack = 从彻底黑开始（抵达入场）。 */
  constructor(scene: THREE.Scene, w: number, h: number, startBlack = false) {
    this.mat = new THREE.MeshBasicMaterial({
      color: DARK,
      transparent: true,
      opacity: startBlack ? 1 : 0,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), this.mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(w / 2 - 0.5, 0.04, h / 2 - 0.5);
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

  /** 趋近曲线（约 0.5 秒淡到位），菜单按 tick（0.05s）、关卡按帧间隔调用。 */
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
