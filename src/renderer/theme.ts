import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { DIRECTION_DELTAS, Direction, opposite } from "../core/direction";
import type { Vec2 } from "../core/direction";

/**
 * 主题：整套显示的配色与网格造型（地形/块/踏板/铡刀开关/角色）。
 * 所有场景（菜单/设置/存档/关卡）共用同一套视觉语言：
 * 低饱和深色打底，可交互元素用高明度点缀色（见 docs/vision.md）。
 */

export const BACKGROUND_COLOR = 0x0b0e1a;
export const FLOOR_COLOR = 0x161a2e;
export const WALL_COLOR = 0x2a3052;
export const BOX_COLOR = 0x8b93b8;
export const FLAG_COLOR = 0xf4f1de;
export const EYE_COLOR = 0xf8f8ff;
export const PUPIL_COLOR = 0x0b0e1a;
/** 角色配色：A/B 一对互补色，更多角色依次取色 */
export const PLAYER_COLORS = [0xffd166, 0x64dfdf, 0xf4a261, 0xa78bfa, 0x90be6d, 0xf94144];

export const BLOCK_BORDER = new THREE.Color(0x2a3052);
export const BLOCK_BG = new THREE.Color(0x161a2e);
export const PLATE_BORDER = new THREE.Color(0x2a3052);
export const PLATE_PAD = new THREE.Color(0x1e2542);
export const ACCENT = new THREE.Color(0xffd166);
export const FLASH_COLOR = new THREE.Color(0xe8ecff);
export const KNOB_OFF = new THREE.Color(0x8b93b8);
/** 悬停淡高亮 / 按下高亮：控件底色向强调色靠拢的程度不同 */
export const HOVER_BG = BLOCK_BG.clone().lerp(ACCENT, 0.1);
export const PRESS_BG = BLOCK_BG.clone().lerp(ACCENT, 0.3);
export const PLATE_PAD_HOVER = PLATE_PAD.clone().lerp(ACCENT, 0.2);
export const PLATE_PAD_PRESS = PLATE_PAD.clone().lerp(ACCENT, 0.42);
/** 传送门配色：相连通的一组传送门同色，按组的出现顺序取色（与角色/钥匙用色错开） */
export const PORTAL_COLORS = [0x56cfe1, 0xb388eb, 0xf6bd60, 0x99e2b4, 0xf15bb5];
/**
 * 地图配色（低饱和）：平铺多图时按图序给地板/墙染一层轻色，逐图可辨；
 * parabox 观测窗显示目标图的实时纹理，自然与目标图同色（见
 * docs/multiview-parabox.md——「每一个地图颜色不同，parabox 显示一样的颜色」）。
 */
export const MAP_TINTS = [0x8fb0ff, 0x7fd8c0, 0xe0a4c0, 0xd8c690, 0xb6a4e8, 0x9fc8e8];

/** 地板的染色（tint 缺省为原色）：低饱和，只染约一成。 */
export function tintedFloor(tint?: number): THREE.Color {
  const floor = new THREE.Color(FLOOR_COLOR);
  return tint === undefined ? floor : floor.lerp(new THREE.Color(tint), 0.12);
}

/** 墙的染色：比地板略重，保持墙/地对比。 */
export function tintedWall(tint?: number): THREE.Color {
  const wall = new THREE.Color(WALL_COLOR);
  return tint === undefined ? wall : wall.lerp(new THREE.Color(tint), 0.2);
}
/** 目标圆环的基础色（脉冲在它与强调色之间往复） */
export const RING_DIM = ACCENT.clone().lerp(BLOCK_BG, 0.45);

/** 控件块的层叠高度：地板 0 → 机关 ≤0.03 → 护栏 0.035 → 黑场 0.04 → 角色 0.05 */
export const LAYER = {
  floor: 0,
  wall: 0.01,
  border: 0.015,
  body: 0.02,
  /** 传送带条纹/转弯环：带面之上、箱子之下（皮带被物体压在下方） */
  beltStripe: 0.025,
  device: 0.03,
  /** 传送带护栏：高于条纹，与箱体重叠区不交界（护栏在格缘） */
  rail: 0.035,
  blackout: 0.04,
  player: 0.05,
} as const;

export function roundedRectGeometry(width: number, height: number, corner: number): THREE.ShapeGeometry {
  const hw = width / 2;
  const hh = height / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-hw + corner, -hh);
  shape.lineTo(hw - corner, -hh);
  shape.absarc(hw - corner, -hh + corner, corner, -Math.PI / 2, 0, false);
  shape.lineTo(hw, hh - corner);
  shape.absarc(hw - corner, hh - corner, corner, 0, Math.PI / 2, false);
  shape.lineTo(-hw + corner, hh);
  shape.absarc(-hw + corner, hh - corner, corner, Math.PI / 2, Math.PI, false);
  shape.lineTo(-hw, -hh + corner);
  shape.absarc(-hw + corner, -hh + corner, corner, Math.PI, Math.PI * 1.5, false);
  shape.closePath();
  return new THREE.ShapeGeometry(shape);
}

/** 块的一组材质（边框 + 底），界面层做三态（点亮/悬停/待交互）与闪烁。 */
export interface BlockMats {
  borderMat: THREE.MeshBasicMaterial;
  bgMat: THREE.MeshBasicMaterial;
}

/** 文字按钮块：圆角边框 + 底，三态都体现在这两层上。 */
export function makeBlock(width: number, height: number): BlockMats & { group: THREE.Group } {
  const borderMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BORDER.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const border = new THREE.Mesh(roundedRectGeometry(width + 0.16, height + 0.16, 0.14), borderMat);
  border.rotation.x = -Math.PI / 2;
  border.position.y = LAYER.border;
  const bgMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BG.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const bg = new THREE.Mesh(roundedRectGeometry(width, height, 0.1), bgMat);
  bg.rotation.x = -Math.PI / 2;
  bg.position.y = LAYER.body;
  const group = new THREE.Group();
  group.add(border, bg);
  return { borderMat, bgMat, group };
}

/** 目标圆环：控件成为目标（待交互/待就位）时出现的闪烁圆环。 */
export function makeTargetRing(): { ringMat: THREE.MeshBasicMaterial; mesh: THREE.Mesh } {
  const ringMat = new THREE.MeshBasicMaterial({
    color: RING_DIM.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(new THREE.RingGeometry(0.26, 0.4, 28), ringMat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = LAYER.device;
  mesh.visible = false;
  return { ringMat, mesh };
}

/** 踏板：外圈方环 + 中央圆垫（箱子压上的档位圆垫亮起）。 */
export interface PlateMats {
  ringMat: THREE.MeshBasicMaterial;
  padMat: THREE.MeshBasicMaterial;
}

export function makePlate(): PlateMats & { group: THREE.Group } {
  const ringMat = new THREE.MeshBasicMaterial({
    color: PLATE_BORDER.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const ring = new THREE.Mesh(roundedRectGeometry(0.86, 0.86, 0.14), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = LAYER.border;
  const padMat = new THREE.MeshBasicMaterial({
    color: PLATE_PAD.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const pad = new THREE.Mesh(new THREE.CircleGeometry(0.22, 24), padMat);
  pad.rotation.x = -Math.PI / 2;
  pad.position.y = LAYER.body;
  const group = new THREE.Group();
  group.add(ring, pad);
  return { ringMat, padMat, group };
}

/**
 * 传送带：满格带面（无边框，相邻带自然连成一片）+ 两侧护栏 + 指向行进方向的
 * 人字条纹。条纹在带面与箱体之间（皮带被物体压在下方），以整格为周期滚动，
 * 同向相邻的带条纹相位一致、跨格连续。入口与出口垂直的转角带：转弯中心在
 * C = R·(出口轴+入口轴)，走廊中线（半径 R）与外护栏（半径 R+0.44）都是绕 C 的
 * 同心圆弧，与两条直道的走廊/护栏相切连接；内角是带圆弧倒角的实心导块，
 * 两条内直栏收进导块、端帽隐藏。人字以与直道
 * 相同的恒速沿「入口直道→圆弧→出口直道」的整条转角路径滚动，方向沿路径切线。
 */
const CONVEYOR_BELT = new THREE.Color(0x11152a);
const CONVEYOR_STRIPE = ACCENT.clone().lerp(BLOCK_BG, 0.45);
const CONVEYOR_RAIL = new THREE.Color(0x3a4270);
/**
 * 条纹滚动范围（格）：整格周期。所有带共享全局相位，周期整除格宽，
 * 因此同向相邻带的条纹跨格衔接连续；条纹超出本格边缘少许属正常（皮带延续感）。
 */
export const CONVEYOR_WRAP = 1.0;
/** 转角带转弯中线半径（绕转弯中心的四分之一圆弧；外护栏半径 R+切向对齐直道护栏） */
export const CONVEYOR_ARC_R = 0.2;

/**
 * 转角带人字路径总长（格）：入口直道 + 四分之一圆弧 + 出口直道。
 * 人字以与直道条纹相同的恒速（每回绕周期行进 1 格）沿转角路径行进，过弯不减速；
 * 路径不足 1 格，走出出口格缘后隐藏待命，由下游带的人字接管。
 */
export const CONVEYOR_CORNER_PATH =
  2 * (0.5 - CONVEYOR_ARC_R) + (CONVEYOR_ARC_R * Math.PI) / 2;

/** 转角带的转弯参数：转角（±π/2）与转弯中心（带面局部坐标）。 */
export interface ConveyorArc {
  theta: number;
  cx: number;
  cy: number;
}

/** 转角带人字的沿程位姿。 */
export interface ConveyorArcPose {
  x: number;
  y: number;
  rot: number;
  /** 沿路径已行进的距离（格），端头淡入淡出用 */
  d: number;
  /** 是否仍在转角路径上（走出出口格缘后为 false，隐藏待命） */
  onPath: boolean;
}

/**
 * 转角带人字在相位 frac（0–1，与直道条纹同相、每周期恒速行进 1 格）处的位姿：
 * 入口直道（自入口格缘走向切点）→ 绕 C 的四分之一圆弧 → 出口直道（切向 +x）。
 * 三段衔接处位置与朝向均连续。
 */
export function conveyorArcPose(arc: ConveyorArc, frac: number): ConveyorArcPose {
  const stub = 0.5 - CONVEYOR_ARC_R;
  const arcLen = (CONVEYOR_ARC_R * Math.PI) / 2;
  const d = frac;
  if (d < stub) {
    // 入口直道：从入口格缘（0.5·êent）走向切点（R·êent）
    const dist = 0.5 - d;
    return {
      x: Math.cos(arc.theta) * dist,
      y: Math.sin(arc.theta) * dist,
      rot: arc.theta + Math.PI,
      d,
      onPath: true,
    };
  }
  if (d < stub + arcLen) {
    const angle = Math.PI + (arc.theta * (d - stub)) / arcLen;
    return {
      x: arc.cx + Math.cos(angle) * CONVEYOR_ARC_R,
      y: arc.cy + Math.sin(angle) * CONVEYOR_ARC_R,
      rot: angle + (Math.sign(arc.theta) * Math.PI) / 2,
      d,
      onPath: true,
    };
  }
  const exitD = d - stub - arcLen;
  return {
    x: CONVEYOR_ARC_R + exitD,
    y: 0,
    rot: 0,
    d,
    onPath: exitD <= stub,
  };
}

/** 方向在带面局部坐标中的角度（局部 +x 即出口方向），归一化到 (−π, π]。 */
function conveyorAngle(direction: Direction, exit: Direction): number {
  const angleOf = (d: Direction) => {
    const delta = DIRECTION_DELTAS[d];
    return Math.atan2(-delta.y, delta.x);
  };
  const raw = angleOf(direction) - angleOf(exit);
  return Math.atan2(Math.sin(raw), Math.cos(raw));
}

/**
 * 转角带面：满格裁掉外弧以外的转角区——外栏（绕 C、半径至 R+0.5）与两格缘
 * 相切，切点之外不再是皮带，露出下方地面（直带保持满格：格缘外栏外仍是皮带，
 * 与相邻带连成一片）。
 */
function cornerBeltGeometry(theta: number): THREE.ShapeGeometry {
  const ey = Math.sin(theta);
  const cx = CONVEYOR_ARC_R * (1 + Math.cos(theta));
  const cy = CONVEYOR_ARC_R * Math.sin(theta);
  const ro = CONVEYOR_ARC_R + 0.5; // 外栏外缘半径（与格缘相切）
  const shape = new THREE.Shape();
  shape.moveTo(-0.5, cy); // 外栏与左格缘的切点
  shape.lineTo(-0.5, 0.5 * ey);
  shape.lineTo(0.5, 0.5 * ey);
  shape.lineTo(0.5, -0.5 * ey);
  shape.lineTo(cx, -0.5 * ey); // 外栏与底/顶格缘的切点
  shape.absarc(cx, cy, ro, (-ey * Math.PI) / 2, Math.PI, ey > 0);
  shape.closePath();
  return new THREE.ShapeGeometry(shape, 24);
}

/** 一条护栏（形状平面内：长沿 +x、宽 0.12 的条），可绕平面法线旋转。 */
function makeRail(length: number, offsetX: number, offsetY: number, rotate: number): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({
    color: CONVEYOR_RAIL.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const rail = new THREE.Mesh(new THREE.PlaneGeometry(length, 0.12), mat);
  rail.rotation.z = rotate;
  rail.rotation.x = -Math.PI / 2;
  rail.position.set(offsetX, LAYER.rail, -offsetY);
  return rail;
}

export function makeConveyor(
  entrance: Direction,
  exit: Direction,
): { group: THREE.Group; stripes: THREE.Mesh[] } {
  const baseMat = new THREE.MeshBasicMaterial({
    color: CONVEYOR_BELT.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const corner = entrance !== opposite(exit);
  const theta = corner ? conveyorAngle(entrance, exit) : 0;
  const base = new THREE.Mesh(
    corner ? cornerBeltGeometry(theta) : new THREE.PlaneGeometry(1, 1),
    baseMat,
  );
  base.rotation.x = -Math.PI / 2;
  base.position.y = LAYER.body;
  // 粗人字条纹指向局部 +x（整组按出口方向旋转），均布在回绕周期上
  const chevron = new THREE.Shape();
  chevron.moveTo(-0.08, -0.12);
  chevron.lineTo(0.02, 0);
  chevron.lineTo(-0.08, 0.12);
  chevron.lineTo(0.04, 0.12);
  chevron.lineTo(0.14, 0);
  chevron.lineTo(0.04, -0.12);
  chevron.closePath();
  const chevronGeo = new THREE.ShapeGeometry(chevron);
  // 转弯中心（局部坐标）：出口轴 + 入口轴方向的角内侧点，转弯弧线绕它且与两条直道相切
  const arcCx = CONVEYOR_ARC_R * (1 + Math.cos(theta));
  const arcCy = CONVEYOR_ARC_R * Math.sin(theta);
  const count = 3;
  const stripes: THREE.Mesh[] = [];
  for (let i = 0; i < count; i++) {
    const stripeMat = new THREE.MeshBasicMaterial({
      color: CONVEYOR_STRIPE.clone(),
      transparent: true,
      side: THREE.DoubleSide,
    });
    const stripe = new THREE.Mesh(chevronGeo, stripeMat);
    stripe.rotation.x = -Math.PI / 2;
    stripe.userData.baseX = -CONVEYOR_WRAP / 2 + (i * CONVEYOR_WRAP) / count;
    if (corner) {
      // 转角带：人字沿整条转角路径（入口直道→圆弧→出口直道）恒速滚动
      stripe.userData.arc = { theta, cx: arcCx, cy: arcCy };
      const frac = (stripe.userData.baseX + CONVEYOR_WRAP / 2) / CONVEYOR_WRAP;
      const pose = conveyorArcPose(stripe.userData.arc as ConveyorArc, frac);
      stripe.position.set(pose.x, LAYER.beltStripe, -pose.y);
      stripe.rotation.z = pose.rot;
      stripe.visible = pose.onPath;
    } else {
      stripe.position.set(stripe.userData.baseX, LAYER.beltStripe, 0);
    }
    stripes.push(stripe);
  }
  const group = new THREE.Group();
  group.add(base, ...stripes);
  if (corner) {
    const ey = Math.sin(theta);
    // 外护栏与人字同心（绕转弯中心 C，半径 R+0.44），两端与直道外栏相切；
    // 内角是实心圆角导块：两条内直栏在格缘前收进导块，导块朝走道的内角用
    // 圆弧倒角，避免两条内直栏交叉顶出方块
    const arcRail = (inner: number, outer: number, start: number) => {
      const mat = new THREE.MeshBasicMaterial({
        color: CONVEYOR_RAIL.clone(),
        transparent: true,
        side: THREE.DoubleSide,
      });
      const rail = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 16, 1, start, Math.PI / 2),
        mat,
      );
      rail.rotation.x = -Math.PI / 2;
      rail.position.set(arcCx, LAYER.rail, -arcCy);
      return rail;
    };
    group.add(arcRail(CONVEYOR_ARC_R + 0.38, CONVEYOR_ARC_R + 0.5, Math.PI + Math.min(0, theta)));
    // 内角导块：覆盖转角内侧 [护栏内缘, 格缘]² 的方形区，朝走道的一角用
    // 半径 INNER_FILLET 的圆弧倒角；转角内侧不再铺直栏（两条内直栏会交叉
    // 顶出方块），导块的两条直边与相邻带的内栏线对齐衔接
    const INNER_EDGE = 0.38; // 护栏内缘（走道一侧）
    const INNER_FILLET = 0.08;
    const tang = INNER_EDGE + INNER_FILLET; // 直栏与导块的衔接点（倒角切点）
    const blockShape = new THREE.Shape();
    blockShape.moveTo(0.5, INNER_EDGE * ey);
    blockShape.lineTo(tang, INNER_EDGE * ey);
    blockShape.absarc(tang, tang * ey, INNER_FILLET, (-ey * Math.PI) / 2, -ey * Math.PI, ey > 0);
    blockShape.lineTo(INNER_EDGE, 0.5 * ey);
    blockShape.lineTo(0.5, 0.5 * ey);
    blockShape.closePath();
    const blockMat = new THREE.MeshBasicMaterial({
      color: CONVEYOR_RAIL.clone(),
      transparent: true,
      side: THREE.DoubleSide,
    });
    const guideBlock = new THREE.Mesh(new THREE.ShapeGeometry(blockShape), blockMat);
    guideBlock.rotation.x = -Math.PI / 2;
    guideBlock.position.y = LAYER.rail;
    group.add(guideBlock);
    const stub = 0.5 - CONVEYOR_ARC_R; // 外直栏长度：格缘到切点
    const mid = (0.5 + CONVEYOR_ARC_R) / 2; // 外直栏中心沿走廊方向的位置
    group.add(
      makeRail(stub, mid, -0.44 * ey, 0), // 出口道外栏
      makeRail(stub, -0.44, mid * ey, theta), // 入口道外栏
    );
  } else {
    // 直带：两侧通长护栏（沿行进方向的格缘，相邻带的护栏自然接续）
    group.add(makeRail(1, 0, 0.44, 0), makeRail(1, 0, -0.44, 0));
  }
  return { group, stripes };
}

/** 铡刀开关：边框 + 底座中上下滑动的刀闸（推上 = 合闸 = 开）。 */
export interface SwitchMats {
  frameMat: THREE.MeshBasicMaterial;
  baseMat: THREE.MeshBasicMaterial;
  blade: THREE.Mesh;
  bladeMat: THREE.MeshBasicMaterial;
}

export const BLADE_OFF_Z = 0.24;
export const BLADE_ON_Z = -0.24;

export function makeSwitch(on: boolean): SwitchMats & { group: THREE.Group } {
  const frameMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BORDER.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const frame = new THREE.Mesh(roundedRectGeometry(0.86, 0.86, 0.14), frameMat);
  frame.rotation.x = -Math.PI / 2;
  frame.position.y = LAYER.border;
  const baseMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BG.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const base = new THREE.Mesh(roundedRectGeometry(0.7, 0.7, 0.1), baseMat);
  base.rotation.x = -Math.PI / 2;
  base.position.y = LAYER.body;
  const bladeMat = new THREE.MeshBasicMaterial({
    color: (on ? ACCENT : KNOB_OFF).clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const blade = new THREE.Mesh(roundedRectGeometry(0.46, 0.15, 0.06), bladeMat);
  blade.rotation.x = -Math.PI / 2;
  blade.position.set(0, LAYER.device, on ? BLADE_ON_Z : BLADE_OFF_Z);
  const contactMat = new THREE.MeshBasicMaterial({
    color: KNOB_OFF.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const contact = new THREE.Mesh(new THREE.CircleGeometry(0.07, 16), contactMat);
  contact.rotation.x = -Math.PI / 2;
  contact.position.set(0, 0.025, BLADE_ON_Z);
  const group = new THREE.Group();
  group.add(frame, base, blade, contact);
  return { frameMat, baseMat, blade, bladeMat, group };
}

/** 钥匙/钥匙孔的配对形状：形状即配对标识，按关卡中钥匙的声明顺序分配（见 docs/vision.md） */
export type KeyShape = "circle" | "triangle" | "square" | "star" | "diamond";
export const KEY_SHAPES: KeyShape[] = ["circle", "triangle", "square", "star", "diamond"];

/** 钥匙配色：与角色/箱子用色错开的点缀色，按声明顺序取 */
export const KEY_COLORS = [0xff5d8f, 0x4cc9f0, 0xc77dff, 0x80ed99, 0xff9f1c];

/** 配对形状的几何体（size 为外接圆半径；星形/菱形等以中心为原点）。 */
export function keyShapeGeometry(shape: KeyShape, size: number): THREE.ShapeGeometry {
  const path = new THREE.Shape();
  switch (shape) {
    case "circle":
      path.absarc(0, 0, size, 0, Math.PI * 2, false);
      break;
    case "triangle":
      for (let i = 0; i < 3; i++) {
        const angle = -Math.PI / 2 + (i * Math.PI * 2) / 3;
        const x = Math.cos(angle) * size;
        const y = Math.sin(angle) * size;
        if (i === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
      }
      path.closePath();
      break;
    case "square":
      path.moveTo(-size * 0.8, -size * 0.8);
      path.lineTo(size * 0.8, -size * 0.8);
      path.lineTo(size * 0.8, size * 0.8);
      path.lineTo(-size * 0.8, size * 0.8);
      path.closePath();
      break;
    case "star":
      for (let i = 0; i < 10; i++) {
        const radius = i % 2 === 0 ? size : size * 0.45;
        const angle = -Math.PI / 2 + (i * Math.PI) / 5;
        const x = Math.cos(angle) * radius;
        const y = Math.sin(angle) * radius;
        if (i === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
      }
      path.closePath();
      break;
    case "diamond":
      path.moveTo(0, -size);
      path.lineTo(size * 0.7, 0);
      path.lineTo(0, size);
      path.lineTo(-size * 0.7, 0);
      path.closePath();
      break;
  }
  return new THREE.ShapeGeometry(path);
}

function flatMesh(
  geometry: THREE.BufferGeometry,
  color: THREE.ColorRepresentation,
  layer: number,
  opacity = 1,
): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = layer;
  return mesh;
}

/** 钥匙：一个小物件——深色小底座上嵌着同形的本色图形（配对标识），无辉光。 */
export function makeKeyMesh(shape: KeyShape, color: number): THREE.Group {
  const group = new THREE.Group();
  const base = flatMesh(roundedRectGeometry(0.42, 0.42, 0.09), BLOCK_BORDER.clone(), LAYER.device - 0.004);
  const top = flatMesh(
    roundedRectGeometry(0.34, 0.34, 0.07),
    BLOCK_BG.clone().lerp(new THREE.Color(0xffffff), 0.06),
    LAYER.device - 0.002,
  );
  const body = flatMesh(keyShapeGeometry(shape, 0.17), color, LAYER.device + 0.002);
  group.add(base, top, body);
  return group;
}

/** 钥匙孔洞口的近黑色（激活时由此向钥匙本色插值） */
export const KEYHOLE_HOLE = new THREE.Color(FLOOR_COLOR).lerp(new THREE.Color(0x000000), 0.8);

/** 钥匙孔：地上的一个小洞——格内的深色坑，坑底是同形的更深的洞口（暗淡轮廓可读形状）；
 *  配对钥匙推入后洞口填实为本色并发出同色辉光，此后保持常亮标示锁存。 */
export interface KeyholeRig {
  group: THREE.Group;
  /** 凹槽描边（外圈形状，暗淡） */
  grooveMat: THREE.MeshBasicMaterial;
  /** 洞口层（默认近黑=深洞；激活时变为钥匙本色） */
  fillMat: THREE.MeshBasicMaterial;
  /** 辉光层（激活时淡入） */
  glowMat: THREE.MeshBasicMaterial;
}

export function makeKeyhole(shape: KeyShape, color: number): KeyholeRig {
  const pit = flatMesh(
    roundedRectGeometry(0.5, 0.5, 0.12),
    new THREE.Color(FLOOR_COLOR).lerp(new THREE.Color(0x000000), 0.5),
    LAYER.body,
  );
  const dim = new THREE.Color(color).lerp(BLOCK_BG, 0.72);
  const groove = flatMesh(keyShapeGeometry(shape, 0.3), dim, LAYER.body + 0.002);
  const hole = flatMesh(keyShapeGeometry(shape, 0.22), KEYHOLE_HOLE.clone(), LAYER.body + 0.004);
  const glow = flatMesh(keyShapeGeometry(shape, 0.38), color, LAYER.body - 0.002, 0);
  const group = new THREE.Group();
  group.add(glow, pit, groove, hole);
  return {
    group,
    grooveMat: groove.material as THREE.MeshBasicMaterial,
    fillMat: hole.material as THREE.MeshBasicMaterial,
    glowMat: glow.material as THREE.MeshBasicMaterial,
  };
}

/** 门：两片门闸，关闭时合拢封住格子（与墙无别），打开时向两侧收回淡出。
 *  沿门体方向剖开——rotation 为偶数时门闸沿 x 对开，奇数时整组旋转 90°。
 *  信号模式从中缝读出：或门（任一源即开）一道通长亮缝，与门（全部源齐备才开）是断续的三段点。 */
export interface DoorRig {
  group: THREE.Group;
  halves: [THREE.Mesh, THREE.Mesh];
  mats: [THREE.MeshBasicMaterial, THREE.MeshBasicMaterial];
  /** 中缝（或门通长亮缝 / 与门三段点共用同一材质，打开时随门闸淡出） */
  seamMat: THREE.MeshBasicMaterial;
}

export function makeDoor(rotation: number, mode: "any" | "all" = "any"): DoorRig {
  const halfGeometry = new THREE.PlaneGeometry(0.48, 0.94);
  const halves: THREE.Mesh[] = [];
  const mats: THREE.MeshBasicMaterial[] = [];
  for (const side of [-1, 1]) {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(WALL_COLOR).lerp(new THREE.Color(FLOOR_COLOR), 0.15),
      transparent: true,
      side: THREE.DoubleSide,
    });
    const half = new THREE.Mesh(halfGeometry, mat);
    half.rotation.x = -Math.PI / 2;
    half.position.set(side * 0.25, LAYER.device, 0);
    halves.push(half);
    mats.push(mat);
  }
  // 中缝：门是「装置」而非墙的识别点，样式区分或/与
  const seamMat = new THREE.MeshBasicMaterial({
    color: RING_DIM.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const seams: THREE.Mesh[] = [];
  if (mode === "all") {
    for (const offset of [-0.24, 0, 0.24]) {
      const dot = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.14), seamMat);
      dot.rotation.x = -Math.PI / 2;
      dot.position.set(0, LAYER.device + 0.002, offset);
      seams.push(dot);
    }
  } else {
    const slit = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.7), seamMat);
    slit.rotation.x = -Math.PI / 2;
    slit.position.set(0, LAYER.device + 0.002, 0);
    seams.push(slit);
  }
  const group = new THREE.Group();
  group.add(halves[0], halves[1], ...seams);
  if (rotation % 2 === 1) group.rotation.y = Math.PI / 2;
  return {
    group,
    halves: [halves[0], halves[1]],
    mats: [mats[0], mats[1]],
    seamMat,
  };
}

/** 灯：底座 + 发光芯 + 辉光；亮灭主要靠光表达（见 docs/vision.md）。
 *  灯芯形状区分信号模式：或灯圆芯、与灯方芯。 */
export interface LampRig {
  group: THREE.Group;
  coreMat: THREE.MeshBasicMaterial;
  glowMat: THREE.MeshBasicMaterial;
}

export function makeLamp(mode: "any" | "all" = "any"): LampRig {
  const base = flatMesh(roundedRectGeometry(0.86, 0.86, 0.14), BLOCK_BORDER.clone(), LAYER.border);
  const body = flatMesh(roundedRectGeometry(0.7, 0.7, 0.1), BLOCK_BG.clone(), LAYER.body);
  const core = flatMesh(
    mode === "all" ? roundedRectGeometry(0.24, 0.24, 0.05) : new THREE.CircleGeometry(0.16, 20),
    KNOB_OFF.clone(),
    LAYER.device,
  );
  const glowMat = new THREE.MeshBasicMaterial({
    color: ACCENT.clone(),
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const glow = new THREE.Mesh(new THREE.CircleGeometry(0.42, 24), glowMat);
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = LAYER.device - 0.002;
  const group = new THREE.Group();
  group.add(glow, base, body, core);
  return { group, coreMat: core.material as THREE.MeshBasicMaterial, glowMat };
}

/**
 * 岛屿地形：按字符画搭建地板 + 实心格，一个分组。所有场景的地形都这样
 * 搭建；字符画中 solid 里的字符为实心（默认 "#"/"W"，页面与关卡同一规则）。
 * 岛屿左上角即世界原点——地图大小不确定，镜头负责适配（见 camera.ts）。
 * tint：地图配色（低饱和染色，平铺多图逐图可辨，见 MAP_TINTS）。
 */
export function makeTerrain(tiles: string[], solid: string = "#W", tint?: number): THREE.Group {
  const rows = tiles.length;
  const cols = tiles[0]?.length ?? 0;
  const group = new THREE.Group();
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(cols, rows),
    new THREE.MeshBasicMaterial({ color: tintedFloor(tint) }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(cols / 2 - 0.5, LAYER.floor, rows / 2 - 0.5);
  group.add(floor);
  const wallMat = new THREE.MeshBasicMaterial({ color: tintedWall(tint) });
  // 墙体合并为单个网格：墙从不移动/变化，每格一个 Mesh 会让每路渲染
  // （直渲 + 各图录制）多出一倍 draw call；合并后整张图的地形只有 2 次
  const wallGeos: THREE.BufferGeometry[] = [];
  tiles.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!solid.includes(row[x])) continue;
      const geo = new THREE.PlaneGeometry(1, 1);
      geo.rotateX(-Math.PI / 2);
      geo.translate(x, LAYER.wall, y);
      wallGeos.push(geo);
    }
  });
  if (wallGeos.length > 0) {
    const merged = mergeGeometries(wallGeos);
    for (const geo of wallGeos) geo.dispose();
    if (merged) group.add(new THREE.Mesh(merged, wallMat));
  }
  return group;
}

/**
 * 传送门面标记：表面与工作格之间的一条同色光缝 + 微光。传送门没有格内造型，
 * 只有边标记（边传送门）；一对一种颜色，颜色即传送门对的身份标识。
 */
export function makePortalFace(color: number): { group: THREE.Group; glowMat: THREE.MeshBasicMaterial } {
  const slitMat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
  });
  const slit = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.6), slitMat);
  slit.rotation.x = -Math.PI / 2;
  slit.position.set(0.45, LAYER.device, 0);
  const glowMat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.22,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.72), glowMat);
  glow.rotation.x = -Math.PI / 2;
  glow.position.set(0.42, LAYER.device - 0.004, 0);
  const group = new THREE.Group();
  group.add(glow, slit);
  return { group, glowMat };
}

/** 观测窗尺寸（格）：parabox 箱格内微缩绘制目标地图的正方形窗口边长 */
export const PARABOX_WINDOW = 0.62;

/** 神谕空间（运行时 Oracle map）的地面水印：巨大的 ∞/ε（无穷大/无穷小），
 *  墙色低透明度，像刻在地板上（docs/multiview-parabox.md 7.8）。 */
export function makeOracleMark(glyph: string, color: THREE.Color, cells: { w: number; h: number }): THREE.Mesh {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = `#${color.getHexString()}`;
  ctx.font = "600 190px ui-rounded, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(glyph, 128, 132);
  const texture = new THREE.CanvasTexture(canvas);
  const size = Math.min(cells.w, cells.h) * 0.74;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: 0.5 }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set((cells.w - 1) / 2, LAYER.wall + 0.002, (cells.h - 1) / 2);
  return mesh;
}

/**
 * parabox：装着一张图的箱子——边框 + 观测窗。观测窗是一面贴着目标地图
 * 实时录制纹理的屏幕（WorldRenderer 每帧维护 windowMat.map）：窗内是目标图
 * 的完整画面——实体、机关开合、传送带滚动等动画一律实时呈现；长方形地图
 * 按轴向拉伸落进正方形窗（显示区域 ≠ 观测区域，见
 * docs/multiview-parabox.md §7.6/7.7）。克隆与父箱内容相同（共享 target），
 * 边框更亮以示区分。
 */
export interface ParaboxRig {
  group: THREE.Group;
  /** 观测窗材质（贴目标地图的录制纹理；无录制器时窗口隐藏、露出深色背板） */
  windowMat: THREE.MeshBasicMaterial;
  /** 观测窗网格（隐藏/显示用） */
  windowMesh: THREE.Mesh;
}

export function makeParabox(clone: boolean): ParaboxRig {
  // 克隆体用更亮的边框表示（与父箱内容相同，只是「另一个」）
  const frameColor = clone ? BLOCK_BORDER.clone().lerp(new THREE.Color(0xffffff), 0.4) : BLOCK_BORDER.clone();
  const frame = flatMesh(roundedRectGeometry(0.86, 0.86, 0.12), frameColor, LAYER.device);
  const backing = flatMesh(
    new THREE.PlaneGeometry(0.7, 0.7),
    new THREE.Color(FLOOR_COLOR).lerp(new THREE.Color(0x000000), 0.45),
    LAYER.device + 0.002,
  );
  const windowMat = new THREE.MeshBasicMaterial();
  const windowMesh = new THREE.Mesh(new THREE.PlaneGeometry(PARABOX_WINDOW, PARABOX_WINDOW), windowMat);
  windowMesh.rotation.x = -Math.PI / 2;
  windowMesh.position.y = LAYER.device + 0.004;
  windowMesh.visible = false; // 贴上录制纹理后才显示
  const group = new THREE.Group();
  group.add(frame, backing, windowMesh);
  return { group, windowMat, windowMesh };
}

/** 信号绑定：从信号源到消费装置的一串地面虚点（dot.userData.frac = 在线上的位置 0→1）。
 *  常态暗淡可读「谁连着谁」；源激活时点亮成行波流向消费端（动画在 world.ts 渲染循环）。 */
export interface SignalLinkRig {
  group: THREE.Group;
  dots: THREE.Mesh[];
}

export function makeSignalLink(from: Vec2, to: Vec2): SignalLinkRig {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const count = Math.max(2, Math.round(length * 3));
  const dots: THREE.Mesh[] = [];
  for (let i = 0; i <= count; i++) {
    const frac = i / count;
    const dot = flatMesh(new THREE.PlaneGeometry(0.07, 0.07), ACCENT.clone(), LAYER.border, 0.1);
    dot.position.set(from.x + (to.x - from.x) * frac, LAYER.border, from.y + (to.y - from.y) * frac);
    dot.userData.frac = frac;
    dots.push(dot);
  }
  const group = new THREE.Group();
  group.add(...dots);
  return { group, dots };
}
