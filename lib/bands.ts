import { fromArrayBuffer, fromBlob } from "geotiff";

/** 0-based band numbers in the file. */
export type BandRoles = { red: number; green: number; blue: number; rededge?: number; nir?: number };

export type OrthoBands = {
  /** "rgb" is an ordinary 8-bit RGB(A) mosaic, read as before. "multi" needs the stretch in lib/stretch.ts. */
  kind: "rgb" | "multi";
  count: number;
  /** Band names from the file, "" when a band has none. */
  names: string[];
  /** Roles found from the band names, or null when they are not all there. */
  roles: BandRoles | null;
  /** What to pre-select when the roles are not found. */
  guess: BandRoles;
};

type Role = "red" | "green" | "blue" | "nir" | "rededge" | "alpha" | null;

/** Common sensor band names: "Red", "Band 3 (Red)", "NIR", "RedEdge", "blue_475" and so on. */
export function roleOfName(raw: string): Role {
  const name = raw.toLowerCase().replace(/[_\-.]+/g, " ").trim();
  if (!name) return null;
  if (/\balpha\b|\bmask\b/.test(name)) return "alpha";
  if (/red ?edge|\bre\b|\brde\b/.test(name)) return "rededge";
  if (/\bnir\b|near ?infra|infrared/.test(name)) return "nir";
  if (/\bblue\b|^b$/.test(name)) return "blue";
  if (/\bgreen\b|^g$/.test(name)) return "green";
  if (/\bred\b|^r$/.test(name)) return "red";
  return null;
}

/** Roles from band names. Returns null unless red, green and blue are each named exactly once. */
export function rolesFromNames(names: string[]): BandRoles | null {
  const found: Partial<Record<"red" | "green" | "blue", number[]>> = {};
  names.forEach((name, index) => {
    const role = roleOfName(name);
    if (role === "red" || role === "green" || role === "blue") (found[role] ??= []).push(index);
  });
  if (found.red?.length !== 1 || found.green?.length !== 1 || found.blue?.length !== 1) return null;
  return { red: found.red[0], green: found.green[0], blue: found.blue[0] };
}

export async function describeBands(blob: Blob): Promise<OrthoBands> {
  const tiff = typeof FileReader === "undefined" ? await fromArrayBuffer(await blob.arrayBuffer()) : await fromBlob(blob);
  const image = await tiff.getImage(0);
  const count = image.getSamplesPerPixel();
  const bits = image.getBitsPerSample(0);
  const format = image.getSampleFormat(0);
  const photometric = Number(image.fileDirectory.getValue("PhotometricInterpretation") ?? 1);
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    const meta = (await image.getGDALMetadata(i).catch(() => null)) as Record<string, unknown> | null;
    const value = meta?.DESCRIPTION;
    names.push(typeof value === "string" ? value.trim() : "");
  }
  const roles = rolesFromNames(names);
  const eightBit = bits === 8 && format === 1;
  const ordinary = eightBit && (count === 3 || count === 4) && (!roles || (roles.red === 0 && roles.green === 1 && roles.blue === 2));
  // Unnamed bands: an RGB-style file is R,G,B; anything else follows the usual multispectral order B,G,R.
  const guess: BandRoles = photometric === 2 ? { red: 0, green: 1, blue: 2 } : { red: 2, green: 1, blue: 0 };
  return { kind: ordinary ? "rgb" : "multi", count, names, roles, guess: roles ?? guess };
}
