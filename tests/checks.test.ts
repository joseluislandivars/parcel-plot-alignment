import { describe, expect, it } from "vitest";
import { parseBoundary } from "@/lib/boundary";
import { assertLayers, parseRows } from "@/lib/checks";
import { crsFromParts, utmWkt } from "@/lib/crs";
import { geopackageBlob, geojsonText } from "@/lib/export";
import { ParcelError, type Plot, type PlotShift } from "@/lib/types";
import type { RasterInfo } from "@/lib/raster";

const utm = crsFromParts(32615, utmWkt(32615));

function raster(epsg = 32615): RasterInfo {
  return {
    crs: crsFromParts(epsg, utmWkt(epsg)),
    minX: 500000,
    minY: 3300000,
    maxX: 500100,
    maxY: 3300100,
    width: 100,
    height: 100,
    resX: 0.02,
    resY: 0.02,
    samples: 3,
    nodata: null,
    vertical: true,
  };
}

const plot: Plot = {
  id: "1",
  rings: [[[500010, 3300010], [500014, 3300010], [500014, 3300012], [500010, 3300012], [500010, 3300010]]],
};

describe("checks", () => {
  it("blocks a missing boundary CRS and a plot outside the raster", () => {
    expect(() => assertLayers(crsFromParts(null, null), raster(), raster(), null, [plot])).toThrow(ParcelError);
    const outside: Plot = {
      id: "9",
      rings: [[[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]]],
    };
    expect(() => assertLayers(utm, raster(), raster(), null, [outside])).toThrow(/outside the orthomosaic/);
  });

  it("warns when the orthomosaic is coarser than typical", () => {
    const coarse = raster();
    coarse.resX = 0.08;
    const warnings = assertLayers(utm, coarse, raster(), null, [plot]);
    expect(warnings.some((warning) => warning.code === "gsd-ortho")).toBe(true);
  });

  it("numbers plots when every id column repeats, and rejects a self-crossing ring", async () => {
    const dup = {
      type: "FeatureCollection",
      crs: { type: "name", properties: { name: "EPSG:32615" } },
      features: [feature("9"), feature("9")],
    };
    const parsed = await parseBoundary("plots.geojson", json(dup));
    expect(parsed.plots.map((plot) => plot.id)).toEqual(["1", "2"]);
    const bowtie = {
      type: "FeatureCollection",
      crs: { type: "name", properties: { name: "EPSG:32615" } },
      features: [
        {
          type: "Feature",
          properties: { plot_id: "a" },
          geometry: {
            type: "Polygon",
            coordinates: [[[500010, 3300010], [500020, 3300020], [500020, 3300010], [500010, 3300020], [500010, 3300010]]],
          },
        },
      ],
    };
    await expect(parseBoundary("plots.geojson", json(bowtie))).rejects.toThrow(/crosses itself/);
  });

  it("reads a row subset and round-trips a GeoPackage", async () => {
    expect([...parseRows("2, 4-5")!]).toEqual([2, 4, 5]);
    const shifts: PlotShift[] = [{ id: "1", row: 1, dx: 0.2, dy: -0.1, shiftM: 0.224, flag: "ok" }];
    const blob = await geopackageBlob([plot], shifts, utm);
    const back = await parseBoundary("plots.gpkg", await blob.arrayBuffer());
    expect(back.plots).toHaveLength(1);
    expect(back.plots[0].rings[0][0][0]).toBeCloseTo(500010.2, 2);
    expect(back.crs.epsg).toBe(32615);
    expect(geojsonText([plot], shifts, utm)).toContain("32615");
  });
});

function feature(id: string) {
  return {
    type: "Feature",
    properties: { plot_id: id },
    geometry: { type: "Polygon", coordinates: plot.rings },
  };
}

function json(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value)).buffer;
}
