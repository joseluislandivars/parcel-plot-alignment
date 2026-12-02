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
  const matches = [...wkt.matchAll(/AUTHORITY\s*\[\s*"EPSG"\s*,\s*"(\d+)"\s*\]/gi)];
  if (matches.length) return Number(matches[matches.length - 1][1]);
  // ESRI-style .prj files (ArcGIS, QGIS exports) carry no AUTHORITY, only the name, e.g. "WGS_1984_UTM_Zone_15N".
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
  return null;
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
  const re = /PARAMETER\s*\[\s*"([^"]+)"\s*,\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*\]/gi;
  for (const match of body.matchAll(re)) out[match[1].toLowerCase().replace(/\s+/g, "_")] = Number(match[2]);
  return out;
}

function datumOf(wkt: string) {
  const upper = wkt.toUpperCase();
  if (upper.includes("NAD27") || upper.includes("NAD_1927") || upper.includes("NORTH_AMERICAN_1927")) return "NAD27";
  if (upper.includes("NAD83") || upper.includes("NAD_1983") || upper.includes("NORTH_AMERICAN_1983")) return "NAD83";
  return "WGS84";
}

function unitOfProjected(wkt: string): LinearUnit {
  const proj = stripOuter(wkt, "PROJCS");
  const body = proj ?? wkt;
  const withoutGeog = body.replace(/GEOGCS\s*\[[\s\S]*\]\s*,?/i, "");
  const match = /UNIT\s*\[\s*"([^"]+)"\s*,\s*([+-]?\d+(?:\.\d+)?)\s*\]/i.exec(withoutGeog);
  if (!match) {
    if (/degree/i.test(wkt) && !/PROJCS/i.test(wkt)) return "degree";
    return "m";
  }
  const name = match[1].toLowerCase();
  const value = Number(match[2]);
  if (name.includes("degree") || value < 0.1) return "degree";
  if (name.includes("foot") || name.includes("feet")) {
    return Math.abs(value - US_FOOT) < 1e-6 ? "us-ft" : "ft";
  }
  if (Math.abs(value - US_FOOT) < 1e-7) return "us-ft";
  if (Math.abs(value - FOOT) < 1e-6) return "ft";
  return "m";
}

export function wktToProj4(wkt: string | null): string | null {
  if (!wkt) return null;
  const epsg = epsgFromWkt(wkt);
  const known = epsgToProj4(epsg);
  if (known) return known;
  const proj = stripOuter(wkt, "PROJCS");
  if (!proj) {
    if (/GEOGCS/i.test(wkt)) return "+proj=longlat +datum=WGS84 +no_defs";
    return null;
  }
  const params = paramsOf(proj);
  const datum = datumOf(wkt);
  const datumStr = datum === "NAD83" ? "+datum=NAD83" : datum === "NAD27" ? "+datum=NAD27" : "+datum=WGS84";
  const unit = unitOfProjected(wkt);
  const units = unit === "ft" ? "+units=ft" : unit === "us-ft" ? "+units=us-ft" : "+units=m";
  const lon = params.central_meridian ?? params.longitude_of_origin ?? params.lon_0;
  const lat = params.latitude_of_origin ?? params.lat_0 ?? 0;
  const k = params.scale_factor ?? params.scale_factor_at_natural_origin ?? 1;
  const x0 = params.false_easting ?? 0;
  const y0 = params.false_northing ?? 0;
  const upper = proj.toUpperCase();
  if (upper.includes("TRANSVERSE_MERCATOR") && lon != null) {
    return `+proj=tmerc +lat_0=${lat} +lon_0=${lon} +k=${k} +x_0=${x0} +y_0=${y0} ${datumStr} ${units} +no_defs`;
  }
  const lat1 = params.standard_parallel_1;
  const lat2 = params.standard_parallel_2 ?? lat1;
  if (upper.includes("LAMBERT") && lon != null && lat1 != null) {
    return `+proj=lcc +lat_1=${lat1} +lat_2=${lat2} +lat_0=${lat} +lon_0=${lon} +x_0=${x0} +y_0=${y0} ${datumStr} ${units} +no_defs`;
  }
  return null;
}

export function crsFromParts(epsg: number | null, wkt: string | null): Crs {
  const unit = wkt ? unitOfProjected(wkt) : epsg === 4326 || epsg === 4269 ? "degree" : "m";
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
