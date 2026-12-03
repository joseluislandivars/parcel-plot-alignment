import { minimumGridResolution } from "@/lib/grid";
import { centroid } from "@/lib/geometry";
import { metresPerUnit } from "@/lib/crs";
import type { RasterInfo } from "@/lib/raster";
import type { Params, Plot } from "@/lib/types";

const median = (values: number[]) => { const a = values.filter((v) => Number.isFinite(v) && v > 0).sort((a,b) => a-b); return a.length ? (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2 : 0; };
const rounded = (n: number) => Number(n.toPrecision(2));

export function suggestedParameters(plots: Plot[], raster: RasterInfo, currentSearch?: number): Partial<Params> {
  const scale = metresPerUnit(raster.crs.unit);
  const dimensions = plots.map((plot) => {
    const ring = plot.rings[0];
    const edges = ring.slice(1).map((p, i) => Math.hypot(p[0] - ring[i][0], p[1] - ring[i][1]) * scale).filter((n) => n > 0).sort((a,b) => a-b);
    return { width: edges[0] ?? 0, length: edges[edges.length - 1] ?? 0, center: centroid(plot), ring };
  });
  const width = median(dimensions.map((d) => d.width));
  const length = median(dimensions.map((d) => d.length));
  const distanceToEdge = (p: number[], a: number[], b: number[]) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  };
  // Use the nearest centroid as a candidate, then measure the boundary-to-boundary gap.
  const gaps = dimensions.map((item, index) => {
    let neighbor: typeof item | undefined, best = Infinity;
    dimensions.forEach((other, i) => { const d = Math.hypot(item.center.x - other.center.x, item.center.y - other.center.y); if (i !== index && d < best) { best = d; neighbor = other; } });
    if (!neighbor) return 0;
    const other = neighbor as typeof item;
    let gap = Infinity;
    for (const p of item.ring) for (let i = 1; i < other.ring.length; i++) gap = Math.min(gap, distanceToEdge(p, other.ring[i - 1], other.ring[i]));
    for (const p of other.ring) for (let i = 1; i < item.ring.length; i++) gap = Math.min(gap, distanceToEdge(p, item.ring[i - 1], item.ring[i]));
    return gap * scale;
  });
  const gap = median(gaps) || width * 0.2;
  // A typical 3 m by 1.5 m plot with a 0.75 m gap yields the existing defaults.
  const search = rounded(length * 0.5);
  const minGridRes = minimumGridResolution(plots, ((currentSearch ?? search) + 3) / scale) * scale;
  const res = Math.max(raster.resX * scale, (raster.resY || raster.resX) * scale, 0.025, minGridRes);
  return { res, search, ring: rounded(gap * 0.4), expand: rounded(gap * 0.8), edgeWin: rounded(width * (4 / 15)), clampU: rounded(length / 6), clampV: rounded(width * 0.2), nbTol: rounded(gap * 0.2) };
}
