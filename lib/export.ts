import { Buffer } from "buffer";
import JSZip from "jszip";
import { loadSql } from "@/lib/boundary";
import { translatePlot } from "@/lib/geometry";
import type { Crs } from "@/lib/crs";
import { summaryStats } from "@/lib/recenter";
import type { ChmMethod, Plot, PlotShift } from "@/lib/types";

export function shiftedPlots(plots: Plot[], shifts: PlotShift[]) {
  const byId = new Map(shifts.map((shift) => [shift.id, shift]));
  return plots.map((plot) => {
    const shift = byId.get(plot.id);
    return shift ? translatePlot(plot, shift.dx, shift.dy) : plot;
  });
}

export function geojsonText(plots: Plot[], shifts: PlotShift[], crs: Crs) {
  const moved = shiftedPlots(plots, shifts);
  const byId = new Map(shifts.map((shift) => [shift.id, shift]));
  const features = moved.map((plot) => {
    const shift = byId.get(plot.id);
    return {
      type: "Feature",
      properties: {
        ...plot.properties,
        plot_id: plot.id,
        row: shift?.row ?? "",
        dx: round(shift?.dx ?? 0),
        dy: round(shift?.dy ?? 0),
        shift_m: round(shift?.shiftM ?? 0),
        flag: shift?.flag ?? "",
      },
      geometry: { type: "Polygon", coordinates: plot.rings },
    };
  });
  return JSON.stringify(
    {
      type: "FeatureCollection",
      name: "plots_recentered",
      crs: crs.epsg ? { type: "name", properties: { name: `EPSG:${crs.epsg}` } } : undefined,
      features,
    },
    null,
    2,
  );
}

export function csvText(shifts: PlotShift[]) {
  const lines = ["plot_id,row,dx,dy,shift_m,flag"];
  for (const shift of shifts) {
    lines.push([csv(shift.id), shift.row, round(shift.dx), round(shift.dy), round(shift.shiftM), csv(shift.flag)].join(","));
  }
  return lines.join("\n");
}

export function summaryText(shifts: PlotShift[], method: ChmMethod) {
  const stats = summaryStats(shifts);
  const lines = [
    `chm: ${method === "chm" ? "Provided CHM" : method === "dtm" ? "DSM - DTM, phase correlation and a plane" : "DSM - rolling 5th percentile"}`,
    `plots: ${stats.plots}`,
    `median_shift_m: ${fmt(stats.median)}`,
    `p95_shift_m: ${fmt(stats.p95)}`,
    `max_shift_m: ${fmt(stats.max)}`,
    "flags:",
    ...Object.entries(stats.flags).map(([flag, count]) => `  ${flag}: ${count}`),
  ];
  return lines.join("\n");
}

function round(value: number) {
  return Math.round(value * 1000) / 1000;
}

function fmt(value: number) {
  return Number.isFinite(value) ? value.toFixed(3) : "";
}

function csv(value: string) {
  const safe = /^[=+\-@\t]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export async function shapefileZip(plots: Plot[], shifts: PlotShift[], crs: Crs) {
  const moved = shiftedPlots(plots, shifts);
  const byId = new Map(shifts.map((shift) => [shift.id, shift]));
  const records = moved.map((plot) => {
    const shift = byId.get(plot.id);
    return {
      id: plot.id,
      row: shift?.row ?? 0,
      dx: shift?.dx ?? 0,
      dy: shift?.dy ?? 0,
      shift: shift?.shiftM ?? 0,
      flag: shift?.flag ?? "",
      ring: plot.rings[0],
    };
  });
  const shp = writeShp(records.map((record) => record.ring));
  const shx = writeShx(records.map((record) => record.ring));
  const dbf = writeDbf(records);
  const prj = crs.wkt || (crs.epsg ? `EPSG:${crs.epsg}` : "LOCAL_CS[\"Unknown\"]");
  const zip = new JSZip();
  zip.file("plots_recentered.shp", shp);
  zip.file("plots_recentered.shx", shx);
  zip.file("plots_recentered.dbf", dbf);
  zip.file("plots_recentered.prj", prj);
  zip.file("plots_recentered.cpg", "UTF-8");
  return zip.generateAsync({ type: "blob" });
}

function bboxOf(ring: number[][]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return [minX, minY, maxX, maxY];
}

function writeShp(rings: number[][][]) {
  const records = rings.map((ring, index) => polygonRecord(ring, index + 1));
  let fileLength = 50;
  for (const record of records) fileLength += record.length / 2;
  const header = shapeHeader(rings, fileLength);
  return concat([header, ...records]);
}

function writeShx(rings: number[][][]) {
  const header = shapeHeader(rings, 50 + rings.length * 4);
  const index = Buffer.alloc(rings.length * 8);
  let offset = 50;
  rings.forEach((ring, i) => {
    const words = polygonRecord(ring, i + 1).length / 2 - 4;
    index.writeInt32BE(offset, i * 8);
    index.writeInt32BE(words, i * 8 + 4);
    offset += words + 4;
  });
  return concat([header, index]);
}

function shapeHeader(rings: number[][][], fileLengthWords: number) {
  const header = Buffer.alloc(100);
  header.writeInt32BE(9994, 0);
  header.writeInt32BE(fileLengthWords, 24);
  header.writeInt32LE(1000, 28);
  header.writeInt32LE(5, 32);
  const all = rings.flat();
  const [minX, minY, maxX, maxY] = bboxOf(all.length ? all : [[0, 0]]);
  header.writeDoubleLE(minX, 36);
  header.writeDoubleLE(minY, 44);
  header.writeDoubleLE(maxX, 52);
  header.writeDoubleLE(maxY, 60);
  return header;
}

function polygonRecord(ring: number[][], number: number) {
  const [minX, minY, maxX, maxY] = bboxOf(ring);
  const content = 4 + 32 + 4 + 4 + 4 + ring.length * 16;
  const record = Buffer.alloc(8 + content);
  record.writeInt32BE(number, 0);
  record.writeInt32BE(content / 2, 4);
  record.writeInt32LE(5, 8);
  record.writeDoubleLE(minX, 12);
  record.writeDoubleLE(minY, 20);
  record.writeDoubleLE(maxX, 28);
  record.writeDoubleLE(maxY, 36);
  record.writeInt32LE(1, 44);
  record.writeInt32LE(ring.length, 48);
  record.writeInt32LE(0, 52);
  ring.forEach(([x, y], i) => {
    record.writeDoubleLE(x, 56 + i * 16);
    record.writeDoubleLE(y, 64 + i * 16);
  });
  return record;
}

function writeDbf(records: { id: string; row: number; dx: number; dy: number; shift: number; flag: string }[]) {
  const fields = [
    { name: "PLOT_ID", type: "C", size: 32, dec: 0 },
    { name: "ROW", type: "N", size: 8, dec: 0 },
    { name: "DX", type: "N", size: 12, dec: 3 },
    { name: "DY", type: "N", size: 12, dec: 3 },
    { name: "SHIFT_M", type: "N", size: 12, dec: 3 },
    { name: "FLAG", type: "C", size: 64, dec: 0 },
  ];
  const headerLength = 32 + fields.length * 32 + 1;
  const recordLength = 1 + fields.reduce((sum, field) => sum + field.size, 0);
  const file = Buffer.alloc(headerLength + records.length * recordLength + 1);
  file[0] = 0x03;
  const now = new Date();
  file[1] = now.getFullYear() - 1900;
  file[2] = now.getMonth() + 1;
  file[3] = now.getDate();
  file.writeUInt32LE(records.length, 4);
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
  records.forEach((record, index) => {
    const offset = headerLength + index * recordLength;
    file[offset] = 0x20;
    const values = [record.id, String(record.row), record.dx.toFixed(3), record.dy.toFixed(3), record.shift.toFixed(3), record.flag];
    let cursor = offset + 1;
    fields.forEach((field, fieldIndex) => {
      const text = values[fieldIndex].slice(0, field.size);
      if (field.type === "N") file.write(text.padStart(field.size, " "), cursor, "ascii");
      else file.write(text.padEnd(field.size, " "), cursor, "ascii");
      cursor += field.size;
    });
  });
  file[file.length - 1] = 0x1a;
  return file;
}

function concat(parts: Buffer[]) {
  return Buffer.concat(parts);
}

export async function geopackageBlob(plots: Plot[], shifts: PlotShift[], crs: Crs) {
  const SQL = await loadSql();
  const db = new SQL.Database();
  const epsg = crs.epsg ?? 0;
  const wkt = (crs.wkt || "undefined").replaceAll("'", "''");
  db.run("PRAGMA application_id = 1196437808");
  db.run("PRAGMA user_version = 10200");
  db.run(`CREATE TABLE gpkg_spatial_ref_sys (
    srs_name TEXT NOT NULL, srs_id INTEGER NOT NULL PRIMARY KEY, organization TEXT NOT NULL,
    organization_coordsys_id INTEGER NOT NULL, definition TEXT NOT NULL, description TEXT)`);
  db.run(`INSERT INTO gpkg_spatial_ref_sys VALUES ('Undefined cartesian', -1, 'NONE', -1, 'undefined', 'undefined')`);
  db.run(`INSERT INTO gpkg_spatial_ref_sys VALUES ('Undefined geographic', 0, 'NONE', 0, 'undefined', 'undefined')`);
  db.run(`INSERT INTO gpkg_spatial_ref_sys VALUES ('EPSG:${epsg}', ${epsg || 0}, 'EPSG', ${epsg || 0}, '${wkt}', '')`);
  db.run(`CREATE TABLE gpkg_contents (
    table_name TEXT PRIMARY KEY, data_type TEXT, identifier TEXT, description TEXT, last_change TEXT,
    min_x DOUBLE, min_y DOUBLE, max_x DOUBLE, max_y DOUBLE, srs_id INTEGER)`);
  db.run(`CREATE TABLE gpkg_geometry_columns (
    table_name TEXT, column_name TEXT, geometry_type_name TEXT, srs_id INTEGER, z TINYINT, m TINYINT)`);
  db.run(`CREATE TABLE plots (
    fid INTEGER PRIMARY KEY AUTOINCREMENT, geom BLOB, plot_id TEXT, row INTEGER,
    dx DOUBLE, dy DOUBLE, shift_m DOUBLE, flag TEXT)`);
  const moved = shiftedPlots(plots, shifts);
  const byId = new Map(shifts.map((shift) => [shift.id, shift]));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const insert = db.prepare("INSERT INTO plots (geom, plot_id, row, dx, dy, shift_m, flag) VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (const plot of moved) {
    const shift = byId.get(plot.id);
    for (const [x, y] of plot.rings[0]) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    insert.run([gpkgPolygon(plot.rings, epsg || 0), plot.id, shift?.row ?? 0, shift?.dx ?? 0, shift?.dy ?? 0, shift?.shiftM ?? 0, shift?.flag ?? ""]);
  }
  insert.free();
  db.run(
    `INSERT INTO gpkg_contents VALUES ('plots', 'features', 'plots', 'recentered plots', datetime('now'), ${minX}, ${minY}, ${maxX}, ${maxY}, ${epsg || 0})`,
  );
  db.run(`INSERT INTO gpkg_geometry_columns VALUES ('plots', 'geom', 'POLYGON', ${epsg || 0}, 0, 0)`);
  const bytes = db.export();
  db.close();
  return new Blob([Uint8Array.from(bytes)], { type: "application/geopackage+sqlite3" });
}

function gpkgPolygon(rings: number[][][], srs: number) {
  const wkb = wkbPolygon(rings);
  const out = new Uint8Array(8 + wkb.length);
  out[0] = 0x47;
  out[1] = 0x50;
  out[3] = 1;
  new DataView(out.buffer).setInt32(4, srs, true);
  out.set(wkb, 8);
  return out;
}

function wkbPolygon(rings: number[][][]) {
  let points = 0;
  for (const ring of rings) points += ring.length;
  const size = 1 + 4 + 4 + rings.length * 4 + points * 16;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out[0] = 1;
  view.setUint32(1, 3, true);
  view.setUint32(5, rings.length, true);
  let offset = 9;
  for (const ring of rings) {
    view.setUint32(offset, ring.length, true);
    offset += 4;
    for (const [x, y] of ring) {
      view.setFloat64(offset, x, true);
      view.setFloat64(offset + 8, y, true);
      offset += 16;
    }
  }
  return out;
}
