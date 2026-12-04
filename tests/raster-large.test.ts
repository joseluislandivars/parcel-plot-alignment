import { describe, expect, it } from "vitest";
import { fromArrayBuffer } from "geotiff";
import { readRasterInfo, sampleRaster } from "@/lib/raster";
import { constantTile, patternTile, TILE, writeGeotiff } from "@/tests/tiff-fixture";

describe("windowed raster reads", () => {
  it("aligns untagged overviews from rasters with different base resolutions", async () => {
    const originX = 500000, originY = 3300100;
    const make = (width: number, height: number, res: number, overviewWidth: number, overviewHeight: number) => {
      const sx = width * res / overviewWidth, sy = height * res / overviewHeight;
      const overview = patternTile((x, y) => Math.round(((x + 0.5) * sx + (y + 0.5) * sy) * 2));
      return new Blob([writeGeotiff([
        { width, height, res, originX, originY, epsg: 32615, tiles: constantTile(0) },
        { width: overviewWidth, height: overviewHeight, res, originX, originY, epsg: 32615, omitGeoTags: true, tiles: overview },
      ])]);
    };
    const mosaic = make(300, 200, 0.1, 77, 51);
    const dsm = make(150, 100, 0.2, 39, 26);
    const grid = { originX: originX + 5, originY: originY - 5, res: 0.8, width: 20, height: 10 };
    const [rgb] = await sampleRaster(mosaic, grid, [0]);
    const [height] = await sampleRaster(dsm, grid, [0]);
    for (let i = 0; i < rgb.length; i++) {
      const row = Math.floor(i / grid.width), col = i % grid.width;
      const expected = 2 * (10 + (row + col + 1) * grid.res);
      expect(rgb[i]).toBeCloseTo(expected, 0);
      expect(height[i]).toBeCloseTo(expected, 0);
      expect(Math.abs(rgb[i] - height[i])).toBeLessThan(0.7);
    }
  });

  it("reads an internal overview instead of the full-resolution grid", async () => {
    const fullW = 75_546;
    const fullH = 27_433;
    const res = 0.0038;
    const originX = 500_000;
    const originY = 3_300_104;
    const factor = 8;
    const overW = Math.ceil(fullW / factor);
    const overH = Math.ceil(fullH / factor);
    const overResX = res * fullW / overW;
    const overResY = res * fullH / overH;
    const tilesX = Math.ceil(overW / TILE);
    const tiles: Buffer[] = [];
    for (let ty = 0; ty < Math.ceil(overH / TILE); ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        tiles.push(
          patternTile((col, row) => {
            const x = originX + (tx * TILE + col + 0.5) * overResX;
            const y = originY - (ty * TILE + row + 0.5) * overResY;
            return x > 500_020 && x < 500_050 && y > 3_300_020 && y < 3_300_060 ? 200 : 20;
          }),
        );
      }
    }
    const before = process.memoryUsage().heapUsed;
    const started = Date.now();
    const tiff = writeGeotiff([
      {
        width: fullW,
        height: fullH,
        res,
        originX,
        originY,
        epsg: 32615,
        tiles: constantTile(0),
      },
      {
        width: overW,
        height: overH,
        res: res * factor,
        omitGeoTags: true,
        originX,
        originY,
        epsg: 32615,
        tiles,
      },
    ]);
    const blob = new Blob([tiff]);
    const opened = await fromArrayBuffer(tiff.buffer.slice(tiff.byteOffset, tiff.byteOffset + tiff.byteLength));
    expect(await opened.getImageCount()).toBe(2);
    const overview = await opened.getImage(1);
    expect(() => overview.getOrigin()).toThrow();
    expect(overview.getGeoKeys()).toBeNull();
    const info = await readRasterInfo(blob);
    expect(info.crs.epsg).toBe(32615);
    expect(info.resX).toBeCloseTo(res);
    expect(info.maxX).toBeCloseTo(originX + fullW * res);
    expect(info.minY).toBeCloseTo(originY - fullH * res);
    const grid = {
      originX: 500_010,
      originY: 3_300_080,
      res: 0.25,
      width: 240,
      height: 280,
    };
    const [band] = (await sampleRaster(blob, grid, [0], false)) as Float32Array[];
    const inside = band[Math.floor(140) * grid.width + 80];
    const outside = band[10 * grid.width + 10];
    const elapsed = Date.now() - started;
    const heap = process.memoryUsage().heapUsed - before;
    console.log(JSON.stringify({ bytes: tiff.length, elapsedMs: elapsed, heapDeltaMb: Math.round(heap / 1e6), inside, outside }));
    expect(inside).toBeGreaterThan(150);
    expect(outside).toBeLessThan(40);
    const wide = {
      originX,
      originY,
      res: 0.025,
      width: Math.round((fullW * res) / 0.025),
      height: 400,
    };
    const wideStarted = Date.now();
    const heapBefore = process.memoryUsage().heapUsed;
    const [wideBand] = (await sampleRaster(blob, wide, [0], false)) as Float32Array[];
    const wideHeap = process.memoryUsage().heapUsed - heapBefore;
    console.log(JSON.stringify({
      fullWidthPx: fullW,
      fullHeightPx: fullH,
      workingWidth: wide.width,
      workingRows: wide.height,
      wideMs: Date.now() - wideStarted,
      wideHeapMb: Math.round(wideHeap / 1e6),
      wideMean: wideBand.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0) / wideBand.length,
    }));
    expect(wideBand.length).toBe(wide.width * wide.height);
    expect(wideHeap).toBeLessThan(2_500_000_000);
    expect(heap).toBeLessThan(2_500_000_000);
  });
});
