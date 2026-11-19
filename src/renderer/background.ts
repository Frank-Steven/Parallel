import * as THREE from "three";
import type { Rect } from "./geometry";
import { rectCenter, rectHeight, rectWidth } from "./geometry";
import { BACKGROUND_COLOR } from "./theme";

/**
 * 背景：世界底色（scene.background）+ 可选的前景点缀层。目前有三种：
 * - plain：纯底色（最初的默认背景）；
 * - starfield：底色之上撒一层小方形微光星星，明暗缓慢闪烁，整片星空
 *   还在视野上缓缓漂移（每颗星有各自的漂移方向与速度，漂出边界后从
 *   另一侧绕回）；星星只出现在岛屿之外的虚空里（地板不透明，盖住处
 *   自然隐藏）；
 * - black：纯黑（预留，尚无任何触发入口）。
 * 全局只有一个背景，由 WorldRenderer 持有；切换走 setKind，逐帧动画走 tick。
 */
export type BackgroundKind = "plain" | "starfield" | "black";

/** 星星数量（视野越大单颗占比越小，密度与变焦无关） */
const STAR_COUNT = 240;
/** 方形边长占视野短边的比例范围 */
const STAR_SIZE_MIN = 0.004;
const STAR_SIZE_MAX = 0.01;
/** 微光亮度范围（opacity 往复的下限/上限），少数亮星突破上限 */
const STAR_DIM_MIN = 0.08;
const STAR_DIM_MAX = 0.5;
/** 闪烁周期范围（秒）：整体缓慢，个别急促 */
const STAR_PERIOD_MIN = 1.6;
const STAR_PERIOD_MAX = 6;
/** 亮星比例（更大更亮，闪烁对比更强） */
const STAR_BRIGHT_CHANCE = 0.12;
/** 漂移一周（横越整个视野）的时长范围（秒）：星空整体缓慢流动 */
const STAR_DRIFT_MIN = 50;
const STAR_DRIFT_MAX = 160;
/** 星星在地板之下（地板不透明，岛屿覆盖处星星自然不可见） */
const STAR_LAYER = -0.01;
/** 星空比视野多铺的边沿（比例），漂移/变焦时不露出边缘 */
const STAR_MARGIN = 0.15;

/** 星色：以冷白为主，少量偏暖/偏蓝 */
const STAR_COLORS = [0xe8ecff, 0xe8ecff, 0xb8c8ff, 0xffe9c4];

/** 整数哈希 → [0,1)：同一下标恒得同一值（星星属性恒定，位置随时间缓移）。 */
function hash01(n: number): number {
  let x = (n ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x21f0aaad);
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
  return ((x ^ (x >>> 15)) >>> 0) / 4294967296;
}

interface Star {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  phase: number;
  speed: number;
  dim: number;
  amp: number;
  /** 初始位置（视野单位坐标，0–1） */
  u: number;
  v: number;
  /** 漂移速度（单位坐标/秒），漂出 [0,1] 后回绕 */
  du: number;
  dv: number;
  /** 边长占视野短边的比例 */
  size: number;
}

export class Background {
  private kind: BackgroundKind;
  private readonly group = new THREE.Group();
  private readonly stars: Star[] = [];

  constructor(
    private readonly scene: THREE.Scene,
    kind: BackgroundKind = "starfield",
  ) {
    // 星空组：只承担显隐开关，星星每帧按世界坐标定位（保证方块不被拉伸）
    this.group.visible = false;
    for (let i = 0; i < STAR_COUNT; i++) {
      const bright = hash01(i * 11 + 5) < STAR_BRIGHT_CHANCE;
      const mat = new THREE.MeshBasicMaterial({
        color: STAR_COLORS[Math.floor(hash01(i * 11 + 6) * STAR_COLORS.length)],
        transparent: true,
        opacity: 0,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = STAR_LAYER;
      this.group.add(mesh);
      const top = bright ? Math.min(STAR_DIM_MAX * 1.9, 1) : STAR_DIM_MAX;
      const dim = STAR_DIM_MIN + hash01(i * 11 + 4) * (top - STAR_DIM_MIN) * 0.5;
      // 漂移：随机方向的恒速缓移，周期为横越视野 50–160 秒
      const angle = hash01(i * 11 + 9) * Math.PI * 2;
      const drift = 1 / (STAR_DRIFT_MIN + hash01(i * 11 + 10) * (STAR_DRIFT_MAX - STAR_DRIFT_MIN));
      const size = STAR_SIZE_MIN + hash01(i * 11 + 3) * (STAR_SIZE_MAX - STAR_SIZE_MIN);
      this.stars.push({
        mesh,
        mat,
        phase: hash01(i * 11 + 7) * Math.PI * 2,
        speed:
          (Math.PI * 2) /
          (STAR_PERIOD_MIN + hash01(i * 11 + 8) * (STAR_PERIOD_MAX - STAR_PERIOD_MIN)),
        dim,
        amp: Math.max(0.02, top - dim),
        u: hash01(i * 11 + 1),
        v: hash01(i * 11 + 2),
        du: Math.cos(angle) * drift,
        dv: Math.sin(angle) * drift,
        size: bright ? size * 1.8 : size,
      });
    }
    this.scene.add(this.group);
    this.kind = "plain";
    this.setKind(kind);
  }

  /** 切换背景（纯底色 / 星空 / 纯黑）。 */
  setKind(kind: BackgroundKind): void {
    if (kind === this.kind) return;
    this.kind = kind;
    this.scene.background = new THREE.Color(kind === "black" ? 0x000000 : BACKGROUND_COLOR);
    this.group.visible = kind === "starfield";
  }

  current(): BackgroundKind {
    return this.kind;
  }

  /** 每帧：星星随视野定位（严格的正方形）、按各自速度漂移回绕、按相位明暗闪烁。 */
  tick(now: number, view: Rect): void {
    if (!this.group.visible) return;
    const center = rectCenter(view);
    const w = rectWidth(view) * (1 + STAR_MARGIN);
    const h = rectHeight(view) * (1 + STAR_MARGIN);
    const side = Math.min(w, h);
    const wrap = (t: number) => t - Math.floor(t);
    for (const star of this.stars) {
      const u = wrap(star.u + star.du * now);
      const v = wrap(star.v + star.dv * now);
      star.mesh.position.x = center.x + (u - 0.5) * w;
      star.mesh.position.z = center.y + (v - 0.5) * h;
      star.mesh.scale.setScalar(star.size * side);
      const pulse = 0.5 + 0.5 * Math.sin(now * star.speed + star.phase);
      star.mat.opacity = star.dim + star.amp * pulse * pulse;
    }
  }
}
