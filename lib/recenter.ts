import { centroid, groupRows, plotBounds, pointInPlot, rowFrame, translatePlot, type Vec } from "@/lib/geometry";
import { correlateShift, fitPlane, gaussianSmooth, phaseShift, rollingPercentile, sampleGrid } from "@/lib/signal";
import {
  ALLEY_WARN_M,
  CLAMP_WARN_FRACTION,
  GAUSS_SIGMA_PX,
  PLANT_WEIGHT,
  ROLLING_WINDOW_M,
  SHIFT_WARN_M,
  type ChmMethod,
  type Grid,
  type Params,
  type Plot,
  type PlotShift,
  type WarningCode,
} from "@/lib/types";

export type RecenterOutput = {
  shifts: PlotShift[];
  method: ChmMethod;
  alleyMedian: number;
  canopyMedian: number;
  warnings: WarningCode[];
};

type Rgb = [Uint8Array, Uint8Array, Uint8Array];

export function recenterField(input: {
  plots: Plot[];
  rgb: Rgb;
  dsm: Float32Array;
  dtm: Float32Array | null;
  grid: Grid;
  params: Params;
  metrePerUnit: number;
  rowFilter: Set<number> | null;
  onProgress?: (pct: number, label: string) => void;
}): RecenterOutput {
  const { grid, params } = input;
  const metre = input.metrePerUnit || 1;
  const native = (meters: number) => meters / metre;
  const progress = input.onProgress ?? (() => {});
  progress(62, "Building canopy height");
  const canopy = buildChm(input.dsm, input.dtm, grid, native(ROLLING_WINDOW_M));
  progress(74, "Building the plant feature");
  const feature = buildFeature(input.rgb, canopy.chm, grid);
  const rows = groupRows(input.plots);
  const rowOf = new Array<number>(input.plots.length).fill(0);
  for (const row of rows) for (const index of row.indexes) rowOf[index] = row.row;
  progress(84, "Fitting each row");
  const stage1 = rows.map((row) => {
    if (input.rowFilter && !input.rowFilter.has(row.row)) return { dx: 0, dy: 0 };
    const members = row.indexes.map((index) => input.plots[index]);
    return fitRow(feature, grid, members, native(params.search), native(params.ring));
  });
  progress(93, "Fitting plot edges");
  const draft: PlotShift[] = input.plots.map((plot, index) => {
    const row = rows.find((item) => item.indexes.includes(index));
    const rowShift = row ? stage1[rows.indexOf(row)] : { dx: 0, dy: 0 };
    if (input.rowFilter && !input.rowFilter.has(rowOf[index])) {
      return { id: plot.id, row: rowOf[index], dx: 0, dy: 0, shiftM: 0, flag: "skipped" };
    }
    const moved = translatePlot(plot, rowShift.dx, rowShift.dy);
    const frame = rowFrame(row ? row.indexes.map((i) => input.plots[i]).map((p, n) => (n === row.indexes.indexOf(index) ? moved : translatePlot(p, rowShift.dx, rowShift.dy))) : [moved]);
    const edge = fitEdges(feature, grid, moved, frame.u, frame.v, {
      expand: native(params.expand),
      edgeWin: native(params.edgeWin),
      minContrast: params.minContrast,
      widthTol: params.widthTol,
      clampU: native(params.clampU),
      clampV: native(params.clampV),
    });
    const dx = rowShift.dx + edge.du * frame.u.x + edge.dv * frame.v.x;
    const dy = rowShift.dy + edge.du * frame.u.y + edge.dv * frame.v.y;
    const flags = edge.flags.length ? edge.flags.join(",") : "ok";
    return { id: plot.id, row: rowOf[index], dx, dy, shiftM: Math.hypot(dx, dy) * metre, flag: flags };
  });
  applyNeighbors(draft, input.plots, native(params.nbTol), metre);
  const placed = input.plots.map((plot, index) => translatePlot(plot, draft[index].dx, draft[index].dy));
  const heights = heightMedians(canopy.chm, grid, placed, native(params.ring));
  const warnings: WarningCode[] = [];
  if (Number.isFinite(heights.alley) && heights.alley > ALLEY_WARN_M) warnings.push({ code: "alley", h: heights.alley });
  const shiftsM = draft.filter((item) => item.flag !== "skipped").map((item) => item.shiftM).sort((a, b) => a - b);
  const median = quantile(shiftsM, 0.5);
  if (Number.isFinite(median) && median > SHIFT_WARN_M) warnings.push({ code: "shift", m: median });
  const clamped = draft.filter((item) => item.flag.includes("clamp-u") || item.flag.includes("clamp-v")).length;
  const total = draft.filter((item) => item.flag !== "skipped").length;
  if (total > 0 && clamped / total > CLAMP_WARN_FRACTION) warnings.push({ code: "clamps", n: clamped, total });
  progress(100, "Done");
  return { shifts: draft, method: canopy.method, alleyMedian: heights.alley, canopyMedian: heights.canopy, warnings };
}

function buildChm(dsm: Float32Array, dtm: Float32Array | null, grid: Grid, windowNative: number): { chm: Float32Array; method: ChmMethod } {
  if (dtm) {
    const shift = phaseShift(removePlane(dsm, grid), removePlane(dtm, grid), grid.width, grid.height);
    const metres = Math.hypot(shift.dx, shift.dy) * grid.res;
    if (shift.quality >= 0.35 && metres < 25) {
      const aligned = resampleShifted(dtm, grid, -shift.dx, -shift.dy);
      const residual = new Float32Array(dsm.length);
      const samples: { x: number; y: number; z: number }[] = [];
      const stride = Math.max(1, Math.floor(Math.sqrt((grid.width * grid.height) / 20000)));
      for (let row = 0; row < grid.height; row += stride) {
        for (let col = 0; col < grid.width; col += stride) {
          const i = row * grid.width + col;
          const a = dsm[i];
          const b = aligned[i];
          if (!Number.isFinite(a) || !Number.isFinite(b)) {
            residual[i] = NaN;
            continue;
          }
          residual[i] = a - b;
          samples.push({
            x: grid.originX + (col + 0.5) * grid.res,
            y: grid.originY - (row + 0.5) * grid.res,
            z: residual[i],
          });
        }
      }
      for (let i = 0; i < dsm.length; i++) {
        if (Number.isFinite(residual[i])) continue;
        const a = dsm[i];
        const b = aligned[i];
        residual[i] = Number.isFinite(a) && Number.isFinite(b) ? a - b : NaN;
      }
      const zs = samples.map((sample) => sample.z).sort((a, b) => a - b);
      const cut = zs.length ? zs[Math.floor(zs.length * 0.3)] : 0;
      const ground = samples.filter((sample) => sample.z <= cut);
      const used = ground.length >= 10 ? ground : samples;
      const xRef = used.reduce((sum, sample) => sum + sample.x, 0) / Math.max(1, used.length);
      const yRef = used.reduce((sum, sample) => sum + sample.y, 0) / Math.max(1, used.length);
      const plane = fitPlane(
        used.map((sample) => sample.x - xRef),
        used.map((sample) => sample.y - yRef),
        used.map((sample) => sample.z),
      );
      const chm = new Float32Array(dsm.length);
      for (let row = 0; row < grid.height; row++) {
        const y = grid.originY - (row + 0.5) * grid.res;
        for (let col = 0; col < grid.width; col++) {
          const i = row * grid.width + col;
          const x = grid.originX + (col + 0.5) * grid.res;
          chm[i] = Number.isFinite(residual[i]) ? residual[i] - (plane.a + plane.b * (x - xRef) + plane.c * (y - yRef)) : NaN;
        }
      }
      return { chm, method: "dtm" };
    }
  }
  const ground = rollingPercentile(dsm, grid.width, grid.height, grid.res, windowNative, 0.05);
  const chm = new Float32Array(dsm.length);
  for (let i = 0; i < dsm.length; i++) {
    chm[i] = Number.isFinite(dsm[i]) && Number.isFinite(ground[i]) ? dsm[i] - ground[i] : NaN;
  }
  return { chm, method: "rolling" };
}

function removePlane(src: Float32Array, grid: Grid) {
  const stride = Math.max(1, Math.floor(Math.sqrt(src.length / 8000)));
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  for (let row = 0; row < grid.height; row += stride) {
    for (let col = 0; col < grid.width; col += stride) {
      const z = src[row * grid.width + col];
      if (!Number.isFinite(z)) continue;
      xs.push(col);
      ys.push(row);
      zs.push(z);
    }
  }
  const plane = fitPlane(xs, ys, zs);
  const out = new Float32Array(src.length);
  for (let row = 0; row < grid.height; row++) {
    for (let col = 0; col < grid.width; col++) {
      const z = src[row * grid.width + col];
      out[row * grid.width + col] = Number.isFinite(z) ? z - (plane.a + plane.b * col + plane.c * row) : 0;
    }
  }
  return out;
}

function resampleShifted(src: Float32Array, grid: Grid, dxPx: number, dyPx: number) {
  const out = new Float32Array(src.length);
  for (let row = 0; row < grid.height; row++) {
    for (let col = 0; col < grid.width; col++) {
      out[row * grid.width + col] = sampleGrid(src, grid.width, grid.height, col + dxPx, row + dyPx);
    }
  }
  return out;
}

function buildFeature(rgb: Rgb, chm: Float32Array, grid: Grid) {
  const n = chm.length;
  const prob = new Float32Array(n);
  const stride = Math.max(1, Math.floor(Math.sqrt(n / 25000)));
  const chmVals: number[] = [];
  const exgVals: number[] = [];
  for (let row = 1; row < grid.height - 1; row += stride) {
    for (let col = 1; col < grid.width - 1; col += stride) {
      const i = row * grid.width + col;
      if (!Number.isFinite(chm[i])) continue;
      chmVals.push(chm[i]);
      exgVals.push(pixelFeatures(rgb, grid.width, col, row)[2]);
    }
  }
  chmVals.sort((a, b) => a - b);
  exgVals.sort((a, b) => a - b);
  const chmHi = pick(chmVals, 0.7);
  const chmLo = pick(chmVals, 0.35);
  const exgHi = pick(exgVals, 0.65);
  const exgLo = pick(exgVals, 0.35);
  let plants = 0;
  let soils = 0;
  const picked: { f: number[]; plant: boolean }[] = [];
  let seen = 0;
  for (let row = 1; row < grid.height - 1 && picked.length < 8000; row += stride) {
    for (let col = 1; col < grid.width - 1 && picked.length < 8000; col += stride) {
      const i = row * grid.width + col;
      if (!Number.isFinite(chm[i])) continue;
      const features = pixelFeatures(rgb, grid.width, col, row);
      seen += 1;
      if (chm[i] >= chmHi && features[2] >= exgHi && plants < 4000) {
        picked.push({ f: features, plant: true });
        plants += 1;
      } else if (chm[i] <= chmLo && features[2] <= exgLo && soils < 4000) {
        picked.push({ f: features, plant: false });
        soils += 1;
      }
    }
  }
  void seen;
  const scoreAt = plants >= 25 && soils >= 25 ? ldaScore(picked) : exgScore(exgLo, exgHi);
  for (let row = 0; row < grid.height; row++) {
    for (let col = 0; col < grid.width; col++) {
      const i = row * grid.width + col;
      if (!Number.isFinite(chm[i]) || rgb[0][i] + rgb[1][i] + rgb[2][i] === 0) {
        prob[i] = NaN;
        continue;
      }
      const features = pixelFeatures(rgb, grid.width, col, row);
      const raw = scoreAt(features);
      prob[i] = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, raw))));
    }
  }
  const zChm = zValues(chm);
  const zProb = zValues(prob);
  const feature = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(zChm[i]) || !Number.isFinite(zProb[i])) feature[i] = Number.isFinite(zChm[i]) ? zChm[i] : NaN;
    else feature[i] = zChm[i] + PLANT_WEIGHT * zProb[i];
  }
  return gaussianSmooth(feature, grid.width, grid.height, GAUSS_SIGMA_PX);
}

function pick(sorted: number[], q: number) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q))];
}

function pixelFeatures(rgb: Rgb, width: number, col: number, row: number) {
  const i = row * width + col;
  const r = rgb[0][i] / 255;
  const g = rgb[1][i] / 255;
  const b = rgb[2][i] / 255;
  const sum = r + g + b + 1e-6;
  const rn = r / sum;
  const gn = g / sum;
  const bn = b / sum;
  const brightness = (r + g + b) / 3;
  const yellowness = (r + g) / 2 - b;
  const exgExr = 2 * gn - rn - bn - (1.4 * rn - gn);
  let mean = 0;
  let count = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const j = (row + dy) * width + (col + dx);
      mean += (rgb[0][j] + rgb[1][j] + rgb[2][j]) / (3 * 255);
      count += 1;
    }
  }
  mean /= count;
  let varSum = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const j = (row + dy) * width + (col + dx);
      const value = (rgb[0][j] + rgb[1][j] + rgb[2][j]) / (3 * 255);
      varSum += (value - mean) ** 2;
    }
  }
  return [brightness, yellowness, exgExr, Math.sqrt(varSum / count)];
}

function ldaScore(samples: { f: number[]; plant: boolean }[]) {
  const dim = 4;
  const mean = [Array(dim).fill(0), Array(dim).fill(0)];
  const count = [0, 0];
  for (const sample of samples) {
    const k = sample.plant ? 1 : 0;
    count[k] += 1;
    for (let d = 0; d < dim; d++) mean[k][d] += sample.f[d];
  }
  for (let k = 0; k < 2; k++) for (let d = 0; d < dim; d++) mean[k][d] /= Math.max(1, count[k]);
  const cov = Array.from({ length: dim }, () => Array(dim).fill(0));
  for (const sample of samples) {
    const k = sample.plant ? 1 : 0;
    for (let a = 0; a < dim; a++) {
      for (let b = 0; b < dim; b++) cov[a][b] += (sample.f[a] - mean[k][a]) * (sample.f[b] - mean[k][b]);
    }
  }
  const total = Math.max(1, count[0] + count[1] - 2);
  for (let a = 0; a < dim; a++) {
    for (let b = 0; b < dim; b++) cov[a][b] /= total;
    cov[a][a] += 1e-3;
  }
  const inv = invert4(cov);
  const diff = mean[1].map((value, index) => value - mean[0][index]);
  const w = multiply(inv, diff);
  const mid = mean[0].map((value, index) => 0.5 * (value + mean[1][index]));
  const bias = -dot(w, mid) + Math.log((count[1] + 1) / (count[0] + 1));
  return (features: number[]) => dot(w, features) + bias;
}

function exgScore(lo: number, hi: number) {
  const mid = (lo + hi) / 2;
  const scale = Math.max(0.05, (hi - lo) / 2);
  return (features: number[]) => (features[2] - mid) / scale;
}

function invert4(m: number[][]) {
  const n = 4;
  const a = m.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const div = a[col][col] || 1e-8;
    for (let c = col; c < n * 2; c++) a[col][c] /= div;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      for (let c = col; c < n * 2; c++) a[row][c] -= factor * a[col][c];
    }
  }
  return a.map((row) => row.slice(n));
}

function multiply(m: number[][], v: number[]) {
  return m.map((row) => dot(row, v));
}

function dot(a: number[], b: number[]) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

function zValues(src: Float32Array) {
  let n = 0;
  let mean = 0;
  for (let i = 0; i < src.length; i++) {
    if (!Number.isFinite(src[i])) continue;
    mean += src[i];
    n += 1;
  }
  mean = n ? mean / n : 0;
  let varSum = 0;
  for (let i = 0; i < src.length; i++) {
    if (!Number.isFinite(src[i])) continue;
    varSum += (src[i] - mean) ** 2;
  }
  const std = n > 1 ? Math.sqrt(varSum / n) : 1;
  const scale = std > 1e-8 ? std : 1;
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = Number.isFinite(src[i]) ? (src[i] - mean) / scale : NaN;
  return out;
}

function fitRow(feature: Float32Array, grid: Grid, plots: Plot[], search: number, ring: number) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const plot of plots) {
    const box = plotBounds(plot);
    minX = Math.min(minX, box.minX);
    minY = Math.min(minY, box.minY);
    maxX = Math.max(maxX, box.maxX);
    maxY = Math.max(maxY, box.maxY);
  }
  minX -= search;
  minY -= search;
  maxX += search;
  maxY += search;
  const c0 = Math.max(0, Math.floor((minX - grid.originX) / grid.res));
  const c1 = Math.min(grid.width, Math.ceil((maxX - grid.originX) / grid.res));
  const r0 = Math.max(0, Math.floor((grid.originY - maxY) / grid.res));
  const r1 = Math.min(grid.height, Math.ceil((grid.originY - minY) / grid.res));
  const w = c1 - c0;
  const h = r1 - r0;
  if (w < 3 || h < 3) return { dx: 0, dy: 0 };
  const crop = new Float32Array(w * h);
  const template = new Float32Array(w * h);
  const originX = grid.originX + c0 * grid.res;
  const originY = grid.originY - r0 * grid.res;
  const mask = new Uint8Array(w * h);
  for (let row = 0; row < h; row++) {
    const y = originY - (row + 0.5) * grid.res;
    for (let col = 0; col < w; col++) {
      const x = originX + (col + 0.5) * grid.res;
      const value = feature[(r0 + row) * grid.width + (c0 + col)];
      crop[row * w + col] = Number.isFinite(value) ? value : 0;
      for (const plot of plots) {
        if (pointInPlot(x, y, plot)) {
          mask[row * w + col] = 1;
          break;
        }
      }
    }
  }
  const dist = insideDistance(mask, w, h);
  const ringPx = ring / grid.res;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    template[i] = dist[i] >= ringPx ? 1 : -1;
  }
  const maxShift = Math.max(1, Math.round(search / grid.res));
  const shift = correlateShift(crop, template, w, h, maxShift);
  return { dx: shift.dx * grid.res, dy: -shift.dy * grid.res };
}

function insideDistance(mask: Uint8Array, width: number, height: number) {
  const inf = 1e6;
  const dist = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i++) dist[i] = mask[i] ? inf : 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let best = dist[i];
      if (x > 0) best = Math.min(best, dist[i - 1] + 1);
      if (y > 0) best = Math.min(best, dist[i - width] + 1);
      if (x > 0 && y > 0) best = Math.min(best, dist[i - width - 1] + 1.4142);
      if (x + 1 < width && y > 0) best = Math.min(best, dist[i - width + 1] + 1.4142);
      dist[i] = best;
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x;
      let best = dist[i];
      if (x + 1 < width) best = Math.min(best, dist[i + 1] + 1);
      if (y + 1 < height) best = Math.min(best, dist[i + width] + 1);
      if (x + 1 < width && y + 1 < height) best = Math.min(best, dist[i + width + 1] + 1.4142);
      if (x > 0 && y + 1 < height) best = Math.min(best, dist[i + width - 1] + 1.4142);
      dist[i] = best;
    }
  }
  return dist;
}

function fitEdges(
  feature: Float32Array,
  grid: Grid,
  plot: Plot,
  u: Vec,
  v: Vec,
  opts: { expand: number; edgeWin: number; minContrast: number; widthTol: number; clampU: number; clampV: number },
) {
  const center = centroid(plot);
  let halfU = 0;
  let halfV = 0;
  for (const [x, y] of plot.rings[0]) {
    const du = (x - center.x) * u.x + (y - center.y) * u.y;
    const dv = (x - center.x) * v.x + (y - center.y) * v.y;
    halfU = Math.max(halfU, Math.abs(du));
    halfV = Math.max(halfV, Math.abs(dv));
  }
  const along = oneAxis(feature, grid, center, u, v, halfU, halfV, opts.expand, opts.edgeWin, opts.minContrast, opts.widthTol);
  const across = oneAxis(feature, grid, center, v, u, halfV, halfU, opts.expand, opts.edgeWin, opts.minContrast, opts.widthTol);
  let du = along.delta ?? 0;
  let dv = across.delta ?? 0;
  const flags: string[] = [];
  if (along.reason === "contrast" || across.reason === "contrast") flags.push("low-contrast");
  if (along.reason === "width" || across.reason === "width") flags.push("width");
  if (along.delta != null && Math.abs(along.delta) > opts.clampU) {
    du = Math.sign(along.delta) * opts.clampU;
    flags.push("clamp-u");
  }
  if (across.delta != null && Math.abs(across.delta) > opts.clampV) {
    dv = Math.sign(across.delta) * opts.clampV;
    flags.push("clamp-v");
  }
  return { du, dv, flags };
}

function oneAxis(
  feature: Float32Array,
  grid: Grid,
  center: { x: number; y: number },
  axis: Vec,
  side: Vec,
  half: number,
  halfSide: number,
  expand: number,
  edgeWin: number,
  minContrast: number,
  widthTol: number,
) {
  if (half < grid.res) return { delta: null, reason: "contrast" as const };
  const step = grid.res;
  const profileAt = (t: number) => {
    let sum = 0;
    let n = 0;
    const span = halfSide * 0.6;
    const count = 8;
    for (let i = 0; i <= count; i++) {
      const s = -span + (2 * span * i) / count;
      const x = center.x + t * axis.x + s * side.x;
      const y = center.y + t * axis.y + s * side.y;
      const value = sampleWorld(feature, grid, x, y);
      if (!Number.isFinite(value)) continue;
      sum += value;
      n += 1;
    }
    return n ? sum / n : NaN;
  };
  const edge = (nominal: number, outward: number) => {
    let best = -Infinity;
    let at = 0;
    for (let s = -edgeWin; s <= edgeWin + 1e-9; s += step) {
      let inside = 0;
      let outside = 0;
      let ni = 0;
      let no = 0;
      for (let d = step; d <= expand; d += step) {
        const inn = profileAt(nominal + s - outward * d);
        const out = profileAt(nominal + s + outward * d);
        if (Number.isFinite(inn)) {
          inside += inn;
          ni += 1;
        }
        if (Number.isFinite(out)) {
          outside += out;
          no += 1;
        }
      }
      if (ni < 2 || no < 2) continue;
      const contrast = inside / ni - outside / no;
      if (contrast > best) {
        best = contrast;
        at = s;
      }
    }
    return { at, contrast: best };
  };
  const plus = edge(half, 1);
  const minus = edge(-half, -1);
  if (plus.contrast < minContrast || minus.contrast < minContrast) return { delta: null, reason: "contrast" as const };
  const width = (2 * half + plus.at - minus.at) / (2 * half);
  if (Math.abs(width - 1) > widthTol) return { delta: null, reason: "width" as const };
  return { delta: (plus.at + minus.at) / 2, reason: "ok" as const };
}

function sampleWorld(data: Float32Array, grid: Grid, x: number, y: number) {
  const col = (x - grid.originX) / grid.res - 0.5;
  const row = (grid.originY - y) / grid.res - 0.5;
  return sampleGrid(data, grid.width, grid.height, col, row);
}

function applyNeighbors(shifts: PlotShift[], plots: Plot[], tolerance: number, metre: number) {
  const centers = plots.map(centroid);
  const original = shifts.map((shift) => ({ dx: shift.dx, dy: shift.dy }));
  for (let i = 0; i < shifts.length; i++) {
    if (shifts[i].flag === "skipped") continue;
    const order = centers
      .map((center, index) => ({ index, d: Math.hypot(center.x - centers[i].x, center.y - centers[i].y) }))
      .filter((item) => item.index !== i && shifts[item.index].flag !== "skipped")
      .sort((a, b) => a.d - b.d)
      .slice(0, 4);
    if (order.length < 2) continue;
    const dx = median(order.map((item) => original[item.index].dx));
    const dy = median(order.map((item) => original[item.index].dy));
    const gap = Math.hypot(original[i].dx - dx, original[i].dy - dy) * metre;
    if (gap > tolerance) {
      shifts[i].dx = dx;
      shifts[i].dy = dy;
      shifts[i].shiftM = Math.hypot(dx, dy) * metre;
      shifts[i].flag = shifts[i].flag === "ok" ? "neighbor" : `${shifts[i].flag},neighbor`;
    }
  }
}

function median(values: number[]) {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function heightMedians(chm: Float32Array, grid: Grid, plots: Plot[], ring: number) {
  const alley: number[] = [];
  const canopy: number[] = [];
  const ringPx = Math.max(1, Math.round(ring / grid.res));
  for (const plot of plots) {
    const box = plotBounds(plot);
    const c0 = Math.max(0, Math.floor((box.minX - ring - grid.originX) / grid.res));
    const c1 = Math.min(grid.width, Math.ceil((box.maxX + ring - grid.originX) / grid.res));
    const r0 = Math.max(0, Math.floor((grid.originY - (box.maxY + ring)) / grid.res));
    const r1 = Math.min(grid.height, Math.ceil((grid.originY - (box.minY - ring)) / grid.res));
    const w = c1 - c0;
    const h = r1 - r0;
    if (w < 2 || h < 2) continue;
    const mask = new Uint8Array(w * h);
    for (let row = 0; row < h; row++) {
      const y = grid.originY - (r0 + row + 0.5) * grid.res;
      for (let col = 0; col < w; col++) {
        const x = grid.originX + (c0 + col + 0.5) * grid.res;
        if (pointInPlot(x, y, plot)) mask[row * w + col] = 1;
      }
    }
    const dist = insideDistance(mask, w, h);
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const value = chm[(r0 + row) * grid.width + (c0 + col)];
        if (!Number.isFinite(value)) continue;
        const i = row * w + col;
        if (mask[i] && dist[i] >= ringPx) canopy.push(value);
        if (!mask[i]) {
          let close = false;
          for (let dy = -ringPx; dy <= ringPx && !close; dy++) {
            for (let dx = -ringPx; dx <= ringPx; dx++) {
              const yy = row + dy;
              const xx = col + dx;
              if (yy < 0 || xx < 0 || yy >= h || xx >= w) continue;
              if (mask[yy * w + xx]) {
                close = true;
                break;
              }
            }
          }
          if (close) alley.push(value);
        }
      }
    }
  }
  return { alley: median(alley.length ? alley : [NaN]), canopy: median(canopy.length ? canopy : [NaN]) };
}

function quantile(sorted: number[], q: number) {
  if (!sorted.length) return NaN;
  const index = (sorted.length - 1) * q;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  return sorted[lo] * (1 - (index - lo)) + sorted[hi] * (index - lo);
}

export function summaryStats(shifts: PlotShift[]) {
  const used = shifts.filter((shift) => shift.flag !== "skipped");
  const values = used.map((shift) => shift.shiftM).sort((a, b) => a - b);
  const flags: Record<string, number> = {};
  for (const shift of shifts) {
    for (const flag of shift.flag.split(",")) flags[flag] = (flags[flag] ?? 0) + 1;
  }
  return {
    plots: shifts.length,
    median: quantile(values, 0.5),
    p95: quantile(values, 0.95),
    max: values.length ? values[values.length - 1] : 0,
    flags,
  };
}
