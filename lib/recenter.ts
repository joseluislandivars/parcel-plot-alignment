import { fitV3, withRowCol } from "@/lib/v3";
import {
  ALLEY_WARN_M,
  CLAMP_WARN_FRACTION,
  SHIFT_WARN_M,
  type ChmMethod,
  type Grid,
  type Params,
  type Plot,
  type PlotShift,
  type WarningCode,
} from "@/lib/types";

type Rgb = [Uint8Array, Uint8Array, Uint8Array];

export type RecenterOutput = {
  shifts: PlotShift[];
  method: ChmMethod;
  alleyMedian: number;
  canopyMedian: number;
  warnings: WarningCode[];
};

export function recenterField(input: {
  plots: Plot[];
  rgb: Rgb;
  spectral?: { nir: Float32Array; red: Float32Array; rededge: Float32Array | null } | null;
  dsm: Float32Array;
  chm?: Float32Array | null;
  dtm: Float32Array | null;
  grid: Grid;
  params: Params;
  metrePerUnit: number;
  rowFilter: Set<number> | null;
  protect?: boolean;
  onProgress?: (pct: number, label: string) => void;
  onPlot?: (done: number, total: number) => void;
}): RecenterOutput {
  const progress = input.onProgress ?? (() => {});
  progress(62, "Building canopy height");
  progress(74, "Building the plant feature");
  progress(84, "Fitting each row");
  const fitted = fitV3({
    plots: withRowCol(input.plots),
    rgb: input.rgb,
    spectral: input.spectral,
    dsm: input.dsm,
    chm: input.chm,
    dtm: input.dtm,
    grid: input.grid,
    params: input.params,
    rowFilter: input.rowFilter,
    metrePerUnit: input.metrePerUnit,
    protect: input.protect,
    onPlot: (done, total) => {
      input.onPlot?.(done, total);
      progress(84 + (9 * done) / Math.max(1, total), "Fitting each row");
    },
  });
  progress(93, "Fitting plot edges");
  const warnings = runWarnings(fitted.shifts, fitted.alleyMedian);
  if (input.protect !== false) progress(100, "Done");
  return { shifts: fitted.shifts, method: fitted.method, alleyMedian: fitted.alleyMedian, canopyMedian: fitted.canopyMedian, warnings };
}

export function runWarnings(shifts: PlotShift[], alleyMedian: number): WarningCode[] {
  const warnings: WarningCode[] = [];
  if (Number.isFinite(alleyMedian) && alleyMedian > ALLEY_WARN_M) warnings.push({ code: "alley", h: alleyMedian });
  const values = shifts.filter((shift) => shift.flag !== "skipped").map((shift) => shift.shiftM).sort((a, b) => a - b);
  const mid = quantile(values, 0.5);
  if (Number.isFinite(mid) && mid > SHIFT_WARN_M) warnings.push({ code: "shift", m: mid });
  const total = shifts.filter((shift) => shift.flag !== "skipped").length;
  const clamped = shifts.filter((shift) => shift.flag.includes("clamped")).length;
  if (total > 0 && clamped / total > CLAMP_WARN_FRACTION) warnings.push({ code: "clamps", n: clamped, total });
  return warnings;
}

export function summaryStats(shifts: PlotShift[]) {
  const used = shifts.filter((shift) => shift.flag !== "skipped");
  const values = used.map((shift) => shift.shiftM).sort((a, b) => a - b);
  const flags: Record<string, number> = {};
  for (const shift of shifts) {
    const parts = shift.flag.split(";").map((part) => part.trim()).filter(Boolean);
    for (const flag of parts.length ? parts : ["ok"]) flags[flag] = (flags[flag] ?? 0) + 1;
  }
  return { plots: shifts.length, median: quantile(values, 0.5), p95: quantile(values, 0.95), max: values.length ? values[values.length - 1] : 0, flags };
}

function quantile(sorted: number[], q: number) {
  if (!sorted.length) return NaN;
  const index = (sorted.length - 1) * q;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  return sorted[lo] * (1 - (index - lo)) + sorted[hi] * (index - lo);
}
