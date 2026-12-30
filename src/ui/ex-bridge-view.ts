import * as THREE from "three";
import { LAYER } from "../renderer/theme";
import type { WorldRenderer } from "../renderer/world";
import type { Vec2 } from "../core/direction";
import { TRI_SPECS, TRI_BY_ID, triangleWorldVertices } from "./ex-bridge-model";
import type { TriId } from "./ex-bridge-model";

const SVG_NS = "http://www.w3.org/2000/svg";

function flatPolygonGeometry(points: readonly Vec2[]): THREE.BufferGeometry {
  const positions: number[] = [];
  for (let i = 1; i + 1 < points.length; i++) {
    positions.push(points[0].x, 0, points[0].y, points[i].x, 0, points[i].y, points[i + 1].x, 0, points[i + 1].y);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

/** 断口周围星野里的装饰碎块（非网格视觉点缀，不参与寻路；仅断桥未通时漂浮可见） */
const SHARDS: { x: number; y: number; size: number; phase: number; speed: number }[] = [
  { x: 4.8, y: 29.4, size: 0.42, phase: 0.3, speed: 0.9 },
  { x: 3.6, y: 30.2, size: 0.32, phase: 1.7, speed: 1.2 },
  { x: 6.4, y: 29.0, size: 0.5, phase: 2.6, speed: 0.7 },
  { x: 6.9, y: 30.6, size: 0.28, phase: 3.4, speed: 1.3 },
  { x: 4.1, y: 31.4, size: 0.36, phase: 4.1, speed: 0.8 },
  { x: 7.2, y: 31.8, size: 0.3, phase: 5.0, speed: 1.1 },
  { x: 2.9, y: 28.8, size: 0.25, phase: 1.1, speed: 1.4 },
  { x: 5.8, y: 30.0, size: 0.22, phase: 2.1, speed: 1.5 },
  { x: 3.0, y: 31.9, size: 0.3, phase: 0.8, speed: 0.85 },
];

export interface BridgeDebrisHandle {
  group: THREE.Group;
  update(stage: 0 | 1 | 2, i2AssemblyActive: boolean, nowMs: number): void;
}

export function createBridgeDebrisHandle(): BridgeDebrisHandle {
  const group = new THREE.Group();
  const items = SHARDS.map((s, i) => {
    const pts: Vec2[] =
      i % 2 === 0
        ? [{ x: 0.6, y: 0 }, { x: -0.5, y: 0.45 }, { x: -0.2, y: -0.55 }]
        : [{ x: 0.5, y: 0.2 }, { x: 0.1, y: 0.6 }, { x: -0.6, y: 0.3 }, { x: -0.3, y: -0.5 }];
    const mat = new THREE.MeshBasicMaterial({ color: 0x62749f, transparent: true, opacity: 0.65, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(flatPolygonGeometry(pts), mat);
    mesh.position.y = LAYER.floor - 0.003 + i * 0.0001;
    group.add(mesh);
    return { spec: s, mesh, mat };
  });
  return {
    group,
    update(stage, i2AssemblyActive, nowMs) {
      const visible = stage === 1 || i2AssemblyActive;
      group.visible = visible;
      if (!visible) return;
      const t = nowMs / 1000;
      for (const it of items) {
        it.mesh.position.x = it.spec.x + Math.sin(t * it.spec.speed * 0.7 + it.spec.phase) * 0.2;
        it.mesh.position.z = it.spec.y + Math.cos(t * it.spec.speed + it.spec.phase) * 0.25;
        it.mesh.rotation.y = -(t * it.spec.speed * 0.5 + it.spec.phase);
        it.mesh.scale.set(it.spec.size, 1, it.spec.size);
        it.mat.opacity = stage === 1 ? 0.62 : 0.35;
      }
    },
  };
}

export interface SvgTriOverlay {
  svg: SVGSVGElement;
  elementOf(id: TriId): HTMLDivElement;
  update(opts: {
    visibleIds: readonly TriId[];
    labels: Partial<Record<TriId, string>>;
    focusedId: TriId | null;
    hoveredId: TriId | null;
    /** true = 路标可交互且淡入；false = 淡出且关闭鼠标命中（如角色正沿桥寻路途中） */
    interactive: boolean;
    nowMs?: number;
  }): void;
  dispose(): void;
}

export interface SvgTriOverlayOptions {
  world: WorldRenderer;
  layer: HTMLElement;
  onActivate: (id: TriId) => void;
  onHover: (id: TriId, on: boolean) => void;
}

export function createSvgTriOverlay(opts: SvgTriOverlayOptions): SvgTriOverlay {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "ex-bridge-svg");
  svg.style.cssText =
    "position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none;overflow:visible;z-index:8;" +
    "transition:opacity 260ms ease;";

  const items = TRI_SPECS.map((spec) => {
    const g = document.createElementNS(SVG_NS, "g") as SVGGElement;
    g.style.cursor = "pointer";
    const glow = document.createElementNS(SVG_NS, "polygon") as SVGPolygonElement;
    const body = document.createElementNS(SVG_NS, "polygon") as SVGPolygonElement;
    const inner = document.createElementNS(SVG_NS, "polygon") as SVGPolygonElement;
    const hit = document.createElementNS(SVG_NS, "polygon") as SVGPolygonElement;
    hit.style.pointerEvents = "all";
    hit.setAttribute("fill", "rgba(0,0,0,0)");
    const label = document.createElementNS(SVG_NS, "text") as SVGTextElement;
    label.setAttribute("text-anchor", "middle");
    label.setAttribute("paint-order", "stroke");
    label.setAttribute("stroke", "rgba(9,12,22,0.88)");
    label.setAttribute("stroke-width", "4");
    label.setAttribute("font-family", "system-ui, -apple-system, sans-serif");

    const wrap = document.createElement("div");
    wrap.className = `ex-tri-anchor ex-tri-anchor-${spec.id.replace(/:/g, "-")}`;
    wrap.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:10px;height:10px;pointer-events:none;";
    opts.layer.appendChild(wrap);

    hit.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      opts.onActivate(spec.id);
    });
    hit.addEventListener("pointerenter", () => opts.onHover(spec.id, true));
    hit.addEventListener("pointerleave", () => opts.onHover(spec.id, false));

    g.append(glow, body, inner, hit, label);
    svg.appendChild(g);
    return { id: spec.id, spec, g, glow, body, inner, hit, label, wrap, lastKey: "" };
  });
  opts.layer.appendChild(svg);

  return {
    svg,
    elementOf(id) {
      return items.find((i) => i.id === id)!.wrap;
    },
    update({ visibleIds, labels, focusedId, hoveredId, interactive }) {
      svg.style.opacity = interactive ? "1" : "0";
      for (const item of items) {
        const show = visibleIds.includes(item.id);
        item.g.style.display = show ? "" : "none";
        // 淡出/不可交互期间彻底关闭命中（hit 行内样式需同步设，不能只靠父级 pointer-events）
        item.g.style.pointerEvents = interactive ? "auto" : "none";
        item.hit.style.pointerEvents = interactive ? "all" : "none";
        if (!show || !interactive) {
          if (!show) item.lastKey = "";
        }
        if (!show) continue;
        const spec = TRI_BY_ID[item.id];
        const active = focusedId === item.id || hoveredId === item.id;
        const worldPts = triangleWorldVertices(spec);
        const screenPts = worldPts.map((p) => opts.world.worldToScreen(p));
        const cx = screenPts.reduce((s, p) => s + p.x, 0) / 3;
        const cy = screenPts.reduce((s, p) => s + p.y, 0) / 3;
        const p0 = opts.world.worldToScreen({ x: spec.center.x, y: spec.center.y });
        const p1 = opts.world.worldToScreen({ x: spec.center.x + 1, y: spec.center.y });
        const cellPx = Math.max(Math.abs(p1.x - p0.x), 4);

        const str = (pts: { x: number; y: number }[]) =>
          pts.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).join(" ");
        const labelText = labels[item.id] ?? spec.label;
        // 键盘锚点 div 始终跟随镜头刷新，不受样式缓存跳过影响
        item.wrap.style.left = `${Math.round(cx)}px`;
        item.wrap.style.top = `${Math.round(cy)}px`;
        const sig = `${active}|${str(screenPts)}|${labelText}`;
        if (sig === item.lastKey) continue;
        item.lastKey = sig;

        item.glow.setAttribute("points", str(screenPts.map((p) => ({ x: cx + (p.x - cx) * 1.25, y: cy + (p.y - cy) * 1.25 }))));
        item.glow.setAttribute("fill", active ? "rgba(216,197,138,0.26)" : "rgba(126,160,225,0.14)");
        item.body.setAttribute("points", str(screenPts));
        item.body.setAttribute("fill", active ? "#334a78" : "#243252");
        item.body.setAttribute("stroke", active ? "#e8cf84" : "#8ea8df");
        item.body.setAttribute("stroke-width", String(Math.max(1.6, cellPx * 0.055)));
        item.body.setAttribute("stroke-linejoin", "round");
        item.inner.setAttribute("points", str(screenPts.map((p) => ({ x: cx + (p.x - cx) * 0.44, y: cy + (p.y - cy) * 0.44 }))));
        item.inner.setAttribute("fill", active ? "#ffe59a" : "#cddcff");
        item.hit.setAttribute("points", str(screenPts.map((p) => ({ x: cx + (p.x - cx) * 1.42, y: cy + (p.y - cy) * 1.42 }))));

        const len = Math.hypot(spec.labelDir.x, spec.labelDir.y) || 1;
        const lx = cx + (spec.labelDir.x / len) * cellPx * 1.35;
        const ly = cy + (spec.labelDir.y / len) * cellPx * 1.35 + cellPx * 0.12;
        item.label.setAttribute("x", String(Math.round(lx)));
        item.label.setAttribute("y", String(Math.round(ly)));
        item.label.setAttribute("font-size", String(Math.round(Math.max(10, Math.min(14, cellPx * 0.3)))));
        item.label.setAttribute("fill", active ? "#ffe8a8" : "#cbd8f5");
        item.label.textContent = labelText;

      }
    },
    dispose() {
      svg.remove();
      for (const item of items) item.wrap.remove();
    },
  };
}

