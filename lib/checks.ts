import { metresPerUnit, sameCrs, type Crs } from "@/lib/crs";
import { centroid } from "@/lib/geometry";
import type { RasterInfo } from "@/lib/raster";
import {
  GSD_DSM_WARN_M,
  GSD_ORTHO_WARN_M,
  ParcelError,
  type Plot,
  type WarningCode,
} from "@/lib/types";

function named(crs: Crs) {
  return crs.epsg != null || Boolean(crs.wkt) || Boolean(crs.proj4);
}

export function assertLayers(boundary: Crs, rgb: RasterInfo, dsm: RasterInfo, dtm: RasterInfo | null, plots: Plot[]) {
  if (!named(boundary)) throw new ParcelError("The boundary has no coordinate system.");
  if (!named(rgb.crs)) throw new ParcelError("The orthomosaic has no coordinate system.");
  if (!named(dsm.crs)) throw new ParcelError("The DSM has no coordinate system.");
  if (dtm && !named(dtm.crs)) throw new ParcelError("The DTM has no coordinate system.");
  if (boundary.geographic || rgb.crs.geographic || dsm.crs.geographic || dtm?.crs.geographic) {
    throw new ParcelError("These coordinates are in degrees. Use a projected CRS in meters.");
  }
  if (!sameCrs(boundary, rgb.crs) || !sameCrs(boundary, dsm.crs)) {
    throw new ParcelError("The boundary and the rasters use different coordinate systems.");
  }
  if (!sameCrs(rgb.crs, dsm.crs)) throw new ParcelError("The orthomosaic and the DSM use different coordinate systems.");
  if (dtm && !sameCrs(dsm.crs, dtm.crs)) throw new ParcelError("The DTM coordinate system does not match the DSM.");
  const scale = metresPerUnit(rgb.crs.unit);
  const tol = 1 / scale;
  const outside = (info: RasterInfo) =>
    plots.filter((plot) => {
      const c = centroid(plot);
      return c.x < info.minX - tol || c.x > info.maxX + tol || c.y < info.minY - tol || c.y > info.maxY + tol;
    }).length;
  const rgbOut = outside(rgb);
  if (rgbOut) throw new ParcelError(`${rgbOut} plots sit outside the orthomosaic.`);
  const dsmOut = outside(dsm);
  if (dsmOut) throw new ParcelError(`${dsmOut} plots sit outside the DSM.`);
  if (dtm) {
    const dtmOut = outside(dtm);
    if (dtmOut) throw new ParcelError(`${dtmOut} plots sit outside the DTM.`);
  }
  const warnings: WarningCode[] = [];
  const gsdOrtho = rgb.resX * scale;
  const gsdDsm = dsm.resX * scale;
  if (gsdOrtho > GSD_ORTHO_WARN_M) warnings.push({ code: "gsd-ortho", gsd: gsdOrtho });
  if (gsdDsm > GSD_DSM_WARN_M) warnings.push({ code: "gsd-dsm", gsd: gsdDsm });
  if (rgb.crs.unit === "ft" || rgb.crs.unit === "us-ft") warnings.push({ code: "units", unit: rgb.crs.unit });
  if (!dsm.vertical) warnings.push({ code: "no-vertical" });
  if (boundary.nad27 || dsm.crs.nad27) warnings.push({ code: "datum-old" });
  return warnings;
}

export function parseRows(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const out = new Set<number>();
  for (const part of trimmed.split(",")) {
    const bit = part.trim();
    if (!bit) continue;
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(bit);
    if (range) {
      let a = Number(range[1]);
      let b = Number(range[2]);
      if (a > b) [a, b] = [b, a];
      if (b - a > 5000) throw new ParcelError("The row list is too long.");
      for (let i = a; i <= b; i++) out.add(i);
      continue;
    }
    if (/^\d+$/.test(bit)) {
      out.add(Number(bit));
      continue;
    }
    throw new ParcelError("Rows should look like 1-4, 8.");
  }
  if (!out.size) throw new ParcelError("Rows should look like 1-4, 8.");
  return out;
}
