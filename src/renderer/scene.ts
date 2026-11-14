import * as THREE from "three";
import type { LevelData } from "../core/level";
import type { GameState } from "../core/state";

const COLORS = {
  background: 0x0b0e1a,
  floor: 0x161a2e,
  wall: 0x2a3052,
  box: 0x8b93b8,
  flag: 0xf4f1de,
  players: [0xffd166, 0x64dfdf], // 角色 A / B 的一对互补色，见 docs/vision.md
};

/** 把 GameState 渲染到 three.js 场景，位置变化用补间动画过渡。 */
export class LevelRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly entityMeshes = new Map<string, THREE.Mesh>();
  private readonly clock = new THREE.Clock();
  private state: GameState;

  constructor(
    container: HTMLElement,
    level: LevelData,
    state: GameState,
  ) {
    this.state = state;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(COLORS.background);
    this.scene.fog = new THREE.Fog(COLORS.background, 12, 30);

    const map = level.maps[0];
    const rows = map.tiles.length;
    const cols = map.tiles[0].length;
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    // 略带俯角的斜视角，对准地图中心
    this.camera.position.set(cols / 2 - 0.5, Math.max(rows, cols) * 1.1, rows * 0.9);
    this.camera.lookAt(cols / 2 - 0.5, 0, rows / 2 - 0.5);

    this.scene.add(new THREE.AmbientLight(0xffffff, 0.5));
    const key = new THREE.DirectionalLight(0xffffff, 1.2);
    key.position.set(4, 10, 6);
    this.scene.add(key);

    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(cols, 0.2, rows),
      new THREE.MeshStandardMaterial({ color: COLORS.floor }),
    );
    floor.position.set(cols / 2 - 0.5, -0.1, rows / 2 - 0.5);
    this.scene.add(floor);

    const wallGeometry = new THREE.BoxGeometry(1, 0.8, 1);
    const wallMaterial = new THREE.MeshStandardMaterial({ color: COLORS.wall });
    map.tiles.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (row[x] !== "W") continue;
        const wall = new THREE.Mesh(wallGeometry, wallMaterial);
        wall.position.set(x, 0.4, y);
        this.scene.add(wall);
      }
    });

    for (const flag of state.flags) {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.3, 0.05, 12, 32),
        new THREE.MeshStandardMaterial({
          color: COLORS.flag,
          emissive: COLORS.flag,
          emissiveIntensity: 0.6,
        }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(flag.position.x, 0.05, flag.position.y);
      this.scene.add(ring);
    }

    let playerIndex = 0;
    for (const entity of state.entities) {
      const isPlayer = entity.type === "player";
      const color = isPlayer
        ? COLORS.players[playerIndex++ % COLORS.players.length]
        : COLORS.box;
      const mesh = new THREE.Mesh(
        isPlayer
          ? new THREE.SphereGeometry(0.32, 32, 32)
          : new THREE.BoxGeometry(0.7, 0.7, 0.7),
        new THREE.MeshStandardMaterial({
          color,
          emissive: color,
          emissiveIntensity: isPlayer ? 0.7 : 0.15,
        }),
      );
      mesh.position.set(entity.position.x, isPlayer ? 0.32 : 0.35, entity.position.y);
      this.entityMeshes.set(entity.id, mesh);
      this.scene.add(mesh);
    }

    const resize = () => {
      this.renderer.setSize(container.clientWidth, container.clientHeight);
      this.camera.aspect = container.clientWidth / container.clientHeight;
      this.camera.updateProjectionMatrix();
    };
    window.addEventListener("resize", resize);
    resize();

    this.renderer.setAnimationLoop(() => this.animate());
  }

  /** 状态变化后调用，网格位置会平滑过渡到新状态。 */
  sync(state: GameState): void {
    this.state = state;
    for (const entity of state.entities) {
      const mesh = this.entityMeshes.get(entity.id);
      if (mesh) mesh.userData.target = entity.position;
    }
  }

  private animate(): void {
    const delta = Math.min(this.clock.getDelta(), 0.05);
    for (const entity of this.state.entities) {
      const mesh = this.entityMeshes.get(entity.id);
      const target = mesh?.userData.target as { x: number; y: number } | undefined;
      if (!mesh || !target) continue;
      // 帧率无关的指数趋近补间
      const t = 1 - Math.exp(-12 * delta);
      mesh.position.x += (target.x - mesh.position.x) * t;
      mesh.position.z += (target.y - mesh.position.z) * t;
    }
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.renderer.setAnimationLoop(null);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
