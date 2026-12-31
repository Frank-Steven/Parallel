import * as THREE from "three";
import type { Bounds3D } from "./dispose";

export interface CameraControllerCallbacks {
  onClick: (clientX: number, clientY: number) => void;
  onHover?: (clientX: number, clientY: number) => void;
}

/**
 * 飞行相机控制器：
 * - 左键拖拽转动视角（yaw / pitch，YXZ 顺序）
 * - WASD + Space / LShift 沿相机本地正交三轴飞行
 * - fitBounds / focusPoint 沿当前视线反方向退后到合适观看距离
 */
export class CameraController {
  private readonly container: HTMLElement;
  private readonly domElement: HTMLElement;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly callbacks: CameraControllerCallbacks;

  private readonly target = new THREE.Vector3();
  private readonly desiredTarget = new THREE.Vector3();
  private yaw = Math.PI * 0.25;
  private pitch = Math.asin(-Math.cos(Math.PI * 0.42));
  private flySpeed = 36;

  private dragging: "none" | "look" = "none";
  private dragMoved = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private lastHoverAt = 0;

  private readonly keys = new Set<string>();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpMove = new THREE.Vector3();
  private readonly tmpViewDir = new THREE.Vector3();

  constructor(
    container: HTMLElement,
    domElement: HTMLElement,
    camera: THREE.PerspectiveCamera,
    callbacks: CameraControllerCallbacks,
  ) {
    this.container = container;
    this.domElement = domElement;
    this.camera = camera;
    this.callbacks = callbacks;

    this.target.setFromSphericalCoords(36, Math.PI * 0.42, Math.PI * 0.25);
    this.desiredTarget.copy(this.target);
    this.syncCameraTransform();
    this.bindEvents();
  }

  /** 将相机瞬移到能够完整容纳包围盒的位置（保持当前视角朝向） */
  fitBounds(bounds: Bounds3D): void {
    this.flySpeed = Math.max(6, bounds.span * 0.6);
    this.applyOrientation();
    this.tmpViewDir.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const back = bounds.span * 1.45;
    this.target.set(
      bounds.cx - this.tmpViewDir.x * back,
      bounds.cy - this.tmpViewDir.y * back,
      bounds.cz - this.tmpViewDir.z * back,
    );
    this.desiredTarget.copy(this.target);
    this.camera.position.copy(this.target);
  }

  /** 平滑聚焦到目标点前方 distance 处（保持当前视角，使目标居中且不被近裁剪面裁掉） */
  focusPoint(x: number, y: number, z: number, distance: number): void {
    this.applyOrientation();
    this.tmpViewDir.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const safeDist = Math.max(distance, this.camera.near * 4);
    this.desiredTarget.set(
      x - this.tmpViewDir.x * safeDist,
      y - this.tmpViewDir.y * safeDist,
      z - this.tmpViewDir.z * safeDist,
    );
  }

  /** 每帧更新键盘飞行、位置平滑过渡与相机姿态 */
  update(dt: number): void {
    this.updateKeyboardFly(dt);
    this.target.lerp(this.desiredTarget, 0.16);
    this.syncCameraTransform();
  }

  dispose(): void {
    this.unbindEvents();
    this.keys.clear();
  }

  private applyOrientation(): void {
    this.tmpEuler.set(this.pitch, this.yaw, 0);
    this.camera.quaternion.setFromEuler(this.tmpEuler);
  }

  private syncCameraTransform(): void {
    this.camera.position.copy(this.target);
    this.applyOrientation();
  }

  private updateKeyboardFly(dt: number): void {
    if (this.keys.size === 0) return;
    if (!this.container.matches(":hover")) return;

    this.applyOrientation();
    this.tmpFwd.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.camera.quaternion);

    this.tmpMove.set(0, 0, 0);
    if (this.keys.has("KeyW")) this.tmpMove.add(this.tmpFwd);
    if (this.keys.has("KeyS")) this.tmpMove.sub(this.tmpFwd);
    if (this.keys.has("KeyD")) this.tmpMove.add(this.tmpRight);
    if (this.keys.has("KeyA")) this.tmpMove.sub(this.tmpRight);
    if (this.keys.has("Space")) this.tmpMove.add(this.tmpUp);
    if (this.keys.has("ShiftLeft")) this.tmpMove.sub(this.tmpUp);

    if (this.tmpMove.lengthSq() === 0) return;
    this.tmpMove.normalize().multiplyScalar(this.flySpeed * dt);

    // 键盘飞行直接跟手；聚焦过渡仍走 desiredTarget -> target lerp
    this.desiredTarget.add(this.tmpMove);
    this.target.copy(this.desiredTarget);
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    this.dragging = "look";
    this.dragMoved = false;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.domElement.setPointerCapture(e.pointerId);
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    if (this.dragging !== "none") {
      if (Math.abs(dx) + Math.abs(dy) > 2) this.dragMoved = true;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.yaw -= dx * 0.0065;
      this.pitch = Math.max(
        -Math.PI / 2 + 0.08,
        Math.min(Math.PI / 2 - 0.08, this.pitch - dy * 0.0065),
      );
      return;
    }

    if (this.callbacks.onHover) {
      const now = performance.now();
      if (now - this.lastHoverAt >= 48) {
        this.lastHoverAt = now;
        this.callbacks.onHover(e.clientX, e.clientY);
      }
    }
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    const wasClick =
      this.dragging !== "none" && !this.dragMoved && e.button === 0;
    this.dragging = "none";
    if (this.domElement.hasPointerCapture(e.pointerId)) {
      this.domElement.releasePointerCapture(e.pointerId);
    }
    if (wasClick) {
      this.callbacks.onClick(e.clientX, e.clientY);
    }
  };

  private readonly onContextMenu = (e: MouseEvent): void => e.preventDefault();

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
    if (e.code === "Space" && this.container.matches(":hover")) {
      e.preventDefault();
    }
    this.keys.add(e.code);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private readonly onWindowBlur = (): void => {
    this.keys.clear();
  };

  private bindEvents(): void {
    const el = this.domElement;
    el.addEventListener("pointerdown", this.onPointerDown);
    el.addEventListener("pointermove", this.onPointerMove);
    el.addEventListener("pointerup", this.onPointerUp);
    el.addEventListener("contextmenu", this.onContextMenu);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onWindowBlur);
  }

  private unbindEvents(): void {
    const el = this.domElement;
    el.removeEventListener("pointerdown", this.onPointerDown);
    el.removeEventListener("pointermove", this.onPointerMove);
    el.removeEventListener("pointerup", this.onPointerUp);
    el.removeEventListener("contextmenu", this.onContextMenu);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onWindowBlur);
  }
}
