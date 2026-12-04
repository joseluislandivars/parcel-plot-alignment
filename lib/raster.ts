import { fromArrayBuffer, fromBlob, type GeoTIFF, type GeoTIFFImage } from "geotiff";
import { crsFromParts, epsgFromWkt, type Crs } from "@/lib/crs";
import { plotBounds } from "@/lib/geometry";
import type { Grid, Plot } from "@/lib/types";

/** Decoded-tile budget. Sized for overview tiles, not a multi-GB mosaic. */
const TILE_CACHE_BYTES = 96 * 1024 * 1024;

export type Region = { minX: number; minY: number; maxX: number; maxY: number };

export const rasterProfile = {
  tileDecodes: 0,
  tileHits: 0,
  sourcePixels: 0,
  levels: [] as number[],
};

export function resetRasterProfile() {
  rasterProfile.tileDecodes = 0;
  rasterProfile.tileHits = 0;
  rasterProfile.sourcePixels = 0;
  rasterProfile.levels = [];
}

export type RasterInfo = {
  crs: Crs;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  resX: number;
  resY: number;
  samples: number;
  nodata: number | null;
  vertical: boolean;
};

type SourceImage = {
  image: GeoTIFFImage;
  resX: number;
  resY: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
};

async function openTiff(blob: Blob): Promise<GeoTIFF> {
  if (typeof FileReader === "undefined") return fromArrayBuffer(await blob.arrayBuffer());
  return fromBlob(blob);
}

async function imagesOf(blob: Blob): Promise<SourceImage[]> {
  const tiff = await openTiff(blob);
  const count = await tiff.getImageCount();
  const base = await tiff.getImage(0);
  const box = base.getBoundingBox();
  const resolution = base.getResolution();
  const fullWidth = base.getWidth(), fullHeight = base.getHeight();
  const out: SourceImage[] = [];
  for (let i = 0; i < count; i++) {
    const image = i === 0 ? base : await tiff.getImage(i);
    const width = image.getWidth(), height = image.getHeight();
    // GDAL overviews commonly omit georeferencing tags. They cover the same
    // extent as image 0, including when their dimensions round up differently.
    const resX = Math.abs(resolution[0]) * fullWidth / width;
    const resY = Math.abs(resolution[1]) * fullHeight / height;
    out.push({ image, resX, resY, minX: box[0], minY: box[1], maxX: box[2], maxY: box[3], width, height });
  }
  return out;
}

function keysOf(image: GeoTIFFImage) {
  return (image.getGeoKeys() ?? {}) as Record<string, number | string | undefined>;
}

export async function readRasterInfo(blob: Blob): Promise<RasterInfo> {
  const main = await imagesOf(blob);
  const base = main[0];
  if (!base) throw new Error("The raster could not be read.");
  const keys = keysOf(base.image);
  const projected = Number(keys.ProjectedCSTypeGeoKey ?? 0);
  const geographic = Number(keys.GeographicTypeGeoKey ?? 0);
  const epsg = projected > 0 ? projected : geographic > 0 ? geographic : null;
  const citation = typeof keys.GTCitationGeoKey === "string" ? keys.GTCitationGeoKey : null;
  const unitKey = Number(keys.ProjLinearUnitsGeoKey ?? 0);
  let wkt = citation;
  if (unitKey === 9002) wkt = `${wkt ?? ""} UNIT["foot",0.3048]`;
  if (unitKey === 9003) wkt = `${wkt ?? ""} UNIT["US survey foot",0.3048006096012192]`;
  const model = Number(keys.GTModelTypeGeoKey ?? 0);
  const crs = crsFromParts(epsg, wkt);
  if (model === 2 || geographic > 0 && projected === 0) crs.geographic = true;
  if (crs.geographic) crs.unit = "degree";
  if (unitKey === 9002) crs.unit = "ft";
  if (unitKey === 9003) crs.unit = "us-ft";
  if (unitKey === 9001) crs.unit = "m";
  const vertical = Number(keys.VerticalCSTypeGeoKey ?? 0) > 0 || Number(keys.VerticalUnitsGeoKey ?? 0) > 0;
  return {
    crs,
    minX: base.minX,
    minY: base.minY,
    maxX: base.maxX,
    maxY: base.maxY,
    width: base.width,
    height: base.height,
    resX: base.resX,
    resY: base.resY,
    samples: base.image.getSamplesPerPixel(),
    nodata: base.image.getGDALNoData(),
    vertical,
  };
}

/** Pixel size used to compare a level with the requested ground resolution. */
export function levelResolution(image: { resX: number; resY: number }) {
  return Math.max(image.resX, image.resY);
}

/**
 * Finest level that is still as fine as `target`, choosing the one closest to it.
 * A coarser overview is used only when every level is coarser than requested.
 */
export function chooseOverview<T extends { resX: number; resY: number }>(images: T[], target: number): T {
  if (!images.length) throw new Error("The raster could not be read.");
  const fine = images.filter((image) => levelResolution(image) <= target * (1 + 1e-4));
  const pool = fine.length ? fine : images;
  let best = pool[0];
  for (const image of pool) {
    const better = fine.length
      ? levelResolution(image) > levelResolution(best)
      : levelResolution(image) < levelResolution(best);
    if (better) best = image;
  }
  return best;
}

type CachedTile = { width: number; height: number; planes: ArrayLike<number>[]; bytes: number };

type TileCache = {
  bytes: number;
  map: Map<string, CachedTile>;
  order: string[];
};

export type RasterSession = {
  images: SourceImage[];
  cache: TileCache;
};

export async function openRaster(blob: Blob): Promise<RasterSession> {
  return { images: await imagesOf(blob), cache: { bytes: 0, map: new Map(), order: [] } };
}

function touchTile(cache: TileCache, key: string) {
  const index = cache.order.indexOf(key);
  if (index >= 0) cache.order.splice(index, 1);
  cache.order.push(key);
}

function evictTiles(cache: TileCache) {
  while (cache.bytes > TILE_CACHE_BYTES && cache.order.length) {
    const key = cache.order.shift();
    if (!key) break;
    const tile = cache.map.get(key);
    cache.map.delete(key);
    if (tile) cache.bytes -= tile.bytes;
  }
}

async function cachedTile(session: RasterSession, image: SourceImage, index: number, tx: number, ty: number) {
  const key = `${index}:${tx}:${ty}`;
  const hit = session.cache.map.get(key);
  if (hit) {
    rasterProfile.tileHits += 1;
    touchTile(session.cache, key);
    return hit;
  }
  const tileWidth = image.image.getTileWidth();
  const tileHeight = image.image.getTileHeight();
  const c0 = tx * tileWidth;
  const r0 = ty * tileHeight;
  const c1 = Math.min(image.width, c0 + tileWidth);
  const r1 = Math.min(image.height, r0 + tileHeight);
  rasterProfile.tileDecodes += 1;
  const sampleCount = image.image.getSamplesPerPixel();
  const raw = (await image.image.readRasters({
    window: [c0, r0, c1, r1],
    samples: Array.from({ length: sampleCount }, (_, sample) => sample),
    interleave: false,
  })) as unknown as ArrayLike<number>[];
  const planes = Array.from({ length: sampleCount }, (_, sample) => raw[sample] ?? raw[0]);
  const bytes = planes.reduce((sum, plane) => sum + (plane instanceof ArrayBuffer ? plane.byteLength : (plane as { byteLength?: number }).byteLength ?? plane.length * 4), 0);
  const tile = { width: c1 - c0, height: r1 - r0, planes, bytes };
  if (bytes <= TILE_CACHE_BYTES) {
    session.cache.map.set(key, tile);
    session.cache.bytes += bytes;
    touchTile(session.cache, key);
    evictTiles(session.cache);
  }
  return tile;
}

async function readWindow(session: RasterSession, image: SourceImage, index: number, c0: number, r0: number, c1: number, r1: number, samples: number[]) {
  const width = c1 - c0;
  const height = r1 - r0;
  const planes = samples.map(() => new Float64Array(width * height));
  if (width <= 0 || height <= 0) return planes;
  rasterProfile.sourcePixels += width * height * samples.length;
  const tileWidth = image.image.getTileWidth();
  const tileHeight = image.image.getTileHeight();
  const tx0 = Math.max(0, Math.floor(c0 / tileWidth));
  const ty0 = Math.max(0, Math.floor(r0 / tileHeight));
  const tx1 = Math.ceil(c1 / tileWidth);
  const ty1 = Math.ceil(r1 / tileHeight);
  for (let ty = ty0; ty < ty1; ty++) {
    for (let tx = tx0; tx < tx1; tx++) {
      const tile = await cachedTile(session, image, index, tx, ty);
      const originC = tx * tileWidth;
      const originR = ty * tileHeight;
      const srcC0 = Math.max(c0, originC);
      const srcR0 = Math.max(r0, originR);
      const srcC1 = Math.min(c1, originC + tile.width);
      const srcR1 = Math.min(r1, originR + tile.height);
      for (let sampleIndex = 0; sampleIndex < samples.length; sampleIndex++) {
        const src = tile.planes[samples[sampleIndex]] ?? tile.planes[0];
        const dest = planes[sampleIndex];
        for (let row = srcR0; row < srcR1; row++) {
          const from = (row - originR) * tile.width + (srcC0 - originC);
          const to = (row - r0) * width + (srcC0 - c0);
          const count = srcC1 - srcC0;
          for (let col = 0; col < count; col++) dest[to + col] = src[from + col];
        }
      }
    }
  }
  return planes;
}

/** Plot boxes plus margin, merged when they share tiles. Sorted from north to south. */
export function plotRegions(plots: Plot[], margin: number): Region[] {
  const regions = plots.map((plot) => {
    const box = plotBounds(plot);
    return { minX: box.minX - margin, minY: box.minY - margin, maxX: box.maxX + margin, maxY: box.maxY + margin };
  });
  let items = regions.slice().sort((a, b) => b.maxY - a.maxY || a.minX - b.minX);
  let merged = true;
  while (merged) {
    merged = false;
    const next: Region[] = [];
    for (const region of items) {
      const hit = next.find((item) => region.minX <= item.maxX + margin && region.maxX >= item.minX - margin && region.minY <= item.maxY + margin && region.maxY >= item.minY - margin);
      if (!hit) next.push({ ...region });
      else {
        hit.minX = Math.min(hit.minX, region.minX);
        hit.minY = Math.min(hit.minY, region.minY);
        hit.maxX = Math.max(hit.maxX, region.maxX);
        hit.maxY = Math.max(hit.maxY, region.maxY);
        merged = true;
      }
    }
    items = next;
  }
  return items;
}

function columnSpans(grid: Grid, regions: Region[] | undefined, row0: number, row1: number) {
  if (!regions) return [{ col0: 0, col1: grid.width }];
  const north = grid.originY - row0 * grid.res;
  const south = grid.originY - row1 * grid.res;
  const spans: { col0: number; col1: number }[] = [];
  for (const region of regions) {
    if (region.maxY <= south || region.minY >= north) continue;
    const col0 = Math.max(0, Math.floor((region.minX - grid.originX) / grid.res));
    const col1 = Math.min(grid.width, Math.ceil((region.maxX - grid.originX) / grid.res));
    if (col0 < col1) spans.push({ col0, col1 });
  }
  spans.sort((a, b) => a.col0 - b.col0);
  const merged: { col0: number; col1: number }[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span.col0 <= last.col1 + 2) last.col1 = Math.max(last.col1, span.col1);
    else merged.push({ ...span });
  }
  return merged;
}

function isNoData(value: number, nodata: number | null) {
  if (!Number.isFinite(value)) return true;
  if (nodata == null) return false;
  return value === nodata || (Math.abs(value - nodata) <= 1e-6 * Math.max(1, Math.abs(nodata)));
}

/** Associated (1) or unassociated (2) extra sample, or null when band 4 is not alpha. */
function alphaBandIndex(image: GeoTIFFImage): number | null {
  const samples = image.getSamplesPerPixel();
  if (samples < 4) return null;
  const photo = Number(image.fileDirectory.getValue("PhotometricInterpretation") ?? 0);
  const extra = image.fileDirectory.getValue("ExtraSamples");
  const values = extra == null ? [] : Array.from(extra as ArrayLike<number>, (item) => Number(item));
  const colorCount = photo === 2 ? 3 : 1;
  for (let i = 0; i < values.length; i++) {
    if (values[i] !== 1 && values[i] !== 2) continue;
    const index = colorCount + i;
    if (index < samples) return index;
  }
  return null;
}

function sourceAlpha(alpha: ArrayLike<number>, width: number, height: number, col: number, row: number) {
  const c = Math.max(0, Math.min(width - 1, Math.round(col)));
  const r = Math.max(0, Math.min(height - 1, Math.round(row)));
  return alpha[r * width + c];
}

export async function sampleRaster(
  blob: Blob,
  grid: Grid,
  bands: number[],
  asByte = false,
  options?: { maskAlpha?: boolean; regions?: Region[]; session?: RasterSession },
): Promise<Array<Float32Array | Uint8Array>> {
  const session = options?.session ?? await openRaster(blob);
  const image = chooseOverview(session.images, grid.res);
  const resolvedIndex = Math.max(0, session.images.indexOf(image));
  rasterProfile.levels.push(levelResolution(image));
  const nodata = image.image.getGDALNoData();
  const sampleCount = image.image.getSamplesPerPixel();
  const useBands = bands.map((band) => Math.min(sampleCount - 1, Math.max(0, band)));
  const alphaIndex = options?.maskAlpha ? alphaBandIndex(image.image) : null;
  const readBands = alphaIndex == null ? useBands : [...useBands, alphaIndex];
  const planes = useBands.map(() => {
    if (asByte) return new Uint8Array(grid.width * grid.height);
    const out = new Float32Array(grid.width * grid.height);
    if (options?.regions) out.fill(NaN);
    return out;
  });
  const block = 64;
  for (let row0 = 0; row0 < grid.height; row0 += block) {
    const row1 = Math.min(grid.height, row0 + block);
    const spans = columnSpans(grid, options?.regions, row0, row1);
    for (const span of spans) {
      const north = grid.originY - row0 * grid.res;
      const south = grid.originY - row1 * grid.res;
      const west = grid.originX + span.col0 * grid.res;
      const east = grid.originX + span.col1 * grid.res;
      let c0 = Math.floor((west - image.minX) / image.resX) - 1;
      let c1 = Math.ceil((east - image.minX) / image.resX) + 1;
      let r0 = Math.floor((image.maxY - north) / image.resY) - 1;
      let r1 = Math.ceil((image.maxY - south) / image.resY) + 1;
      if (image.width < 1 || image.height < 1) continue;
      c0 = Math.max(0, Math.min(image.width - 1, c0));
      r0 = Math.max(0, Math.min(image.height - 1, r0));
      c1 = Math.max(c0 + 1, Math.min(image.width, c1));
      r1 = Math.max(r0 + 1, Math.min(image.height, r1));
      const raw = await readWindow(session, image, resolvedIndex, c0, r0, c1, r1, readBands);
      const rw = c1 - c0;
      const rh = r1 - r0;
      const arrays = useBands.map((_, index) => raw[index] ?? raw[0]);
      const alpha = alphaIndex == null ? null : raw[useBands.length];
      for (let row = row0; row < row1; row++) {
        const y = grid.originY - (row + 0.5) * grid.res;
        const srcRow = (image.maxY - y) / image.resY - r0 - 0.5;
        for (let col = span.col0; col < span.col1; col++) {
          const x = grid.originX + (col + 0.5) * grid.res;
          const srcCol = (x - image.minX) / image.resX - c0 - 0.5;
          const dest = row * grid.width + col;
          const masked = alpha != null && sourceAlpha(alpha, rw, rh, srcCol, srcRow) === 0;
          for (let band = 0; band < useBands.length; band++) {
            const value = masked ? null : bilinear(arrays[band], rw, rh, srcCol, srcRow, nodata);
            if (asByte) {
              const byte = value == null ? 0 : value <= 1.5 ? Math.round(value * 255) : Math.round(value);
              (planes[band] as Uint8Array)[dest] = Math.max(0, Math.min(255, byte));
            } else {
              (planes[band] as Float32Array)[dest] = value == null ? NaN : value;
            }
          }
        }
      }
    }
  }
  return planes;
}

function bilinear(data: ArrayLike<number>, width: number, height: number, col: number, row: number, nodata: number | null) {
  if (width <= 0 || height <= 0) return null;
  const c = Math.max(0, Math.min(width - 1, col));
  const r = Math.max(0, Math.min(height - 1, row));
  const c0 = Math.floor(c);
  const r0 = Math.floor(r);
  const c1 = Math.min(width - 1, c0 + 1);
  const r1 = Math.min(height - 1, r0 + 1);
  const v00 = data[r0 * width + c0];
  const v10 = data[r0 * width + c1];
  const v01 = data[r1 * width + c0];
  const v11 = data[r1 * width + c1];
  if ([v00, v10, v01, v11].some((value) => isNoData(value, nodata))) {
    const finite = [v00, v10, v01, v11].filter((value) => !isNoData(value, nodata));
    if (!finite.length) return null;
    return finite.reduce((sum, value) => sum + value, 0) / finite.length;
  }
  const tx = c - c0;
  const ty = r - r0;
  return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
}

export function worldEpsg(wkt: string | null, fallback: number | null) {
  return epsgFromWkt(wkt) ?? fallback;
}
