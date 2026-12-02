import { describe, expect, it } from "vitest";
import { sampleRaster } from "@/lib/raster";
import { rgbaTile, writeGeotiff } from "@/tests/tiff-fixture";

describe("orthomosaic bands", () => {
  it("reads bands 1–3 as red, green, and blue and treats alpha 0 as nodata", async () => {
    const originX = 500000;
    const originY = 3300000;
    const res = 0.05;
    const width = 32;
    const height = 16;
    const tiff = writeGeotiff([
      {
        width,
        height,
        res,
        originX,
        originY,
        epsg: 32614,
        samples: 4,
        photometric: 2,
        extraSamples: [2],
        tiles: rgbaTile((col) => (col < 16 ? [10, 40, 70, 255] : [200, 210, 220, 0])),
      },
    ]);
    const grid = { originX, originY, res, width, height };
    const [red, green, blue] = (await sampleRaster(new Blob([tiff]), grid, [0, 1, 2], null, true, { maskAlpha: true })) as Uint8Array[];
    const opaque = 4 * width + 4;
    const clear = 4 * width + 24;
    expect([red[opaque], green[opaque], blue[opaque]]).toEqual([10, 40, 70]);
    expect([red[clear], green[clear], blue[clear]]).toEqual([0, 0, 0]);
  });
});
