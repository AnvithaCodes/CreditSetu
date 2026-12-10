import { useDemoStatus } from "../demo/DemoTour";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from "react";
import type { FeatureKey, Features } from "./researchApi";
import { call, Editor, EnterpriseCombobox, GridTable, Page, Panel, percent, Status, useResource, type Enterprise } from "./client";
import { Button, Checkbox, Select, Slider } from "../components/ui";
import type { Field } from "./client";
import "./observatory.css";
import { downloadTextFile } from "../lib/nativeDownloads";
import { useThemePalette, type ThemePalette } from "./themePalette";

const featureOptions = [
  { value: "transaction_frequency", label: "Digital transactions / month" },
  { value: "recharge_interval_cv", label: "Recharge interval variability" },
  { value: "transaction_amount_stability", label: "Transaction amount variability" },
  { value: "inventory_turnover_sim", label: "Inventory turns / year" },
  { value: "digital_engagement_score", label: "Digital engagement" },
  { value: "loan_amount_requested", label: "Requested loan (₹)" },
];
type Axis = { feature: FeatureKey; label: string; unit: string; values: number[] };
type Candidate = {
  id: string;
  i: number;
  j: number;
  features: Features;
  energy: number;
  probability: number;
  cost: number;
  changed_count: number;
  improvement: number;
  violations: string[];
  feasible: boolean;
  meets_target: boolean;
  pareto: boolean;
  next_id: string | null;
  basin_id: string | null;
};
type RunSummary = {
  id: string;
  name: string;
  assessment_id: number | null;
  model_version: string;
  baseline_probability: number;
  target: number;
  threshold: number;
};
type Run = RunSummary & {
  axes: { x: Axis; y: Axis };
  baseline: Features;
  candidates: Candidate[];
  trajectory: string[];
  /** Leading trajectory steps that go strictly downhill; the rest cross a flat stretch to the target. */
  descent_steps?: number;
  baseline_id: string;
  best_id: string;
  best_target_id: string | null;
  interpretation: string;
  objective_version: string;
  config: { weights: Record<string, number> };
};
/** What the search path shows, in words (and why there is nothing to play when it has one step). */
function pathNote(run: Run, points: Map<string, Candidate>): string {
  const steps = run.trajectory.length;
  const start = points.get(run.trajectory[0]);
  const end = points.get(run.trajectory[steps - 1]);
  if (steps < 2) {
    if (start?.meets_target) return "Nothing to play: this profile already meets the target, so every change only adds effort.";
    return "Nothing to play: no neighbouring change lowers the objective and no sampled cell meets the target. Widen the ranges or lower the effort weight.";
  }
  const downhill = Math.min(run.descent_steps ?? steps, steps) - 1;
  const crossing = steps - 1 - downhill;
  const parts = [`${steps - 1} step${steps === 2 ? "" : "s"}`];
  if (crossing > 0) {
    parts.push(
      downhill > 0
        ? `${downhill} strictly downhill, then ${crossing} across a flat stretch of the calibrated model to the best cell that meets the target`
        : `all across a flat stretch of the calibrated model to the best cell that meets the target`,
    );
  } else {
    parts.push("each strictly downhill");
  }
  return `Search path: ${parts.join(", ")}.${end?.meets_target ? " It ends on a cell that meets the target." : " It ends at a local minimum below the target."}`;
}

type Assessment = { id: number; sample_label: string; features: Features; result: { probability: number } };
type SampleProfile = { label: string; features: Features; probability?: number; decision?: string };
type Space = {
  model_version: string;
  seed: number;
  explained_variance_ratio: number[];
  interpretation: string;
  profile: { coordinates: number[]; low_support: boolean };
  points: Array<{ coordinates: number[]; probability: number }>;
};
type View = "energy" | "response" | "plane" | "basins" | "pareto" | "space";
const format = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 5 });
const axisTitle = (axis: Axis) => (axis.unit ? `${axis.label} (${axis.unit})` : axis.label);

interface Pt3 {
  id?: string;
  x: number;
  y: number;
  z: number;
  color: string;
  size: number;
  label: string;
}

interface ProjectedPt {
  sx: number;
  sy: number;
  depth: number;
  pt: Pt3;
}

function project3d(nx: number, ny: number, nz: number, az: number, el: number, zoom: number, w: number, h: number) {
  const ca = Math.cos(az), sa = Math.sin(az);
  const ce = Math.cos(el), se = Math.sin(el);
  const rx = nx * ca - ny * sa;
  const ry0 = nx * sa + ny * ca;
  const ry = ry0 * ce - nz * se;
  const rz = ry0 * se + nz * ce;
  const cam = 3.4 / zoom;
  const scale = Math.min(w, h) * 0.92;
  const factor = scale / Math.max(0.6, cam + rz);
  return { sx: w * 0.5 + rx * factor, sy: h * 0.54 - ry * factor, depth: rz };
}

function mixColor(a: string, b: string, t: number): string {
  const clamp = Math.max(0, Math.min(1, t));
  const parse = (val: string): [number, number, number] => {
    const clean = val.trim();
    if (clean.startsWith("#")) {
      const h = clean.slice(1);
      if (h.length === 3) {
        return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
      }
      if (h.length >= 6) {
        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
      }
    }
    const nums = clean.match(/\d+/g);
    if (nums && nums.length >= 3) {
      return [Number(nums[0]), Number(nums[1]), Number(nums[2])];
    }
    return [91, 61, 245];
  };
  const [r1, g1, b1] = parse(a);
  const [r2, g2, b2] = parse(b);
  const r = Math.round(r1 + (r2 - r1) * clamp).toString(16).padStart(2, "0");
  const g = Math.round(g1 + (g2 - g1) * clamp).toString(16).padStart(2, "0");
  const bl = Math.round(b1 + (b2 - b1) * clamp).toString(16).padStart(2, "0");
  return "#" + r + g + bl;
}

function Canvas3DPlot({
  run,
  space,
  view,
  points,
  selected,
  step,
  pal,
  onSelect,
}: {
  run?: Run;
  space?: Space;
  view: View;
  points: Map<string, Candidate>;
  selected: string;
  step: number;
  pal: ThemePalette;
  onSelect: (id: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [az, setAz] = useState(0.65);
  const [el, setEl] = useState(0.45);
  const [zoom, setZoom] = useState(1.0);
  const [hoverInfo, setHoverInfo] = useState<{ label: string; x: number; y: number } | null>(null);
  const drag = useRef<{ active: boolean; moved: boolean; lx: number; ly: number }>({ active: false, moved: false, lx: 0, ly: 0 });
  const projectedRef = useRef<ProjectedPt[]>([]);

  const sceneData = useMemo(() => {
    const pts: Pt3[] = [];
    let surface: { nx: number[]; ny: number[]; zVals: number[][]; zMin: number; zMax: number; zFmt: (v: number) => string; xTitle: string; yTitle: string; zTitle: string; threshold?: number } | null = null;
    let trajIds: string[] = [];

    if (view === "space" && space) {
      const all = [...space.points.map((p) => p.coordinates), space.profile.coordinates];
      const ext = (dim: number) => {
        const vals = all.map((c) => c[dim] ?? 0);
        const mn = Math.min(...vals), mx = Math.max(...vals);
        return [mn, mx - mn || 1] as const;
      };
      const [x0, dx] = ext(0), [y0, dy] = ext(1), [z0, dz] = ext(2);
      const norm = (c: number[]) => [((c[0] - x0) / dx) * 2 - 1, ((c[1] - y0) / dy) * 2 - 1, ((c[2] - z0) / dz) * 2 - 1];
      for (const p of space.points) {
        const [nx, ny, nz] = norm(p.coordinates);
        pts.push({
          x: nx, y: ny, z: nz,
          color: mixColor(pal.surface2, pal.accent, p.probability),
          size: 3.5,
          label: `PC(${p.coordinates.map((n) => n.toFixed(2)).join(", ")}) · P=${percent(p.probability)}`,
        });
      }
      const [px, py, pz] = norm(space.profile.coordinates);
      pts.push({ x: px, y: py, z: pz, color: pal.refer, size: 7.5, label: "Selected profile" });
      return { pts, surface, traj: [] as Pt3[], xTitle: "PC 1", yTitle: "PC 2", zTitle: "PC 3" };
    }

    if (!run) return { pts, surface, traj: [] as Pt3[], xTitle: "X", yTitle: "Y", zTitle: "Z" };

    if (view === "pareto") {
      const eligible = run.candidates.filter((c) => c.feasible);
      const maxCost = Math.max(0.001, ...eligible.map((c) => c.cost));
      const maxChg = Math.max(1, ...eligible.map((c) => c.changed_count));
      for (const c of eligible) {
        pts.push({
          id: c.id,
          x: (c.cost / maxCost) * 2 - 1,
          y: (c.changed_count / maxChg) * 2 - 1,
          z: c.probability * 2 - 1,
          color: c.id === selected ? pal.refer : c.pareto ? pal.approve : pal.borderStrong,
          size: c.id === selected ? 7.5 : c.pareto ? 5 : 3.5,
          label: `Point ${c.i + 1},${c.j + 1} · Effort ${format(c.cost)} · Δ=${c.changed_count} · P=${percent(c.probability)}`,
        });
      }
      return { pts, surface, traj: [] as Pt3[], xTitle: "Effort", yTitle: "Features Δ", zTitle: "P(repay)" };
    }

    const isResp = view === "response";
    const zFn = (c: Candidate) => (isResp ? c.probability : c.energy);
    const allZ = run.candidates.map(zFn);
    const zMin = isResp ? 0 : Math.min(...allZ);
    const zMax = isResp ? 1 : Math.max(zMin + 1e-6, ...allZ);
    const xVals = run.axes.x.values;
    const yVals = run.axes.y.values;
    const xMin = xVals[0], xSpan = xVals[xVals.length - 1] - xMin || 1;
    const yMin = yVals[0], ySpan = yVals[yVals.length - 1] - yMin || 1;
    const nx = xVals.map((v) => ((v - xMin) / xSpan) * 2 - 1);
    const ny = yVals.map((v) => ((v - yMin) / ySpan) * 2 - 1);
    const zGrid: number[][] = [];
    const byIJ = new Map<string, Candidate>();
    for (const c of run.candidates) byIJ.set(`${c.i}:${c.j}`, c);
    for (let j = 0; j < yVals.length; j++) {
      const row: number[] = [];
      for (let i = 0; i < xVals.length; i++) {
        const c = byIJ.get(`${i}:${j}`);
        row.push(c ? ((zFn(c) - zMin) / (zMax - zMin)) * 2 - 1 : -1);
      }
      zGrid.push(row);
    }

    const thresholdN = isResp ? ((run.threshold - zMin) / (zMax - zMin)) * 2 - 1 : undefined;
    surface = {
      nx,
      ny,
      zVals: zGrid,
      zMin,
      zMax,
      zFmt: isResp ? percent : format,
      xTitle: run.axes.x.label,
      yTitle: run.axes.y.label,
      zTitle: isResp ? "P(repay)" : "Energy",
      threshold: thresholdN,
    };

    const toPt = (c: Candidate, color: string, size: number, prefix: string): Pt3 => ({
      id: c.id,
      x: ((c.features[run.axes.x.feature] - xMin) / xSpan) * 2 - 1,
      y: ((c.features[run.axes.y.feature] - yMin) / ySpan) * 2 - 1,
      z: ((zFn(c) - zMin) / (zMax - zMin)) * 2 - 1,
      color,
      size,
      label: `${prefix} (${c.i + 1},${c.j + 1}) · ${isResp ? `P=${percent(c.probability)}` : `E=${format(c.energy)}`}`,
    });

    for (const c of run.candidates) {
      if (c.feasible) pts.push(toPt(c, pal.cyan, 2.8, "Feasible"));
    }
    const base = points.get(run.baseline_id);
    if (base) pts.push(toPt(base, pal.qrInk || pal.ink, 6.5, "Origin"));
    const best = points.get(run.best_target_id ?? run.best_id);
    if (best) pts.push(toPt(best, pal.approve, 7, run.best_target_id ? "Best target" : "Lowest energy"));
    const curr = points.get(selected);
    if (curr) pts.push(toPt(curr, pal.refer, 8, "Selected"));
    trajIds = run.trajectory.slice(0, step + 1);
    const traj = trajIds.map((id) => points.get(id)).filter((c): c is Candidate => !!c).map((c, idx) => toPt(c, pal.accent, 4.5, `Step ${idx + 1}`));
    return { pts, surface, traj, xTitle: surface.xTitle, yTitle: surface.yTitle, zTitle: surface.zTitle };
  }, [run, space, view, points, selected, step, pal]);

  const render = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 600;
    const h = canvas.clientHeight || 440;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const plotBg = pal.qrBg || pal.surface;
    const plotInk = pal.qrInk || pal.ink;
    ctx.fillStyle = plotBg;
    ctx.fillRect(0, 0, w, h);

    // Draw subtle Plotly-style gridlines on the floor and back walls (-1..1)
    ctx.strokeStyle = mixColor(plotBg, plotInk, 0.12);
    ctx.lineWidth = 0.8;
    const ticks = [-0.5, 0, 0.5];
    const seg = (a: [number, number, number], b: [number, number, number]) => {
      const p1 = project3d(a[0], a[1], a[2], az, el, zoom, w, h);
      const p2 = project3d(b[0], b[1], b[2], az, el, zoom, w, h);
      ctx.beginPath();
      ctx.moveTo(p1.sx, p1.sy);
      ctx.lineTo(p2.sx, p2.sy);
      ctx.stroke();
    };
    for (const t of ticks) {
      seg([t, -1, -1], [t, 1, -1]);
      seg([-1, t, -1], [1, t, -1]);
      seg([-1, t, -1], [-1, t, 1]);
      seg([-1, -1, t], [-1, 1, t]);
      seg([t, 1, -1], [t, 1, 1]);
      seg([-1, 1, t], [1, 1, t]);
    }

    // Draw cube wireframe box (-1..1)
    ctx.strokeStyle = mixColor(plotBg, plotInk, 0.28);
    ctx.lineWidth = 1;
    const corners: [number, number, number][] = [
      [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
      [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
    ];
    const pc = corners.map(([x, y, z]) => project3d(x, y, z, az, el, zoom, w, h));
    for (const [a, b] of [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]) {
      ctx.beginPath();
      ctx.moveTo(pc[a].sx, pc[a].sy);
      ctx.lineTo(pc[b].sx, pc[b].sy);
      ctx.stroke();
    }

    // Surface quads (depth sorted)
    const { surface, pts, traj, xTitle, yTitle, zTitle } = sceneData;
    if (surface) {
      const quads: { depth: number; pts: [number, number][]; fill: string }[] = [];
      for (let j = 0; j < surface.ny.length - 1; j++) {
        for (let i = 0; i < surface.nx.length - 1; i++) {
          const z00 = surface.zVals[j][i], z10 = surface.zVals[j][i + 1];
          const z11 = surface.zVals[j + 1][i + 1], z01 = surface.zVals[j + 1][i];
          const p0 = project3d(surface.nx[i], surface.ny[j], z00, az, el, zoom, w, h);
          const p1 = project3d(surface.nx[i + 1], surface.ny[j], z10, az, el, zoom, w, h);
          const p2 = project3d(surface.nx[i + 1], surface.ny[j + 1], z11, az, el, zoom, w, h);
          const p3 = project3d(surface.nx[i], surface.ny[j + 1], z01, az, el, zoom, w, h);
          const avgZ = ((z00 + z10 + z11 + z01) / 4 + 1) * 0.5;
          const depth = (p0.depth + p1.depth + p2.depth + p3.depth) / 4;
          const fill = avgZ < 0.34
            ? mixColor(pal.accent, pal.cyan, avgZ / 0.34)
            : avgZ < 0.67
              ? mixColor(pal.cyan, pal.approve, (avgZ - 0.34) / 0.33)
              : mixColor(pal.approve, pal.refer, (avgZ - 0.67) / 0.33);
          quads.push({ depth, pts: [[p0.sx, p0.sy], [p1.sx, p1.sy], [p2.sx, p2.sy], [p3.sx, p3.sy]], fill });
        }
      }
      quads.sort((a, b) => b.depth - a.depth);
      ctx.globalAlpha = 0.85;
      for (const q of quads) {
        ctx.beginPath();
        ctx.moveTo(q.pts[0][0], q.pts[0][1]);
        ctx.lineTo(q.pts[1][0], q.pts[1][1]);
        ctx.lineTo(q.pts[2][0], q.pts[2][1]);
        ctx.lineTo(q.pts[3][0], q.pts[3][1]);
        ctx.closePath();
        ctx.fillStyle = q.fill;
        ctx.fill();
        ctx.strokeStyle = mixColor(q.fill, plotInk, 0.2);
        ctx.lineWidth = 0.7;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      if (surface.threshold !== undefined) {
        const th = [-1, 1].flatMap((x) => [-1, 1].map((y) => project3d(x, y, surface.threshold!, az, el, zoom, w, h)));
        ctx.save();
        ctx.globalAlpha = 0.2;
        ctx.fillStyle = pal.approve;
        ctx.beginPath();
        ctx.moveTo(th[0].sx, th[0].sy);
        ctx.lineTo(th[2].sx, th[2].sy);
        ctx.lineTo(th[3].sx, th[3].sy);
        ctx.lineTo(th[1].sx, th[1].sy);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    // Trajectory polyline
    if (traj.length > 1) {
      ctx.save();
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 3;
      ctx.beginPath();
      traj.forEach((pt, idx) => {
        const p = project3d(pt.x, pt.y, pt.z + 0.03, az, el, zoom, w, h);
        if (idx === 0) ctx.moveTo(p.sx, p.sy);
        else ctx.lineTo(p.sx, p.sy);
      });
      ctx.stroke();
      ctx.restore();
    }

    // Scatter points (depth sorted back-to-front)
    const projected: ProjectedPt[] = pts.map((pt) => {
      const p = project3d(pt.x, pt.y, pt.z, az, el, zoom, w, h);
      return { sx: p.sx, sy: p.sy, depth: p.depth, pt };
    });
    projected.sort((a, b) => b.depth - a.depth);
    projectedRef.current = projected;
    for (const item of projected) {
      ctx.beginPath();
      ctx.arc(item.sx, item.sy, item.pt.size, 0, Math.PI * 2);
      ctx.fillStyle = item.pt.color || pal.accent;
      ctx.fill();
      if (item.pt.size >= 6) {
        ctx.strokeStyle = plotBg;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }
    }

    // Axis labels at cube edges
    ctx.fillStyle = plotInk;
    ctx.font = "600 11px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    const axLbl = project3d(0, -1.16, -1.05, az, el, zoom, w, h);
    ctx.fillText(xTitle, axLbl.sx, axLbl.sy);
    const ayLbl = project3d(-1.18, 0, -1.05, az, el, zoom, w, h);
    ctx.fillText(yTitle, ayLbl.sx, ayLbl.sy);
    const azLbl = project3d(-1.18, 1.05, 0, az, el, zoom, w, h);
    ctx.fillText(zTitle, azLbl.sx, azLbl.sy);
  }, [az, el, zoom, pal, sceneData]);

  useEffect(() => {
    render();
  }, [render]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => render());
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [render]);

  function onPointerDown(e: ReactPointerEvent<HTMLCanvasElement>) {
    drag.current = { active: true, moved: false, lx: e.clientX, ly: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onPointerMove(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (drag.current.active) {
      const dx = e.clientX - drag.current.lx;
      const dy = e.clientY - drag.current.ly;
      if (Math.abs(dx) + Math.abs(dy) > 2) drag.current.moved = true;
      drag.current.lx = e.clientX;
      drag.current.ly = e.clientY;
      setAz((a) => a - dx * 0.008);
      setEl((l) => Math.max(-1.25, Math.min(1.4, l + dy * 0.008)));
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    let best: ProjectedPt | null = null;
    let bestDist = 14;
    for (const item of projectedRef.current) {
      const d = Math.hypot(item.sx - px, item.sy - py);
      if (d < bestDist) {
        bestDist = d;
        best = item;
      }
    }
    setHoverInfo(best ? { label: best.pt.label, x: best.sx, y: best.sy } : null);
  }
  function onPointerUp(e: ReactPointerEvent<HTMLCanvasElement>) {
    const wasClick = !drag.current.moved;
    drag.current.active = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (wasClick) {
      const rect = e.currentTarget.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      let best: ProjectedPt | null = null;
      let bestDist = 14;
      for (const item of projectedRef.current) {
        if (!item.pt.id) continue;
        const d = Math.hypot(item.sx - px, item.sy - py);
        if (d < bestDist) {
          bestDist = d;
          best = item;
        }
      }
      if (best?.pt.id) onSelect(best.pt.id);
    }
  }
  function onWheel(e: ReactWheelEvent<HTMLCanvasElement>) {
    e.preventDefault();
    setZoom((z) => Math.max(0.65, Math.min(2.2, z - e.deltaY * 0.001)));
  }

  return (
    <div className="obs-plot" style={{ position: "relative" }}>
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "440px", display: "block", cursor: "grab", touchAction: "none", background: "var(--qr-bg)" }}
        aria-label="Interactive three-dimensional landscape chart. Drag to rotate, scroll to zoom, or click a point to inspect."
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => { drag.current.active = false; setHoverInfo(null); }}
        onWheel={onWheel}
      />
      <div className="obs-toolbar" style={{ padding: "6px 10px", margin: 0, justifyContent: "space-between", borderTop: "1px solid var(--border)" }}>
        <small className="plat-muted">Drag to rotate · Scroll or use controls to zoom · Click any point to inspect</small>
        <div style={{ display: "flex", gap: "6px" }}>
          <button type="button" onClick={() => setZoom((z) => Math.min(2.2, z + 0.15))}>+</button>
          <button type="button" onClick={() => setZoom((z) => Math.max(0.65, z - 0.15))}>−</button>
          <button type="button" onClick={() => { setAz(0.65); setEl(0.45); setZoom(1); }}>Reset view</button>
        </div>
      </div>
      {hoverInfo && (
        <div
          role="status"
          style={{
            position: "absolute",
            left: Math.min(Math.max(8, hoverInfo.x + 12), 420),
            top: Math.max(8, hoverInfo.y - 28),
            background: "var(--surface)",
            color: "var(--ink)",
            border: "1px solid var(--border-strong)",
            borderRadius: "var(--radius-1)",
            padding: "4px 8px",
            fontSize: "12px",
            pointerEvents: "none",
            boxShadow: "var(--shadow)",
          }}
        >
          {hoverInfo.label}
        </div>
      )}
    </div>
  );
}

function GridView({ run, view, choose, selected }: { run: Run; view: View; choose: (id: string) => void; selected: string }) {
  const pal = useThemePalette();
  const basins = new Map([...new Set(run.candidates.map((c) => c.basin_id).filter(Boolean))].map((id, i) => [id, i]));
  const steps = new Map(run.candidates.map((c) => [c.id, c]));
  const emin = Math.min(...run.candidates.map((c) => c.energy));
  const emax = Math.max(...run.candidates.map((c) => c.energy));
  const colours = [pal.accentSoft, pal.approveBg, pal.referBg, pal.rejectBg, pal.surface, pal.surface2, pal.accentSoft, pal.approveBg];
  const trajectory = new Set(run.trajectory);
  const rows = [...run.candidates].sort((a, b) => b.j - a.j || a.i - b.i);
  return (
    <div className="obs-grid-wrap">
      <p>{axisTitle(run.axes.y)} ↑</p>
      <div className="obs-grid" style={{ gridTemplateColumns: `repeat(${run.axes.x.values.length}, minmax(0, 1fr))` }}>
        {rows.map((c) => {
          const next = c.next_id ? steps.get(c.next_id) : undefined;
          const direction = next ? (next.i > c.i ? "→" : next.i < c.i ? "←" : next.j > c.j ? "↑" : "↓") : "·";
          const fill =
            view === "basins"
              ? colours[(basins.get(c.basin_id) ?? 0) % colours.length]
              : `color-mix(in srgb, var(--accent) ${Math.round(8 + 52 * (1 - (c.energy - emin) / (emax - emin || 1)))}%, var(--surface))`;
          return (
            <button
              className="obs-cell"
              type="button"
              key={c.id}
              id={`grid-${c.i}-${c.j}`}
              tabIndex={c.id === selected ? 0 : -1}
              onKeyDown={(e) => {
                const offset: Record<string, [number, number]> = {
                  ArrowLeft: [-1, 0],
                  ArrowRight: [1, 0],
                  ArrowUp: [0, 1],
                  ArrowDown: [0, -1],
                };
                const move = offset[e.key];
                if (!move) return;
                e.preventDefault();
                const nextCell = rows.find((r) => r.i === c.i + move[0] && r.j === c.j + move[1]);
                if (nextCell) {
                  choose(nextCell.id);
                  document.getElementById(`grid-${nextCell.i}-${nextCell.j}`)?.focus();
                }
              }}
              data-infeasible={!c.feasible}
              data-path={trajectory.has(c.id)}
              data-selected={c.id === selected}
              style={{ backgroundColor: fill }}
              title={`(${c.i + 1},${c.j + 1}) P=${percent(c.probability)} E=${format(c.energy)}`}
              aria-label={`Grid point ${c.i + 1},${c.j + 1}: repayment ${percent(c.probability)}, energy ${format(c.energy)}`}
              onClick={() => choose(c.id)}
            >
              {view === "basins" ? direction : ""}
            </button>
          );
        })}
      </div>
      <p>{axisTitle(run.axes.x)} →</p>
    </div>
  );
}

export default function Observatory({
  enterprise,
  enterprises,
  onSelectEnterprise,
}: {
  enterprise?: number;
  enterprises?: Enterprise[];
  onSelectEnterprise?: (id: number) => void;
}) {
  const pal = useThemePalette();
  const demoStatus = useDemoStatus();
  const readOnly = demoStatus.api === "offline" || demoStatus.readOnly;
  const base = enterprise ? `/enterprises/${enterprise}` : "";
  const assess = useResource<Assessment[]>(enterprise ? `${base}/assessments` : null);
  const histories = useResource<RunSummary[]>(enterprise ? `${base}/optimisations` : null);
  const hasAssessments = Boolean(assess.data?.length);
  const useSamples = !enterprise || (assess.data !== undefined && !hasAssessments);
  const samples = useResource<SampleProfile[]>(useSamples ? "/samples" : null);
  const autoRan = useRef(false);
  const [run, setRun] = useState<Run>();
  const [selection, select] = useState("");
  const [view, setView] = useState<View>("energy");
  const [onlyFeasible, setFeasible] = useState(true);
  const [step, setStep] = useState(0);
  const [playing, play] = useState(false);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [space, setSpace] = useState<Space>();
  const points = useMemo(() => new Map((run?.candidates ?? []).map((c) => [c.id, c])), [run]);
  const selected = points.get(selection);

  useEffect(() => {
    if (enterprise || run || autoRan.current || !samples.data?.length) return;
    autoRan.current = true;
    const idx = samples.data.length > 2 ? 2 : 0;
    const sample = samples.data[idx];
    setBusy(true);
    call<Run>("/observatory/explore", "POST", {
      features: sample.features,
      name: `${sample.label} surface`,
      x: "transaction_frequency",
      y: "recharge_interval_cv",
      resolution: 15,
      budget: 0.8,
      max_changes: 2,
      weights: { probability: 4, cost: 0.08, sparsity: 0.005, feasibility: 1 },
      ranges: {},
    })
      .then((next) => restore(next))
      .catch((e) => setError((e as Error).message))
      .finally(() => setBusy(false));
  }, [enterprise, run, samples.data]);

  useEffect(() => {
    if (!playing || !run) return;
    if (step >= run.trajectory.length - 1) {
      play(false);
      return;
    }
    const timer = setTimeout(() => setStep(step + 1), 550);
    return () => clearTimeout(timer);
  }, [playing, run, step]);

  const listed = useMemo(() => run?.candidates.filter((c) => (view === "pareto" ? c.pareto : !onlyFeasible || c.feasible)) ?? [], [run, view, onlyFeasible]);
  function choose(id: string) {
    select(id);
    const index = listed.findIndex((c) => c.id === id);
    if (index < 0 && view !== "pareto" && run) {
      setFeasible(false);
      setPage(Math.floor(Math.max(run.candidates.findIndex((c) => c.id === id), 0) / 20));
    } else setPage(Math.floor(Math.max(index, 0) / 20));
  }
  function restore(next: Run) {
    setRun(next);
    select(next.baseline_id);
    setStep(next.trajectory.length - 1);
    play(false);
    setPage(0);
    setView("energy");
    setNote("");
  }
  async function load(id: string) {
    setBusy(true);
    setError("");
    try {
      restore(await call<Run>(`/optimisations/${id}`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function projectProfile() {
    const features = enterprise && hasAssessments
      ? (assess.data?.find((a) => a.id === run?.assessment_id) ?? assess.data?.[0])?.features
      : (run?.baseline ?? samples.data?.[0]?.features);
    if (!features) return;
    setBusy(true);
    setError("");
    try {
      setSpace(await call<Space>("/feature-space", "POST", features));
      setView("space");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function download() {
    if (!run) return;
    void downloadTextFile(`creditsetu-${run.id}.json`, JSON.stringify(run, null, 2), "application/json");
  }
  const profileField: Field = enterprise && hasAssessments
    ? {
        name: "assessment_id",
        label: "Saved assessment",
        options: (assess.data ?? []).map((row) => ({ value: row.id, label: `#${row.id} ${row.sample_label || "Assessment"} · ${percent(row.result.probability)}` })),
        initial: assess.data?.[0]?.id,
      }
    : {
        name: "sample_index",
        label: "Benchmark profile",
        options: (samples.data ?? []).map((s, idx) => ({ value: idx, label: s.label })),
        initial: samples.data && samples.data.length > 2 ? 2 : 0,
      };
  const fields: Field[] = [
    profileField,
    { name: "name", label: "Experiment name", initial: "Counterfactual landscape" },
    { name: "x", label: "Horizontal feature", options: featureOptions, initial: "transaction_frequency" },
    { name: "y", label: "Depth feature", options: featureOptions, initial: "recharge_interval_cv" },
    { name: "resolution", label: "Grid points per axis", type: "number", min: 5, max: 31, step: 1, initial: 15 },
    { name: "target", label: "Target probability (0–1, optional)", type: "number", min: 0, max: 1, optional: true },
    { name: "budget", label: "Effort budget (dimensionless)", type: "number", min: 0, max: 10, initial: 0.8 },
    { name: "max_changes", label: "Maximum changed features", type: "number", min: 1, max: 2, step: 1, initial: 2 },
    { name: "probability", label: "Probability shortfall weight", type: "number", min: 0, max: 100, initial: 4 },
    { name: "cost", label: "Intervention effort weight", type: "number", min: 0, max: 100, initial: 0.08 },
    { name: "sparsity", label: "Feature change weight", type: "number", min: 0, max: 100, initial: 0.005 },
    { name: "feasibility", label: "Violation weight", type: "number", min: 0, max: 100, initial: 1 },
    { name: "xmin", label: "Horizontal range minimum", type: "number", optional: true },
    { name: "xmax", label: "Horizontal range maximum", type: "number", optional: true },
    { name: "ymin", label: "Depth range minimum", type: "number", optional: true },
    { name: "ymax", label: "Depth range maximum", type: "number", optional: true },
  ];
  const viewOptions: [View, string][] = [
    ["energy", "3D energy"],
    ["response", "3D repayment response"],
    ["plane", "2D energy grid"],
    ["basins", "Basins & directions"],
    ["pareto", "Pareto trade-offs"],
    ["space", "Synthetic feature space"],
  ];

  return (
    <Page
      title="Credit optimisation observatory"
      description={
        readOnly
          ? "Explore saved assessment profiles using temporary grid evaluations. Results can be exported but are not saved."
          : "Explore the stored model's responses and compare feasible changes under explicit objectives. Each run saves its profile, settings and samples."
      }
    >
      <div className="obs-layout">
        <Panel title={enterprise ? "Create an experiment" : "Explore the model surface"}>
          {enterprise && enterprises && enterprises.length > 1 && onSelectEnterprise ? (
            <EnterpriseCombobox enterprises={enterprises} value={enterprise} onChange={onSelectEnterprise} />
          ) : null}
          <Status busy={enterprise && !useSamples ? assess.busy : samples.busy} error={enterprise && !useSamples ? assess.error : samples.error} />
          {(enterprise && hasAssessments ? assess.data?.length : samples.data?.length) ? (
            <Editor
              key={enterprise && hasAssessments ? enterprise : "benchmark"}
              fields={fields}
              reset={false}
              button={enterprise && hasAssessments && !readOnly ? "Evaluate and save grid" : "Evaluate grid"}
              submit={async (values) => {
                const {
                  probability,
                  cost,
                  sparsity,
                  feasibility,
                  xmin,
                  xmax,
                  ymin,
                  ymax,
                  sample_index,
                  assessment_id,
                  ...configuration
                } = values;

                const ranges: Record<string, { min: unknown; max: unknown }> = {};

                for (const [axis, min, max] of [
                  [configuration.x, xmin, xmax],
                  [configuration.y, ymin, ymax],
                ]) {
                if (min === undefined && max === undefined) continue;

                if (min === undefined || max === undefined) {
                  throw Error("Enter both limits for each custom range.");
                }

                ranges[String(axis)] = { min, max };
             }

             const weights = { probability, cost, sparsity, feasibility };

             if (enterprise && hasAssessments) {
               if (demoStatus.api !== "online" && !demoStatus.fixtures) {
                 throw Error("Connect to the CreditSetu server before evaluating the grid.");
               }

               const selectedId = assessment_id === undefined
               ? assess.data?.[0]?.id
               : Number(assessment_id);

               const selectedAssessment = assess.data?.find(
               (a) => a.id === selectedId
             );

             if (!selectedAssessment) {
              throw Error("Select a valid saved assessment.");
             }

             if (readOnly) {
             // Public demo or offline demo fixtures: evaluate without saving.
      restore(await call<Run>("/observatory/explore", "POST", {
        ...configuration,
        features: selectedAssessment.features,
        ranges,
        weights,
         }));
           } else {
         // Writable mode: save the experiment.
            restore(await call<Run>(`${base}/optimisations`, "POST", {
            ...configuration,
            assessment_id: selectedAssessment.id,
              ranges,
               weights,
             }));

            histories.reload();
             }
           } else {
              if (demoStatus.api !== "online" && !demoStatus.fixtures) {
               throw Error("Connect to the CreditSetu server before evaluating the grid.");
                   }

           const chosen = samples.data?.[Number(sample_index)] ?? samples.data?.[0];

               if (!chosen) {
                throw Error("Select a benchmark profile.");
             }

                 restore(await call<Run>("/observatory/explore", "POST", {
               ...configuration,
             features: chosen.features,
              ranges,
              weights,
           }));
             }
             }}
            />
          ) : (
            !(enterprise && !useSamples ? assess.busy : samples.busy) && <p className="plat-empty">{enterprise ? "Save a credit assessment for this enterprise before starting an experiment." : "No sample profiles available."}</p>
          )}
          <p className="obs-annotation">Energy combines squared probability shortfall, normalised effort, fraction of actionable features changed and a count of constraint violations.</p>
        </Panel>
        <div className="obs-workspace">
          <Panel title={enterprise ? "Experiment records" : "Benchmark exploration"}>
            {enterprise && <Status busy={histories.busy} error={histories.error} />}
            <div className="obs-toolbar">
              {enterprise && (
                <Select label="Load a saved run" value={run?.id ?? ""} onChange={(e) => { if (e.target.value) void load(e.target.value); }}
                  options={[{ value: "", label: "Select…" }, ...(histories.data ?? []).map((r) => ({ value: String(r.id), label: `${r.name} · ${percent(r.target)} target` }))]} />
              )}
              {run && <Button variant="secondary" onClick={download}>Export samples</Button>}
              <Button variant="secondary" disabled={busy || (enterprise && hasAssessments ? !assess.data?.length : !samples.data?.length)} onClick={() => { void projectProfile(); }}>Synthetic feature space</Button>
            </div>
            <Status busy={busy} error={error} />
          </Panel>
          {(run || space) && (
            <Panel title={view === "space" ? "Synthetic applicant feature space" : run?.name}>
              <div className="obs-toolbar">
                {viewOptions.map(([key, label]) => (
                  <Button
                    key={key}
                    size="sm"
                    variant={view === key ? "primary" : "secondary"}
                    aria-pressed={view === key}
                    disabled={key !== "space" && !run}
                    onClick={() => {
                      if (key === "space" && !space) {
                        void projectProfile();
                      } else {
                        setView(key);
                        setPage(0);
                      }
                    }}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              {run && view !== "space" && (
                <p className="obs-annotation">
                  {run.candidates.length} evaluated points · {percent(run.baseline_probability)} original estimate · {percent(run.target)} target · {percent(run.threshold)} frozen approval threshold
                </p>
              )}
              {view === "space" && space && (
                <p className="obs-annotation">
                  {space.points.length} synthetic profiles, seed {space.seed}. {percent(space.explained_variance_ratio.reduce((a, b) => a + b, 0))} of standardized variance shown.{" "}
                  {space.profile.low_support ? "The selected profile has low local support. " : ""}{space.interpretation}
                </p>
              )}
              {run && (view === "plane" || view === "basins") ? (
                <GridView run={run} view={view} selected={selection} choose={choose} />
              ) : (
                <Canvas3DPlot run={run} space={space} view={view} points={points} selected={selection} step={step} pal={pal} onSelect={choose} />
              )}
              {run && view !== "space" && (
                <>
                  <div className="obs-toolbar">
                    <Button variant="secondary" disabled={run.trajectory.length < 2} onClick={() => { if (step >= run.trajectory.length - 1) setStep(0); play(!playing); }}>
                      {playing ? "Pause search path" : "Play search path"}
                    </Button>
                    <Slider label="Accepted step" valueText={`${step + 1} of ${run.trajectory.length}`} min={0} max={Math.max(0, run.trajectory.length - 1)}
                      value={step} onChange={(e) => { play(false); setStep(+e.target.value); }} />
                    <span>Path energy {format(points.get(run.trajectory[step])?.energy ?? 0)}</span>
                  </div>
                  <p className="obs-annotation" role="status">{pathNote(run, points)}</p>
                  <p className="obs-annotation">{run.interpretation} Each sample uses the calibrated model.</p>
                  <p className="obs-annotation">Model {run.model_version} · Objective {run.objective_version}</p>
                </>
              )}
            </Panel>
          )}
        </div>
      </div>
      {run && view !== "space" && (
        <div className="obs-results">
          <Panel title="Evaluated candidates">
            <Checkbox label="Show feasible only" checked={onlyFeasible} onChange={(e) => { setFeasible(e.target.checked); setPage(0); }} />
            <GridTable caption="Evaluated candidates" headers={["Grid point", "P(repay)", "Effort", "Energy", "Status"]} numeric={[1, 2, 3]}
              rows={listed.slice(page * 20, page * 20 + 20).map((c) => ({ key: c.id, highlight: selection === c.id, cells: [
                <Button key="g" size="sm" variant="ghost" onClick={() => choose(c.id)} aria-pressed={c.id === selection}>{c.i + 1}, {c.j + 1}</Button>,
                percent(c.probability), format(c.cost), format(c.energy),
                c.feasible ? (c.pareto ? "Pareto" : "Feasible") : "Infeasible",
              ] }))} />
            <div className="obs-toolbar">
              <Button size="sm" variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
              <span>{listed.length ? `${page * 20 + 1}–${Math.min(page * 20 + 20, listed.length)} of ${listed.length}` : "No points"}</span>
              <Button size="sm" variant="secondary" disabled={(page + 1) * 20 >= listed.length} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          </Panel>
          <Panel title="Candidate details">
            {selected && (
              <>
                <p><strong>{percent(selected.probability)}</strong> repayment estimate · {format(selected.improvement * 100)} percentage point change</p>
                <dl className="obs-details">
                  <dt>{axisTitle(run.axes.x)}</dt><dd>{format(selected.features[run.axes.x.feature])}</dd>
                  <dt>{axisTitle(run.axes.y)}</dt><dd>{format(selected.features[run.axes.y.feature])}</dd>
                  <dt>Features changed</dt><dd>{selected.changed_count}</dd>
                  <dt>Effort</dt><dd>{format(selected.cost)}</dd>
                  <dt>Energy</dt><dd>{format(selected.energy)}</dd>
                </dl>
                {selected.basin_id && <p>Local minimum at grid point {(points.get(selected.basin_id)?.i ?? 0) + 1}, {(points.get(selected.basin_id)?.j ?? 0) + 1}.</p>}
                {!!selected.violations.length && <ul>{selected.violations.map((t) => <li key={t}>{t}</li>)}</ul>}
                {Boolean(enterprise) && selected.feasible && selected.meets_target && selected.changed_count > 0 && (
                  <Editor
                    key={selected.id}
                    fields={[{ name: "title", label: "Improvement plan title", initial: "Model improvement scenario" }]}
                    button="Save as improvement plan"
                    submit={async (v) => {
                      await call(`/optimisations/${run.id}/plans`, "POST", { candidate_id: selected.id, title: v.title });
                      setNote("Plan saved. Track it in Share links & plans.");
                    }}
                  />
                )}
                {note && <p role="status">{note}</p>}
              </>
            )}
          </Panel>
        </div>
      )}
    </Page>
  );
}
