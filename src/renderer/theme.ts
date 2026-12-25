import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { DIRECTION_DELTAS, Direction, opposite } from "../core/direction";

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
/** 角色与唯一箱子的身份配色：A/B 一对互补色，其余依次取色。
 *  新色位只追加，保证既有角色/箱子颜色不变。 */
export const PLAYER_COLORS = [
  0xffd166,
  0x64dfdf,
  0xf4a261,
  0xa78bfa,
  0x90be6d,
  0xf94144,
  0xff8fab,
  0x63e6be,
  0xffb703,
  0xd0bfff,
];

/** 不同身份物体间的最小感知色差（OKLab ΔE76）：低于该值判为过近 */
export const IDENTITY_MIN_COLOR_DIST = 0.18;

function toOklab(hex: number): [number, number, number] {
  const { r, g, b } = new THREE.Color(hex);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** 两个颜色的 OKLab 感知距离（越大越容易区分） */
export function colorDistance(a: number, b: number): number {
  const x = toOklab(a);
  const y = toOklab(b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

function minColorDist(color: number, used: readonly number[]): number {
  let min = Infinity;
  for (const u of used) min = Math.min(min, colorDistance(color, u));
  return min;
}

/** 取第一个与 used 中所有颜色距离都不小于 minDist 的候选；无解时取最小距离最大者兜底 */
function pickSeparatedColor(
  candidates: readonly number[],
  used: readonly number[],
  minDist: number,
): number {
  let best = candidates[0];
  let bestMin = -1;
  for (const c of candidates) {
    const md = minColorDist(c, used);
    if (md >= minDist) return c;
    if (md > bestMin) {
      bestMin = md;
      best = c;
    }
  }
  return best;
}

export const BLOCK_BORDER = new THREE.Color(0x2a3052);
export const BLOCK_BG = new THREE.Color(0x161a2e);
export const PLATE_BORDER = new THREE.Color(0x2a3052);
export const PLATE_PAD = new THREE.Color(0x1e2542);
export const ACCENT = new THREE.Color(0xffd166);
export const FLASH_COLOR = new THREE.Color(0xe8ecff);
/** 冲突红：落点仲裁的实体闪红、冲突格红叉与 HUD 红叉共用 */
export const CONFLICT_RED = 0xf94144;
export const CONFLICT_RED_CSS = `#${CONFLICT_RED.toString(16).padStart(6, "0")}`;
export const KNOB_OFF = new THREE.Color(0x8b93b8);
/** 悬停淡高亮 / 按下高亮：控件底色向强调色靠拢的程度不同 */
export const HOVER_BG = BLOCK_BG.clone().lerp(ACCENT, 0.1);
export const PRESS_BG = BLOCK_BG.clone().lerp(ACCENT, 0.3);
export const PLATE_PAD_HOVER = PLATE_PAD.clone().lerp(ACCENT, 0.2);
export const PLATE_PAD_PRESS = PLATE_PAD.clone().lerp(ACCENT, 0.42);
/** 传送门配色：相连通的一组传送门同色，按组的出现顺序取色（与角色/钥匙用色错开） */
/**
 * 传送门配色：与角色/有 match 箱子的 PLAYER_COLORS 拉开（黄/青/橙/紫/绿/红），
 * 取色相空档或低饱和白灰族：品红、宝蓝、冰白、青柠、银灰。
 */
export const PORTAL_COLORS = [0xff4fd8, 0x4d7dff, 0xe8f4ff, 0xb6ff4d, 0xc7d2e8];
/**
 * 地图配色（低饱和）：平铺多图时按图序给地板/墙染一层轻色，逐图可辨；
 * parabox 观测窗显示目标图的实时纹理，自然与目标图同色（见
 * docs/multiview-parabox.md——「每一个地图颜色不同，parabox 显示一样的颜色」）。
 */
export const MAP_TINTS = [0x8fb0ff, 0x7fd8c0, 0xe0a4c0, 0xd8c690, 0xb6a4e8, 0x9fc8e8];

/** parabox 同系列配色的饱和度/明度槽位：0 为父箱基础色，其后依次为克隆体槽位 */
const PARABOX_SERIES_SHADES = [
  { s: 0.8, l: 0.5 },
  { s: 0.72, l: 0.68 },
  { s: 0.85, l: 0.36 },
  { s: 0.85, l: 0.8 },
] as const;

/**
 * 取 parabox 系列色：基础色相为 tint 色相（hueShift 为相对该色相的偏移圈数），
 * 同族内用饱和/明度梯度区分父箱与不同克隆（显式 sRGB 色彩空间）。
 */
export function paraboxSeriesColor(
  tint: number,
  variant: number,
  hueShift = 0,
): number {
  const hsl = { h: 0, s: 0, l: 0 };
  new THREE.Color(tint).getHSL(hsl, THREE.SRGBColorSpace);
  const index = Math.max(0, Math.floor(variant));
  const shade = PARABOX_SERIES_SHADES[index % PARABOX_SERIES_SHADES.length];
  const cycle = Math.floor(index / PARABOX_SERIES_SHADES.length);
  const l =
    cycle === 0
      ? shade.l
      : Math.min(0.88, Math.max(0.32, shade.l + (cycle % 2 === 1 ? 0.05 * cycle : -0.04 * cycle)));
  const h = (((hsl.h + hueShift) % 1) + 1) % 1;
  return new THREE.Color().setHSL(h, shade.s, l, THREE.SRGBColorSpace).getHex();
}

const IDENTITY_HUE_SHIFTS: readonly number[] = (() => {
  const shifts = [0];
  for (let k = 1; k <= 50; k++) shifts.push(k * 0.02, -k * 0.02);
  return shifts;
})();

const IDENTITY_BOX_CANDIDATES: readonly number[] = (() => {
  const list = [...PLAYER_COLORS];
  for (let i = 0; i < 36; i++) {
    for (const l of [0.56, 0.64, 0.46]) {
      list.push(new THREE.Color().setHSL(i / 36, 0.8, l, THREE.SRGBColorSpace).getHex());
    }
  }
  return list;
})();

const CLONE_VARIANT_LIGHTNESSES = [0.5, 0.62, 0.4, 0.72, 0.56, 0.82, 0.34] as const;
const CLONE_SAT_OFFSETS = [0, 0.1, -0.1, 0.18] as const;

export interface IdentityColorOptions {
  /** 场上玩家实际颜色（优先保留，其它身份色必须与它们保持最小感知距离） */
  playerColors: readonly number[];
  /** 普通箱子 id（非引用的保持 BOX_COLOR 中性色） */
  boxIds: readonly string[];
  /** parabox/clone 条目（target 已解析为运行时目标地图 id） */
  paraboxEntries: readonly { id: string; target: string; clone: boolean }[];
  /** 需要身份标识的实体 id 集合（match / entity-cut / enter-oracle 引用） */
  uniqueIds: ReadonlySet<string>;
  mapTintOf: (mapId: string) => number;
}

/**
 * 统一身份配色：保证不同持有者（玩家、唯一普通箱、不同 parabox 系列）的颜色
 * OKLab 距离不小于 IDENTITY_MIN_COLOR_DIST。
 * 1) parabox 按 target 分组为同一家族：父箱定家族色相（优先 0 偏移贴目标图
 *    染色，与已有颜色过近时按最小偏移量微调），克隆沿用该家族色相、只在需要
 *    时调明度/饱和度避开他人；同一家族成员之间豁免色相距离要求（共享系列色）。
 * 2) 普通唯一箱最后从身份色池与高饱和候选网格里挑第一个避开所有已用色者。
 */
export function assignIdentityColors(opts: IdentityColorOptions): Map<string, number> {
  const { playerColors, boxIds, paraboxEntries, uniqueIds, mapTintOf } = opts;
  const colors = new Map<string, number>();
  const used: number[] = [...playerColors, BOX_COLOR];

  const targets: string[] = [];
  for (const e of paraboxEntries) if (!targets.includes(e.target)) targets.push(e.target);
  for (const target of targets) {
    const fam = paraboxEntries.filter((e) => e.target === target);
    const ordered = [...fam.filter((e) => !e.clone), ...fam.filter((e) => e.clone)];
    const baseTint = mapTintOf(target);

    let chosenShift = 0;
    let found = false;
    for (const shift of IDENTITY_HUE_SHIFTS) {
      if (minColorDist(paraboxSeriesColor(baseTint, 0, shift), used) >= IDENTITY_MIN_COLOR_DIST) {
        chosenShift = shift;
        found = true;
        break;
      }
    }
    if (!found) {
      let bestMd = -1;
      for (const shift of IDENTITY_HUE_SHIFTS) {
        const md = minColorDist(paraboxSeriesColor(baseTint, 0, shift), used);
        if (md > bestMd) {
          bestMd = md;
          chosenShift = shift;
        }
      }
    }

    ordered.forEach((entry, index) => {
      let hex = paraboxSeriesColor(baseTint, index, chosenShift);
      if (uniqueIds.has(entry.id) && minColorDist(hex, used) < IDENTITY_MIN_COLOR_DIST) {
        const sh = { h: 0, s: 0, l: 0 };
        new THREE.Color(hex).getHSL(sh, THREE.SRGBColorSpace);
        const cands: number[] = [];
        for (const l of CLONE_VARIANT_LIGHTNESSES) {
          for (const ds of CLONE_SAT_OFFSETS) {
            const s = Math.min(0.92, Math.max(0.5, sh.s + ds));
            cands.push(new THREE.Color().setHSL(sh.h, s, l, THREE.SRGBColorSpace).getHex());
          }
        }
        hex = pickSeparatedColor(cands, used, IDENTITY_MIN_COLOR_DIST);
      }
      colors.set(entry.id, hex);
      if (uniqueIds.has(entry.id)) used.push(hex);
    });
  }

  const playerCount = playerColors.length;
  let legacyIdx = 0;
  for (const id of boxIds) {
    if (!uniqueIds.has(id)) {
      colors.set(id, BOX_COLOR);
      continue;
    }
    const legacy = PLAYER_COLORS[(playerCount + legacyIdx++) % PLAYER_COLORS.length];
    const candidates = [legacy, ...IDENTITY_BOX_CANDIDATES.filter((c) => c !== legacy)];
    const pick = pickSeparatedColor(candidates, used, IDENTITY_MIN_COLOR_DIST);
    colors.set(id, pick);
    used.push(pick);
  }
  return colors;
}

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

/** 层叠高度（自底向上，俯视相机按 y 排深度）：
 *  地板 0 → 墙 0.01 → 地面标记 0.02（装置外框）→ 地面件 0.03
 *  （踏板垫/灯身/带面/钥匙孔）→ 带纹 0.04 → 装置 0.05（门闸/灯芯/开关/门缝/
 *  指示器）→ 目标圆环 0.055（装置之上——压在踏板/门上的目标仍然可见）→
 *  护栏 0.06 → 可动物 0.07（箱子/钥匙/parabox——推过门缝与装置
 *  不与任何静态层共面，压上目标时盖住圆环）→ 黑场 0.08 → 角色 0.09 */
export const LAYER = {
  floor: 0,
  wall: 0.01,
  border: 0.02,
  body: 0.03,
  /** 传送带条纹/转弯环：带面之上、箱子之下（皮带被物体压在下方） */
  beltStripe: 0.04,
  device: 0.05,
  /** 目标圆环：装置（含信号条 device+0.004）之上、护栏与可动物之下——
   *  装置（踏板垫/门闸）不挡目标，箱子/角色仍盖住圆环（箱压目标语义） */
  flag: 0.055,
  /** 传送带护栏：高于条纹与装置，与箱体重叠区不交界（护栏在格缘） */
  rail: 0.06,
  /** 可动物：箱子/钥匙/parabox——在一切地面装置与护栏之上（滑过打开的门、
   *  骑上踏板时始终可见，不与装置共面）；源角落小灯再抬高一点以免被箱体压住 */
  movable: 0.07,
  blackout: 0.08,
  player: 0.09,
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

/** 信号源配色：每个被引用的信号源一个唯一颜色（身份标识），按关卡声明顺序取。
 *  高饱和高明度、色相等距拉开——暗淡态（大幅压黑）下仍可辨认色相 */
export const SIGNAL_COLORS = [0xff3b3b, 0x00e0e0, 0xffd60a, 0xb04dff, 0x3ddc5a, 0xff7a1a, 0x3b8bff, 0xff4dd8];

/** 钥匙体尺寸（格）：等面积归一化后的等效圆半径（见 keyShapeScale） */
const KEY_SIZE = 0.22;
/** 钥匙孔描边的径向宽度（格） */
const KEY_STROKE = 0.05;

/** 各形状的手动微调系数（乘在归一化系数上）：归一化按「模糊光斑重合」
 *  对齐后仍有个别形状观感偏大/偏小（尖角显大、钝形显小）时，按观感在这里调 */
export const KEY_SHAPE_TUNE: Record<KeyShape, number> = {
  circle: 1,
  triangle: 1,
  square: 1,
  star: 1,
  diamond: 1,
};

/** 配对形状的路径（size 为外接圆半径；星形/菱形等以中心为原点）。 */
function keyShapePath(shape: KeyShape, size: number): THREE.Shape {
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
  return path;
}

/** 形状的等视觉大小归一化缩放系数（含手动微调）：把形状高斯模糊会得到一个
 *  近圆形光斑，光斑的位置即形心（各形状形心均过中心，天然重合）、展宽 ∝
 *  回转半径 ρ = √(∫r²dA/A)。按等回转半径归一化（ρ 对齐到单位圆）后，所有
 *  钥匙的模糊光斑彼此重合，视觉大小因此平衡（等面积归一化实测仍显大小不一——
 *  尖角形状的延展感远大于其面积占比）。钥匙与钥匙孔共用同一系数——
 *  钥匙孔的填充与钥匙同形同大，刚好嵌入钥匙体。 */
export function keyShapeScale(shape: KeyShape): number {
  let scale = keyShapeScales.get(shape);
  if (scale === undefined) {
    // 单位圆的回转半径：R/√2（R=1）
    scale = (Math.SQRT1_2 / keyShapeGyration(shape)) * (KEY_SHAPE_TUNE[shape] ?? 1);
    keyShapeScales.set(shape, scale);
  }
  return scale;
}
const keyShapeScales = new Map<KeyShape, number>();

/** 形状的回转半径（外接半径 1 时）：对多边形网格数值积分 ∫r²dA/A 后开方。 */
function keyShapeGyration(shape: KeyShape): number {
  const points = keyShapePath(shape, 1).getPoints(48);
  const N = 120;
  const R = 1.6; // 覆盖所有形状在 size=1 下的最大延展（方角 0.8√2）
  const step = (2 * R) / N;
  let area = 0;
  let moment = 0;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const x = -R + (i + 0.5) * step;
      const y = -R + (j + 0.5) * step;
      if (!pointInPolygon(x, y, points)) continue;
      area += step * step;
      moment += (x * x + y * y) * step * step;
    }
  }
  return Math.sqrt(moment / Math.max(area, 1e-9));
}

/** 点在多边形内（偶奇规则；点取自网格中心，不压边） */
function pointInPolygon(x: number, y: number, points: THREE.Vector2[]): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i];
    const b = points[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** 配对形状的几何体（size 为等效圆半径——经等面积归一化，见 keyShapeScale）。 */
export function keyShapeGeometry(shape: KeyShape, size: number): THREE.ShapeGeometry {
  const geometry = new THREE.ShapeGeometry(keyShapePath(shape, size));
  const scale = keyShapeScale(shape);
  geometry.scale(scale, scale, 1);
  return geometry;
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

/** 钥匙：本色的小图形（形状即配对标识），最基础的图形，无底座无特效。
 *  大小经等面积归一化（keyShapeGeometry），各形状的模糊光斑亮度一致、位置重合。 */
export function makeKeyMesh(shape: KeyShape, color: number): THREE.Group {
  const group = new THREE.Group();
  group.add(flatMesh(keyShapeGeometry(shape, KEY_SIZE), color, LAYER.movable));
  return group;
}

/** 钥匙孔：本色描边 + 深色填充的同形图形（形状即配对标识），无特效。
 *  填充与钥匙同形同大（同一归一化系数，刚好嵌入钥匙体），描边略暗于钥匙；
 *  配对钥匙推入后填充填实为本色（不发光），此后保持本色标示锁存。 */
export interface KeyholeRig {
  group: THREE.Group;
  /** 填充层（默认深色=空洞；激活时变为钥匙本色） */
  fillMat: THREE.MeshBasicMaterial;
  /** 未激活时的深色（填充由它向钥匙本色插值） */
  dim: THREE.Color;
}

export function makeKeyhole(shape: KeyShape, color: number): KeyholeRig {
  const dim = new THREE.Color(FLOOR_COLOR).lerp(new THREE.Color(0x000000), 0.6);
  const fill = flatMesh(keyShapeGeometry(shape, KEY_SIZE), dim.clone(), LAYER.body + 0.002);
  // 描边：径向外扩 KEY_STROKE 的同形环（外边界减填充边界的环带），略暗于钥匙
  const outlinePath = keyShapePath(shape, KEY_SIZE + KEY_STROKE);
  outlinePath.holes.push(keyShapePath(shape, KEY_SIZE));
  const outlineGeo = new THREE.ShapeGeometry(outlinePath);
  const scale = keyShapeScale(shape);
  outlineGeo.scale(scale, scale, 1);
  const outline = flatMesh(
    outlineGeo,
    new THREE.Color(color).lerp(new THREE.Color(0x000000), 0.3),
    LAYER.body + 0.004,
  );
  const group = new THREE.Group();
  group.add(fill, outline);
  return {
    group,
    fillMat: fill.material as THREE.MeshBasicMaterial,
    dim,
  };
}

/** 信号源的角落小灯：源格右上角（物体占格时箱子居中压不住角落）的一粒小方灯，
 *  颜色即源的身份色，亮起/黯淡指示信号输出状态（亮暗动画在 world 渲染循环）。 */
export interface SourceLampRig {
  group: THREE.Group;
  lampMat: THREE.MeshBasicMaterial;
  glowMat: THREE.MeshBasicMaterial;
  /** 身份色（亮起）与黯淡色（未激活） */
  color: THREE.Color;
  dim: THREE.Color;
}

export function makeSourceLamp(color: number): SourceLampRig {
  const c = new THREE.Color(color);
  const dim = c.clone().lerp(BLOCK_BG, 0.75);
  const lamp = flatMesh(roundedRectGeometry(0.15, 0.15, 0.04), dim, LAYER.movable + 0.002);
  const glowMat = new THREE.MeshBasicMaterial({
    color: c.clone(),
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const glow = new THREE.Mesh(new THREE.CircleGeometry(0.15, 16), glowMat);
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = LAYER.movable + 0.001;
  const group = new THREE.Group();
  group.add(glow, lamp);
  return { group, lampMat: lamp.material as THREE.MeshBasicMaterial, glowMat, color: c, dim };
}

/** 条状指示器的长度（格）：沿门缝/灯底排布 */
export const STRIP_LENGTH = 0.7;

/** 信号消费装置的条状指示器（位于门缝/灯底）：
 *  且（all）= 分段的条状灯带「串联」——沿带长一段一个颜色，各自亮起/黯淡；
 *  或（any）= 多条全长度细灯带「并联」——沿带宽逐条堆叠，各自亮起/黯淡。
 *  每段/每条对应一个信号源（与 colors 同序），亮暗动画在 world 渲染循环。
 *  沿局部 x 轴排布（长度方向），调用方按装置朝向旋转/平移。
 *  backing = true 时在灯带下垫一条灰色长条矩形（门缝指示器用：开门滑入
 *  墙体的部分不再裁剪，打底保持在墙上可读）。 */
export interface SignalStripRig {
  group: THREE.Group;
  /** 各段/各条的材质（与信号源同序） */
  bars: THREE.MeshBasicMaterial[];
  /** 各段/各条的身份色与黯淡色（与信号源同序） */
  colors: THREE.Color[];
  dims: THREE.Color[];
}

export function makeSignalStrip(colors: number[], mode: "any" | "all", backing = false): SignalStripRig {
  const group = new THREE.Group();
  const bars: THREE.MeshBasicMaterial[] = [];
  const cols = colors.map((c) => new THREE.Color(c));
  // 暗淡色：大幅压黑（保留色相）。灯条垫在浅灰打底下，暗淡态必须是实心深条
  // 才与打底形成高对比——压黑不足或透明度太低都会被打底洗成中灰难以辨认
  const dims = cols.map((c) => c.clone().lerp(new THREE.Color(0x000000), 0.85));
  const n = Math.max(colors.length, 1);
  // 打底的宽度（局部 z：覆盖灯带的排布宽度加余量）
  let backingWidth = 0;
  if (mode === "all") {
    backingWidth = 0.1;
    // 串联：分段灯带，一段一色
    const seg = STRIP_LENGTH / n;
    for (let i = 0; i < n; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: dims[i].clone(),
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
      });
      const bar = new THREE.Mesh(new THREE.PlaneGeometry(Math.max(seg - 0.05, 0.03), 0.1), mat);
      bar.rotation.x = -Math.PI / 2;
      bar.position.set(-STRIP_LENGTH / 2 + seg * (i + 0.5), LAYER.device + 0.004, 0);
      group.add(bar);
      bars.push(mat);
    }
  } else {
    // 并联：多条全长度细灯带，逐条堆叠
    const pitch = Math.min(0.07, 0.26 / Math.max(n - 1, 1));
    const barWidth = Math.min(0.055, pitch * 0.75);
    backingWidth = (n - 1) * pitch + barWidth;
    for (let i = 0; i < n; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: dims[i].clone(),
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
      });
      const bar = new THREE.Mesh(new THREE.PlaneGeometry(STRIP_LENGTH, barWidth), mat);
      bar.rotation.x = -Math.PI / 2;
      bar.position.set(0, LAYER.device + 0.004, (i - (n - 1) / 2) * pitch);
      group.add(bar);
      bars.push(mat);
    }
  }
  if (backing) {
    // 灰色长条打底：垫在灯带之下（覆盖排布宽度加余量），滑入墙体也可读
    const mat = new THREE.MeshBasicMaterial({ color: 0x7a8199, side: THREE.DoubleSide });
    const base = new THREE.Mesh(
      new THREE.PlaneGeometry(STRIP_LENGTH + 0.08, backingWidth + 0.06),
      mat,
    );
    base.rotation.x = -Math.PI / 2;
    base.position.y = LAYER.device + 0.002;
    group.add(base);
  }
  return { group, bars, colors: cols, dims };
}

/** 门：两片门闸，关闭时合拢封住格子（与墙无别），打开时向两侧滑入墙体收回。
 *  沿门体方向剖开——rotation 为偶数时门闸沿 x 对开，奇数时整组旋转 90°。
 *  门闸是纯色平面：滑入墙体（超出格界 x=±0.5）的部分由渲染循环按格界收拢
 *  缩放呈现（纯色平面缩放与裁剪视觉等价），不做淡入淡出。
 *  门闸下垫整格灰色门洞底色：开门后门闸收回，底色留在原地标识「这里有门」。
 *  绑定信号的门在中缝放条状指示器（见 makeSignalStrip）：且 = 分段串联、
 *  或 = 全长度细带并联，逐段/逐条随对应信号源亮暗；开门时指示器保持显示、
 *  跟随一侧门闸移动——滑入墙体的部分不裁剪，由灯带下的灰色长条打底保持
 *  可读；未绑定信号的门（常开）留一道中性细缝作识别。 */
export interface DoorRig {
  group: THREE.Group;
  halves: [THREE.Mesh, THREE.Mesh];
  mats: [THREE.MeshBasicMaterial, THREE.MeshBasicMaterial];
  /** 未绑定信号的门的中性中缝（有信号指示器时为 null） */
  seamMat: THREE.MeshBasicMaterial | null;
  /** 条状指示器（绑定信号时存在，位于门缝，跟随一侧门闸移动，灰色长条打底） */
  strip: SignalStripRig | null;
}

export function makeDoor(rotation: number, mode: "any" | "all" = "any", signalColors: number[] = []): DoorRig {
  const halfGeometry = new THREE.PlaneGeometry(0.48, 0.94);
  const halves: THREE.Mesh[] = [];
  const mats: THREE.MeshBasicMaterial[] = [];
  for (const side of [-1, 1]) {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(WALL_COLOR).lerp(new THREE.Color(FLOOR_COLOR), 0.15),
      side: THREE.DoubleSide,
    });
    const half = new THREE.Mesh(halfGeometry, mat);
    half.rotation.x = -Math.PI / 2;
    half.position.set(side * 0.25, LAYER.device, 0);
    halves.push(half);
    mats.push(mat);
  }
  const group = new THREE.Group();
  // 门洞底色：整格中性灰垫板，门闸之下——开门后门闸滑入墙体，垫板留在原地
  // 标识「这里有门」（灰调与地板的深蓝、门闸的蓝紫都拉开色差的通行口）
  const sill = new THREE.Mesh(
    new THREE.PlaneGeometry(0.94, 0.94),
    new THREE.MeshBasicMaterial({
      color: 0x4a4f5c,
      side: THREE.DoubleSide,
    }),
  );
  sill.rotation.x = -Math.PI / 2;
  sill.position.y = LAYER.body;
  group.add(sill, halves[0], halves[1]);
  let seamMat: THREE.MeshBasicMaterial | null = null;
  let strip: SignalStripRig | null = null;
  if (signalColors.length > 0) {
    strip = makeSignalStrip(signalColors, mode, true);
    // 指示器沿带长排布在门缝上（门缝沿局部 z 轴）
    strip.group.rotation.y = Math.PI / 2;
    group.add(strip.group);
  } else {
    seamMat = new THREE.MeshBasicMaterial({
      color: RING_DIM.clone(),
      transparent: true,
      side: THREE.DoubleSide,
    });
    const slit = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.7), seamMat);
    slit.rotation.x = -Math.PI / 2;
    slit.position.set(0, LAYER.device + 0.002, 0);
    group.add(slit);
  }
  if (rotation % 2 === 1) group.rotation.y = Math.PI / 2;
  return {
    group,
    halves: [halves[0], halves[1]],
    mats: [mats[0], mats[1]],
    seamMat,
    strip,
  };
}

/** 灯泡发光色：多信号聚合的灯用统一暖白（单信号灯的灯泡随信号色） */
export const LAMP_MULTI_COLOR = 0xffe3a3;

/** 灯：灯座 + 拧在上面的灯泡。灯座就是与门中缝完全相同的条状信号指示器
 *  （含灰色长条打底，见 makeSignalStrip）——信号只由灯座表达；灯泡是灯的
 *  身份与发光体：玻璃球（描边深沿 + 满色盘面 + 左上高光点），熄灭时是大幅
 *  压暗的本色，亮起时恢复本色并带同色辉光。灯泡颜色规则：单信号随信号色，
 *  多信号聚合用 LAMP_MULTI_COLOR（见 world.ts 调用处）。 */
export interface LampRig {
  group: THREE.Group;
  /** 玻璃球盘面材质（灭=dim、亮=color，亮暗动画在 world 渲染循环） */
  coreMat: THREE.MeshBasicMaterial;
  glowMat: THREE.MeshBasicMaterial;
  /** 灯泡的点亮色与熄灭色 */
  color: THREE.Color;
  dim: THREE.Color;
  /** 灯座条状指示器（灰色长条打底；无信号时为纯灰座） */
  strip: SignalStripRig | null;
}

export function makeLamp(color: number, mode: "any" | "all" = "any", signalColors: number[] = []): LampRig {
  const c = new THREE.Color(color);
  const dim = c.clone().lerp(new THREE.Color(0x000000), 0.78);
  // 灯座：与门中缝同款的条状指示器（横放，含灰色矩形打底）
  const strip = makeSignalStrip(signalColors, mode, true);
  strip.group.position.z = 0.16;
  // 玻璃球：深色描边沿 + 满色盘面 + 高光点，拧在灯座上沿
  const rim = flatMesh(
    new THREE.RingGeometry(0.185, 0.24, 24),
    c.clone().lerp(new THREE.Color(0x000000), 0.45),
    LAYER.device - 0.001,
  );
  rim.position.z = -0.16;
  const core = flatMesh(new THREE.CircleGeometry(0.185, 24), dim.clone(), LAYER.device);
  core.position.z = -0.16;
  // 高光点：玻璃球左上的反光（静态微光，拟真感）
  const highlight = flatMesh(new THREE.CircleGeometry(0.05, 12), new THREE.Color(0xffffff), LAYER.device + 0.001, 0.3);
  highlight.position.set(-0.07, LAYER.device + 0.001, -0.23);
  const glowMat = new THREE.MeshBasicMaterial({
    color: c.clone(),
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const glow = new THREE.Mesh(new THREE.CircleGeometry(0.4, 24), glowMat);
  glow.rotation.x = -Math.PI / 2;
  glow.position.set(0, LAYER.device - 0.002, -0.16);
  const group = new THREE.Group();
  group.add(glow, strip.group, rim, core, highlight);
  return {
    group,
    coreMat: core.material as THREE.MeshBasicMaterial,
    glowMat,
    color: c,
    dim,
    strip,
  };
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

/**
 * 边缘警戒线（parabox 内图「开口但无法退出」的边，数据见 core/queries.sealedEdges）：
 * 贴在地图边缘线内侧的一条黄暗相间条纹带——条纹相位对齐格子（每格 4 段），
 * 相邻格条纹连续交替、直接相接成带，转角两边在角格边缘自然交叠相连；整条
 * 带不超出地图边界。四边各一组、默认隐藏；能不能走出去是动态状态（父箱
 * 位置/落点占据/被切），由 WorldRenderer 按状态逐边显隐。
 */
export function makeEdgeCordons(w: number, h: number): {
  group: THREE.Group;
  sides: Map<Direction, THREE.Object3D>;
} {
  const group = new THREE.Group();
  const sides = new Map<Direction, THREE.Object3D>();
  const mats = [
    new THREE.MeshBasicMaterial({ color: ACCENT.clone(), side: THREE.DoubleSide }),
    new THREE.MeshBasicMaterial({ color: BLOCK_BORDER.clone(), side: THREE.DoubleSide }),
  ];
  /** 条纹沿带长的边距（每格 4 段，相位对齐格子） */
  const PITCH = 0.25;
  const PER_CELL = 4;
  const addSide = (
    direction: Direction,
    cells: number,
    place: (i: number) => { x: number; z: number },
    alongX: boolean,
  ): void => {
    const geos: THREE.BufferGeometry[][] = [[], []];
    for (let i = 0; i < cells * PER_CELL; i++) {
      const { x, z } = place(i);
      const geo = new THREE.PlaneGeometry(alongX ? PITCH : 0.1, alongX ? 0.1 : PITCH);
      geo.rotateX(-Math.PI / 2);
      geo.translate(x, LAYER.device, z);
      geos[i % 2].push(geo);
    }
    const side = new THREE.Group();
    geos.forEach((list, index) => {
      if (list.length === 0) return;
      const merged = mergeGeometries(list);
      for (const geo of list) geo.dispose();
      if (merged) side.add(new THREE.Mesh(merged, mats[index]));
    });
    side.visible = false;
    group.add(side);
    sides.set(direction, side);
  };
  // 带中心收在边缘线内侧（0.45 ± 0.05，不超出地图边界）；条纹中心对齐格相
  const edge = 0.45;
  const stripe = (i: number) => -0.5 + (i + 0.5) * PITCH;
  addSide(Direction.North, w, (i) => ({ x: stripe(i), z: -edge }), true);
  addSide(Direction.South, w, (i) => ({ x: stripe(i), z: h - 1 + edge }), true);
  addSide(Direction.West, h, (i) => ({ x: -edge, z: stripe(i) }), false);
  addSide(Direction.East, h, (i) => ({ x: w - 1 + edge, z: stripe(i) }), false);
  return { group, sides };
}

/** 观测窗尺寸（格）：parabox 箱面即屏幕（与普通箱子等大、无边框），
 *  箱面内微缩绘制目标地图的正方形窗口边长 */
export const PARABOX_WINDOW = 0.66;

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
 * parabox：装着一张图的箱子——与普通箱子等大，无边框，箱面即观测窗。
 * 观测窗是一面贴着目标地图实时录制纹理的屏幕（WorldRenderer 每帧维护
 * windowMat.map）：窗内是目标图的完整画面——实体、机关开合、传送带滚动等
 * 动画一律实时呈现；长方形地图按轴向拉伸落进正方形窗（显示区域 ≠ 观测区域，
 * 见 docs/multiview-parabox.md §7.6/7.7）。克隆与父箱是同一个箱子（共享
 * target），整体发白以示区分（无边框后由箱体整体表达）。
 */
export interface ParaboxRig {
  group: THREE.Group;
  /** 朝向变换组（处于 tilt 系内，+x 东 / +y 北；应用容器朝向的逆变换使观测窗与进出方向一致） */
  facing: THREE.Group;
  /** 观测窗材质（贴目标地图的录制纹理；无录制器时窗口隐藏、露出深色背板） */
  windowMat: THREE.MeshBasicMaterial;
  /** 观测窗网格（隐藏/显示用） */
  windowMesh: THREE.Mesh;
}

export function makeParabox(clone = false, color?: number): ParaboxRig {
  const backingColor = new THREE.Color(FLOOR_COLOR).lerp(new THREE.Color(0x000000), 0.45);
  const backing = flatMesh(
    new THREE.PlaneGeometry(0.7, 0.7),
    clone ? backingColor.lerp(new THREE.Color(0xffffff), 0.35) : backingColor,
    LAYER.movable,
  );
  // DoubleSide：镜像容器对 facing 置 scale.x = -1 时不触发背面剔除
  const windowMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const windowMesh = new THREE.Mesh(new THREE.PlaneGeometry(PARABOX_WINDOW, PARABOX_WINDOW), windowMat);
  windowMesh.visible = false; // 贴上录制纹理后才显示
  const facing = new THREE.Group();
  facing.add(windowMesh);
  const tilt = new THREE.Group();
  tilt.rotation.x = -Math.PI / 2;
  tilt.position.y = LAYER.movable + 0.001;
  tilt.add(facing);
  const group = new THREE.Group();
  if (color !== undefined) {
    // 唯一 parabox/clone 的身份色：窗面盖住大部分箱体，用外圈底板露出颜色
    const rim = flatMesh(
      new THREE.PlaneGeometry(0.78, 0.78),
      new THREE.Color(color),
      LAYER.movable - 0.001,
    );
    group.add(rim);
  }
  group.add(backing, tilt);
  if (clone) {
    // 整体发白：窗面盖一层低透明白色（录制纹理之上），背板已提亮
    const veil = flatMesh(
      new THREE.PlaneGeometry(PARABOX_WINDOW, PARABOX_WINDOW),
      new THREE.Color(0xffffff),
      LAYER.movable + 0.002,
      0.25,
    );
    group.add(veil);
  }
  return { group, facing, windowMat, windowMesh };
}

