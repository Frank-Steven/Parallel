import * as THREE from "three";
import {
  NODE_FLAG_CHOKE,
  NODE_FLAG_INTUITION,
  NODE_FLAG_OPTIMAL,
  NODE_FLAG_WIN,
  NODE_FLAG_WIN_LOOP_OUT,
  computeNodeColors,
  type ColorScheme,
  type PsgGraph,
} from "../psg-model";
import { disposeObject3D } from "./dispose";

// —— 真·球体 LOD 参数 ——
const STAR_K_BASE = 0.0024; // 基准恒星半径系数（以 ~800 节点为基准，大图按 N^(1/3) 自动缩小）
const LOD_PX_LOW = 26; // 屏幕直径低于此像素：点云贴图档
const LOD_PX_HIGH = 56; // 高于此像素：升级高模球（低模球只出现在 26~56px 小尺寸区间）
const LOD_MAX_HIGH = 4000; // 高模球实例上限（溢出回贴图）
const LOD_MAX_MID = 40000; // 低模球实例上限
const DEAD_ALPHA = 0.1; // 死局节点（distToWin < 0）的不透明度

/** 按图规模与节点密度（3D 立方根）自适应计算恒星基准世界半径，防止相邻球体穿模重叠 */
export function computeStarBaseRadius(span: number, nodeCount: number): number {
  const densityScale = 1 / Math.cbrt(Math.max(nodeCount, 500) / 800);
  const clamped = Math.min(1.15, Math.max(0.22, densityScale));
  return Math.max(0.008, Math.max(12, span) * STAR_K_BASE * clamped);
}

const VERTEX_SHADER = /* glsl */ `
  attribute float aVisible;
  attribute float aSize;
  attribute float aAlpha;
  varying vec3 vColor;
  varying float vVisible;
  varying float vDim;
  varying float vAlpha;
  uniform float uPixelRatio;
  uniform float uBaseSize;
  uniform float uDimK;

  void main() {
    vColor = color;
    vVisible = aVisible;
    if (aVisible < 0.5) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      vDim = 0.0;
      vAlpha = 0.0;
      return;
    }
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
    float dist = max(0.3, -mvPos.z);
    // 完全严格的近大远小：无上限，怼脸时可穿进恒星内部，掠过目镜交给 GPU 裁剪
    gl_PointSize = (uBaseSize * aSize * uPixelRatio) / dist;
    // 远处指数变暗（无下限）：只降亮度，不动透明度
    vDim = exp(-dist * uDimK);
    vAlpha = aAlpha; // 死局 10%，活局 100%
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vVisible;
  varying float vDim;
  varying float vAlpha;

  void main() {
    if (vVisible < 0.5) discard;
    vec2 p = (gl_PointCoord - vec2(0.5)) * 2.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;

    // 高亮自发光核心 + 轻微球面高光，在深蓝底色上保持高对比与立体感
    float z = sqrt(1.0 - r2);
    vec3 n = vec3(p.x, -p.y, z);
    vec3 lightDir = normalize(vec3(0.35, 0.55, 0.9));
    float diff = max(dot(n, lightDir), 0.0);
    float spec = pow(max(dot(n, normalize(lightDir + vec3(0.0, 0.0, 1.0))), 0.0), 20.0) * 0.42;

    vec3 lit = vColor * (0.76 + 0.34 * diff) + vec3(spec);
    lit *= vDim; // 距离变暗：远处的星更暗
    float a = smoothstep(1.0, 0.82, r2) * vAlpha; // 实心圆盘 × 死局 10%
    if (a < 0.004) discard;
    gl_FragColor = vec4(lit, a);
  }
`;

const SPHERE_VERTEX_SHADER = /* glsl */ `
  attribute float aAlpha;
  varying vec3 vColor;
  varying vec3 vViewNormal;
  varying float vDim;
  varying float vAlpha;
  uniform float uDimK;

  void main() {
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #else
      vColor = vec3(1.0);
    #endif
    vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
    mat3 mvMat3 = mat3(modelViewMatrix) * mat3(instanceMatrix);
    vViewNormal = normalize(mvMat3 * normal);
    float dist = max(0.3, -mvPos.z);
    vDim = exp(-dist * uDimK);
    vAlpha = aAlpha;
  }
`;

const SPHERE_FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying vec3 vViewNormal;
  varying float vDim;
  varying float vAlpha;

  void main() {
    vec3 n = normalize(vViewNormal);
    vec3 lightDir = normalize(vec3(0.35, 0.55, 0.9));
    float diff = max(dot(n, lightDir), 0.0);
    float spec = pow(max(dot(n, normalize(lightDir + vec3(0.0, 0.0, 1.0))), 0.0), 20.0) * 0.42;

    vec3 lit = vColor * (0.76 + 0.34 * diff) + vec3(spec);
    lit *= vDim;
    gl_FragColor = vec4(lit, vAlpha); // 死局球 10% 不透明度
  }
`;

/**
 * 微观恒星点云 + 真球三档 LOD 渲染层。
 * 渲染可见性缓冲区（pointVisible）与外部过滤器可见性（filterVisible）完全分离，
 * 避免 LOD 切换真球时污染逻辑可见性。
 */
export class StarField {
  readonly group = new THREE.Group();

  private points: THREE.Points | null = null;
  private pointsMat: THREE.ShaderMaterial | null = null;
  private sphereDimK = { value: 0.0075 };
  private nearSpheres: THREE.InstancedMesh | null = null;
  private midSpheres: THREE.InstancedMesh | null = null;
  /** 死局球单独成网格：不写深度，透出后面的球（活球网格保留深度写入） */
  private nearDeadSpheres: THREE.InstancedMesh | null = null;
  private midDeadSpheres: THREE.InstancedMesh | null = null;

  private nodeSizes = new Float32Array(0);
  private nodeDead = new Uint8Array(0);
  private pointVisible = new Float32Array(0);
  private pointBaseSize = 210;
  /** 距摄像机最近的可见恒星（updateLOD 每 tick 免费顺带统计）；带位置供方向判定 */
  private nearest: { dist: number; radius: number; x: number; y: number; z: number } | null = null;

  /** 死局节点不透明度（面板滑条）；0 = 完全隐藏 */
  private deadAlpha = DEAD_ALPHA;

  setDeadAlpha(a: number): void {
    this.deadAlpha = a;
    // 点云 aAlpha 在 rebuild 时填充，此处就地补丁
    if (!this.points) return;
    const attr = this.points.geometry.getAttribute(
      "aAlpha",
    ) as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    for (let i = 0; i < this.nodeDead.length; i++) {
      arr[i] = this.nodeDead[i] ? a : 1.0;
    }
    attr.needsUpdate = true;
  }

  getNearestStar(): { dist: number; radius: number; x: number; y: number; z: number } | null {
    return this.nearest;
  }

  private readonly lodMatrix = new THREE.Matrix4();
  private readonly lodPos = new THREE.Vector3();
  private readonly lodScale = new THREE.Vector3();
  private readonly lodQuat = new THREE.Quaternion();
  private readonly lodColor = new THREE.Color();

  get baseSize(): number {
    return this.pointBaseSize;
  }

  get sizes(): Float32Array {
    return this.nodeSizes;
  }

  getNodeRadius(nodeId: number, span: number): number {
    const rBase = computeStarBaseRadius(span, this.nodeSizes.length);
    const sz = nodeId >= 0 && nodeId < this.nodeSizes.length ? this.nodeSizes[nodeId] : 1;
    return rBase * sz;
  }

  rebuild(
    graph: PsgGraph,
    positions: Float32Array,
    colorScheme: ColorScheme,
    viewportHeight: number,
    cameraFov: number,
    span: number,
    dimK: number,
  ): void {
    this.clear();
    const N = graph.nodeCount;
    if (N === 0) return;

    const colors = computeNodeColors(graph, colorScheme);
    const sizes = new Float32Array(N);
    const alphas = new Float32Array(N);
    const deadFlags = new Uint8Array(N);
    const pointVis = new Float32Array(N).fill(1);

    for (let i = 0; i < N; i++) {
      alphas[i] = graph.distToWin[i] < 0 ? this.deadAlpha : 1.0;
      deadFlags[i] = graph.distToWin[i] < 0 ? 1 : 0;
      const fl = graph.flags[i];
      if (
        i === 0 ||
        (fl & NODE_FLAG_WIN) !== 0 ||
        (fl & NODE_FLAG_WIN_LOOP_OUT) !== 0 ||
        (fl & NODE_FLAG_CHOKE) !== 0
      ) {
        sizes[i] = 1.7;
      } else if ((fl & NODE_FLAG_OPTIMAL) !== 0) {
        sizes[i] = 1.35;
      } else if ((fl & NODE_FLAG_INTUITION) !== 0) {
        sizes[i] = 1.15;
      } else {
        sizes[i] = 1.0;
      }
    }

    this.nodeSizes = sizes;
    this.nodeDead = deadFlags;
    this.pointVisible = pointVis;

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geom.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    geom.setAttribute("aVisible", new THREE.BufferAttribute(pointVis, 1));
    geom.setAttribute("aAlpha", new THREE.BufferAttribute(alphas, 1));

    const h0 = Math.max(1, viewportHeight);
    const K0 = h0 / (2 * Math.tan((cameraFov * Math.PI) / 360));
    const rBase = computeStarBaseRadius(span, N);
    const baseSize = 2 * rBase * K0;
    this.pointBaseSize = baseSize;

    this.pointsMat = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      vertexColors: true,
      transparent: true,
      depthTest: true,
      depthWrite: true,
      blending: THREE.NormalBlending,
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
        uBaseSize: { value: baseSize },
        uDimK: { value: dimK },
      },
    });

    this.points = new THREE.Points(geom, this.pointsMat);
    this.points.frustumCulled = false;
    this.group.add(this.points);

    this.sphereDimK = { value: dimK };
    // depthWrite：活球 true（正常遮挡）；死球 false（10% 不透明度需透出后面的球）
    const makeSphereMat = (depthWrite: boolean) =>
      new THREE.ShaderMaterial({
        vertexShader: SPHERE_VERTEX_SHADER,
        fragmentShader: SPHERE_FRAGMENT_SHADER,
        uniforms: {
          uDimK: this.sphereDimK,
        },
        transparent: true, // vAlpha 生效（死局球 10%）
        depthWrite,
      });

    this.nearSpheres = new THREE.InstancedMesh(
      new THREE.SphereGeometry(1, 18, 12),
      makeSphereMat(true),
      LOD_MAX_HIGH,
    );
    // 预分配 instanceColor，确保首帧编译 shader 时 USE_INSTANCING_COLOR 已启用
    this.nearSpheres.setColorAt(0, this.lodColor.setRGB(1, 1, 1));
    this.nearSpheres.geometry.setAttribute(
      "aAlpha",
      new THREE.InstancedBufferAttribute(
        new Float32Array(LOD_MAX_HIGH).fill(1),
        1,
      ),
    );
    this.nearSpheres.count = 0;
    this.nearSpheres.frustumCulled = false;

    this.midSpheres = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 1),
      makeSphereMat(true),
      LOD_MAX_MID,
    );
    this.midSpheres.setColorAt(0, this.lodColor.setRGB(1, 1, 1));
    this.midSpheres.geometry.setAttribute(
      "aAlpha",
      new THREE.InstancedBufferAttribute(
        new Float32Array(LOD_MAX_MID).fill(1),
        1,
      ),
    );
    this.midSpheres.count = 0;
    this.midSpheres.frustumCulled = false;

    // 死局球：与活球同几何同 shader，仅不写深度
    this.nearDeadSpheres = new THREE.InstancedMesh(
      new THREE.SphereGeometry(1, 18, 12),
      makeSphereMat(false),
      LOD_MAX_HIGH,
    );
    // 预分配 instanceColor：无该属性时 shader 会退回纯白
    this.nearDeadSpheres.setColorAt(0, this.lodColor.setRGB(1, 1, 1));
    this.nearDeadSpheres.geometry.setAttribute(
      "aAlpha",
      new THREE.InstancedBufferAttribute(
        new Float32Array(LOD_MAX_HIGH).fill(1),
        1,
      ),
    );
    this.nearDeadSpheres.count = 0;
    this.nearDeadSpheres.frustumCulled = false;

    this.midDeadSpheres = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 1),
      makeSphereMat(false),
      LOD_MAX_MID,
    );
    this.midDeadSpheres.setColorAt(0, this.lodColor.setRGB(1, 1, 1));
    this.midDeadSpheres.geometry.setAttribute(
      "aAlpha",
      new THREE.InstancedBufferAttribute(
        new Float32Array(LOD_MAX_MID).fill(1),
        1,
      ),
    );
    this.midDeadSpheres.count = 0;
    this.midDeadSpheres.frustumCulled = false;

    this.group.add(
      this.nearSpheres,
      this.midSpheres,
      this.nearDeadSpheres,
      this.midDeadSpheres,
    );
  }

  setPositions(positions: Float32Array): void {
    if (!this.points) return;
    this.points.geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(positions, 3),
    );
    this.points.geometry.computeBoundingSphere();
  }

  setColors(graph: PsgGraph, scheme: ColorScheme): void {
    if (!this.points) return;
    const colors = computeNodeColors(graph, scheme);
    this.points.geometry.setAttribute(
      "color",
      new THREE.BufferAttribute(colors, 3),
    );
  }

  setPixelRatio(ratio: number): void {
    if (this.pointsMat) {
      this.pointsMat.uniforms.uPixelRatio.value = ratio;
    }
  }

  setDimK(k: number): void {
    this.sphereDimK.value = k;
    if (this.pointsMat) {
      this.pointsMat.uniforms.uDimK.value = k;
    }
  }

  /** 将过滤器可见性同步到点云渲染属性，同时清空旧 LOD 球体池待下轮重建 */
  syncFilterVisibility(filterVisible: Uint8Array): void {
    if (!this.points) return;
    const N = Math.min(filterVisible.length, this.pointVisible.length);
    for (let i = 0; i < N; i++) {
      this.pointVisible[i] = filterVisible[i] ? 1 : 0;
    }
    const attr = this.points.geometry.getAttribute(
      "aVisible",
    ) as THREE.BufferAttribute;
    attr.needsUpdate = true;
    if (this.nearSpheres) this.nearSpheres.count = 0;
    if (this.midSpheres) this.midSpheres.count = 0;
  }

  /** 按屏幕像素尺寸把可见节点分三档：近处高模球、中距低模球、远处点云贴图 */
  updateLOD(
    positions: Float32Array,
    filterVisible: Uint8Array,
    camera: THREE.PerspectiveCamera,
    viewportHeight: number,
    span: number,
    isMicro: boolean,
  ): void {
    const pts = this.points;
    const near = this.nearSpheres;
    const mid = this.midSpheres;
    const nearDead = this.nearDeadSpheres;
    const midDead = this.midDeadSpheres;
    if (!pts || !near || !mid || !nearDead || !midDead) return;

    if (!isMicro) {
      if (near.count !== 0) near.count = 0;
      if (mid.count !== 0) mid.count = 0;
      if (nearDead.count !== 0) nearDead.count = 0;
      if (midDead.count !== 0) midDead.count = 0;
      this.nearest = null;
      return;
    }

    const N = filterVisible.length;
    const geom = pts.geometry;
    const colors = geom.getAttribute("color") as THREE.BufferAttribute;
    const visAttr = geom.getAttribute("aVisible") as THREE.BufferAttribute;
    const visArr = this.pointVisible;
    const sizes = this.nodeSizes;

    const h = Math.max(1, viewportHeight);
    const K = h / (2 * Math.tan((camera.fov * Math.PI) / 360));
    const cam = camera.position;
    const rBase = computeStarBaseRadius(span, N);
    const baseCss = 2 * rBase * K;
    this.pointBaseSize = baseCss;
    if (this.pointsMat) {
      this.pointsMat.uniforms.uBaseSize.value = baseCss;
    }

    const nearAlphaAttr = near.geometry.getAttribute(
      "aAlpha",
    ) as THREE.InstancedBufferAttribute;
    const midAlphaAttr = mid.geometry.getAttribute(
      "aAlpha",
    ) as THREE.InstancedBufferAttribute;
    const nearDeadAlphaAttr = nearDead.geometry.getAttribute(
      "aAlpha",
    ) as THREE.InstancedBufferAttribute;
    const midDeadAlphaAttr = midDead.geometry.getAttribute(
      "aAlpha",
    ) as THREE.InstancedBufferAttribute;

    let hi = 0;
    let mi = 0;
    let hd = 0;
    let md = 0;
    let nearestDist = Infinity;
    let nearestRadius = 0;
    let nearestX = 0;
    let nearestY = 0;
    let nearestZ = 0;
    for (let i = 0; i < N; i++) {
      if (filterVisible[i] === 0) {
        if (visArr[i] !== 0) visArr[i] = 0;
        continue;
      }
      if (this.deadAlpha === 0 && this.nodeDead[i] !== 0) {
        if (visArr[i] !== 0) visArr[i] = 0;
        continue; // 死局透明度为 0：视同隐藏，避免 alpha=0 仍写深度挡后面的星
      }
      const px0 = positions[i * 3];
      const py0 = positions[i * 3 + 1];
      const pz0 = positions[i * 3 + 2];
      const dx = px0 - cam.x;
      const dy = py0 - cam.y;
      const dz = pz0 - cam.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const r = rBase * sizes[i];
      if (dist < nearestDist) {
        nearestDist = dist;
        nearestRadius = r;
        nearestX = px0;
        nearestY = py0;
        nearestZ = pz0;
      }

      // 钻进恒星内部：交给贴图（保留"穿进内部"手感）
      if (dist < r * 1.05) {
        if (visArr[i] !== 1) visArr[i] = 1;
        continue;
      }
      const px = (2 * r * K) / Math.max(dist, 1e-3);
      if (px < LOD_PX_LOW) {
        if (visArr[i] !== 1) visArr[i] = 1;
        continue;
      }

      const useHigh = px > LOD_PX_HIGH;
      const dead = this.nodeDead[i] !== 0;
      const mesh = useHigh ? (dead ? nearDead : near) : (dead ? midDead : mid);
      const cap = useHigh ? LOD_MAX_HIGH : LOD_MAX_MID;
      const slot = useHigh ? (dead ? hd : hi) : (dead ? md : mi);
      if (slot >= cap) {
        if (visArr[i] !== 1) visArr[i] = 1;
        continue;
      }

      // 本档由真球渲染，仅隐藏渲染用点云属性，不碰 filterVisible
      if (visArr[i] !== 0) visArr[i] = 0;
      this.lodPos.set(px0, py0, pz0);
      this.lodScale.set(r, r, r);
      this.lodMatrix.compose(this.lodPos, this.lodQuat, this.lodScale);
      mesh.setMatrixAt(slot, this.lodMatrix);
      mesh.setColorAt(
        slot,
        this.lodColor.setRGB(colors.getX(i), colors.getY(i), colors.getZ(i)),
      );
      (useHigh
        ? dead
          ? nearDeadAlphaAttr
          : nearAlphaAttr
        : dead
          ? midDeadAlphaAttr
          : midAlphaAttr
      ).setX(slot, dead ? this.deadAlpha : 1.0);
      if (useHigh) {
        if (dead) hd++;
        else hi++;
      } else {
        if (dead) md++;
        else mi++;
      }
    }

    this.nearest =
      nearestDist === Infinity
        ? null
        : { dist: nearestDist, radius: nearestRadius, x: nearestX, y: nearestY, z: nearestZ };

    near.count = hi;
    mid.count = mi;
    nearDead.count = hd;
    midDead.count = md;
    near.instanceMatrix.needsUpdate = true;
    mid.instanceMatrix.needsUpdate = true;
    nearDead.instanceMatrix.needsUpdate = true;
    midDead.instanceMatrix.needsUpdate = true;
    if (near.instanceColor) near.instanceColor.needsUpdate = true;
    if (mid.instanceColor) mid.instanceColor.needsUpdate = true;
    if (nearDead.instanceColor) nearDead.instanceColor.needsUpdate = true;
    if (midDead.instanceColor) midDead.instanceColor.needsUpdate = true;
    nearAlphaAttr.needsUpdate = true;
    midAlphaAttr.needsUpdate = true;
    nearDeadAlphaAttr.needsUpdate = true;
    midDeadAlphaAttr.needsUpdate = true;
    visAttr.needsUpdate = true;
  }

  clear(): void {
    disposeObject3D(this.group);
    this.group.clear();
    this.points = null;
    this.pointsMat = null;
    this.nearSpheres = null;
    this.midSpheres = null;
    this.nearDeadSpheres = null;
    this.midDeadSpheres = null;
    this.nodeSizes = new Float32Array(0);
    this.nodeDead = new Uint8Array(0);
    this.pointVisible = new Float32Array(0);
    this.nearest = null;
  }
}
