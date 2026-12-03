import { expect, it } from "vitest";
import { suggestedParameters } from "@/lib/suggestions";
import { crsFromParts } from "@/lib/crs";
import type { RasterInfo } from "@/lib/raster";
import type { Plot } from "@/lib/types";

it("scales suggestions from mosaic resolution and plot dimensions and gaps", () => {
  const plot = (x: number): Plot => ({ id: String(x), rings: [[[x,0],[x+3,0],[x+3,1.5],[x,1.5],[x,0]]] });
  const raster = { resX: 0.025, crs: crsFromParts(32615, null) } as RasterInfo;
  expect(suggestedParameters([plot(0), plot(3.75)], raster)).toEqual({ res: 0.025, search: 1.5, ring: 0.3, expand: 0.6, edgeWin: 0.4, clampU: 0.5, clampV: 0.3, nbTol: 0.15 });
});

it("does not suggest below 2.5 cm or a coarser native pixel", () => {
  const plot: Plot = { id: "1", rings: [[[500000,3300000],[500003,3300000],[500003,3300002],[500000,3300002],[500000,3300000]]] };
  const crs = crsFromParts(32615, null);
  expect(suggestedParameters([plot], { resX: 0.0035, crs } as RasterInfo).res).toBe(0.025);
  expect(suggestedParameters([plot], { resX: 0.1, crs } as RasterInfo).res).toBe(0.1);
});

it("accounts for the grid margin and rounds dimensions up at the size limit", async () => {
  const { makeGrid, MAX_GRID_CELLS, GridTooLargeError } = await import("@/lib/grid");
  const plot: Plot = { id: "1", rings: [[[500000,3300000],[501000,3300000],[501000,3301000],[500000,3301000],[500000,3300000]]] };
  const raster = { resX: 0.0035, crs: crsFromParts(32615, null) } as RasterInfo;
  const res = suggestedParameters([plot], raster, 1.5).res as number;
  const grid = makeGrid([plot], res, 4.5);
  expect(grid.width * grid.height).toBeLessThanOrEqual(MAX_GRID_CELLS);
  expect(res).toBeGreaterThan(0.025);
  expect(() => makeGrid([plot], 0.0035, 4.5)).toThrow(GridTooLargeError);
  expect(() => makeGrid([plot], res * (1 - 1e-8), 4.5)).toThrow(GridTooLargeError);
});
