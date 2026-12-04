import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { runParcel } from "@/lib/pipeline";
import { measureGrid } from "@/lib/grid";
import { recenterField } from "@/lib/recenter";
import { chooseOverview, levelResolution, openRaster, plotRegions, rasterProfile, readRasterInfo, resetRasterProfile, sampleRaster } from "@/lib/raster";
import { DEFAULT_PARAMS, type Plot } from "@/lib/types";
import { constantTile, patternTile, TILE, writeGeotiff } from "@/tests/tiff-fixture";

function rgbTile(paint: (col: number, row: number) => [number, number, number, number]) {
  const raw = Buffer.alloc(TILE * TILE * 4);
  for (let row = 0; row < TILE; row++) {
    for (let col = 0; col < TILE; col++) {
      const [red, green, blue, alpha] = paint(col, row);
      const index = (row * TILE + col) * 4;
      raw[index] = red;
      raw[index + 1] = green;
      raw[index + 2] = blue;
      raw[index + 3] = alpha;
    }
  }
  return deflateSync(raw);
}

function rect(id: string, x: number, y: number, w: number, h: number, row: number, col: number): Plot {
  return { id, row, col, rings: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]] };
}

describe("overview selection", () => {
  it("picks the closest level that is not coarser than the request", () => {
    const images = [
      { resX: 0.004, resY: 0.004 },
      { resX: 0.008, resY: 0.008 },
      { resX: 0.016, resY: 0.016 },
      { resX: 0.032, resY: 0.032 },
      { resX: 0.064, resY: 0.064 },
    ];
    expect(levelResolution(chooseOverview(images, 0.025))).toBeCloseTo(0.016);
    expect(levelResolution(chooseOverview(images, 0.016))).toBeCloseTo(0.016);
    expect(levelResolution(chooseOverview(images, 0.01))).toBeCloseTo(0.008);
    expect(levelResolution(chooseOverview(images, 0.002))).toBeCloseTo(0.004);
  });

  it("reads that overview from a pyramid instead of the full-resolution image", async () => {
    const originX = 500000;
    const originY = 3300100;
    const fullW = 512;
    const fullH = 256;
    const res = 0.01;
    const levels = [1, 2, 4].map((factor, index) => ({
      width: Math.ceil(fullW / factor),
      height: Math.ceil(fullH / factor),
      res,
      originX,
      originY,
      epsg: 32615,
      omitGeoTags: factor !== 1,
      tiles: constantTile(10 * (index + 1)),
    }));
    const blob = new Blob([writeGeotiff(levels)]);
    const info = await readRasterInfo(blob);
    expect(info.crs.epsg).toBe(32615);
    expect(info.resX).toBeCloseTo(res);
    expect(info.maxX).toBeCloseTo(originX + fullW * res);
    const grid = { originX: originX + 1, originY: originY - 0.4, res: 0.03, width: 40, height: 24 };
    resetRasterProfile();
    const [band] = (await sampleRaster(blob, grid, [0], false)) as Float32Array[];
    expect(rasterProfile.levels.at(-1)).toBeCloseTo(0.02);
    const mean = band.reduce((sum, value) => sum + value, 0) / band.length;
    expect(mean).toBeGreaterThan(15);
    expect(mean).toBeLessThan(25);
  });
});

describe("windowed reads", () => {
  it("matches a full-grid sample inside each plot window and reuses tiles", async () => {
    const originX = 500000;
    const originY = 3300200;
    const fullW = 768;
    const fullH = 512;
    const res = 0.02;
    const overW = Math.ceil(fullW / 2);
    const overH = Math.ceil(fullH / 2);
    const overResX = res * fullW / overW;
    const tiles: Buffer[] = [];
    for (let ty = 0; ty < Math.ceil(overH / TILE); ty++) {
      for (let tx = 0; tx < Math.ceil(overW / TILE); tx++) {
        tiles.push(patternTile((col, row) => {
          const x = originX + (tx * TILE + col + 0.5) * overResX;
          const y = originY - (ty * TILE + row + 0.5) * overResX;
          return Math.round((x - originX) * 4 + (originY - y) * 3) % 200;
        }));
      }
    }
    const blob = new Blob([writeGeotiff([
      { width: fullW, height: fullH, res, originX, originY, epsg: 32615, tiles: constantTile(1) },
      { width: overW, height: overH, res, originX, originY, epsg: 32615, omitGeoTags: true, tiles },
    ])]);
    const plots = [rect("a", originX + 2, originY - 6, 1.2, 0.8, 1, 1), rect("b", originX + 4, originY - 6.2, 1.2, 0.8, 1, 2)];
    const grid = measureGrid(plots, 0.05, 1.2);
    const session = await openRaster(blob);
    resetRasterProfile();
    const [full] = (await sampleRaster(blob, grid, [0], false, { session })) as Float32Array[];
    const decoded = rasterProfile.tileDecodes;
    expect(rasterProfile.levels.at(-1)).toBeGreaterThan(0.03);
    expect(rasterProfile.tileHits).toBeGreaterThan(0);
    expect(full.reduce((sum, value) => sum + value, 0) / full.length).toBeGreaterThan(2);
    const regions = plotRegions(plots, 1.2);
    const [windowed] = (await sampleRaster(blob, grid, [0], false, { session, regions })) as Float32Array[];
    expect(rasterProfile.tileDecodes).toBe(decoded);
    for (let row = 0; row < grid.height; row++) {
      const y = grid.originY - (row + 0.5) * grid.res;
      for (let col = 0; col < grid.width; col++) {
        const x = grid.originX + (col + 0.5) * grid.res;
        const inside = regions.some((region) => x >= region.minX && x <= region.maxX && y >= region.minY && y <= region.maxY);
        const index = row * grid.width + col;
        if (!inside) continue;
        expect(windowed[index]).toBeCloseTo(full[index], 5);
      }
    }
  });

  it("keeps plot shifts within resampling tolerance of a full-grid fit", async () => {
    const originX = 500000;
    const originY = 3300500;
    const res = 0.05;
    const width = 400;
    const height = 240;
    const plots = [
      rect("1-1", originX + 2, originY - 8, 3, 1.5, 1, 1),
      rect("1-2", originX + 6, originY - 8, 3, 1.5, 1, 2),
      rect("2-1", originX + 2, originY - 4.5, 3, 1.5, 2, 1),
      rect("2-2", originX + 6, originY - 4.5, 3, 1.5, 2, 2),
    ];
    const shift = { dx: 0.2, dy: -0.1 };
    const plantAt = (x: number, y: number) => plots.some((plot) => {
      const ring = plot.rings[0];
      return x > ring[0][0] + shift.dx && x < ring[2][0] + shift.dx && y > ring[0][1] + shift.dy && y < ring[2][1] + shift.dy;
    });
    const tilesX = Math.ceil(width / TILE);
    const tilesY = Math.ceil(height / TILE);
    const rgbTiles: Buffer[] = [];
    const dsmTiles: Buffer[] = [];
    for (let ty = 0; ty < tilesY; ty++) for (let tx = 0; tx < tilesX; tx++) {
      rgbTiles.push(rgbTile((col, row) => {
        const x = originX + (tx * TILE + col + 0.5) * res;
        const y = originY - (ty * TILE + row + 0.5) * res;
        return plantAt(x, y) ? [40, 140, 50, 255] : [160, 120, 80, 255];
      }));
      dsmTiles.push(patternTile((col, row) => {
        const x = originX + (tx * TILE + col + 0.5) * res;
        const y = originY - (ty * TILE + row + 0.5) * res;
        return plantAt(x, y) ? 200 : 80;
      }));
    }
    const rgb = new Blob([writeGeotiff([{ width, height, res, originX, originY, epsg: 32615, samples: 4, photometric: 2, extraSamples: [2], tiles: rgbTiles }])]);
    const dsm = new Blob([writeGeotiff([{ width, height, res, originX, originY, epsg: 32615, tiles: dsmTiles }])]);
    const features = plots.map((plot) => ({
      type: "Feature",
      properties: { id: plot.id, row: plot.row, col: plot.col },
      geometry: { type: "Polygon", coordinates: plot.rings },
    }));
    const boundary = new TextEncoder().encode(JSON.stringify({
      type: "FeatureCollection",
      crs: { type: "name", properties: { name: "EPSG:32615" } },
      features,
    })).buffer;
    const params = { ...DEFAULT_PARAMS, res: 0.05, search: 0.6 };
    const labels = new Set<string>();
    const result = await runParcel({
      boundaryName: "plots.geojson",
      boundary,
      rgb,
      dsm,
      params,
    }, (pct, label) => {
      expect(pct).toBeGreaterThanOrEqual(0);
      expect(pct).toBeLessThanOrEqual(100);
      labels.add(label);
    });
    expect(labels.has("Reading the orthomosaic")).toBe(true);
    expect(labels.has("Fitting each row")).toBe(true);
    const grid = measureGrid(result.boundary.plots, params.res, params.search + 3);
    const planes = (await sampleRaster(rgb, grid, [0, 1, 2], true, { maskAlpha: true })) as Uint8Array[];
    const [heightBand] = (await sampleRaster(dsm, grid, [0], false)) as Float32Array[];
    const fitted = recenterField({
      plots: result.boundary.plots,
      rgb: [planes[0], planes[1], planes[2]],
      dsm: heightBand,
      dtm: null,
      grid,
      params,
      metrePerUnit: 1,
      rowFilter: null,
    });
    expect(result.shifts).toHaveLength(fitted.shifts.length);
    for (const shiftOut of result.shifts) {
      const reference = fitted.shifts.find((item) => item.id === shiftOut.id);
      expect(reference).toBeTruthy();
      expect(Math.abs(shiftOut.dx - reference!.dx)).toBeLessThan(0.05);
      expect(Math.abs(shiftOut.dy - reference!.dy)).toBeLessThan(0.05);
    }
    expect(result.grid.res).toBeCloseTo(params.res);
    expect(result.preview.rgb.length).toBe(result.preview.width * result.preview.height * 3);
  });
});
