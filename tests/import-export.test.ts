import { describe, expect, it } from "vitest";
import { parseBoundary, reprojectGeoJson } from "@/lib/boundary";
import { crsFromParts } from "@/lib/crs";
import { csvText, geojsonText } from "@/lib/export";

const source = { type: "FeatureCollection", crs: { type: "name", properties: { name: "urn:ogc:def:crs:OGC:1.3:CRS84" } }, features: [
  { type: "Feature", properties: { cultivar: "same", fid: 7, note: "hello" }, geometry: { type: "Polygon", coordinates: [[[-93,30],[-92.9999,30],[-92.9999,30.0001],[-93,30]]] } },
  { type: "Feature", properties: { cultivar: "same", fid: 8, note: "world" }, geometry: { type: "Polygon", coordinates: [[[-92.999,30],[-92.9989,30],[-92.9989,30.0001],[-92.999,30]]] } },
] };

describe("boundary import and export", () => {
  it("selects unique attributes and projects CRS84 to the mosaic CRS", async () => {
    const boundary = await parseBoundary("plots.geojson", new TextEncoder().encode(JSON.stringify(source)).buffer);
    expect(boundary.plots.map((plot) => plot.id)).toEqual(["7", "8"]);
    const projected = reprojectGeoJson(boundary, crsFromParts(32615, null));
    expect(projected.plots[0].rings[0][0][0]).toBeCloseTo(500000, 0);
    expect(JSON.parse(geojsonText(projected.plots, [], projected.crs)).features[0].properties.note).toBe("hello");
    expect(() => reprojectGeoJson(boundary, crsFromParts(12345, null))).toThrow("Could not reproject");
  });
  it("escapes spreadsheet formulas in CSV cells", () => {
    const shifts = ["=1+1", "+x", "-x", "@x", "\tx", "safe"].map((id) => ({ id, row: 1, dx: 0, dy: 0, shiftM: 0, flag: "ok" }));
    const lines = csvText(shifts).split("\n").slice(1);
    expect(lines.map((line) => line.split(",")[0])).toEqual(["'=1+1", "'+x", "'-x", "'@x", "'\tx", "safe"]);
  });
});
