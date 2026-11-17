import * as THREE from "three";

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
/** 目标圆环的基础色（脉冲在它与强调色之间往复） */
export const RING_DIM = ACCENT.clone().lerp(BLOCK_BG, 0.45);

/** 控件块的层叠高度：地板 0 → 机关 ≤0.03 → 黑场 0.04 → 角色 0.05 */
export const LAYER = {
  floor: 0,
  wall: 0.01,
  border: 0.015,
  body: 0.02,
  device: 0.03,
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

/**
 * 岛屿地形：按字符画搭建地板 + 实心格，一个分组。所有场景的地形都这样
 * 搭建；字符画中 solid 里的字符为实心（默认 "#"/"W"，页面与关卡同一规则）。
 * 岛屿左上角即世界原点——地图大小不确定，镜头负责适配（见 camera.ts）。
 */
export function makeTerrain(tiles: string[], solid: string = "#W"): THREE.Group {
  const rows = tiles.length;
  const cols = tiles[0]?.length ?? 0;
  const group = new THREE.Group();
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(cols, rows),
    new THREE.MeshBasicMaterial({ color: FLOOR_COLOR }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(cols / 2 - 0.5, LAYER.floor, rows / 2 - 0.5);
  group.add(floor);
  const wallGeo = new THREE.PlaneGeometry(1, 1);
  const wallMat = new THREE.MeshBasicMaterial({ color: WALL_COLOR });
  tiles.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!solid.includes(row[x])) continue;
      const wall = new THREE.Mesh(wallGeo, wallMat);
      wall.rotation.x = -Math.PI / 2;
      wall.position.set(x, LAYER.wall, y);
      group.add(wall);
    }
  });
  return group;
}
