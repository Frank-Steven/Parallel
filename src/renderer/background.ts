import * as THREE from "three";
import type { Rect } from "./geometry";
import { rectCenter } from "./geometry";
import { BACKGROUND_COLOR } from "./theme";

/**
 * 背景：世界底色（scene.background）+ 可选的前景点缀层。目前有三种：
 * - plain：纯底色（最初的默认背景）；
 * - starfield：底色之上撒一层小方形微光星星，明暗缓慢闪烁，整片星空
 *   还在视野上缓缓漂移（每颗星有各自的漂移方向与速度，漂出边界后从
 *   另一侧绕回）；星星只出现在岛屿之外的虚空里（地板不透明，盖住处
 *   自然隐藏）；
 * - black：纯黑（预留，尚无任何触发入口）。
 * 全局只有一个背景，由 WorldRenderer 持有；切换走 setKind。
 * 星空是单个 THREE.Points（一次绘制调用）：每颗星的漂移与闪烁都在
 * 着色器里按时间推进，逐帧只更新几个 uniform，CPU 与绘制开销恒定。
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

/** 世界坐标表达式：直渲时星空铺在地面（xz 平面）上；flat 模式铺在屏幕
 *  （xy 平面，z 为深度）上——投影合成层用，星星独立于各槽投影画面。
 *  两个分支的 uv → 屏幕映射必须逐像素一致（直渲 ↔ 平铺切换时星空不跳变）：
 *  flat 相机 top=h（uv.y=1 → 屏幕上方），而主相机 up=(0,0,-1) 使世界 +y
 *  朝屏幕下方——地面系的 y 因此要取反（0.5 − uv.y）才与 flat 同向。 */
function worldExpr(flat: boolean): string {
  return flat
    ? `vec3(uCenter.x + (uv.x - 0.5) * uSpan.x, uCenter.y + (uv.y - 0.5) * uSpan.y, ${STAR_LAYER})`
    : `vec3(uCenter.x + (uv.x - 0.5) * uSpan.x, ${STAR_LAYER}, uCenter.y + (0.5 - uv.y) * uSpan.y)`;
}

function vertexShader(flat: boolean): string {
  return /* glsl */ `
  attribute vec2 aUv;
  attribute vec2 aDrift;
  attribute vec3 aColor;
  // dim, amp, speed, phase
  attribute vec4 aTwinkle;
  // 边长占视野短边的比例
  attribute float aSize;

  uniform float uNow;
  uniform vec2 uCenter;
  uniform vec2 uSpan;
  uniform float uPxPerWorld;

  varying vec3 vColor;
  varying vec4 vTwinkle;

  void main() {
    vec2 uv = fract(aUv + aDrift * uNow);
    vec3 world = ${worldExpr(flat)};
    vColor = aColor;
    vTwinkle = aTwinkle;
    float side = min(uSpan.x, uSpan.y);
    gl_PointSize = max(aSize * side * uPxPerWorld, 1.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(world, 1.0);
  }
`;
}

const FRAGMENT_SHADER = /* glsl */ `
  uniform float uNow;
  uniform float uDim;
  varying vec3 vColor;
  varying vec4 vTwinkle;

  void main() {
    float pulse = 0.5 + 0.5 * sin(uNow * vTwinkle.z + vTwinkle.w);
    float opacity = (vTwinkle.x + vTwinkle.y * pulse * pulse) * uDim;
    gl_FragColor = vec4(vColor, opacity);
  }
`;

export class Background {
  private kind: BackgroundKind;
  private readonly group = new THREE.Group();
  private readonly material: THREE.ShaderMaterial;

  constructor(
    private readonly scene: THREE.Scene,
    kind: BackgroundKind = "starfield",
    options: { flat?: boolean } = {},
  ) {
    // 星空：单个 Points 承载全部星星（方形点精灵恰好是设计中的小方块）。
    // position 属性只是占位（着色器从 aUv 推出世界坐标），个数决定绘制数量。
    const geometry = new THREE.BufferGeometry();
    const uvs = new Float32Array(STAR_COUNT * 2);
    const drifts = new Float32Array(STAR_COUNT * 2);
    const colors = new Float32Array(STAR_COUNT * 3);
    const twinkles = new Float32Array(STAR_COUNT * 4);
    const sizes = new Float32Array(STAR_COUNT);
    const color = new THREE.Color();
    for (let i = 0; i < STAR_COUNT; i++) {
      const bright = hash01(i * 11 + 5) < STAR_BRIGHT_CHANCE;
      const top = bright ? Math.min(STAR_DIM_MAX * 1.9, 1) : STAR_DIM_MAX;
      const dim = STAR_DIM_MIN + hash01(i * 11 + 4) * (top - STAR_DIM_MIN) * 0.5;
      // 漂移：随机方向的恒速缓移，周期为横越视野 50–160 秒
      const angle = hash01(i * 11 + 9) * Math.PI * 2;
      const drift = 1 / (STAR_DRIFT_MIN + hash01(i * 11 + 10) * (STAR_DRIFT_MAX - STAR_DRIFT_MIN));
      const size = STAR_SIZE_MIN + hash01(i * 11 + 3) * (STAR_SIZE_MAX - STAR_SIZE_MIN);
      uvs[i * 2] = hash01(i * 11 + 1);
      uvs[i * 2 + 1] = hash01(i * 11 + 2);
      drifts[i * 2] = Math.cos(angle) * drift;
      drifts[i * 2 + 1] = Math.sin(angle) * drift;
      color.setHex(STAR_COLORS[Math.floor(hash01(i * 11 + 6) * STAR_COLORS.length)]);
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
      twinkles[i * 4] = dim;
      twinkles[i * 4 + 1] = Math.max(0.02, top - dim);
      twinkles[i * 4 + 2] =
        (Math.PI * 2) /
        (STAR_PERIOD_MIN + hash01(i * 11 + 8) * (STAR_PERIOD_MAX - STAR_PERIOD_MIN));
      twinkles[i * 4 + 3] = hash01(i * 11 + 7) * Math.PI * 2;
      sizes[i] = bright ? size * 1.8 : size;
    }
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(STAR_COUNT * 3), 3));
    geometry.setAttribute("aUv", new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute("aDrift", new THREE.BufferAttribute(drifts, 2));
    geometry.setAttribute("aColor", new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute("aTwinkle", new THREE.BufferAttribute(twinkles, 4));
    geometry.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));

    this.material = new THREE.ShaderMaterial({
      vertexShader: vertexShader(options.flat ?? false),
      fragmentShader: FRAGMENT_SHADER,
      uniforms: {
        uNow: { value: 0 },
        uCenter: { value: new THREE.Vector2() },
        uSpan: { value: new THREE.Vector2(1, 1) },
        uPxPerWorld: { value: 1 },
        uDim: { value: 1 },
      },
      transparent: true,
      depthWrite: false,
    });
    const points = new THREE.Points(geometry, this.material);
    // 世界坐标在着色器里算，包围球不可靠：永不剔除
    points.frustumCulled = false;

    this.group.visible = false;
    this.group.add(points);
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

  /** 开发诊断（frame-probe）：当前星空亮度系数（uDim uniform）。 */
  debugDim(): number {
    return this.material.uniforms.uDim.value as number;
  }

  /** 黑场淡化（平铺合成层用）：星星整体调暗以匹配全局黑场——必须走
   *  着色器 uniform（ShaderMaterial 的 material.opacity 不会被着色器
   *  消费，是空操作）；纯色/纯黑背景本身已是黑场目标色，无需变化。 */
  setDim(dim: number): void {
    this.material.uniforms.uDim.value = 1 - dim;
  }

  /** 每帧：只推进时间/视野 uniform，星星的漂移与闪烁全在着色器里。
   *  view 是连续世界矩形（镜头视野 / 合成层画布），跨度取 max−min——不能用
   *  rectWidth/rectHeight（格语义含端点会 +1，小视野下星空被拉宽几个百分点）。 */
  tick(now: number, view: Rect, deviceHeightPx: number): void {
    if (!this.group.visible) return;
    const center = rectCenter(view);
    const spanX = view.maxX - view.minX;
    const spanY = view.maxY - view.minY;
    const w = spanX * (1 + STAR_MARGIN);
    const h = spanY * (1 + STAR_MARGIN);
    this.material.uniforms.uNow.value = now;
    (this.material.uniforms.uCenter.value as THREE.Vector2).set(center.x, center.y);
    (this.material.uniforms.uSpan.value as THREE.Vector2).set(w, h);
    // 像素密度按真实视野算（不含星空边沿）
    this.material.uniforms.uPxPerWorld.value = deviceHeightPx / Math.max(spanY, 1e-4);
  }
}
