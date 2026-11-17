import * as THREE from "three";
import type { Vec2 } from "../../core/direction";
import { cellsOfRect, rectCenter, rectHeight, rectWidth } from "../../renderer/geometry";
import type { Rect } from "../../renderer/geometry";
import { makeTargetRing } from "../../renderer/theme";
import type { Page } from "../page";
import type { KbItem } from "../page";

/**
 * 控件块基类：地图上覆盖一个矩形的控件。
 * 不管哪种控件，同类的东西统一在这里：
 * - 网格造型（THREE.Group，由页面加入地形组，随场景显隐/淡出）
 * - DOM 元素（文字与点击区，加入页面层，逐帧投影对齐格子）
 * - 实心格：块默认是障碍（文本块等不占空间的控件覆盖为空）
 * 差异（能不能交互、交互后做什么）由子类表达。
 */
export abstract class Block {
  /** 网格造型（块内坐标原点 = 矩形中心） */
  readonly object = new THREE.Group();
  /** 目标圆环（惰性创建）：块成为目标时闪烁，见 setTargeted */
  private targetRing: { ringMat: THREE.MeshBasicMaterial; mesh: THREE.Mesh } | null = null;

  constructor(
    protected readonly page: Page,
    readonly id: string,
    readonly rect: Rect,
  ) {
    const center = rectCenter(this.rect);
    this.object.position.set(center.x, 0, center.y);
  }

  /**
   * 成为/不再是目标：成为目标的块上出现闪烁圆环，目标达成或被取代后平息。
   * 所有可交互控件共用这一种「目标」视觉（按钮/铡刀/踏板都一样）。
   */
  setTargeted(on: boolean): void {
    if (on) {
      if (!this.targetRing) {
        this.targetRing = makeTargetRing();
        this.object.add(this.targetRing.mesh);
      }
      this.targetRing.mesh.visible = true;
      this.page.stage.effects.startPulse(this.targetRing.ringMat);
    } else if (this.targetRing) {
      this.page.stage.effects.stopPulse(this.targetRing.ringMat);
      this.targetRing.mesh.visible = false;
    }
  }

  /** 是否正处于目标状态（圆环闪烁中）。 */
  targeted(): boolean {
    return this.targetRing !== null && this.targetRing.mesh.visible;
  }

  get center(): Vec2 {
    return rectCenter(this.rect);
  }

  get width(): number {
    return rectWidth(this.rect);
  }

  get height(): number {
    return rectHeight(this.rect);
  }

  /** 实心格；不占空间的块（如文本）返回空。 */
  solids(): Vec2[] {
    return cellsOfRect(this.rect);
  }

  /** 键盘导航项；不可交互的块返回 null。 */
  kbItem(): KbItem | null {
    return null;
  }
}
