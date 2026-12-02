import { ParcelError, type Plot, type Ring } from "@/lib/types";

export function ringArea(ring: Ring) {
  if (ring.length < 2) return 0;
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  let sum = 0;
  for (let i = 1; i < ring.length; i++) {
    const x1 = ring[i - 1][0] - x0;
    const y1 = ring[i - 1][1] - y0;
    const x2 = ring[i][0] - x0;
    const y2 = ring[i][1] - y0;
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

export function pointInRing(x: number, y: number, ring: Ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const hit = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

export function pointInPlot(x: number, y: number, plot: Plot) {
  if (!pointInRing(x, y, plot.rings[0])) return false;
  for (let i = 1; i < plot.rings.length; i++) {
    if (pointInRing(x, y, plot.rings[i])) return false;
  }
  return true;
}

export function centroid(plot: Plot) {
  const ring = plot.rings[0];
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  let a = 0;
  let x = 0;
  let y = 0;
  for (let i = 1; i < ring.length; i++) {
    const x1 = ring[i - 1][0] - x0;
    const y1 = ring[i - 1][1] - y0;
    const x2 = ring[i][0] - x0;
    const y2 = ring[i][1] - y0;
    const cross = x1 * y2 - x2 * y1;
    a += cross;
    x += (x1 + x2) * cross;
    y += (y1 + y2) * cross;
  }
  if (Math.abs(a) < 1e-12) {
    let sx = 0;
    let sy = 0;
    const n = Math.max(1, ring.length - 1);
    for (let i = 0; i < n; i++) {
      sx += ring[i][0];
      sy += ring[i][1];
    }
    return { x: sx / n, y: sy / n };
  }
  return { x: x0 + x / (3 * a), y: y0 + y / (3 * a) };
}

export function translatePlot(plot: Plot, dx: number, dy: number): Plot {
  return {
    id: plot.id,
    rings: plot.rings.map((ring) => ring.map(([x, y]) => [x + dx, y + dy])),
  };
}

export function plotBounds(plot: Plot) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of plot.rings) {
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return { minX, minY, maxX, maxY };
}

export function boundsOf(plots: Plot[]) {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const plot of plots) {
    const b = plotBounds(plot);
    box.minX = Math.min(box.minX, b.minX);
    box.minY = Math.min(box.minY, b.minY);
    box.maxX = Math.max(box.maxX, b.maxX);
    box.maxY = Math.max(box.maxY, b.maxY);
  }
  return box;
}

function segmentsCross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number) {
  const cross = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = cross(ax, ay, bx, by, cx, cy);
  const d2 = cross(ax, ay, bx, by, dx, dy);
  const d3 = cross(cx, cy, dx, dy, ax, ay);
  const d4 = cross(cx, cy, dx, dy, bx, by);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** minArea is in squared CRS units; lon/lat passes 0, where a real plot is far below 1e-8 square degrees. */
export function validatePlot(plot: Plot, minArea = 1e-8) {
  if (!plot.rings.length) throw new ParcelError("A plot has invalid geometry.");
  for (const ring of plot.rings) {
    if (ring.length < 4) throw new ParcelError("A plot has invalid geometry.");
    for (const [x, y] of ring) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new ParcelError("A plot has invalid geometry.");
    }
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 1e-6) {
      throw new ParcelError("A plot ring is not closed.");
    }
    const n = ring.length - 1;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (Math.abs(i - j) <= 1 || (i === 0 && j === n - 1)) continue;
        const a = ring[i];
        const b = ring[i + 1];
        const c = ring[j];
        const d = ring[j + 1];
        if (segmentsCross(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1])) {
          throw new ParcelError("A plot ring crosses itself.");
        }
      }
    }
  }
  const area = Math.abs(ringArea(plot.rings[0]));
  if (area === 0 || area < minArea) throw new ParcelError("A plot has zero area.");
}

export function assertUniqueIds(plots: Plot[]) {
  const seen = new Set<string>();
  for (const plot of plots) {
    if (seen.has(plot.id)) throw new ParcelError("Two plots share the same id.");
    seen.add(plot.id);
  }
}

function longAngle(plot: Plot) {
  const ring = plot.rings[0];
  let best = 0;
  let bestLen = -1;
  for (let i = 1; i < ring.length; i++) {
    const dx = ring[i][0] - ring[i - 1][0];
    const dy = ring[i][1] - ring[i - 1][1];
    const len = dx * dx + dy * dy;
    if (len > bestLen) {
      bestLen = len;
      best = Math.atan2(dy, dx);
    }
  }
  return best;
}

function medianAlongAngle(plots: Plot[]) {
  let sx = 0;
  let sy = 0;
  for (const plot of plots) {
    const a = longAngle(plot);
    sx += Math.cos(2 * a);
    sy += Math.sin(2 * a);
  }
  return Math.atan2(sy, sx) / 2;
}

export type Vec = { x: number; y: number };

export function rowFrame(plots: Plot[]): { u: Vec; v: Vec } {
  let angle = 0;
  if (plots.length >= 2) {
    const centers = plots.map(centroid);
    let mx = 0;
    let my = 0;
    for (const c of centers) {
      mx += c.x;
      my += c.y;
    }
    mx /= centers.length;
    my /= centers.length;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    for (const c of centers) {
      const dx = c.x - mx;
      const dy = c.y - my;
      sxx += dx * dx;
      syy += dy * dy;
      sxy += dx * dy;
    }
    angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  } else if (plots.length === 1) {
    angle = longAngle(plots[0]);
  }
  const u = { x: Math.cos(angle), y: Math.sin(angle) };
  const v = { x: -u.y, y: u.x };
  return { u, v };
}

export function groupRows(plots: Plot[]) {
  if (plots.length === 0) return [] as { row: number; indexes: number[] }[];
  const angle = medianAlongAngle(plots);
  const acrossOf = (plot: Plot) => {
    const c = centroid(plot);
    return -c.x * Math.sin(angle) + c.y * Math.cos(angle);
  };
  const spans: number[] = [];
  for (const plot of plots) {
    const c = centroid(plot);
    let lo = Infinity;
    let hi = -Infinity;
    for (const [x, y] of plot.rings[0]) {
      const t = -(x - c.x) * Math.sin(angle) + (y - c.y) * Math.cos(angle);
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
    }
    spans.push(hi - lo);
  }
  spans.sort((a, b) => a - b);
  const medianSpan = spans[Math.floor(spans.length / 2)] || 1;
  const threshold = Math.max(medianSpan * 0.55, 1e-3);
  const order = plots.map((_, index) => index).sort((a, b) => acrossOf(plots[a]) - acrossOf(plots[b]));
  const rows: { row: number; indexes: number[] }[] = [];
  let current: number[] = [];
  let prev = 0;
  for (const index of order) {
    const value = acrossOf(plots[index]);
    if (current.length && value - prev > threshold) {
      rows.push({ row: rows.length + 1, indexes: current });
      current = [];
    }
    current.push(index);
    prev = value;
  }
  if (current.length) rows.push({ row: rows.length + 1, indexes: current });
  return rows;
}

export function closed(ring: Ring) {
  if (ring.length === 0) return ring;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) return ring;
  return [...ring, [first[0], first[1]]];
}
