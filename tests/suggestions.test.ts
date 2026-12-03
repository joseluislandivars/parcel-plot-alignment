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
