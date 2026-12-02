import { describe, expect, it } from "vitest";
import { fromArrayBuffer } from "geotiff";
import { sampleRaster } from "@/lib/raster";
import { constantTile, patternTile, TILE, writeGeotiff } from "@/tests/tiff-fixture";

describe("windowed raster reads", () => {
  it("reads an internal overview instead of the full-resolution grid", async () => {
    const fullW = 75_546;
    const fullH = 27_433;
    const res = 0.0038;
    const originX = 500_000;
    const originY = 3_300_104;
    const factor = 8;
    const overW = Math.ceil(fullW / factor);
    const overH = Math.ceil(fullH / factor);
    const overRes = res * factor;
    const tilesX = Math.ceil(overW / TILE);
    const tiles: Buffer[] = [];
    for (let ty = 0; ty < Math.ceil(overH / TILE); ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        tiles.push(
          patternTile((col, row) => {
            const x = originX + (tx * TILE + col + 0.5) * overRes;
            const y = originY - (ty * TILE + row + 0.5) * overRes;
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
        res: overRes,
        originX,
        originY,
        epsg: 32615,
        tiles,
      },
    ]);
    const blob = new Blob([tiff]);
    const opened = await fromArrayBuffer(tiff.buffer.slice(tiff.byteOffset, tiff.byteOffset + tiff.byteLength));
    expect(await opened.getImageCount()).toBe(2);
    const grid = {
      originX: 500_010,
      originY: 3_300_080,
      res: 0.25,
      width: 240,
      height: 280,
    };
    const [band] = (await sampleRaster(blob, grid, [0], null, false)) as Float32Array[];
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
    const [wideBand] = (await sampleRaster(blob, wide, [0], null, false)) as Float32Array[];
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

  it("reads an external overview file when one is chosen", async () => {
    const originX = 500000;
    const originY = 3300100;
    const res = 0.02;
    const full = writeGeotiff([{ width: 800, height: 600, res, originX, originY, epsg: 32615, tiles: constantTile(0) }]);
    const over = writeGeotiff([{ width: 200, height: 150, res: res * 4, originX, originY, epsg: 32615, tiles: patternTile(() => 180) }]);
    const grid = { originX, originY, res: 0.08, width: 40, height: 30 };
    const [band] = (await sampleRaster(new Blob([full]), grid, [0], new Blob([over]), false)) as Float32Array[];
    const mean = band.reduce((sum, value) => sum + value, 0) / band.length;
    expect(mean).toBeGreaterThan(100);
  });
});
