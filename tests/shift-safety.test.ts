import { describe, expect, it } from "vitest";
import { protectPlotShifts } from "@/lib/shift-safety";
import { DEFAULT_PARAMS, type Plot, type PlotShift } from "@/lib/types";

const plots: Plot[] = Array.from({ length: 9 }, (_, i) => {
  const row = Math.floor(i / 3) + 1, col = i % 3 + 1;
  const x = col * 3.6, y = (3 - row) * 2.3;
  return { id: `${row}-${col}`, row, col, rings: [[[x,y],[x+3,y],[x+3,y+1.5],[x,y+1.5],[x,y]]] };
});
const shifts = (fn: (p: Plot) => [number, number]): PlotShift[] => plots.map((p) => { const [dx,dy] = fn(p); return { id:p.id, row:p.row!, dx, dy, shiftM:Math.hypot(dx,dy), flag:"ok" }; });

describe("plot shift safety", () => {
  it("keeps the top row from being moved onto the second row", () => {
    const result = protectPlotShifts(plots, shifts((p) => [0, p.row === 1 ? -2.3 : 0]), DEFAULT_PARAMS);
    expect(result.filter((s) => s.row === 1).every((s) => s.dy >= -0.3 - 1e-9)).toBe(true);
    for (const a of plots) for (const b of plots) {
      if (a.id >= b.id) continue;
      const sa = result.find((s) => s.id === a.id)!, sb = result.find((s) => s.id === b.id)!;
      const ra = a.rings[0], rb = b.rings[0];
      const x = Math.min(ra[2][0]+sa.dx,rb[2][0]+sb.dx) - Math.max(ra[0][0]+sa.dx,rb[0][0]+sb.dx);
      const y = Math.min(ra[2][1]+sa.dy,rb[2][1]+sb.dy) - Math.max(ra[0][1]+sa.dy,rb[0][1]+sb.dy);
      expect(x <= 0 || y <= 0).toBe(true);
    }
  });
  it("caps movement to a fraction of a narrow inter-row gap", () => {
    const closePlots = plots.map((p) => ({ ...p, rings: p.rings.map((ring) => ring.map(([x, y]) => [x, y - (3 - (p.row ?? 0)) * 0.7])) }));
    const proposed = closePlots.filter((p) => p.row === 1).map((p) => ({ id:p.id, row:1, dx:0, dy:-0.25, shiftM:0.25, flag:"ok" }));
    const result = protectPlotShifts(closePlots, proposed, DEFAULT_PARAMS);
    expect(result.every((s) => Math.abs(s.dy) <= 0.045 + 1e-9)).toBe(true);
  });
  it("caps across-row shifts for rotated fields", () => {
    const angle = Math.PI / 4, c = Math.cos(angle), t = Math.sin(angle);
    const rotated = plots.map((p) => ({ ...p, rings: p.rings.map((ring) => ring.map(([x,y]) => [x*c-y*t,x*t+y*c])) }));
    const input = rotated.filter((p) => p.row === 1).map((p) => ({ id:p.id, row:1, dx:2.3*t, dy:-2.3*c, shiftM:2.3, flag:"ok" }));
    const result = protectPlotShifts(rotated, input, DEFAULT_PARAMS);
    for (const shift of result) expect(Math.abs(-shift.dx*t + shift.dy*c)).toBeLessThanOrEqual(0.3 + 1e-9);
  });
  it("brings an across-row outlier back to its row median", () => {
    const result = protectPlotShifts(plots, shifts((p) => [0, p.row === 1 && p.col === 3 ? 0.29 : 0.04]), DEFAULT_PARAMS);
    expect(result.find((s) => s.id === "1-3")!.dy).toBeCloseTo(0.04);
    expect(result.find((s) => s.id === "1-3")!.flag).toContain("v_nb_outlier");
  });
  it("rejects adjusted boxes that collide even when neither reaches the other's original box", () => {
    const input = shifts((p) => [p.id === "2-1" ? 0.5 : p.id === "2-2" ? -0.5 : 0, 0]);
    const result = protectPlotShifts(plots, input, DEFAULT_PARAMS);
    const a = result.find((s) => s.id === "2-1")!, b = result.find((s) => s.id === "2-2")!;
    expect(3.6 + b.dx - (3 + a.dx)).toBeGreaterThanOrEqual(-1e-8);
  });
  it("applies metre limits in feet and reports shift length in metres", () => {
    const selected = shifts((p) => [0, p.id === "1-1" ? -1.5 : 0]).filter((s) => s.id === "1-1");
    const result = protectPlotShifts(plots, selected, DEFAULT_PARAMS, 0.3048);
    expect(Math.abs(result[0].dy) * 0.3048).toBeLessThanOrEqual(0.3);
    expect(result[0].shiftM).toBeCloseTo(Math.abs(result[0].dy) * 0.3048);
  });
  it("rejects movement into an unselected neighbor's original box", () => {
    const selected = shifts((p) => [p.id === "1-1" ? 3.6 : 0, 0]).filter((s) => s.id === "1-1");
    const result = protectPlotShifts(plots, selected, DEFAULT_PARAMS);
    expect(result[0].dx).toBe(0);
    expect(result[0].dy).toBe(0);
  });
});
