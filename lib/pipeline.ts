import { parseBoundary, type BoundaryFile } from "@/lib/boundary";
import { assertLayers, parseRows } from "@/lib/checks";
import { boundsOf } from "@/lib/geometry";
import { metresPerUnit } from "@/lib/crs";
import { readRasterInfo, sampleRaster, type RasterInfo } from "@/lib/raster";
import { recenterField } from "@/lib/recenter";
import { ParcelError, type ChmMethod, type Grid, type Params, type PlotShift, type WarningCode } from "@/lib/types";

export type RunInput = {
  boundaryName: string;
  boundary: ArrayBuffer;
  rgb: Blob;
  rgbOvr?: Blob | null;
  dsm: Blob;
  dsmOvr?: Blob | null;
  dtm?: Blob | null;
  dtmOvr?: Blob | null;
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

export async function runParcel(input: RunInput, onProgress?: (pct: number, label: string) => void): Promise<RunResult> {
  const progress = onProgress ?? (() => {});
  progress(4, "Opening the files");
  const boundary = await parseBoundary(input.boundaryName, input.boundary);
  const rows = parseRows(input.params.rows);
  progress(12, "Checking the layers");
  const rgbInfo = await readRasterInfo(input.rgb);
  const dsmInfo = await readRasterInfo(input.dsm);
  const dtmInfo = input.dtm ? await readRasterInfo(input.dtm) : null;
  const warnings = assertLayers(boundary.crs, rgbInfo, dsmInfo, dtmInfo, boundary.plots);
  if (rows) {
    const present = new Set(boundary.plots.map((_, index) => index));
    void present;
  }
  const scale = metresPerUnit(rgbInfo.crs.unit || "m");
  const grid = makeGrid(boundary.plots, input.params.res / scale, (input.params.search + input.params.expand + input.params.ring + 0.5) / scale);
  progress(28, "Reading the orthomosaic");
  const rgbPlanes = (await sampleRaster(input.rgb, grid, [0, 1, 2], input.rgbOvr, true)) as Uint8Array[];
  const rgb: [Uint8Array, Uint8Array, Uint8Array] = [
    rgbPlanes[0],
    rgbPlanes[Math.min(1, rgbPlanes.length - 1)] ?? rgbPlanes[0],
    rgbPlanes[Math.min(2, rgbPlanes.length - 1)] ?? rgbPlanes[0],
  ];
  progress(48, "Reading the DSM");
  const dsm = ((await sampleRaster(input.dsm, grid, [0], input.dsmOvr, false)) as Float32Array[])[0];
  let dtm: Float32Array | null = null;
  if (input.dtm) {
    progress(58, "Reading the DTM");
    dtm = ((await sampleRaster(input.dtm, grid, [0], input.dtmOvr, false)) as Float32Array[])[0];
  }
  const result = recenterField({
    plots: boundary.plots,
    rgb,
    dsm,
    dtm,
    grid,
    params: input.params,
    metrePerUnit: scale,
    rowFilter: rows,
    onProgress: progress,
  });
  if (rows && result.shifts.every((shift) => shift.flag === "skipped")) {
    throw new ParcelError("None of those rows are in this boundary.");
  }
  return {
    boundary,
    shifts: result.shifts,
    method: result.method,
    warnings: [...warnings, ...result.warnings],
    grid,
    preview: previewOf(rgb, grid),
  };
}

export function makeGrid(plots: Parameters<typeof boundsOf>[0], res: number, margin: number): Grid {
  if (!(res > 0)) throw new ParcelError("Resolution has to be greater than zero.");
  const box = boundsOf(plots);
  const originX = Math.floor((box.minX - margin) / res) * res;
  const originY = Math.ceil((box.maxY + margin) / res) * res;
  const width = Math.ceil((box.maxX + margin - originX) / res);
  const height = Math.ceil((originY - (box.minY - margin)) / res);
  if (width < 2 || height < 2) throw new ParcelError("The plots do not cover any ground.");
  if (width * height > 70_000_000) throw new ParcelError("The working grid is too large. Use a coarser resolution or a smaller area.");
  return { originX, originY, res, width, height };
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
