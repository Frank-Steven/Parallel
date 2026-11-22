import * as THREE from "three";
import type { Vec2 } from "../core/direction";

/**
 * 地图视框（MapView）：一张地图在世界中的呈现框架，多 map / 多视角平铺 /
 * parabox 共用的基础抽象（设计方案见 docs/multiview-parabox.md 第三章）。
 *
 * 图内坐标 → 世界坐标：world = origin + local · scale。菜单类场景为恒等
 * 框架；多图关卡由 arrangeMaps 把各图摆到「镜像最终槽位布局」的世界原点
 * （scale 恒 1，docs/multiview-parabox.md 6.6），未入槽的图停放远处；
 * parabox 箱内缩微（非恒等 scale）随实施路线逐步启用。
 */

/** 菜单类场景（没有关卡地图概念）共用的视框 id。 */
export const MAIN_MAP_ID = "main";

/** 视框的坐标架：图内坐标到世界坐标的仿射变换。 */
export interface MapFrame {
  /** 世界坐标原点偏移（图内 (0,0) 格中心落在世界哪里） */
  origin: Vec2;
  /** 缩放（1 = 标准格宽；parabox 内图 < 1） */
  scale: number;
  /** 嵌套裁剪：内图内容不得超出父图的该格（parabox 用，预留） */
  clipToCell?: { mapId: string; cell: Vec2 };
}

/** 一张地图的呈现：坐标架 + 场景挂点（地形/机关挂在 group 下）。 */
export interface MapView extends MapFrame {
  mapId: string;
  /** 本图内容的场景挂点：自身带框架变换，子节点一律用图内坐标 */
  group: THREE.Group;
}

/** 建造一个视框（frame 缺省为恒等框架）。 */
export function makeMapView(mapId: string, frame?: Partial<MapFrame>): MapView {
  const view: MapView = {
    mapId,
    origin: frame?.origin ?? { x: 0, y: 0 },
    scale: frame?.scale ?? 1,
    clipToCell: frame?.clipToCell,
    group: new THREE.Group(),
  };
  // 世界 y 向上、图内 y 向下：origin.y 落在世界 z 上；缩放只作用于平面
  view.group.position.set(view.origin.x, 0, view.origin.y);
  view.group.scale.set(view.scale, 1, view.scale);
  return view;
}

/** 一张图的地形（场景换入时整组挂到对应视框下，见 Scene.terrains）。 */
export interface TerrainSpec {
  mapId: string;
  group: THREE.Group;
  /** 地图配色（低饱和染色，theme.MAP_TINTS 取色；录制器清屏色随之） */
  tint?: number;
}

/** 图内坐标 → 世界坐标（实体挂在场景根、需手动变换时用）。 */
export function localToWorld(view: MapFrame, local: Vec2): Vec2 {
  return {
    x: view.origin.x + local.x * view.scale,
    y: view.origin.y + local.y * view.scale,
  };
}
