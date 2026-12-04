import { parseBoundary, reprojectGeoJson, type BoundaryFile } from "@/lib/boundary";
import { assertLayers, parseRows } from "@/lib/checks";
import { orthoRequest, runChunk, sampleFieldRgb, type ChunkRequest, type ChunkResult } from "@/lib/chunk";
import { measureGrid } from "@/lib/grid";
export { makeGrid } from "@/lib/grid";
import { metresPerUnit } from "@/lib/crs";
import type { BandRoles } from "@/lib/bands";
import { readRasterInfo, type RasterInfo } from "@/lib/raster";
import { runWarnings } from "@/lib/recenter";
import { mapPlotJobs, plotWorkerCount } from "@/lib/plot-pool";
import { protectPlotShifts } from "@/lib/shift-safety";
import { ParcelError, type ChmMethod, type Grid, type Params, type PlotShift, type WarningCode } from "@/lib/types";
import { withRowCol } from "@/lib/v3";

export type RunInput = {
  boundaryName: string;
  boundary: ArrayBuffer;
  rgb: Blob;
  /** Multispectral orthomosaics only: which bands are red, green and blue. Found from the band names when omitted. */
  bands?: BandRoles | null;
  dsm: Blob;
  chm?: Blob | null;
  dtm?: Blob | null;
  params: Params;
};

export type RunResult = {
  boundary: BoundaryFile;
  shifts: PlotShift[];
  method: ChmMethod;
  warnings: WarningCode[];
  grid: Grid;
  preview: { width: number; height: number; rgb: Uint8Array };
};

function createPlotWorker() {
  return new Worker(new URL("../workers/plot.worker.ts", import.meta.url));
}

export async function runParcel(input: RunInput, onProgress?: (pct: number, label: string) => void): Promise<RunResult> {
  const progress = onProgress ?? (() => {});
  progress(4, "Opening the files");
  let boundary = await parseBoundary(input.boundaryName, input.boundary);
  const rows = parseRows(input.params.rows);
  progress(12, "Checking the layers");
  const rgbInfo = await readRasterInfo(input.rgb);
  boundary = reprojectGeoJson(boundary, rgbInfo.crs);
  const dsmInfo = await readRasterInfo(input.dsm);
  const dtmInfo = input.dtm ? await readRasterInfo(input.dtm) : null;
  const warnings = assertLayers(boundary.crs, rgbInfo, dsmInfo, dtmInfo, boundary.plots);
  if (input.chm) {
    const chmInfo = await readRasterInfo(input.chm);
    assertLayers(boundary.crs, rgbInfo, chmInfo, null, boundary.plots);
  }
  const ortho = await orthoRequest(input.rgb, input.bands ?? null);
  const plots = withRowCol(boundary.plots);
  const selected = rows ? plots.filter((plot) => rows.has(plot.row ?? 0)) : plots;
  if (rows && !selected.length) throw new ParcelError("None of those rows are in this boundary.");
  const scale = metresPerUnit(rgbInfo.crs.unit || "m");
  const margin = (input.params.search + 3) / scale;
  const frame = measureGrid(selected, input.params.res / scale, margin);
  const byRow = new Map<number, { y: number; plots: number }>();
  for (const plot of selected) {
    const row = plot.row ?? 1;
    const y = plot.rings[0].reduce((sum, point) => sum + point[1], 0) / Math.max(1, plot.rings[0].length);
    const entry = byRow.get(row) ?? { y: 0, plots: 0 };
    entry.y += y;
    entry.plots += 1;
    byRow.set(row, entry);
  }
  const jobs = [...byRow.entries()]
    .sort((a, b) => b[1].y / b[1].plots - a[1].y / a[1].plots)
    .map(([row, entry]) => ({
      plots: entry.plots,
      request: {
        rows: [row],
        plots,
        frame,
        rgb: input.rgb,
        multi: ortho.multi,
        bands: ortho.bands,
        dsm: input.dsm,
        chm: input.chm ?? null,
        dtm: input.dtm ?? null,
        params: input.params,
        metrePerUnit: scale,
      } satisfies ChunkRequest,
    }));
  progress(28, "Reading the orthomosaic");
  const chunks = await mapPlotJobs<ChunkRequest, ChunkResult>({
    jobs,
    createWorker: plotWorkerCount() > 1 ? createPlotWorker : null,
    onProgress: progress,
    run: (request, onPhase, onPlot) => runChunk(request, onPhase, (done) => onPlot(done)),
  });
  const proposed = new Map(chunks.flatMap((chunk) => chunk.shifts.map((shift) => [shift.id, shift] as const)));
  const ordered = selected.filter((plot) => proposed.has(plot.id)).map((plot) => proposed.get(plot.id)!);
  const shifts = protectPlotShifts(plots, ordered, input.params, scale);
  if (rows && shifts.every((shift) => shift.flag === "skipped")) throw new ParcelError("None of those rows are in this boundary.");
  const method = dominantMethod(chunks);
  const alley = median(chunks.map((chunk) => chunk.alleyMedian));
  progress(93, "Fitting plot edges");
  const scaleDown = Math.max(1, Math.ceil(Math.max(frame.width, frame.height) / 1400));
  const previewGrid: Grid = {
    originX: frame.originX,
    originY: frame.originY,
    res: frame.res * scaleDown,
    width: Math.max(2, Math.ceil(frame.width / scaleDown)),
    height: Math.max(2, Math.ceil(frame.height / scaleDown)),
  };
  const rgb = await sampleFieldRgb(input.rgb, ortho.multi, ortho.bands, previewGrid);
  progress(100, "Done");
  return {
    boundary: { ...boundary, plots },
    shifts,
    method,
    warnings: [...warnings, ...runWarnings(shifts, alley)],
    grid: frame,
    preview: previewOf(rgb, previewGrid),
  };
}

function dominantMethod(chunks: ChunkResult[]): ChmMethod {
  const counts = new Map<ChmMethod, number>();
  for (const chunk of chunks) counts.set(chunk.method, (counts.get(chunk.method) ?? 0) + Math.max(1, chunk.shifts.length));
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "rolling";
}

function median(values: number[]) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return NaN;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function previewOf(rgb: [Uint8Array, Uint8Array, Uint8Array], grid: Grid) {
  const scale = Math.max(1, Math.ceil(Math.max(grid.width, grid.height) / 1400));
  const width = Math.ceil(grid.width / scale);
  const height = Math.ceil(grid.height / scale);
  const out = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = Math.min(grid.width - 1, x * scale);
      const sy = Math.min(grid.height - 1, y * scale);
      const from = sy * grid.width + sx;
      const to = (y * width + x) * 3;
      out[to] = rgb[0][from];
      out[to + 1] = rgb[1][from];
      out[to + 2] = rgb[2][from];
    }
  }
  return { width, height, rgb: out };
}

export type { RasterInfo };
