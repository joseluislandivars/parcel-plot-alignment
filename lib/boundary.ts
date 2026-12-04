import JSZip from "jszip";
import proj4 from "proj4";
import shp from "shpjs";
import initSqlJs, { type Database, type SqlJsStatic } from "sql.js";
import { crsFromParts, epsgFromWkt, type Crs } from "@/lib/crs";
import { assertUniqueIds, closed, validatePlot } from "@/lib/geometry";
import { ParcelError, type Plot } from "@/lib/types";

export type BoundaryFile = {
  plots: Plot[];
  crs: Crs;
  name: string;
};

type GeoJson = {
  type?: string;
  features?: GeoJson[];
  geometry?: GeoJson;
  geometries?: GeoJson[];
  coordinates?: number[][][] | number[][][][];
  properties?: Record<string, unknown> | null;
  crs?: { properties?: { name?: string } };
};

export const SHAPEFILE_ZIP_MESSAGE = "Upload shapefiles as a .zip that includes the .shp, .shx, .dbf and .prj files.";

/** Validate selections and drops before reading any file content. */
export function assertBoundaryFiles(files: { name: string }[]) {
  if (files.some((file) => /\.(?:shp|shx|dbf|prj|cpg|qmd|qix|sbn|xml)$/i.test(file.name))) {
    throw new ParcelError(SHAPEFILE_ZIP_MESSAGE);
  }
}

export async function parseBoundary(name: string, data: ArrayBuffer): Promise<BoundaryFile> {
  assertBoundaryFiles([{ name }]);
  const lower = name.toLowerCase();
  if (lower.endsWith(".geojson") || lower.endsWith(".json")) return fromGeoJson(name, JSON.parse(new TextDecoder().decode(data)) as GeoJson);
  if (lower.endsWith(".zip")) return fromShapefile(name, data);
  if (lower.endsWith(".gpkg")) return fromGpkg(name, data);
  throw new ParcelError("Use a zipped shapefile, a GeoPackage, or a GeoJSON file.");
}

function fromGeoJson(name: string, json: GeoJson): BoundaryFile {
  const features = collectFeatures(json);
  if (!features.length) throw new ParcelError("No polygon was found in this file.");
  const epsg = epsgFromName(json.crs?.properties?.name);
  const coords = features.flatMap((feature) => feature.rings.flat(2));
  const looksDegrees = coords.every((value, index) => Math.abs(value) <= (index % 2 === 0 ? 180 : 90));
  const crs = epsg != null ? crsFromParts(epsg, null) : looksDegrees ? crsFromParts(4326, null) : crsFromParts(null, null);
  const plots = withIds(features);
  plots.forEach((plot) => validatePlot(plot, crs.geographic ? 0 : undefined));
  assertUniqueIds(plots);
  return { plots, crs, name };
}

export function reprojectGeoJson(boundary: BoundaryFile, target: Crs): BoundaryFile {
  if (!/\.(geojson|json)$/i.test(boundary.name) || boundary.crs.epsg !== 4326) return boundary;
  try {
    if (!target.proj4 || target.geographic) throw new Error();
    const plots = boundary.plots.map((plot) => ({ ...plot, rings: plot.rings.map((ring) => ring.map((point) => {
      const projected = proj4("WGS84", target.proj4 as string, point);
      if (!projected.every(Number.isFinite)) throw new Error();
      return projected;
    })) }));
    plots.forEach((plot) => validatePlot(plot));
    return { ...boundary, plots, crs: target };
  } catch {
    throw new ParcelError("Could not reproject the GeoJSON to the orthomosaic coordinate system.");
  }
}

function collectFeatures(json: GeoJson) {
  const out: { rings: number[][][]; props: Record<string, unknown> }[] = [];
  const visit = (node: GeoJson | undefined) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "FeatureCollection") node.features?.forEach(visit);
    else if (node.type === "Feature") visit(node.geometry);
    else if (node.type === "GeometryCollection") node.geometries?.forEach(visit);
    else if (node.type === "Polygon" && Array.isArray(node.coordinates)) {
      out.push({ rings: (node.coordinates as number[][][]).map(closed), props: propsOf(json, node) });
    } else if (node.type === "MultiPolygon" && Array.isArray(node.coordinates)) {
      for (const polygon of node.coordinates as number[][][][]) {
        out.push({ rings: polygon.map(closed), props: propsOf(json, node) });
      }
    }
  };
  const propsOf = (root: GeoJson, node: GeoJson) => {
    if (node.properties) return node.properties;
    const owner = root.features?.find((feature) => feature.geometry === node);
    return owner?.properties ?? {};
  };
  if (json.type === "Feature") {
    const props = json.properties ?? {};
    const geometry = json.geometry;
    if (geometry?.type === "Polygon" && geometry.coordinates) {
      out.push({ rings: (geometry.coordinates as number[][][]).map(closed), props });
    } else if (geometry?.type === "MultiPolygon" && geometry.coordinates) {
      for (const polygon of geometry.coordinates as number[][][][]) out.push({ rings: polygon.map(closed), props });
    }
  } else if (json.type === "FeatureCollection") {
    for (const feature of json.features ?? []) {
      const props = feature.properties ?? {};
      const geometry = feature.geometry;
      if (geometry?.type === "Polygon" && geometry.coordinates) out.push({ rings: (geometry.coordinates as number[][][]).map(closed), props });
      else if (geometry?.type === "MultiPolygon" && geometry.coordinates) {
        for (const polygon of geometry.coordinates as number[][][][]) out.push({ rings: polygon.map(closed), props });
      }
    }
  } else visit(json);
  return out;
}

function epsgFromName(name?: string) {
  if (!name) return null;
  if (/CRS:?84$/i.test(name)) return 4326;
  const match = name.match(/(?:EPSG|epsg)(?:::|\/|:)(\d+)/);
  return match ? Number(match[1]) : null;
}

function numberProp(props: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = props[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  }
  return undefined;
}

function idText(value: unknown) {
  if (value == null || value === "") return null;
  return String(value);
}

function withIds(features: { rings: number[][][]; props: Record<string, unknown> }[]): Plot[] {
  const keys = [...new Set(features.flatMap((feature) => Object.keys(feature.props)))];
  const key = keys.find((candidate) => {
    const ids = features.map((feature) => idText(feature.props[candidate]));
    return ids.every((id) => id != null) && new Set(ids).size === ids.length;
  });
  return features.map((feature, index) => {
    const raw = key ? feature.props[key] : index + 1;
    if (key && idText(raw) == null) throw new ParcelError("A plot is missing an id.");
    const row = numberProp(feature.props, ["row", "Row", "ROW", "Row name", "row name", "ROW NAME"]);
    const col = numberProp(feature.props, ["col", "Col", "COL", "column", "Column"]);
    return { id: String(raw), rings: feature.rings, row, col, properties: { ...feature.props } };
  });
}

async function fromShapefile(name: string, data: ArrayBuffer): Promise<BoundaryFile> {
  const zip = await JSZip.loadAsync(data);
  const entries = Object.entries(zip.files).filter(([, entry]) => !entry.dir);
  const shape = entries.find(([file]) => /\.shp$/i.test(file));
  if (!shape) throw new ParcelError("No polygon was found in this file.");
  const stem = shape[0].slice(0, -4).toLowerCase();
  const matching = entries.filter(([file]) => file.slice(0, file.lastIndexOf(".")).toLowerCase() === stem);
  const prjEntry = matching.find(([file]) => /\.prj$/i.test(file));
  const prj = prjEntry ? await prjEntry[1].async("string") : null;
  // Normalize the names for shpjs and omit .prj so it keeps the source CRS.
  // Unrelated metadata and other shapefiles are never handed to the parser.
  const bare = new JSZip();
  for (const [file, entry] of matching) {
    const extension = file.slice(file.lastIndexOf(".")).toLowerCase();
    if ([".shp", ".shx", ".dbf", ".cpg"].includes(extension)) bare.file(`boundary${extension}`, await entry.async("uint8array"));
  }
  const geo = (await shp(await bare.generateAsync({ type: "arraybuffer" }))) as GeoJson | GeoJson[];
  const collection = Array.isArray(geo) ? { type: "FeatureCollection", features: geo.flatMap((item) => item.features ?? [item]) } : geo;
  const parsed = fromGeoJson(name, collection);
  const bareEpsg = prj?.trim().match(/^EPSG:(\d+)$/i);
  const crs = prj ? (bareEpsg ? crsFromParts(Number(bareEpsg[1]), null) : crsFromParts(epsgFromWkt(prj), prj)) : parsed.crs;
  return { ...parsed, crs };
}

let sqlPromise: Promise<SqlJsStatic> | null = null;

export function loadSql() {
  sqlPromise ??= (async () => {
    if (typeof window === "undefined") {
      const { readFileSync } = await import("node:fs");
      const { createRequire } = await import("node:module");
      const require = createRequire(import.meta.url);
      const wasm = readFileSync(require.resolve("sql.js/dist/sql-wasm.wasm"));
      return initSqlJs({ wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer });
    }
    return initSqlJs({ locateFile: () => "/sql-wasm.wasm" });
  })();
  return sqlPromise;
}

async function fromGpkg(name: string, data: ArrayBuffer): Promise<BoundaryFile> {
  const SQL = await loadSql();
  const db = new SQL.Database(new Uint8Array(data));
  try {
    const columns = db.exec("SELECT table_name, column_name, srs_id FROM gpkg_geometry_columns");
    const row = columns[0]?.values[0];
    if (!row) throw new ParcelError("No polygon was found in this file.");
    const table = String(row[0]);
    const column = String(row[1]);
    const srsId = Number(row[2]);
    const srs = db.exec(`SELECT organization_coordsys_id, definition FROM gpkg_spatial_ref_sys WHERE srs_id = ${srsId}`);
    const epsg = srs[0]?.values[0] ? Number(srs[0].values[0][0]) : null;
    const wkt = srs[0]?.values[0]?.[1] ? String(srs[0].values[0][1]) : null;
    const crs = crsFromParts(epsg && epsg > 0 ? epsg : epsgFromWkt(wkt), wkt);
    const rows = selectObjects(db, table);
    const features = rows.flatMap((record) => {
      const blob = record[column];
      if (!(blob instanceof Uint8Array)) return [];
      const polygons = parseGpkgGeometry(blob);
      const props = { ...record };
      delete props[column];
      return polygons.map((rings) => ({ rings, props }));
    });
    if (!features.length) throw new ParcelError("No polygon was found in this file.");
    const plots = withIds(features);
    plots.forEach((plot) => validatePlot(plot, crs.geographic ? 0 : undefined));
    assertUniqueIds(plots);
    return { plots, crs, name };
  } finally {
    db.close();
  }
}

function selectObjects(db: Database, table: string) {
  const stmt = db.prepare(`SELECT * FROM "${table.replaceAll('"', '""')}"`);
  const rows: Record<string, unknown>[] = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

export function parseGpkgGeometry(buf: Uint8Array): number[][][][] {
  if (buf.length < 8 || buf[0] !== 0x47 || buf[1] !== 0x50) return [];
  const flags = buf[3];
  const little = (flags & 1) === 1;
  const envelope = (flags >> 1) & 7;
  const envLen = envelope === 1 ? 32 : envelope === 2 || envelope === 3 ? 48 : envelope === 4 ? 64 : 0;
  return readWkbPolygons(buf.subarray(8 + envLen), little);
}

function readWkbPolygons(buf: Uint8Array, fallbackLittle: boolean): number[][][][] {
  if (buf.length < 5) return [];
  const little = buf[0] === 1 ? true : buf[0] === 0 ? false : fallbackLittle;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let type = view.getUint32(1, little);
  let offset = 5;
  if (type & 0x20000000) {
    type &= ~0x20000000;
    offset += 4;
  }
  if (type === 3) return [readPolygon(view, offset, little).rings];
  if (type === 6) {
    const count = view.getUint32(offset, little);
    offset += 4;
    const polygons: number[][][][] = [];
    for (let i = 0; i < count; i++) {
      const nested = readWkbPolygons(buf.subarray(offset), little);
      polygons.push(...nested);
      offset += wkbSize(buf.subarray(offset));
    }
    return polygons;
  }
  return [];
}

function readPolygon(view: DataView, offset: number, little: boolean) {
  const ringsCount = view.getUint32(offset, little);
  offset += 4;
  const rings: number[][][] = [];
  for (let r = 0; r < ringsCount; r++) {
    const points = view.getUint32(offset, little);
    offset += 4;
    const ring: number[][] = [];
    for (let p = 0; p < points; p++) {
      ring.push([view.getFloat64(offset, little), view.getFloat64(offset + 8, little)]);
      offset += 16;
    }
    rings.push(closed(ring));
  }
  return { rings, offset };
}

function wkbSize(buf: Uint8Array) {
  const little = buf[0] === 1;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let type = view.getUint32(1, little);
  let offset = 5;
  if (type & 0x20000000) {
    type &= ~0x20000000;
    offset += 4;
  }
  if (type === 3) return readPolygon(view, offset, little).offset;
  return buf.length;
}
