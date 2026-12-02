import { deflateSync } from "node:zlib";

type ImageSpec = {
  width: number;
  height: number;
  res: number;
  originX: number;
  originY: number;
  epsg: number;
  /** Return raw 256×256 bytes, or one shared tile for every tile. */
  tiles: Buffer[] | Buffer;
};

const TILE = 256;

export function writeGeotiff(images: ImageSpec[]) {
  const prepared = images.map(prepare);
  let cursor = 8;
  const starts = prepared.map((image) => {
    const start = cursor;
    cursor += image.bytes;
    return start;
  });
  const out = Buffer.alloc(cursor);
  out.writeUInt16LE(0x4949, 0);
  out.writeUInt16LE(42, 2);
  out.writeUInt32LE(starts[0] ?? 8, 4);
  prepared.forEach((image, index) => writeImage(out, image, starts[index], index + 1 < starts.length ? starts[index + 1] : 0));
  return out;
}

function prepare(image: ImageSpec) {
  const tilesX = Math.ceil(image.width / TILE);
  const tilesY = Math.ceil(image.height / TILE);
  const count = tilesX * tilesY;
  const shared = Buffer.isBuffer(image.tiles);
  const tiles: Buffer[] = Buffer.isBuffer(image.tiles) ? [image.tiles] : image.tiles;
  const geoKeys = Buffer.alloc(2 * 20);
  [1, 1, 0, 4, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, image.epsg, 3076, 0, 1, 9001].forEach((value, i) =>
    geoKeys.writeUInt16LE(value, i * 2),
  );
  const scale = Buffer.alloc(24);
  scale.writeDoubleLE(image.res, 0);
  scale.writeDoubleLE(image.res, 8);
  const tie = Buffer.alloc(48);
  tie.writeDoubleLE(image.originX, 24);
  tie.writeDoubleLE(image.originY, 32);
  const tagCount = 15;
  const ifd = 2 + tagCount * 12 + 4;
  const offsets = Buffer.alloc(count * 4);
  const counts = Buffer.alloc(count * 4);
  const bytes = ifd + offsets.length + counts.length + scale.length + tie.length + geoKeys.length + tiles.reduce((sum, tile) => sum + tile.length, 0);
  return { image, count, shared, tiles, geoKeys, scale, tie, ifd, offsets, counts, bytes };
}

function writeImage(out: Buffer, image: ReturnType<typeof prepare>, base: number, next: number) {
  const { ifd, offsets, counts, scale, tie, geoKeys, tiles, count, shared } = image;
  let cursor = base + ifd;
  const offsetAt = cursor;
  cursor += offsets.length;
  const countAt = cursor;
  cursor += counts.length;
  const scaleAt = cursor;
  cursor += scale.length;
  const tieAt = cursor;
  cursor += tie.length;
  const keyAt = cursor;
  cursor += geoKeys.length;
  const tileAt: number[] = [];
  for (const tile of tiles) {
    tileAt.push(cursor);
    tile.copy(out, cursor);
    cursor += tile.length;
  }
  for (let i = 0; i < count; i++) {
    const at = shared ? tileAt[0] : tileAt[i];
    const size = shared ? tiles[0].length : tiles[i].length;
    offsets.writeUInt32LE(at, i * 4);
    counts.writeUInt32LE(size, i * 4);
  }
  offsets.copy(out, offsetAt);
  counts.copy(out, countAt);
  scale.copy(out, scaleAt);
  tie.copy(out, tieAt);
  geoKeys.copy(out, keyAt);
  const tileOffsetValue = count === 1 ? (shared ? tileAt[0] : tileAt[0]) : offsetAt;
  const tileCountValue = count === 1 ? (shared ? tiles[0].length : tiles[0].length) : countAt;
  const tags: [number, number, number, number][] = [
    [256, 4, 1, image.image.width],
    [257, 4, 1, image.image.height],
    [258, 3, 1, 8],
    [259, 3, 1, 8],
    [262, 3, 1, 1],
    [277, 3, 1, 1],
    [284, 3, 1, 1],
    [322, 4, 1, TILE],
    [323, 4, 1, TILE],
    [324, 4, count, tileOffsetValue],
    [325, 4, count, tileCountValue],
    [339, 3, 1, 1],
    [33550, 12, 3, scaleAt],
    [33922, 12, 6, tieAt],
    [34735, 3, 20, keyAt],
  ];
  out.writeUInt16LE(tags.length, base);
  tags.forEach((tag, index) => {
    const at = base + 2 + index * 12;
    out.writeUInt16LE(tag[0], at);
    out.writeUInt16LE(tag[1], at + 2);
    out.writeUInt32LE(tag[2], at + 4);
    if (tag[2] === 1 && (tag[1] === 3 || tag[1] === 4) && tag[0] !== 324) out.writeUInt32LE(tag[3], at + 8);
    else out.writeUInt32LE(tag[3], at + 8);
  });
  out.writeUInt32LE(next, base + ifd - 4);
}

export function constantTile(value: number) {
  return deflateSync(Buffer.alloc(TILE * TILE, value));
}

export function patternTile(paint: (col: number, row: number) => number) {
  const raw = Buffer.alloc(TILE * TILE);
  for (let row = 0; row < TILE; row++) {
    for (let col = 0; col < TILE; col++) raw[row * TILE + col] = paint(col, row);
  }
  return deflateSync(raw);
}

export { TILE };
