import JSZip from "jszip";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bundleShapefile, parseBoundary } from "@/lib/boundary";
import { crsFromParts, epsgFromWkt } from "@/lib/crs";
import { shapefileZip } from "@/lib/export";
import type { Plot } from "@/lib/types";

const UTM15_WKT =
  'PROJCS["WGS 84 / UTM zone 15N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-93],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1],AUTHORITY["EPSG","32615"]]';
const ESRI_UTM15 =
  'PROJCS["WGS_1984_UTM_Zone_15N",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-93.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';
const WGS84_WKT = 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433],AUTHORITY["EPSG","4326"]]';
const UTM14_WKT =
  'PROJCS["WGS 84 / UTM zone 14N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-99],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1],AUTHORITY["EPSG","32614"]]';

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
  it("uses the same IDs for a zip and its separate component files", async () => {
    const plots: Plot[] = [{ id: "a", rings: [square(300000, 3300000, 2)] }, { id: "b", rings: [square(300005, 3300000, 2)] }];
    const data = await zipped(plots, UTM15_WKT, 32615);
    const zip = await JSZip.loadAsync(data);
    const files = await Promise.all(Object.values(zip.files).filter((entry) => !entry.dir).map(async (entry) => {
      const bytes = await entry.async("arraybuffer");
      return { name: entry.name, arrayBuffer: async () => bytes };
    }));
    const combined = await bundleShapefile(files);
    expect((await parseBoundary("separate.zip", combined)).plots.map((plot) => plot.id)).toEqual((await parseBoundary("original.zip", data)).plots.map((plot) => plot.id));
  });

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

  it("matches mixed-case sidecars by shapefile basename and ignores extras", async () => {
    const plots: Plot[] = [{ id: "a", rings: [square(300000, 3300000, 2)] }];
    const source = await JSZip.loadAsync(await zipped(plots, ESRI_UTM15, 32615));
    const zip = new JSZip();
    zip.file("unrelated.prj", UTM14_WKT);
    for (const extension of ["shp", "shx", "dbf", "cpg"]) {
      const entry = source.file(`plots_recentered.${extension}`);
      if (entry) zip.file(`TEST.${extension.toUpperCase()}`, await entry.async("uint8array"));
    }
    zip.file("test.PrJ", ESRI_UTM15);
    for (const ext of ["qmd", "qix", "sbn", "xml"]) zip.file(`test.${ext}`, "metadata");
    const entries = await Promise.all(Object.values(zip.files).filter((entry) => !entry.dir).map(async (entry) => {
      const bytes = await entry.async("arraybuffer");
      return { name: entry.name, arrayBuffer: async () => bytes };
    }));
    for (const input of [await zip.generateAsync({ type: "arraybuffer" }), await bundleShapefile(entries)]) {
      const parsed = await parseBoundary("test.zip", input);
      expect(parsed.crs.epsg).toBe(32615);
      expect(parsed.plots[0].rings[0][0]).toEqual([300000, 3300000]);
    }
  });

  it("infers UTM from projection parameters and keeps nested authorities out of the result", () => {
    const unnamed = ESRI_UTM15.replace("WGS_1984_UTM_Zone_15N", "custom");
    expect(epsgFromWkt(unnamed)).toBe(32615);
    expect(epsgFromWkt(ESRI_UTM15.replace("Scale_Factor\",0.9996", "Scale_Factor\",1.0"))).toBeNull();
    expect(epsgFromWkt(unnamed.replace("False_Northing\",0.0", "False_Northing\",10000000.0"))).toBe(32715);
    expect(epsgFromWkt(unnamed.replaceAll("WGS_1984", "North_American_1983"))).toBe(26915);
    expect(epsgFromWkt(unnamed.replace("SPHEROID[\"WGS_1984\",6378137.0,298.257223563]", "SPHEROID[\"WGS_1984\",6378137.0,298.257223563,AUTHORITY[\"EPSG\",\"7030\"]]"))).toBe(32615);
    expect(epsgFromWkt(UTM15_WKT)).toBe(32615);
  });

  it("reads OGC WKT2 and infers UTM without a root EPSG ID", async () => {
    const wkt = readFileSync("tests/fixtures/utm15-wkt2.prj", "utf8").trim();
    const withoutRoot = wkt.replace(/,ID\["EPSG",32615\]\]$/, "]");
    expect(epsgFromWkt(wkt)).toBe(32615);
    expect(epsgFromWkt(withoutRoot)).toBe(32615);
    const plots: Plot[] = [{ id: "a", rings: [square(300000, 3300000, 2)] }];
    const parsed = await parseBoundary("plots.zip", await zipped(plots, withoutRoot, null));
    expect(parsed.crs.epsg).toBe(32615);
    expect(parsed.crs.unit).toBe("m");
  });

  it("uses proj4js for NAD83 State Plane definitions", () => {
    const statePlane = 'PROJCS["NAD_1983_StatePlane_Texas_Central_FIPS_4203_Feet",GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]],PROJECTION["Lambert_Conformal_Conic"],PARAMETER["False_Easting",2296583.333333333],PARAMETER["False_Northing",9842500],PARAMETER["Central_Meridian",-100.3333333333333],PARAMETER["Standard_Parallel_1",31.88333333333333],PARAMETER["Standard_Parallel_2",30.11666666666667],PARAMETER["Latitude_Of_Origin",29.66666666666667],UNIT["Foot_US",0.3048006096012192]]';
    const crs = crsFromParts(epsgFromWkt(statePlane), statePlane);
    expect(crs.epsg).toBe(2277);
    expect(crs.proj4).toContain("+proj=lcc");
    expect(crsFromParts(2277, null).proj4).toContain("+proj=lcc");
    expect(crsFromParts(2277, null).unit).toBe("us-ft");
    expect(epsgFromWkt(statePlane.replace("Central_Meridian\",-100.3333333333333", "Central_Meridian\",-101"))).toBeNull();
    expect(crs.unit).toBe("us-ft");
    expect(crsFromParts(null, statePlane.replace("Foot_US\",0.3048006096012192", "Foot\",0.3048")).unit).toBe("ft");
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

  it("uses unique fid values when cultivar names repeat, including a Row name column", async () => {
    const cultivars = ["Alfabar", "Bulldog 805"];
    const records: { ring: number[][]; fid: number; row: number; col: number; label: number; name: string }[] = [];
    for (let row = 1; row <= 6; row++) {
      for (let col = 1; col <= 6; col++) {
        const fid = records.length + 1;
        records.push({
          ring: square(700000 + col * 8, 3400000 + row * 12, 4),
          fid,
          row,
          col,
          label: ((fid - 1) % 4) + 1,
          name: cultivars[(fid - 1) % 2],
        });
      }
    }
    const written = [...records].reverse();
    const fields: DbfField[] = [
      { name: "fid", type: "N", size: 10, dec: 0 },
      { name: "Row name", type: "C", size: 8, dec: 0 },
      { name: "Col", type: "C", size: 8, dec: 0 },
      { name: "id_label", type: "N", size: 10, dec: 0 },
      { name: "name", type: "C", size: 32, dec: 0 },
    ];
    const blob = await shapefileZip(
      written.map((record) => ({ id: String(record.fid), rings: [record.ring] })),
      [],
      crsFromParts(32614, null),
    );
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    zip.file("plots_recentered.prj", UTM14_WKT);
    zip.file(
      "plots_recentered.dbf",
      writeDbf(
        fields,
        written.map((record) => [String(record.fid), String(record.row), String(record.col), String(record.label), record.name]),
      ),
    );
    const parsed = await parseBoundary("plot_boundary.zip", await zip.generateAsync({ type: "arraybuffer" }));
    expect(parsed.crs.epsg).toBe(32614);
    expect(parsed.plots).toHaveLength(36);
    expect(parsed.plots.map((plot) => plot.id)).toEqual(written.map((record) => String(record.fid)));
    expect(parsed.plots.map((plot) => plot.row)).toEqual(written.map((record) => record.row));
    expect(parsed.plots.map((plot) => plot.col)).toEqual(written.map((record) => record.col));
    expect(new Set(parsed.plots.map((plot) => plot.id)).size).toBe(36);
  });
});

type DbfField = { name: string; type: "C" | "N"; size: number; dec: number };

function writeDbf(fields: DbfField[], rows: string[][]) {
  const headerLength = 32 + fields.length * 32 + 1;
  const recordLength = 1 + fields.reduce((sum, field) => sum + field.size, 0);
  const file = Buffer.alloc(headerLength + rows.length * recordLength + 1);
  file[0] = 0x03;
  const now = new Date();
  file[1] = now.getFullYear() - 1900;
  file[2] = now.getMonth() + 1;
  file[3] = now.getDate();
  file.writeUInt32LE(rows.length, 4);
  file.writeUInt16LE(headerLength, 8);
  file.writeUInt16LE(recordLength, 10);
  file[29] = 0x57;
  fields.forEach((field, index) => {
    const offset = 32 + index * 32;
    file.write(field.name, offset, "ascii");
    file.write(field.type, offset + 11, "ascii");
    file[offset + 16] = field.size;
    file[offset + 17] = field.dec;
  });
  file[headerLength - 1] = 0x0d;
  rows.forEach((row, index) => {
    const offset = headerLength + index * recordLength;
    file[offset] = 0x20;
    let cursor = offset + 1;
    fields.forEach((field, fieldIndex) => {
      const text = row[fieldIndex].slice(0, field.size);
      if (field.type === "N") file.write(text.padStart(field.size, " "), cursor, "ascii");
      else file.write(text.padEnd(field.size, " "), cursor, "ascii");
      cursor += field.size;
    });
  });
  file[file.length - 1] = 0x1a;
  return file;
}
