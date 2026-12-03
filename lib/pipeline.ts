import { parseBoundary, reprojectGeoJson, type BoundaryFile } from "@/lib/boundary";
import { assertLayers, parseRows } from "@/lib/checks";
import { boundsOf } from "@/lib/geometry";
import { metresPerUnit } from "@/lib/crs";
import { describeBands, type BandRoles } from "@/lib/bands";
import { readRasterInfo, sampleRaster, type RasterInfo } from "@/lib/raster";
import { stretchToBytes } from "@/lib/stretch";
import { recenterField } from "@/lib/recenter";
import { ParcelError, type ChmMethod, type Grid, type Params, type PlotShift, type WarningCode } from "@/lib/types";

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
  if (rows) {
    const present = new Set(boundary.plots.map((_, index) => index));
    void present;
  }
  const scale = metresPerUnit(rgbInfo.crs.unit || "m");
  const grid = makeGrid(boundary.plots, input.params.res / scale, (input.params.search + 3) / scale);
  progress(28, "Reading the orthomosaic");
  const ortho = await describeBands(input.rgb);
  let rgb: [Uint8Array, Uint8Array, Uint8Array];
  if (ortho.kind === "multi") {
    const roles = input.bands ?? ortho.roles;
    if (!roles || [roles.red, roles.green, roles.blue].some((band) => !Number.isInteger(band) || band < 0 || band >= ortho.count)) throw new ParcelError("Choose which bands are red, green and blue.");
    if (new Set([roles.red, roles.green, roles.blue]).size < 3) throw new ParcelError("Red, green and blue need three different bands.");
    const planes = (await sampleRaster(input.rgb, grid, [roles.red, roles.green, roles.blue], false, { maskAlpha: true })) as Float32Array[];
    rgb = stretchToBytes(planes);
  } else {
    const rgbPlanes = (await sampleRaster(input.rgb, grid, [0, 1, 2], true, { maskAlpha: true })) as Uint8Array[];
    rgb = [
      rgbPlanes[0],
      rgbPlanes[Math.min(1, rgbPlanes.length - 1)] ?? rgbPlanes[0],
      rgbPlanes[Math.min(2, rgbPlanes.length - 1)] ?? rgbPlanes[0],
    ];
  }
  const roles = input.bands ?? ortho.roles;
  const spectral = roles?.nir != null ? {
    nir: ((await sampleRaster(input.rgb, grid, [roles.nir], false, { maskAlpha: true })) as Float32Array[])[0],
    red: ((await sampleRaster(input.rgb, grid, [roles.red], false, { maskAlpha: true })) as Float32Array[])[0],
    rededge: roles.rededge != null ? ((await sampleRaster(input.rgb, grid, [roles.rededge], false, { maskAlpha: true })) as Float32Array[])[0] : null,
  } : null;
  progress(48, "Reading the DSM");
  const dsm = ((await sampleRaster(input.dsm, grid, [0], false)) as Float32Array[])[0];
  let dtm: Float32Array | null = null;
  if (input.dtm) {
    progress(58, "Reading the DTM");
    dtm = ((await sampleRaster(input.dtm, grid, [0], false)) as Float32Array[])[0];
  }
  const result = recenterField({
    plots: boundary.plots,
    rgb,
    spectral,
    dsm,
    chm: input.chm ? ((await sampleRaster(input.chm, grid, [0], false)) as Float32Array[])[0] : null,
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
  const minX = box.minX - margin;
  const maxY = box.maxY + margin;
  const width = Math.ceil((box.maxX + margin - minX) / res);
  const height = Math.ceil((maxY - (box.minY - margin)) / res);
  const originX = minX;
  const originY = maxY;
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
