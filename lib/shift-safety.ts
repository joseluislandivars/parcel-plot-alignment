import { centroid } from "@/lib/geometry";
import type { Params, Plot, PlotShift } from "@/lib/types";

type Axis = { ux: number; uy: number; vx: number; vy: number };
type Box = { minU: number; maxU: number; minV: number; maxV: number };

function axes(plot: Plot): Axis {
  let dx = 1, dy = 0, longest = 0;
  const ring = plot.rings[0];
  for (let i = 1; i < ring.length; i++) {
    const x = ring[i][0] - ring[i - 1][0], y = ring[i][1] - ring[i - 1][1];
    const length = Math.hypot(x, y);
    if (length > longest) { dx = x / length; dy = y / length; longest = length; }
  }
  if (dx < 0 || (dx === 0 && dy < 0)) { dx = -dx; dy = -dy; }
  return { ux: dx, uy: dy, vx: -dy, vy: dx };
}

function box(plot: Plot, axis: Axis, dx = 0, dy = 0): Box {
  const result = { minU: Infinity, maxU: -Infinity, minV: Infinity, maxV: -Infinity };
  for (const [x, y] of plot.rings[0]) {
    const u = (x + dx) * axis.ux + (y + dy) * axis.uy;
    const v = (x + dx) * axis.vx + (y + dy) * axis.vy;
    result.minU = Math.min(result.minU, u); result.maxU = Math.max(result.maxU, u);
    result.minV = Math.min(result.minV, v); result.maxV = Math.max(result.maxV, v);
  }
  return result;
}

function area(b: Box) { return Math.max(0, b.maxU - b.minU) * Math.max(0, b.maxV - b.minV); }
function overlap(a: Box, b: Box) {
  return Math.max(0, Math.min(a.maxU, b.maxU) - Math.max(a.minU, b.minU)) * Math.max(0, Math.min(a.maxV, b.maxV) - Math.max(a.minV, b.minV));
}
function flag(shift: PlotShift, code: string) {
  const flags = shift.flag === "ok" || !shift.flag ? [] : shift.flag.split(";");
  if (!flags.includes(code)) flags.push(code);
  shift.flag = flags.join(";");
}
function median(values: number[]) {
  const sorted = values.slice().sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

/** Per-direction limits in CRS units. Keep at least 55% of each original inter-row gap. */
export function acrossLimits(plot: Plot, allPlots: Plot[], clamp: number): { axis: Axis; negative: number; positive: number } {
  const axis = axes(plot), own = box(plot, axis);
  const center = centroid(plot);
  const centerV = center.x * axis.vx + center.y * axis.vy;
  let negative = clamp, positive = clamp;
  for (const other of allPlots) {
    if (other.id === plot.id || other.row === plot.row) continue;
    const b = box(other, axis);
    if (Math.min(own.maxU, b.maxU) <= Math.max(own.minU, b.minU)) continue;
    const otherCenter = centroid(other);
    const otherV = otherCenter.x * axis.vx + otherCenter.y * axis.vy;
    if (otherV > centerV) positive = Math.min(positive, Math.max(0, b.minV - own.maxV) * 0.45);
    else negative = Math.min(negative, Math.max(0, own.minV - b.maxV) * 0.45);
  }
  return { axis, negative, positive };
}

/** Apply constraints to total shifts, including the row-level search, in source CRS units. */
export function protectPlotShifts(plots: Plot[], proposed: PlotShift[], params: Pick<Params, "clampV" | "nbTol">, metresPerUnit = 1): PlotShift[] {
  const shifts = proposed.map((shift) => ({ ...shift }));
  const byId = new Map(shifts.map((shift) => [shift.id, shift]));
  const plotById = new Map(plots.map((plot) => [plot.id, plot]));
  const setAcross = (s: PlotShift, axis: Axis, value: number) => {
    const before = s.dx * axis.vx + s.dy * axis.vy;
    s.dx += (value - before) * axis.vx; s.dy += (value - before) * axis.vy;
  };
  for (const shift of shifts) {
    const plot = plotById.get(shift.id); if (!plot) continue;
    const { axis, negative, positive } = acrossLimits(plot, plots, params.clampV / metresPerUnit);
    const v = shift.dx * axis.vx + shift.dy * axis.vy;
    const limited = Math.max(-negative, Math.min(positive, v));
    if (Math.abs(v - limited) > 1e-10) { setAcross(shift, axis, limited); flag(shift, "v_clamped"); }
  }
  const rows = new Map<number, PlotShift[]>();
  for (const shift of shifts) rows.set(shift.row, [...(rows.get(shift.row) ?? []), shift]);
  for (const group of rows.values()) {
    const first = plotById.get(group[0].id); if (!first || group.length < 2) continue;
    const axis = axes(first);
    const middle = median(group.map((s) => s.dx * axis.vx + s.dy * axis.vy));
    for (const shift of group) {
      const value = shift.dx * axis.vx + shift.dy * axis.vy;
      if (Math.abs(value - middle) > params.nbTol / metresPerUnit) { setAcross(shift, axis, middle); flag(shift, "v_nb_outlier"); }
    }
  }
  // A row median can exceed an individual plot's safe gap; enforce its own limit again.
  for (const shift of shifts) {
    const plot = plotById.get(shift.id); if (!plot) continue;
    const { axis, negative, positive } = acrossLimits(plot, plots, params.clampV / metresPerUnit);
    const value = shift.dx * axis.vx + shift.dy * axis.vy;
    const limited = Math.max(-negative, Math.min(positive, value));
    if (Math.abs(value - limited) > 1e-10) { setAcross(shift, axis, limited); flag(shift, "v_clamped"); }
  }
  // Reject a move that creates box overlap beyond a numerical tolerance.
  // Restart after a rejection because restoring an original can affect another proposal.
  let changed = true;
  while (changed) {
    changed = false;
    for (const shift of shifts) {
      if (shift.dx === 0 && shift.dy === 0) continue;
      const plot = plotById.get(shift.id); if (!plot) continue;
      const axis = axes(plot), original = box(plot, axis), moved = box(plot, axis, shift.dx, shift.dy);
      for (const other of plots) {
        if (other.id === plot.id) continue;
        const originalOther = box(other, axis), otherShift = byId.get(other.id);
        const adjustedOther = otherShift ? box(other, axis, otherShift.dx, otherShift.dy) : originalOther;
        const allowed = overlap(original, originalOther) + 1e-9 * Math.min(area(original), area(originalOther));
        if (overlap(moved, originalOther) > allowed || overlap(moved, adjustedOther) > allowed) {
          shift.dx = 0; shift.dy = 0; flag(shift, "v_clamped"); changed = true; break;
        }
      }
    }
  }
  // If a collision rejection or a tighter local gap breaks row consistency, restoring
  // the whole row is safer than reintroducing an overlap by forcing its previous median.
  for (const group of rows.values()) {
    const first = plotById.get(group[0].id); if (!first || group.length < 2) continue;
    const axis = axes(first);
    const middle = median(group.map((s) => s.dx * axis.vx + s.dy * axis.vy));
    if (group.some((s) => Math.abs(s.dx * axis.vx + s.dy * axis.vy - middle) > params.nbTol / metresPerUnit)) {
      for (const shift of group) { if (shift.dx || shift.dy) flag(shift, "v_nb_outlier"); shift.dx = 0; shift.dy = 0; }
    }
  }
  for (const shift of shifts) shift.shiftM = Math.hypot(shift.dx, shift.dy) * metresPerUnit;
  return shifts;
}
