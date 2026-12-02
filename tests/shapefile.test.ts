import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { parseBoundary } from "@/lib/boundary";
import { crsFromParts, epsgFromWkt } from "@/lib/crs";
import { shapefileZip } from "@/lib/export";
import type { Plot } from "@/lib/types";

const UTM15_WKT =
  'PROJCS["WGS 84 / UTM zone 15N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-93],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1],AUTHORITY["EPSG","32615"]]';
const ESRI_UTM15 =
  'PROJCS["WGS_1984_UTM_Zone_15N",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-93.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';
const WGS84_WKT = 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433],AUTHORITY["EPSG","4326"]]';

function square(x: number, y: number, size: number): number[][] {
  return [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]];
}

async function zipped(plots: Plot[], prj: string, epsg: number | null) {
  const blob = await shapefileZip(plots, [], crsFromParts(epsg, null));
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  zip.file("plots_recentered.prj", prj);
  return zip.generateAsync({ type: "arraybuffer" });
}

describe("zipped shapefile boundaries", () => {
  it("keeps projected UTM coordinates when the zip has a .prj", async () => {
    const plots: Plot[] = [
      { id: "a", rings: [square(300000, 3300000, 2)] },
      { id: "b", rings: [square(300005, 3300000, 2)] },
    ];
    const parsed = await parseBoundary("plots.zip", await zipped(plots, UTM15_WKT, 32615));
    expect(parsed.crs.epsg).toBe(32615);
    expect(parsed.crs.geographic).toBe(false);
    expect(parsed.plots.map((plot) => plot.id)).toEqual(["a", "b"]);
    expect(parsed.plots[0].rings[0][0]).toEqual([300000, 3300000]);
    expect(parsed.plots[1].rings[0][2]).toEqual([300007, 3300002]);
  });

  it("recognises an ESRI-style UTM .prj that has no EPSG authority", async () => {
    const plots: Plot[] = [{ id: "a", rings: [square(300000, 3300000, 2)] }];
    const parsed = await parseBoundary("plots.zip", await zipped(plots, ESRI_UTM15, null));
    expect(parsed.crs.epsg).toBe(32615);
    expect(parsed.plots[0].rings[0][0]).toEqual([300000, 3300000]);
    expect(epsgFromWkt('PROJCS["WGS_1984_UTM_Zone_33S",GEOGCS["x"]]')).toBe(32733);
    expect(epsgFromWkt('PROJCS["NAD_1983_UTM_Zone_14N",GEOGCS["x"]]')).toBe(26914);
    expect(epsgFromWkt('PROJCS["NAD_1983_StatePlane_Texas_Central_FIPS_4203_Feet",GEOGCS["x"]]')).toBeNull();
  });

  it("keeps lon/lat coordinates when the zip has a geographic .prj", async () => {
    const plots: Plot[] = [{ id: "a", rings: [square(-96.5, 30.6, 0.00005)] }];
    const parsed = await parseBoundary("plots.zip", await zipped(plots, WGS84_WKT, 4326));
    expect(parsed.crs.epsg).toBe(4326);
    expect(parsed.crs.geographic).toBe(true);
    expect(parsed.plots[0].rings[0][0]).toEqual([-96.5, 30.6]);
  });

  it("reads back a zip that Parcel exported with a bare EPSG code", async () => {
    const plots: Plot[] = [{ id: "a", rings: [square(300000, 3300000, 2)] }];
    const blob = await shapefileZip(plots, [], crsFromParts(32615, null));
    const parsed = await parseBoundary("out.zip", await blob.arrayBuffer());
    expect(parsed.crs.epsg).toBe(32615);
    expect(parsed.plots[0].rings[0][0]).toEqual([300000, 3300000]);
  });
});
