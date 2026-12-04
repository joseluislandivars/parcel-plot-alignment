import proj4 from "proj4";
import statePlaneDefinitions from "@/lib/nad83-state-plane.json";

// NAD83 State Plane names and definitions from the PROJ/EPSG registry.
const statePlanes = Object.entries(statePlaneDefinitions) as [string, [number, string]][];

const US_FOOT = 1200 / 3937;
const FOOT = 0.3048;

export type LinearUnit = "m" | "ft" | "us-ft" | "degree" | "unknown";

export type Crs = {
  epsg: number | null;
  wkt: string | null;
  proj4: string | null;
  unit: LinearUnit;
  geographic: boolean;
  nad27: boolean;
};

export function epsgFromWkt(wkt: string | null | undefined) {
  if (!wkt) return null;
  // Only the root authority identifies the projected CRS; nested IDs identify
  // the datum, ellipsoid, units, or base geographic CRS instead.
  let depth = 0, quoted = false;
  for (let i = 0; i < wkt.length; i++) {
    const c = wkt[i];
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === '[') depth++;
    else if (c === ']') depth--;
    else if (depth === 1) {
      const match = /^(?:AUTHORITY|ID)\s*\[\s*"EPSG"\s*,\s*"?(\d+)"?\s*\]/i.exec(wkt.slice(i));
      if (match) return Number(match[1]);
    }
  }
  const datum = datumOf(wkt);
  const params = paramsOf(wkt);
  const lon = params.central_meridian ?? params.longitude_of_natural_origin;
  const northing = params.false_northing;
  const latitude = params.latitude_of_origin ?? params.latitude_of_natural_origin;
  const easting = params.false_easting;
  const scale = params.scale_factor ?? params.scale_factor_at_natural_origin;
  if (/transverse[_ ]mercator/i.test(wkt) && lon != null && northing != null && easting != null && scale != null && Math.abs(easting - 500000) < 0.01 && Math.abs(scale - 0.9996) < 1e-8 && latitude != null && Math.abs(latitude) < 1e-8) {
    const zone = Math.round((lon + 183) / 6);
    if (zone >= 1 && zone <= 60 && Math.abs(lon - (-183 + 6 * zone)) < 1e-7 && (Math.abs(northing) < 0.01 || Math.abs(northing - 10000000) < 0.01)) {
      if (datum === "WGS84") return (northing > 1000000 ? 32700 : 32600) + zone;
      if (datum === "NAD83" && northing < 0.01 && zone <= 23) return 26900 + zone;
    }
  }
  const rootName = /^(?:PROJCS|PROJCRS)\s*\[\s*"([^"]+)"/i.exec(wkt.trim())?.[1];
  const statePlane = statePlanes.find(([name]) => name.toLowerCase() === rootName?.toLowerCase());
  if (statePlane) {
    try {
      // A familiar name alone is not enough: check that the definition agrees.
      const point = [2300000, 10000000];
      const mapped = proj4(wkt, statePlane[1][1], point);
      if (mapped.every(Number.isFinite) && Math.hypot(mapped[0] - point[0], mapped[1] - point[1]) < 0.01) return statePlane[1][0];
    } catch { /* Let proj4js handle an unfamiliar definition below. */ }
  }
  // ESRI-style .prj files (ArcGIS, QGIS exports) carry no AUTHORITY, only the name, e.g. "WGS_1984_UTM_Zone_15N".
  if (Object.keys(params).length) return null;
  const utm = wkt.match(/PROJCS\s*\[\s*"(WGS[_ ]?(?:19)?84|NAD[_ ]?(?:19)?83)[_ /]*(?:\(?\w+\)?[_ /]*)?UTM[_ ]*Zone[_ ]*(\d{1,2})([NS])?/i);
  if (!utm) return null;
  const zone = Number(utm[2]);
  if (zone < 1 || zone > 60) return null;
  if (/NAD/i.test(utm[1])) return utm[3]?.toUpperCase() === "S" || zone > 23 ? null : 26900 + zone;
  return (utm[3]?.toUpperCase() === "S" ? 32700 : 32600) + zone;
}

export function epsgToProj4(epsg: number | null): string | null {
  if (epsg == null) return null;
  if (epsg === 4326 || epsg === 4269) return "+proj=longlat +datum=WGS84 +no_defs";
  if (epsg === 3857) {
    return "+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs";
  }
  if (epsg >= 32601 && epsg <= 32660) return `+proj=utm +zone=${epsg - 32600} +datum=WGS84 +units=m +no_defs`;
  if (epsg >= 32701 && epsg <= 32760) return `+proj=utm +zone=${epsg - 32700} +south +datum=WGS84 +units=m +no_defs`;
  if (epsg >= 26901 && epsg <= 26923) return `+proj=utm +zone=${epsg - 26900} +datum=NAD83 +units=m +no_defs`;
  return statePlanes.find(([, definition]) => definition[0] === epsg)?.[1][1] ?? null;
}

function stripOuter(wkt: string, name: string) {
  const upper = wkt.toUpperCase();
  const token = name.toUpperCase();
  const start = upper.indexOf(token);
  if (start < 0) return null;
  const bracket = wkt.indexOf("[", start);
  if (bracket < 0) return null;
  let depth = 0;
  for (let i = bracket; i < wkt.length; i++) {
    if (wkt[i] === "[") depth += 1;
    else if (wkt[i] === "]") {
      depth -= 1;
      if (depth === 0) return wkt.slice(bracket + 1, i);
    }
  }
  return null;
}

function paramsOf(body: string) {
  const out: Record<string, number> = {};
  const re = /PARAMETER\s*\[\s*"([^"]+)"\s*,\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(?:\s*\]|\s*,)/gi;
  for (const match of body.matchAll(re)) out[match[1].toLowerCase().replace(/\s+/g, "_")] = Number(match[2]);
  return out;
}

function datumOf(wkt: string) {
  const upper = wkt.toUpperCase();
  if (upper.includes("NAD27") || upper.includes("NAD_1927") || upper.includes("NORTH_AMERICAN_1927")) return "NAD27";
  if (upper.includes("NAD83") || upper.includes("NAD_1983") || upper.includes("NORTH_AMERICAN_1983")) return "NAD83";
  if (/WGS[_ ]?(?:19)?84|WORLD[_ ]GEODETIC[_ ]SYSTEM[_ ]1984/i.test(wkt)) return "WGS84";
  return "unknown";
}

function unitOfProjected(wkt: string): LinearUnit {
  const proj = stripOuter(wkt, "PROJCS") ?? stripOuter(wkt, "PROJCRS");
  const body = proj ?? wkt;
  const withoutGeog = body;
  const matches = [...withoutGeog.matchAll(/(?:LENGTHUNIT|UNIT)\s*\[\s*"([^"]+)"\s*,\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/gi)];
  const match = matches.at(-1);
  if (!match) {
    if (/degree/i.test(wkt) && !/PROJCS|PROJCRS/i.test(wkt)) return "degree";
    return "m";
  }
  const name = match[1].toLowerCase();
  const value = Number(match[2]);
  if (name.includes("degree") || value < 0.1) return "degree";
  if (name.includes("foot") || name.includes("feet")) {
    return Math.abs(value - US_FOOT) < 1e-8 ? "us-ft" : "ft";
  }
  if (Math.abs(value - US_FOOT) < 1e-7) return "us-ft";
  if (Math.abs(value - FOOT) < 1e-6) return "ft";
  return "m";
}

export function wktToProj4(wkt: string | null): string | null {
  if (!wkt) return null;
  const known = epsgToProj4(epsgFromWkt(wkt));
  if (known) return known;
  // proj4js understands both ESRI and OGC dialects, including state-plane
  // projections. Preserve the original definition instead of guessing a datum.
  try {
    proj4(wkt, "WGS84", [0, 0]);
    return wkt;
  } catch {
    return null;
  }
}

export function crsFromParts(epsg: number | null, wkt: string | null): Crs {
  const definition = epsgToProj4(epsg);
  const unit = wkt ? unitOfProjected(wkt) : epsg === 4326 || epsg === 4269 ? "degree" : definition?.includes("+units=us-ft") ? "us-ft" : definition?.includes("+units=ft") ? "ft" : "m";
  const geographic = unit === "degree" || epsg === 4326 || epsg === 4269;
  const text = `${wkt ?? ""} ${epsg ?? ""}`.toUpperCase();
  return {
    epsg,
    wkt,
    proj4: wktToProj4(wkt) ?? epsgToProj4(epsg),
    unit: geographic ? "degree" : unit,
    geographic,
    nad27: text.includes("NAD27") || text.includes("NAD_1927") || epsg === 4267,
  };
}

export function metresPerUnit(unit: LinearUnit) {
  if (unit === "ft") return FOOT;
  if (unit === "us-ft") return US_FOOT;
  return 1;
}

export function sameCrs(a: Crs, b: Crs) {
  if (a.epsg != null && b.epsg != null) return a.epsg === b.epsg;
  if (a.wkt && b.wkt) {
    const norm = (value: string) => value.replace(/\s+/g, "").toUpperCase();
    if (norm(a.wkt) === norm(b.wkt)) return true;
  }
  if (a.proj4 && b.proj4 && a.proj4 === b.proj4) return true;
  return false;
}

export function utmWkt(epsg: number) {
  const zone = epsg >= 32701 ? epsg - 32700 : epsg >= 32601 ? epsg - 32600 : epsg - 26900;
  const south = epsg >= 32701 && epsg <= 32760;
  const datum = epsg >= 26901 && epsg <= 26923 ? "NAD83" : "WGS 84";
  return `PROJCS["EPSG:${epsg}",GEOGCS["${datum}",DATUM["${datum}",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",${-183 + zone * 6}],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",${south ? 10000000 : 0}],UNIT["metre",1],AUTHORITY["EPSG","${epsg}"]]`;
}
