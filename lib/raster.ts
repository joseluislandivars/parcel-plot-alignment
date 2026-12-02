import { fromArrayBuffer, fromBlob, type GeoTIFF, type GeoTIFFImage } from "geotiff";
import { crsFromParts, epsgFromWkt, type Crs } from "@/lib/crs";
import type { Grid } from "@/lib/types";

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

async function imagesOf(blob: Blob, base?: SourceImage | null): Promise<SourceImage[]> {
  const tiff = await openTiff(blob);
  const count = await tiff.getImageCount();
  const out: SourceImage[] = [];
  for (let i = 0; i < count; i++) {
    const image = await tiff.getImage(i);
    const box = image.getBoundingBox();
    const resolution = image.getResolution();
    let resX = Math.abs(resolution[0] || 0);
    let resY = Math.abs(resolution[1] || 0);
    let minX = box[0];
    let minY = box[1];
    let maxX = box[2];
    let maxY = box[3];
    const width = image.getWidth();
    const height = image.getHeight();
    if (base && (!Number.isFinite(resX) || resX === 0 || maxX - minX < resX)) {
      const factor = base.width / width;
      resX = base.resX * factor;
      resY = base.resY * factor;
      minX = base.minX;
      maxY = base.maxY;
      maxX = minX + width * resX;
      minY = maxY - height * resY;
    }
    out.push({ image, resX, resY, minX, minY, maxX, maxY, width, height });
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

function chooseImage(images: SourceImage[], target: number) {
  const usable = images.filter((image) => image.resX >= target / 4);
  const pool = usable.length ? usable : images;
  let best = pool[0];
  let bestScore = Infinity;
  for (const image of pool) {
    const score = Math.abs(Math.log((image.resX || target) / target));
    if (score < bestScore) {
      best = image;
      bestScore = score;
    }
  }
  return best;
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
  ovr?: Blob | null,
  asByte = false,
  options?: { maskAlpha?: boolean },
): Promise<Array<Float32Array | Uint8Array>> {
  const main = await imagesOf(blob);
  const base = main[0];
  const extra = ovr ? await imagesOf(ovr, base) : [];
  const image = chooseImage([...main, ...extra], grid.res);
  const nodata = image.image.getGDALNoData();
  const sampleCount = image.image.getSamplesPerPixel();
  const useBands = bands.map((band) => Math.min(sampleCount - 1, Math.max(0, band)));
  const alphaIndex = options?.maskAlpha ? alphaBandIndex(image.image) : null;
  const readBands = alphaIndex == null ? useBands : [...useBands, alphaIndex];
  const planes = useBands.map(() => (asByte ? new Uint8Array(grid.width * grid.height) : new Float32Array(grid.width * grid.height)));
  const block = 64;
  for (let row0 = 0; row0 < grid.height; row0 += block) {
    const row1 = Math.min(grid.height, row0 + block);
    const north = grid.originY - row0 * grid.res;
    const south = grid.originY - row1 * grid.res;
    const west = grid.originX;
    const east = grid.originX + grid.width * grid.res;
    let c0 = Math.floor((west - image.minX) / image.resX);
    let c1 = Math.ceil((east - image.minX) / image.resX);
    let r0 = Math.floor((image.maxY - north) / image.resY);
    let r1 = Math.ceil((image.maxY - south) / image.resY);
    c0 = Math.max(0, c0);
    r0 = Math.max(0, r0);
    c1 = Math.min(image.width, Math.max(c0 + 1, c1));
    r1 = Math.min(image.height, Math.max(r0 + 1, r1));
    const raw = (await image.image.readRasters({
      window: [c0, r0, c1, r1],
      samples: readBands,
      interleave: false,
    })) as unknown as ArrayLike<number>[];
    const rw = c1 - c0;
    const rh = r1 - r0;
    const arrays = useBands.map((_, index) => raw[index] ?? raw[0]);
    const alpha = alphaIndex == null ? null : raw[useBands.length];
    for (let row = row0; row < row1; row++) {
      const y = grid.originY - (row + 0.5) * grid.res;
      const srcRow = (image.maxY - y) / image.resY - r0 - 0.5;
      for (let col = 0; col < grid.width; col++) {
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
