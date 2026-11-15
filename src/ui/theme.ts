import * as THREE from "three";
import { roundedRectGeometry } from "../renderer/scene";
import type { Vec2 } from "../core/direction";

/**
 * 界面主题：配色与场景内控件（文字块/踏板/铡刀开关/岛屿地形）的造型。
 * 所有场景（菜单/设置/存档/关卡）共用同一套视觉语言。
 */

export const FLOOR_COLOR = 0x161a2e;
export const WALL_COLOR = 0x2a3052;
export const BLOCK_BORDER = new THREE.Color(0x2a3052);
export const BLOCK_BG = new THREE.Color(0x161a2e);
export const PLATE_BORDER = new THREE.Color(0x2a3052);
export const PLATE_PAD = new THREE.Color(0x1e2542);
export const ACCENT = new THREE.Color(0xffd166);
export const FLASH_COLOR = new THREE.Color(0xe8ecff);
export const KNOB_OFF = new THREE.Color(0x8b93b8);
/** 点亮（当前生效）状态的底色：基底色调一点强调色 */
export const LIT_BG = BLOCK_BG.clone().lerp(ACCENT, 0.16);

/** 场景中块的一组材质。 */
export interface BlockMats {
  borderMat: THREE.MeshBasicMaterial;
  bgMat: THREE.MeshBasicMaterial;
}

export function makeBlock(width: number, height: number): BlockMats & { group: THREE.Group } {
  const borderMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BORDER.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const border = new THREE.Mesh(
    roundedRectGeometry(width + 0.16, height + 0.16, 0.14),
    borderMat,
  );
  border.rotation.x = -Math.PI / 2;
  border.position.y = 0.015;
  const bgMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BG.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const bg = new THREE.Mesh(roundedRectGeometry(width, height, 0.1), bgMat);
  bg.rotation.x = -Math.PI / 2;
  bg.position.y = 0.02;
  const group = new THREE.Group();
  group.add(border, bg);
  return { borderMat, bgMat, group };
}

/** 音量踏板：外圈方环 + 中央圆垫，箱子压上的档位圆垫亮起。 */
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
  ring.position.y = 0.015;
  const padMat = new THREE.MeshBasicMaterial({
    color: PLATE_PAD.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const pad = new THREE.Mesh(new THREE.CircleGeometry(0.22, 24), padMat);
  pad.rotation.x = -Math.PI / 2;
  pad.position.y = 0.02;
  const group = new THREE.Group();
  group.add(ring, pad);
  return { ringMat, padMat, group };
}

/** 全屏开关：1×1 铡刀——边框 + 上下滑动的刀闸（推下 = 合闸 = 开）。 */
export interface SwitchMats {
  frameMat: THREE.MeshBasicMaterial;
  baseMat: THREE.MeshBasicMaterial;
  blade: THREE.Mesh;
  bladeMat: THREE.MeshBasicMaterial;
}

export const BLADE_OFF_Z = -0.24;
export const BLADE_ON_Z = 0.24;

export function makeSwitch(on: boolean): SwitchMats & { group: THREE.Group } {
  const frameMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BORDER.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const frame = new THREE.Mesh(roundedRectGeometry(0.86, 0.86, 0.14), frameMat);
  frame.rotation.x = -Math.PI / 2;
  frame.position.y = 0.015;
  const baseMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BG.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const base = new THREE.Mesh(roundedRectGeometry(0.7, 0.7, 0.1), baseMat);
  base.rotation.x = -Math.PI / 2;
  base.position.y = 0.02;
  // 刀闸：一根可上下推动的横杆，底端合闸位置有一个触点
  const bladeMat = new THREE.MeshBasicMaterial({
    color: (on ? ACCENT : KNOB_OFF).clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const blade = new THREE.Mesh(roundedRectGeometry(0.46, 0.15, 0.06), bladeMat);
  blade.rotation.x = -Math.PI / 2;
  blade.position.set(0, 0.03, on ? BLADE_ON_Z : BLADE_OFF_Z);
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
 * 岛屿地形：地板 + 墙格，一个分组。所有场景（菜单岛/关卡岛）的地形
 * 都这样搭建，切换时整组显隐（见 ui/scene.ts 的转场）。
 * 墙格用绝对世界坐标；origin 是岛屿左上角的世界坐标（地板按它定位）。
 */
export function makeTerrain(
  cols: number,
  rows: number,
  wallCells: Vec2[],
  origin: Vec2 = { x: 0, y: 0 },
): THREE.Group {
  const group = new THREE.Group();
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(cols, rows),
    new THREE.MeshBasicMaterial({ color: FLOOR_COLOR }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(origin.x + cols / 2 - 0.5, 0, origin.y + rows / 2 - 0.5);
  group.add(floor);
  const wallGeo = new THREE.PlaneGeometry(1, 1);
  const wallMat = new THREE.MeshBasicMaterial({ color: WALL_COLOR });
  for (const cell of wallCells) {
    const wall = new THREE.Mesh(wallGeo, wallMat);
    wall.rotation.x = -Math.PI / 2;
    wall.position.set(cell.x, 0.01, cell.y);
    group.add(wall);
  }
  return group;
}
