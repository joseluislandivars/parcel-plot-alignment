import { describe, expect, it } from "vitest";
import { centroid, pointInPlot } from "@/lib/geometry";
import { recenterField } from "@/lib/recenter";
import { correlateShift, phaseShift } from "@/lib/signal";
import { DEFAULT_PARAMS, type Grid, type Plot } from "@/lib/types";

function rect(id: string, x: number, y: number, w: number, h: number): Plot {
  return {
    id,
    rings: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]],
  };
}

describe("alignment primitives", () => {
  it("finds a template shift in pixels", () => {
    const w = 64;
    const h = 48;
    const feature = new Float32Array(w * h);
    const template = new Float32Array(w * h);
    for (let y = 12; y < 24; y++) {
      for (let x = 10; x < 22; x++) template[y * w + x] = 1;
    }
    for (let y = 12 - 2; y < 24 - 2; y++) {
      for (let x = 10 + 4; x < 22 + 4; x++) feature[y * w + x] = 1;
    }
    const shift = correlateShift(feature, template, w, h, 8);
    expect(shift.dx).toBeGreaterThan(3.2);
    expect(shift.dx).toBeLessThan(4.8);
    expect(shift.dy).toBeGreaterThan(-2.8);
    expect(shift.dy).toBeLessThan(-1.2);
  });

  it("finds a phase shift that samples the moving raster onto the fixed one", () => {
    const w = 96;
    const h = 80;
    const fixed = new Float32Array(w * h);
    const moving = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const bump = Math.exp(-((x - 30) ** 2 + (y - 24) ** 2) / 18);
        fixed[y * w + x] = bump;
        const sx = x - 4;
        const sy = y - 3;
        moving[y * w + x] = sx >= 0 && sy >= 0 ? Math.exp(-((sx - 30) ** 2 + (sy - 24) ** 2) / 18) : 0;
      }
    }
    const shift = phaseShift(fixed, moving, w, h);
    expect(Math.abs(shift.dx + 4)).toBeLessThan(0.6);
    expect(Math.abs(shift.dy + 3)).toBeLessThan(0.6);
  });
});

describe("plot re-centering", () => {
  it("recovers a known row shift from DSM, DTM, and RGB", () => {
    const truth = { dx: 0.28, dy: -0.12 };
    const scene = synthetic(truth, true);
    const result = recenterField({
      plots: scene.plots,
      rgb: scene.rgb,
      dsm: scene.dsm,
      dtm: scene.dtm,
      grid: scene.grid,
      params: { ...DEFAULT_PARAMS, res: scene.grid.res },
      metrePerUnit: 1,
      rowFilter: null,
    });
    // Plant edges dominate the gradient tiles, so the script's residual gate falls back to the 3 m window.
    expect(result.method).toBe("rolling");
    const dx = median(result.shifts.map((shift) => shift.dx));
    const dy = median(result.shifts.map((shift) => shift.dy));
    expect(Math.abs(dx - truth.dx)).toBeLessThan(0.08);
    expect(Math.abs(dy - truth.dy)).toBeLessThan(0.08);
    for (const shift of result.shifts) expect(shift.flag).toBe("ok");
  });

  it("keeps an already aligned edge row away from stronger neighboring canopy", () => {
    const scene = synthetic({ dx: 0, dy: 0 }, false);
    for (let y = 0; y < scene.grid.height; y++) for (let x = 0; x < scene.grid.width; x++) {
      const worldX = scene.grid.originX + (x + 0.5) * scene.grid.res;
      const worldY = scene.grid.originY - (y + 0.5) * scene.grid.res;
      if (scene.plots.slice(4, 8).some((plot) => pointInPlot(worldX, worldY, plot))) scene.dsm[y * scene.grid.width + x] += 0.8;
    }
    const result = recenterField({ plots: scene.plots, rgb: scene.rgb, dsm: scene.dsm, dtm: null, grid: scene.grid, params: { ...DEFAULT_PARAMS, res: scene.grid.res, search: 2.5 }, metrePerUnit: 1, rowFilter: null });
    const edge = scene.plots.slice(8, 12).map((plot) => result.shifts.find((shift) => shift.id === plot.id)!);
    expect(edge.every((shift) => Math.abs(shift.dy) <= DEFAULT_PARAMS.clampV + 1e-9)).toBe(true);
    expect(median(edge.map((shift) => Math.abs(shift.dy)))).toBeLessThan(0.05);
    for (const plot of scene.plots) for (const other of scene.plots) {
      if (plot.id >= other.id) continue;
      const a = result.shifts.find((s) => s.id === plot.id)!, b = result.shifts.find((s) => s.id === other.id)!;
      const ar = plot.rings[0], br = other.rings[0];
      const overlapX = Math.min(ar[2][0] + a.dx, br[2][0] + b.dx) - Math.max(ar[0][0] + a.dx, br[0][0] + b.dx);
      const overlapY = Math.min(ar[2][1] + a.dy, br[2][1] + b.dy) - Math.max(ar[0][1] + a.dy, br[0][1] + b.dy);
      expect(overlapX <= 0 || overlapY <= 0).toBe(true);
    }
  });

  it("keeps an already aligned edge column away from stronger neighboring canopy", () => {
    const scene = synthetic({ dx: 0, dy: 0 }, false);
    for (let y = 0; y < scene.grid.height; y++) for (let x = 0; x < scene.grid.width; x++) {
      const worldX = scene.grid.originX + (x + 0.5) * scene.grid.res;
      const worldY = scene.grid.originY - (y + 0.5) * scene.grid.res;
      if ([1, 5, 9].some((i) => pointInPlot(worldX, worldY, scene.plots[i]))) scene.dsm[y * scene.grid.width + x] += 0.8;
    }
    const result = recenterField({ plots: scene.plots, rgb: scene.rgb, dsm: scene.dsm, dtm: null, grid: scene.grid, params: { ...DEFAULT_PARAMS, res: scene.grid.res, search: 2.5 }, metrePerUnit: 1, rowFilter: null });
    const edge = [0, 4, 8].map((i) => result.shifts.find((shift) => shift.id === scene.plots[i].id)!);
    expect(edge.every((shift) => Math.abs(shift.dx) <= DEFAULT_PARAMS.clampU + 1e-9)).toBe(true);
  });

  it("uses a supplied CHM and falls back when it is absent", () => {
    const scene = synthetic({ dx: 0, dy: 0 }, false);
    const input = { plots: scene.plots, rgb: scene.rgb, dsm: scene.dsm, dtm: null, grid: scene.grid, params: { ...DEFAULT_PARAMS, res: scene.grid.res }, metrePerUnit: 1, rowFilter: null };
    const chm = Float32Array.from(scene.dsm, (value) => value - 100);
    expect(recenterField({ ...input, chm }).method).toBe("chm");
    expect(recenterField({ ...input, chm: null }).method).toBe("rolling");
  });

  it("recovers the shift from a rolling canopy height when there is no DTM", () => {
    const truth = { dx: -0.22, dy: 0.16 };
    const scene = synthetic(truth, false);
    const result = recenterField({
      plots: scene.plots,
      rgb: scene.rgb,
      dsm: scene.dsm,
      dtm: null,
      grid: scene.grid,
      params: { ...DEFAULT_PARAMS, res: scene.grid.res },
      metrePerUnit: 1,
      rowFilter: null,
    });
    expect(result.method).toBe("rolling");
    const dx = median(result.shifts.map((shift) => shift.dx));
    const dy = median(result.shifts.map((shift) => shift.dy));
    expect(Math.abs(dx - truth.dx)).toBeLessThan(0.08);
    expect(Math.abs(dy - truth.dy)).toBeLessThan(0.08);
    for (const shift of result.shifts) expect(shift.flag).toBe("ok");
  });
});

function median(values: number[]) {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function synthetic(truth: { dx: number; dy: number }, withDtm: boolean) {
  const x0 = 500000;
  const y0 = 3300000;
  const plotW = 3;
  const plotH = 1.5;
  const gapX = 0.6;
  const gapY = 0.8;
  const plots: Plot[] = [];
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 4; col++) {
      plots.push(rect(`${row + 1}-${col + 1}`, x0 + col * (plotW + gapX), y0 + row * (plotH + gapY), plotW, plotH));
    }
  }
  const res = 0.05;
  const margin = 2.9;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const plot of plots) {
    for (const [x, y] of plot.rings[0]) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  const originX = Math.floor((minX - margin) / res) * res;
  const originY = Math.ceil((maxY + margin) / res) * res;
  const width = Math.ceil((maxX + margin - originX) / res);
  const height = Math.ceil((originY - (minY - margin)) / res);
  const grid: Grid = { originX, originY, res, width, height };
  const n = width * height;
  const dsm = new Float32Array(n);
  const dtm = new Float32Array(n);
  const red = new Uint8Array(n);
  const green = new Uint8Array(n);
  const blue = new Uint8Array(n);
  const ground = (x: number, y: number) =>
    15 + 0.0015 * (x - x0) - 0.001 * (y - y0) + 0.35 * Math.sin((x - x0) * 1.7) * Math.cos((y - y0) * 1.3);
  for (let row = 0; row < height; row++) {
    const y = originY - (row + 0.5) * res;
    for (let col = 0; col < width; col++) {
      const x = originX + (col + 0.5) * res;
      const plant = plots.some((plot) => pointInPlot(x - truth.dx, y - truth.dy, plot));
      const i = row * width + col;
      dsm[i] = ground(x, y) + (plant ? 0.75 : 0);
      dtm[i] = ground(x - 0.2, y + 0.15) + 0.35;
      red[i] = plant ? 46 : 150;
      green[i] = plant ? 132 : 112;
      blue[i] = plant ? 48 : 74;
    }
  }
  void centroid;
  return { plots, grid, dsm, dtm: withDtm ? dtm : null, rgb: [red, green, blue] as [Uint8Array, Uint8Array, Uint8Array] };
}
