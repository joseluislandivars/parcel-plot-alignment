import { centroid, groupRows, pointInRing, rowFrame } from "@/lib/geometry";
import { acrossLimits, protectPlotShifts } from "@/lib/shift-safety";
import type { Grid, Params, Plot, PlotShift } from "@/lib/types";

type Rgb = [Uint8Array, Uint8Array, Uint8Array];

export type V3Result = {
  shifts: PlotShift[];
  method: "dtm" | "rolling" | "chm";
  methodDetail: string;
  alleyMedian: number;
  canopyMedian: number;
};

/** Rows and columns come from the boundary. Without them, plots are numbered along geometric rows. */
export function withRowCol(plots: Plot[]): Plot[] {
  if (plots.length && plots.every((plot) => plot.row != null && plot.col != null)) return plots;
  const groups = groupRows(plots);
  return plots.map((plot, index) => {
    const group = groups.find((item) => item.indexes.includes(index));
    const members = (group?.indexes ?? [index]).map((i) => plots[i]);
    const frame = rowFrame(members);
    const ordered = (group?.indexes ?? [index]).slice().sort((a, b) => {
      const ca = centroid(plots[a]);
      const cb = centroid(plots[b]);
      return (ca.x * frame.u.x + ca.y * frame.u.y) - (cb.x * frame.u.x + cb.y * frame.u.y);
    });
    return { ...plot, row: plot.row ?? group?.row ?? 1, col: plot.col ?? ordered.indexOf(index) + 1 };
  });
}

export function fitV3(input: {
  plots: Plot[];
  rgb: Rgb;
  spectral?: { nir: Float32Array; red: Float32Array; rededge: Float32Array | null } | null;
  alpha?: Uint8Array | null;
  dsm: Float32Array;
  chm?: Float32Array | null;
  dtm: Float32Array | null;
  grid: Grid;
  params: Params;
  rowFilter: Set<number> | null;
  metrePerUnit?: number;
  /** When false, shifts are returned before the cross-plot guard so a caller can apply it once. */
  protect?: boolean;
  onPlot?: (done: number, total: number) => void;
}): V3Result {
  const { grid, params } = input;
  const allPlots = withRowCol(input.plots);
  const plots = allPlots.filter((plot) => !input.rowFilter || input.rowFilter.has(plot.row ?? 0));
  const H = grid.height;
  const W = grid.width;
  const res = grid.res;
  const { r, g, b } = planes(input.rgb);
  const z = new Float64Array(H * W);
  const valid = new Uint8Array(H * W);
  for (let i = 0; i < z.length; i++) {
    const raw = input.dsm[i];
    const finite = Number.isFinite(raw) && raw > -1000;
    z[i] = finite ? raw : NaN;
    const sum = r[i] + g[i] + b[i];
    valid[i] = sum > 0 && finite && (!input.alpha || input.alpha[i] > 0) ? 1 : 0;
  }
  const zf = fillNearest(z, H, W);
  const chmFb = sub(z, lowPct(zf, H, W, res, 3));
  let chm: Float64Array | null = null;
  let method: V3Result["method"] = "rolling";
  let methodDetail = "fallback_dsm_minus_p5_3m";
  if (input.chm) {
    chm = Float64Array.from(input.chm);
    method = "chm";
    methodDetail = "provided_chm";
  } else if (input.dtm) {
    const dtm = new Float64Array(H * W);
    let overlap = 0;
    let denom = 0;
    for (let i = 0; i < dtm.length; i++) {
      const raw = input.dtm[i];
      dtm[i] = Number.isFinite(raw) && raw > -1000 ? raw : NaN;
      if (Number.isFinite(z[i])) {
        denom += 1;
        if (Number.isFinite(dtm[i])) overlap += 1;
      }
    }
    if (denom > 0 && overlap / denom > 0.2) {
      const registered = registerDtm(z, zf, dtm, valid, H, W, res);
      if (registered) {
        chm = registered.chm;
        method = "dtm";
        methodDetail = "DSM-DTM_reg";
      }
    }
  }
  if (!chm) chm = clip(chmFb, -0.2, 2);
  else chm = clip(chm, -0.2, 2);

  const feature = plantFeature(r, g, b, valid, chm, plots, grid, input.spectral);
  const shifts = stageFit(feature.f, plots, allPlots, grid, params, input.metrePerUnit ?? 1, input.protect !== false, input.onPlot);
  return { shifts, method, methodDetail, alleyMedian: feature.alley, canopyMedian: feature.canopy };
}

function planes(rgb: Rgb) {
  const n = rgb[0].length;
  const r = new Float64Array(n);
  const g = new Float64Array(n);
  const b = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    r[i] = rgb[0][i];
    g[i] = rgb[1][i];
    b[i] = rgb[2][i];
  }
  return { r, g, b };
}

function registerDtm(z: Float64Array, zf: Float64Array, dtm: Float64Array, valid: Uint8Array, H: number, W: number, res: number) {
  const dtf = fillNearest(dtm, H, W);
  const gs = gradMag(zf, H, W, 2);
  const gt = gradMag(dtf, H, W, 2);
  const ts = Math.min(1024, Math.floor(H / 2), Math.floor(W / 2));
  if (ts < 32) return null;
  const rows = linspace(0, H - ts, 3);
  const cols = linspace(0, W - ts, 6);
  const tiles: { sy: number; sx: number; err: number; cc: number }[] = [];
  for (const r0 of rows) {
    for (const c0 of cols) {
      let cover = 0;
      for (let y = 0; y < ts; y++) {
        for (let x = 0; x < ts; x++) if (Number.isFinite(z[(r0 + y) * W + c0 + x]) && Number.isFinite(dtm[(r0 + y) * W + c0 + x])) cover += 1;
      }
      if (cover / (ts * ts) < 0.9) continue;
      const A = cropClip(gs, H, W, r0, c0, ts);
      const B = cropClip(gt, H, W, r0, c0, ts);
      const shift = phaseCrossCorrelation(A, B, ts, ts);
      const moved = shiftImage(B.re, ts, ts, shift.dy, shift.dx, 1, 0);
      let cc = 0;
      if (ts > 40) cc = corrcoef(A.re, moved, ts, 20);
      tiles.push({ sy: shift.dy, sx: shift.dx, err: shift.err, cc });
    }
  }
  const lim = 3 / res;
  let good = tiles.filter((tile) => tile.err <= 0.2 && Math.abs(tile.sy) < lim && Math.abs(tile.sx) < lim);
  if (good.length < 3) good = tiles.filter((tile) => tile.cc >= 0.2 && Math.abs(tile.sy) < lim && Math.abs(tile.sx) < lim);
  let shy = 0;
  let shx = 0;
  if (good.length >= 3) {
    const sy = good.map((tile) => tile.sy);
    const sx = good.map((tile) => tile.sx);
    if (stddev(sy) * res < 0.3 && stddev(sx) * res < 0.3) {
      shy = median(sy);
      shx = median(sx);
    }
  }
  const dtr = shiftImage(dtf, H, W, shy, shx, 1, 0);
  const mask = new Float64Array(H * W);
  for (let i = 0; i < mask.length; i++) mask[i] = Number.isFinite(dtm[i]) ? 1 : NaN;
  const movedMask = shiftImage(mask, H, W, shy, shx, 0, NaN);
  for (let i = 0; i < dtr.length; i++) if (!Number.isFinite(movedMask[i])) dtr[i] = NaN;
  const base5 = lowPct(zf, H, W, res, 5);
  const yy: number[] = [];
  const xx: number[] = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (Number.isFinite(z[i]) && Number.isFinite(dtr[i]) && z[i] <= base5[i] + 0.01) {
        yy.push(y);
        xx.push(x);
      }
    }
  }
  if (yy.length <= 1000) return null;
  const coef = planeFit(z, dtr, yy, xx, res, W);
  if (!coef || coef.iqr >= 0.05) return null;
  const out = new Float64Array(H * W);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const plane = coef.a + coef.b * x * res / 100 + coef.c * y * res / 100;
      out[y * W + x] = z[y * W + x] - (dtr[y * W + x] + plane);
    }
  }
  void valid;
  return { chm: out };
}

function planeFit(z: Float64Array, dtr: Float64Array, yy: number[], xx: number[], res: number, W: number) {
  let ys = yy;
  let xs = xx;
  if (ys.length > 300000) {
    const pick = sampleIndices(ys.length, 300000, 1);
    ys = pick.map((i) => yy[i]);
    xs = pick.map((i) => xx[i]);
  }
  const n = ys.length;
  const dz = new Float64Array(n);
  const X = Array.from({ length: n }, () => [0, 0, 0]);
  for (let i = 0; i < n; i++) {
    dz[i] = z[ys[i] * W + xs[i]] - dtr[ys[i] * W + xs[i]];
    X[i][0] = 1;
    X[i][1] = xs[i] * res / 100;
    X[i][2] = ys[i] * res / 100;
  }
  let keep = new Array<boolean>(n).fill(true);
  let coef = [0, 0, 0];
  const resid = new Float64Array(n);
  for (let iter = 0; iter < 5; iter++) {
    coef = lstsq3(X, dz, keep);
    for (let i = 0; i < n; i++) resid[i] = dz[i] - (coef[0] * X[i][0] + coef[1] * X[i][1] + coef[2] * X[i][2]);
    const kept = picked(resid, keep);
    const q1 = quantile(kept, 0.25);
    const q3 = quantile(kept, 0.75);
    const mid = median(kept);
    const gate = 3 * (q3 - q1) + 0.02;
    keep = Array.from(resid, (value) => Math.abs(value - mid) < gate);
  }
  const kept = picked(resid, keep);
  const q1 = quantile(kept, 0.25);
  const q3 = quantile(kept, 0.75);
  return { a: coef[0], b: coef[1], c: coef[2], iqr: q3 - q1 };
}

export function vegetationIndex(nir: Float32Array, band: Float32Array) {
  return Float64Array.from(band, (value, i) => {
    const n = nir[i];
    return Number.isFinite(n) && Number.isFinite(value) && Math.abs(n + value) > 1e-12 ? (n - value) / (n + value) : NaN;
  });
}

function plantFeature(r: Float64Array, g: Float64Array, b: Float64Array, valid: Uint8Array, chm: Float64Array, plots: Plot[], grid: Grid, spectral?: { nir: Float32Array; red: Float32Array; rededge: Float32Array | null } | null) {
  const n = r.length;
  const { H, W, res } = { H: grid.height, W: grid.width, res: grid.res };
  const bright = new Float64Array(n);
  const yellow = new Float64Array(n);
  const exgr = new Float64Array(n);
  let brightSum = 0;
  let brightN = 0;
  for (let i = 0; i < n; i++) {
    const s = r[i] + g[i] + b[i];
    bright[i] = s / 3;
    yellow[i] = (r[i] + g[i]) / 2 - b[i];
    if (s > 0) {
      const rn = r[i] / s;
      const gn = g[i] / s;
      const bn = b[i] / s;
      exgr[i] = 2 * gn - rn - bn - (1.4 * rn - gn);
    } else exgr[i] = NaN;
    if (valid[i]) {
      brightSum += bright[i];
      brightN += 1;
    }
  }
  const gray = bright.slice();
  const fillValue = brightN ? brightSum / brightN : 0;
  for (let i = 0; i < n; i++) if (!valid[i]) gray[i] = fillValue;
  const ks = Math.max(3, Math.round(0.12 / res) | 1);
  const mean = uniformFilter(gray, H, W, ks);
  const meanSq = uniformFilter(mul(gray, gray), H, W, ks);
  const tex = new Float64Array(n);
  for (let i = 0; i < n; i++) tex[i] = Math.sqrt(Math.max(meanSq[i] - mean[i] * mean[i], 0));
  for (let i = 0; i < n; i++) {
    const glint = (r[i] > 230 && g[i] > 230 && b[i] > 230) || r[i] >= 255 || g[i] >= 255 || b[i] >= 255;
    if (glint) valid[i] = 0;
  }
  const lab = labelPlots(plots, grid);
  const feats = [bright, yellow, exgr, tex];
  const usable: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!valid[i]) continue;
    if (feats.some((plane) => !Number.isFinite(plane[i]))) continue;
    usable.push(i);
  }
  const mu = [0, 0, 0, 0];
  const sd = [1, 1, 1, 1];
  if (usable.length) {
    for (const i of usable) for (let d = 0; d < 4; d++) mu[d] += feats[d][i];
    for (let d = 0; d < 4; d++) mu[d] /= usable.length;
    for (const i of usable) for (let d = 0; d < 4; d++) sd[d] += (feats[d][i] - mu[d]) ** 2;
    for (let d = 0; d < 4; d++) sd[d] = Math.sqrt(sd[d] / usable.length) + 1e-9;
  }
  const standardize = (i: number) => feats.map((plane, d) => (Number.isFinite(plane[i]) ? plane[i] - mu[d] : 0) / sd[d]);
  const plantIdx = usable.filter((i) => lab[i] === 1);
  const soilIdx = usable.filter((i) => lab[i] === 2);
  const plantPick = sampleClass(plantIdx, 200000, 0);
  const soilPick = sampleClass(soilIdx, 200000, 0);
  const plant = plantPick.map(standardize);
  const soil = soilPick.map(standardize);
  const proba = ldaPlantProbability(plant, soil);
  const Pp = new Float64Array(n);
  Pp.fill(NaN);
  for (let i = 0; i < n; i++) if (valid[i]) Pp[i] = proba(standardize(i));
  const zChm = zscoreMasked(chm, valid);
  const zPp = zscoreMasked(Pp, valid);
  const indices = spectral ? [spectral.red, ...(spectral.rededge ? [spectral.rededge] : [])].map((band) => {
    const index = vegetationIndex(spectral.nir, band);
    return zscoreMasked(index, valid);
  }) : [];
  const f = new Float64Array(n);
  const finite: number[] = [];
  for (let i = 0; i < n; i++) {
    const value = zChm[i] + 0.5 * zPp[i] + indices.reduce((sum, index) => sum + (Number.isFinite(index[i]) ? 0.25 * index[i] : 0), 0);
    f[i] = Number.isFinite(value) ? value : NaN;
    if (Number.isFinite(f[i])) finite.push(f[i]);
  }
  const fillF = median(finite);
  for (let i = 0; i < n; i++) if (!Number.isFinite(f[i])) f[i] = fillF;
  const smooth = gaussianFilter(f, H, W, 0.05 / res);
  let meanF = 0;
  for (let i = 0; i < n; i++) meanF += smooth[i];
  meanF /= n;
  let varF = 0;
  for (let i = 0; i < n; i++) varF += (smooth[i] - meanF) ** 2;
  const stdF = Math.sqrt(varF / n) || 1;
  for (let i = 0; i < n; i++) smooth[i] = (smooth[i] - meanF) / stdF;
  const heights = heightOf(chm, lab);
  return { f: smooth, alley: heights.alley, canopy: heights.canopy };
}

function labelPlots(plots: Plot[], grid: Grid) {
  const lab = new Uint8Array(grid.width * grid.height);
  const prepared = plots.map((plot) => ({ plot, box: boundsOf([plot]), edges: plot.rings[0].slice(0, -1).map((point, index) => [point, plot.rings[0][index + 1]] as const) }));
  const cell = 1;
  const bins = new Map<number, Map<number, number[]>>();
  const add = (ix: number, iy: number, index: number) => {
    let column = bins.get(ix);
    if (!column) bins.set(ix, column = new Map());
    const list = column.get(iy);
    if (list) list.push(index);
    else column.set(iy, [index]);
  };
  for (let index = 0; index < prepared.length; index++) {
    const box = prepared[index].box;
    const minIX = Math.floor((box.minX - 0.35) / cell);
    const maxIX = Math.floor((box.maxX + 0.35) / cell);
    const minIY = Math.floor((box.minY - 0.35) / cell);
    const maxIY = Math.floor((box.maxY + 0.35) / cell);
    for (let ix = minIX; ix <= maxIX; ix++) for (let iy = minIY; iy <= maxIY; iy++) add(ix, iy, index);
  }
  for (let row = 0; row < grid.height; row++) {
    const y = grid.originY - (row + 0.5) * grid.res;
    const iy = Math.floor(y / cell);
    for (let col = 0; col < grid.width; col++) {
      const x = grid.originX + (col + 0.5) * grid.res;
      const nearby = bins.get(Math.floor(x / cell))?.get(iy);
      if (!nearby) continue;
      let owner: Plot | null = null;
      for (const index of nearby) {
        const item = prepared[index];
        if (x < item.box.minX || x > item.box.maxX || y < item.box.minY || y > item.box.maxY) continue;
        if (pointInRing(x, y, item.plot.rings[0])) {
          owner = item.plot;
          break;
        }
      }
      if (owner) {
        const c = centroid(owner);
        const ox = c.x + (x - c.x) / 0.6;
        const oy = c.y + (y - c.y) / 0.6;
        if (pointInRing(ox, oy, owner.rings[0])) lab[row * grid.width + col] = 1;
      } else {
        let dist = Infinity;
        for (const index of nearby) {
          const item = prepared[index];
          if (x < item.box.minX - 0.35 || x > item.box.maxX + 0.35 || y < item.box.minY - 0.35 || y > item.box.maxY + 0.35) continue;
          dist = Math.min(dist, distanceToEdges(x, y, item.edges));
        }
        if (dist > 0.15 && dist <= 0.3) lab[row * grid.width + col] = 2;
      }
    }
  }
  return lab;
}

function distanceToEdges(x: number, y: number, edges: (readonly [number[], number[]])[]) {
  let best = Infinity;
  for (const [a, b] of edges) {
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const len2 = vx * vx + vy * vy || 1;
    let t = ((x - a[0]) * vx + (y - a[1]) * vy) / len2;
    t = Math.max(0, Math.min(1, t));
    const dx = x - (a[0] + t * vx);
    const dy = y - (a[1] + t * vy);
    best = Math.min(best, Math.hypot(dx, dy));
  }
  return best;
}

function stageFit(f: Float64Array, plots: Plot[], allPlots: Plot[], grid: Grid, params: Params, metrePerUnit: number, protect = true, onPlot?: (done: number, total: number) => void): PlotShift[] {
  const byRow = new Map<number, Plot[]>();
  for (const plot of plots) {
    const row = plot.row ?? 1;
    byRow.set(row, [...(byRow.get(row) ?? []), plot]);
  }
  const s1 = new Map<string, { dx: number; dy: number }>();
  for (const group of byRow.values()) {
    const limits = group.map((plot) => acrossLimits(plot, allPlots, params.clampV / metrePerUnit));
    const axis = limits[0].axis;
    // Keep the row search symmetric even when an edge row has neighbors on only one side.
    const safeAcross = Math.min(...limits.flatMap((limit) => [limit.negative, limit.positive]));
    const negative = safeAcross, positive = safeAcross;
    const shift = rowShift(f, group, grid, params.search, params.ring, { axis, negative, positive });
    for (const plot of group) s1.set(plot.id, shift);
  }
  const rowNumbers = [...new Set(allPlots.map((plot) => plot.row ?? 1))].sort((a, b) => a - b);
  const first = plots.map((plot, plotIndex) => {
    const group = allPlots.filter((item) => item.row === plot.row);
    const cols = group.map((item) => item.col ?? 0);
    const edgeU = group.length > 1 && ((plot.col ?? 0) === Math.min(...cols) || (plot.col ?? 0) === Math.max(...cols));
    const edgeV = rowNumbers.length > 1 && ((plot.row ?? 1) === rowNumbers[0] || (plot.row ?? 1) === rowNumbers[rowNumbers.length - 1]);
    const moved = translateRings(plot, s1.get(plot.id)?.dx ?? 0, s1.get(plot.id)?.dy ?? 0);
    const axis = plotAxes(moved);
    const prof = profiles(f, grid, axis, params.expand);
    const fu = stepFit(prof.us, prof.Pu, -axis.L / 2, axis.L / 2, null, params, edgeU);
    const fv = stepFit(prof.vs, prof.Pv, -axis.W / 2, axis.W / 2, null, params, edgeV);
    onPlot?.(plotIndex + 1, plots.length);
    return { plot, axis, prof, fu, fv, edgeU, edgeV, wv0: fv ? fv.e2 - fv.e1 : NaN, wu0: fu ? fu.e2 - fu.e1 : NaN };
  });
  const bwRow = new Map<number, number>();
  const blRow = new Map<number, number>();
  for (const [row, group] of byRow) {
    const ids = new Set(group.map((plot) => plot.id));
    bwRow.set(row, median(first.filter((item) => ids.has(item.plot.id)).map((item) => item.wv0).filter(Number.isFinite)));
    blRow.set(row, median(first.filter((item) => ids.has(item.plot.id)).map((item) => item.wu0).filter(Number.isFinite)));
  }
  const fitted = first.map((item) => {
    const row = item.plot.row ?? 1;
    const bw = bwRow.get(row) ?? NaN;
    const bl = blRow.get(row) ?? NaN;
    let fu = Number.isFinite(bl) ? stepFit(item.prof.us, item.prof.Pu, -bl / 2, bl / 2, bl, params, item.edgeU) : null;
    let fv = Number.isFinite(bw) ? stepFit(item.prof.vs, item.prof.Pv, -bw / 2, bw / 2, bw, params, item.edgeV) : null;
    fu = fu ?? stepFit(item.prof.us, item.prof.Pu, -item.axis.L / 2, item.axis.L / 2, null, params, item.edgeU);
    fv = fv ?? stepFit(item.prof.vs, item.prof.Pv, -item.axis.W / 2, item.axis.W / 2, null, params, item.edgeV);
    return { ...item, fu, fv, bl, bw };
  });
  const rows = fitted.map((item) => {
    const flag: string[] = [];
    const accept = (fit: Step | null, width: number, target: number) =>
      !!fit && fit.contrast > params.minContrast && Math.abs(width - target) <= params.widthTol;
    const uWidth = item.fu ? item.fu.e2 - item.fu.e1 : NaN;
    const vWidth = item.fv ? item.fv.e2 - item.fv.e1 : NaN;
    const uOk = accept(item.fu, uWidth, item.bl);
    const vOk = accept(item.fv, vWidth, item.bw);
    let du = uOk && item.fu ? (item.fu.e1 + item.fu.e2) / 2 : 0;
    let dv = vOk && item.fv ? (item.fv.e1 + item.fv.e2) / 2 : 0;
    if (!uOk) flag.push("u_weak");
    if (!vOk) flag.push("v_weak");
    if (Math.abs(du) > params.clampU) {
      flag.push("u_clamped");
      du = Math.max(-params.clampU, Math.min(params.clampU, du));
    }
    if (Math.abs(dv) > params.clampV) {
      flag.push("v_clamped");
      dv = Math.max(-params.clampV, Math.min(params.clampV, dv));
    }
    return { ...item, du, dv, uOk, vOk, flag };
  });
  for (const axis of ["u", "v"] as const) {
    for (const group of byRow.values()) {
      const members = rows.filter((item) => group.some((plot) => plot.id === item.plot.id));
      const accepted = members.filter((item) => (axis === "u" ? item.uOk : item.vOk));
      const rmed = median(accepted.map((item) => (axis === "u" ? item.du : item.dv)));
      for (const item of members) {
        const others = accepted.filter((other) => other.plot.id !== item.plot.id);
        if (!others.length) continue;
        const nearest = others.slice().sort((a, b) => Math.abs((a.plot.col ?? 0) - (item.plot.col ?? 0)) - Math.abs((b.plot.col ?? 0) - (item.plot.col ?? 0))).slice(0, 4);
        const med = median(nearest.map((other) => (axis === "u" ? other.du : other.dv)));
        const value = axis === "u" ? item.du : item.dv;
        const ok = axis === "u" ? item.uOk : item.vOk;
        if (!ok || Math.abs(value - med) > params.nbTol) {
          if (ok) item.flag.push(axis === "u" ? "u_nb_outlier" : "v_nb_outlier");
          if (axis === "u") item.du = Number.isFinite(rmed) ? rmed : 0;
          else item.dv = Number.isFinite(rmed) ? rmed : 0;
        }
      }
    }
  }
  const proposed = rows.map((item) => {
    const base = s1.get(item.plot.id) ?? { dx: 0, dy: 0 };
    const dx = base.dx + item.du * item.axis.ux - item.dv * item.axis.uy;
    const dy = base.dy + item.du * item.axis.uy + item.dv * item.axis.ux;
    return {
      id: item.plot.id,
      row: item.plot.row ?? 1,
      dx,
      dy,
      shiftM: Math.hypot(dx, dy),
      flag: item.flag.length ? item.flag.join(";") : "ok",
    };
  });
  return protect ? protectPlotShifts(allPlots, proposed, params, metrePerUnit) : proposed;
}

type Step = { e1: number; e2: number; contrast: number };

function rowShift(f: Float64Array, plots: Plot[], grid: Grid, search: number, ring: number, limits: ReturnType<typeof acrossLimits>) {
  const n = Math.round(search / grid.res);
  const bounds = boundsOf(plots);
  const bx0 = bounds.minX - ring - grid.res;
  const by1 = bounds.maxY + ring + grid.res;
  const bx1 = bounds.maxX + ring + grid.res;
  const by0 = bounds.minY - ring - grid.res;
  const h = Math.ceil((by1 - by0) / grid.res);
  const w = Math.ceil((bx1 - bx0) / grid.res);
  const kernel = templateKernel(plots, bx0, by1, h, w, grid.res, ring);
  const c0 = Math.round((bx0 - grid.originX) / grid.res) - n;
  const r0 = Math.round((grid.originY - by1) / grid.res) - n;
  if (r0 < 0 || c0 < 0 || r0 + h + 2 * n > grid.height || c0 + w + 2 * n > grid.width) return { dx: 0, dy: 0 };
  const window = crop(f, grid.width, r0, c0, h + 2 * n, w + 2 * n);
  const corr = correlateValid(window, h + 2 * n, w + 2 * n, kernel, h, w);
  return subpix(corr, 2 * n + 1, 2 * n + 1, grid.res, limits);
}

function templateKernel(plots: Plot[], originX: number, originY: number, h: number, w: number, res: number, ring: number) {
  const kin = new Float64Array(h * w);
  const kr = new Float64Array(h * w);
  const edges = plots.flatMap((plot) => plot.rings[0].slice(0, -1).map((point, index) => [point, plot.rings[0][index + 1]] as const));
  for (let row = 0; row < h; row++) {
    const y = originY - (row + 0.5) * res;
    for (let col = 0; col < w; col++) {
      const x = originX + (col + 0.5) * res;
      const inside = plots.some((plot) => pointInRing(x, y, plot.rings[0]));
      const i = row * w + col;
      if (inside) kin[i] = 1;
      else if (distanceToEdges(x, y, edges) <= ring) kr[i] = 1;
    }
  }
  const ks = sum(kin) || 1;
  const rs = sum(kr) || 1;
  const out = new Float64Array(h * w);
  for (let i = 0; i < out.length; i++) out[i] = kin[i] / ks - kr[i] / rs;
  return out;
}

function subpix(m: Float64Array, h: number, w: number, res: number, limits: ReturnType<typeof acrossLimits>) {
  let peak = -Infinity;
  let ix = 0;
  let iy = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const n = (h - 1) >> 1;
      const across = (x - n) * res * limits.axis.vx - (y - n) * res * limits.axis.vy;
      if (across < -limits.negative || across > limits.positive) continue;
      const value = m[y * w + x];
      if (value > peak || (value === peak && (x - n) ** 2 + (y - n) ** 2 < (ix - n) ** 2 + (iy - n) ** 2)) {
        peak = value;
        ix = x;
        iy = y;
      }
    }
  }
  const n = (h - 1) >> 1;
  const par = (a: number, b: number, c: number) => {
    const d = a - 2 * b + c;
    return d >= 0 ? 0 : (0.5 * (a - c)) / d;
  };
  const oy = iy > 0 && iy < h - 1 ? par(m[(iy - 1) * w + ix], m[iy * w + ix], m[(iy + 1) * w + ix]) : 0;
  const ox = ix > 0 && ix < w - 1 ? par(m[iy * w + ix - 1], m[iy * w + ix], m[iy * w + ix + 1]) : 0;
  let dx = (ix + ox - n) * res, dy = -((iy + oy - n) * res);
  const across = dx * limits.axis.vx + dy * limits.axis.vy;
  const capped = Math.max(-limits.negative, Math.min(limits.positive, across));
  dx += (capped - across) * limits.axis.vx; dy += (capped - across) * limits.axis.vy;
  return { dx, dy };
}

function profiles(f: Float64Array, grid: Grid, axis: Axis, expand: number) {
  const st = 0.01;
  const us = range(-axis.L / 2 - expand, axis.L / 2 + expand, st);
  const vs = range(-axis.W / 2 - expand, axis.W / 2 + expand, st);
  const img = new Float64Array(vs.length * us.length);
  for (let iv = 0; iv < vs.length; iv++) {
    for (let iu = 0; iu < us.length; iu++) {
      const x = axis.cx + us[iu] * axis.ux + vs[iv] * axis.vx;
      const y = axis.cy + us[iu] * axis.uy + vs[iv] * axis.vy;
      const col = (x - grid.originX) / grid.res - 0.5;
      const row = (grid.originY - y) / grid.res - 0.5;
      img[iv * us.length + iu] = sampleLinear(f, grid.height, grid.width, row, col, true);
    }
  }
  const cu = Array.from(us, (value) => Math.abs(value) <= 0.3 * axis.L);
  const cv = Array.from(vs, (value) => Math.abs(value) <= 0.3 * axis.W);
  const Pu = new Float64Array(us.length);
  const Pv = new Float64Array(vs.length);
  for (let iu = 0; iu < us.length; iu++) {
    let sum = 0;
    let count = 0;
    for (let iv = 0; iv < vs.length; iv++) if (cv[iv]) {
      sum += img[iv * us.length + iu];
      count += 1;
    }
    Pu[iu] = count ? sum / count : 0;
  }
  for (let iv = 0; iv < vs.length; iv++) {
    let sum = 0;
    let count = 0;
    for (let iu = 0; iu < us.length; iu++) if (cu[iu]) {
      sum += img[iv * us.length + iu];
      count += 1;
    }
    Pv[iv] = count ? sum / count : 0;
  }
  return { us, vs, Pu: gaussian1d(Pu, 0.03 / 0.01), Pv: gaussian1d(Pv, 0.03 / 0.01) };
}

function stepFit(x: Float64Array, p: Float64Array, lo: number, hi: number, target: number | null, params: Params, balanced = false): Step | null {
  const st = x.length > 1 ? x[1] - x[0] : 0.01;
  const c1: number[] = [];
  const c2: number[] = [];
  for (let i = 0; i < x.length; i++) {
    if (Math.abs(x[i] - lo) <= params.edgeWin) c1.push(i);
    if (Math.abs(x[i] - hi) <= params.edgeWin) c2.push(i);
  }
  const cs = new Float64Array(p.length + 1);
  const cs2 = new Float64Array(p.length + 1);
  for (let i = 0; i < p.length; i++) {
    cs[i + 1] = cs[i] + p[i];
    cs2[i + 1] = cs2[i] + p[i] * p[i];
  }
  const N = p.length;
  const tot = cs[N];
  const tot2 = cs2[N];
  let best: { sse: number; e1: number; e2: number; mi: number; mo: number; rs: number } | null = null;
  for (const i1 of c1) {
    for (const j of c2) {
      if (j <= i1 + 5) continue;
      if (target != null && Math.abs(x[j] - x[i1] - target) > params.widthTol) continue;
      const nin = j - i1;
      const sin = cs[j] - cs[i1];
      const sin2 = cs2[j] - cs2[i1];
      const nout = N - nin;
      if (nin <= 0 || nout <= 0) continue;
      const sout = tot - sin;
      const sout2 = tot2 - sin2;
      let backgroundSse = sout2 - (sout * sout) / nout;
      let backgroundMean = sout / nout;
      if (balanced && i1 > 0 && j < N) {
        const leftSse = cs2[i1] - cs[i1] ** 2 / i1;
        const rightSum = tot - cs[j];
        const rightSse = tot2 - cs2[j] - rightSum ** 2 / (N - j);
        backgroundSse = (leftSse / i1 + rightSse / (N - j)) * nout / 2;
        backgroundMean = (cs[i1] / i1 + rightSum / (N - j)) / 2;
      }
      const sse = sin2 - (sin * sin) / nin + backgroundSse;
      if (!best || sse < best.sse) {
        best = { sse, e1: x[i1] + st / 2, e2: x[j] - st / 2, mi: sin / nin, mo: backgroundMean, rs: Math.sqrt(sse / N) };
      }
    }
  }
  if (!best) return null;
  return { e1: best.e1, e2: best.e2, contrast: (best.mi - best.mo) / (best.rs + 1e-6) };
}

type Axis = { ux: number; uy: number; vx: number; vy: number; L: number; W: number; cx: number; cy: number };

function plotAxes(plot: Plot): Axis {
  const ring = plot.rings[0];
  const c = centroid(plot);
  let bestArea = Infinity;
  let ux = 1;
  let uy = 0;
  let L = 0;
  let W = 0;
  const hull = convexHull(ring.slice(0, -1));
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) continue;
    const ex = (b[0] - a[0]) / len;
    const ey = (b[1] - a[1]) / len;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const point of hull) {
      const u = (point[0] - c.x) * ex + (point[1] - c.y) * ey;
      const v = (point[0] - c.x) * -ey + (point[1] - c.y) * ex;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const width = maxU - minU;
    const height = maxV - minV;
    const area = width * height;
    if (area < bestArea) {
      bestArea = area;
      const long = width >= height;
      ux = long ? ex : -ey;
      uy = long ? ey : ex;
      L = long ? width : height;
      W = long ? height : width;
    }
  }
  if (ux < 0) {
    ux = -ux;
    uy = -uy;
  }
  return { ux, uy, vx: -uy, vy: ux, L, W, cx: c.x, cy: c.y };
}

function convexHull(points: number[][]) {
  const unique = points.filter((point, index) => points.findIndex((other) => other[0] === point[0] && other[1] === point[1]) === index);
  unique.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (unique.length <= 2) return unique;
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: number[][] = [];
  for (const point of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper: number[][] = [];
  for (let i = unique.length - 1; i >= 0; i--) {
    const point = unique[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function translateRings(plot: Plot, dx: number, dy: number): Plot {
  return { ...plot, rings: plot.rings.map((ring) => ring.map(([x, y]) => [x + dx, y + dy])) };
}

function heightOf(chm: Float64Array, lab: Uint8Array) {
  const alley: number[] = [];
  const canopy: number[] = [];
  for (let i = 0; i < lab.length; i++) {
    if (!Number.isFinite(chm[i])) continue;
    if (lab[i] === 1) canopy.push(chm[i]);
    if (lab[i] === 2) alley.push(chm[i]);
  }
  return { alley: median(alley), canopy: median(canopy) };
}

function lowPct(img: Float64Array, H: number, W: number, res: number, win: number) {
  const bs = Math.max(1, Math.round(0.25 / res));
  const hb = Math.floor(H / bs);
  const wb = Math.floor(W / bs);
  const coarse = new Float64Array(hb * wb);
  const block: number[] = [];
  for (let by = 0; by < hb; by++) {
    for (let bx = 0; bx < wb; bx++) {
      block.length = 0;
      for (let y = 0; y < bs; y++) {
        for (let x = 0; x < bs; x++) block.push(img[(by * bs + y) * W + bx * bs + x]);
      }
      coarse[by * wb + bx] = numpyPercentile(block, 5);
    }
  }
  const size = Math.max(3, Math.round(win / 0.25));
  const filtered = percentileFilter(coarse, hb, wb, size, 5);
  const zh = Math.round(hb * (H / hb));
  const zw = Math.round(wb * (W / wb));
  const zoomed = zoomLinear(filtered, hb, wb, zh, zw);
  const out = new Float64Array(H * W);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const sy = Math.min(zoomed.h - 1, y);
      const sx = Math.min(zoomed.w - 1, x);
      out[y * W + x] = zoomed.data[sy * zoomed.w + sx];
    }
  }
  return out;
}

function numpyPercentile(values: number[], pct: number) {
  const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (!sorted.length) return NaN;
  const rank = ((sorted.length - 1) * pct) / 100;
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return sorted[lo] * (1 - (rank - lo)) + sorted[hi] * (rank - lo);
}

function percentileFilter(src: Float64Array, h: number, w: number, size: number, pct: number) {
  const out = new Float64Array(h * w);
  const radius0 = Math.floor(size / 2);
  const values: number[] = [];
  const rank = Math.min(size * size - 1, Math.max(0, Math.round((pct / 100) * (size * size - 1))));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      values.length = 0;
      for (let dy = 0; dy < size; dy++) {
        for (let dx = 0; dx < size; dx++) {
          const yy = reflectIndex(y - radius0 + dy, h);
          const xx = reflectIndex(x - radius0 + dx, w);
          values.push(src[yy * w + xx]);
        }
      }
      values.sort((a, b) => a - b);
      out[y * w + x] = values[rank];
    }
  }
  return out;
}

function zoomLinear(src: Float64Array, h: number, w: number, oh: number, ow: number) {
  const out = new Float64Array(oh * ow);
  for (let y = 0; y < oh; y++) {
    const gy = oh === 1 ? 0 : (y * (h - 1)) / (oh - 1);
    const y0 = Math.floor(gy);
    const y1 = Math.min(h - 1, y0 + 1);
    const ty = gy - y0;
    for (let x = 0; x < ow; x++) {
      const gx = ow === 1 ? 0 : (x * (w - 1)) / (ow - 1);
      const x0 = Math.floor(gx);
      const x1 = Math.min(w - 1, x0 + 1);
      const tx = gx - x0;
      const a = src[y0 * w + x0] * (1 - tx) + src[y0 * w + x1] * tx;
      const b = src[y1 * w + x0] * (1 - tx) + src[y1 * w + x1] * tx;
      out[y * ow + x] = a * (1 - ty) + b * ty;
    }
  }
  return { data: out, h: oh, w: ow };
}

/**
 * Fills non-finite cells with the value of the nearest finite cell (ties go to the first in row-major order).
 * Cells within NEAR_FILL pixels of valid data are searched exactly. Cells deeper inside a large empty area
 * (outside the field, where the value never matters) take the value of the nearest cell found by a two-pass sweep.
 */
const NEAR_FILL = 8;
function fillNearest(src: Float64Array, h: number, w: number) {
  const out = src.slice();
  let anyMissing = false;
  let anyValid = false;
  for (let i = 0; i < src.length; i++) {
    if (Number.isFinite(src[i])) anyValid = true;
    else anyMissing = true;
  }
  if (!anyMissing || !anyValid) return out;

  // Chamfer sweep: approximate distance to, and value of, the nearest finite cell.
  const dist = new Float32Array(src.length);
  const far = new Float64Array(src.length);
  for (let i = 0; i < src.length; i++) {
    if (Number.isFinite(src[i])) {
      far[i] = src[i];
    } else {
      dist[i] = Infinity;
    }
  }
  const relax = (i: number, j: number, step: number) => {
    const d = dist[j] + step;
    if (d < dist[i]) {
      dist[i] = d;
      far[i] = far[j];
    }
  };
  const SQ2 = Math.SQRT2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (dist[i] === 0) continue;
      if (x > 0) relax(i, i - 1, 1);
      if (y > 0) {
        relax(i, i - w, 1);
        if (x > 0) relax(i, i - w - 1, SQ2);
        if (x < w - 1) relax(i, i - w + 1, SQ2);
      }
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (dist[i] === 0) continue;
      if (x < w - 1) relax(i, i + 1, 1);
      if (y < h - 1) {
        relax(i, i + w, 1);
        if (x < w - 1) relax(i, i + w + 1, SQ2);
        if (x > 0) relax(i, i + w - 1, SQ2);
      }
    }
  }

  for (let index = 0; index < src.length; index++) {
    if (Number.isFinite(src[index])) continue;
    if (dist[index] > NEAR_FILL + 1) {
      out[index] = far[index];
      continue;
    }
    const y = Math.floor(index / w);
    const x = index - y * w;
    for (let radius = 2; ; radius *= 2) {
      const r0 = Math.max(0, y - radius);
      const r1 = Math.min(h - 1, y + radius);
      const c0 = Math.max(0, x - radius);
      const c1 = Math.min(w - 1, x + radius);
      let best = Infinity;
      let value = 0;
      for (let row = r0; row <= r1; row++) {
        for (let col = c0; col <= c1; col++) {
          const candidate = src[row * w + col];
          if (!Number.isFinite(candidate)) continue;
          const d = (row - y) ** 2 + (col - x) ** 2;
          if (d < best) {
            best = d;
            value = candidate;
          }
        }
      }
      if (best <= radius * radius || (r0 === 0 && r1 === h - 1 && c0 === 0 && c1 === w - 1)) {
        out[index] = value;
        break;
      }
    }
  }
  return out;
}

function gradMag(src: Float64Array, h: number, w: number, sigma: number) {
  const gy = gaussianFilterOrder(src, h, w, sigma, 1, 0);
  const gx = gaussianFilterOrder(src, h, w, sigma, 0, 1);
  const out = new Float64Array(src.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.hypot(gx[i], gy[i]);
  return out;
}

function gaussianFilter(src: Float64Array, h: number, w: number, sigma: number) {
  return gaussianFilterOrder(src, h, w, sigma, 0, 0);
}

function gaussianFilterOrder(src: Float64Array, h: number, w: number, sigma: number, orderY: 0 | 1, orderX: 0 | 1) {
  const ky = gaussianKernel(sigma, orderY);
  const kx = gaussianKernel(sigma, orderX);
  const tmp = filterHorizontal(src, h, w, kx);
  return filterVertical(tmp, h, w, ky);
}

function gaussianKernel(sigma: number, order: 0 | 1) {
  const radius = Math.max(0, Math.floor(sigma * 4 + 0.5));
  const kernel = new Float64Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const phi = Math.exp((-0.5 * i * i) / (sigma * sigma));
    kernel[i + radius] = phi;
    sum += phi;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  if (order === 1) {
    for (let i = -radius; i <= radius; i++) kernel[i + radius] *= -i / (sigma * sigma);
  }
  return kernel;
}

function filterHorizontal(src: Float64Array, h: number, w: number, kernel: Float64Array) {
  const out = new Float64Array(src.length);
  const radius = (kernel.length - 1) >> 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) sum += kernel[k + radius] * src[y * w + reflectIndex(x + k, w)];
      out[y * w + x] = sum;
    }
  }
  return out;
}

function filterVertical(src: Float64Array, h: number, w: number, kernel: Float64Array) {
  const out = new Float64Array(src.length);
  const radius = (kernel.length - 1) >> 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) sum += kernel[k + radius] * src[reflectIndex(y + k, h) * w + x];
      out[y * w + x] = sum;
    }
  }
  return out;
}

function gaussian1d(src: Float64Array, sigma: number) {
  const kernel = gaussianKernel(sigma, 0);
  const radius = (kernel.length - 1) >> 1;
  const out = new Float64Array(src.length);
  for (let i = 0; i < src.length; i++) {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += kernel[k + radius] * src[reflectIndex(i + k, src.length)];
    out[i] = sum;
  }
  return out;
}

function uniformFilter(src: Float64Array, h: number, w: number, size: number) {
  const out = new Float64Array(src.length);
  const radius = Math.floor(size / 2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let count = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          sum += src[reflectIndex(y + dy, h) * w + reflectIndex(x + dx, w)];
          count += 1;
        }
      }
      out[y * w + x] = sum / count;
    }
  }
  return out;
}

function ldaPlantProbability(plant: number[][], soil: number[][]) {
  if (plant.length < 2 || soil.length < 2) return () => 0.5;
  const n = plant.length + soil.length;
  const priors = [soil.length / n, plant.length / n];
  const means = [meanVec(soil), meanVec(plant)];
  const xbar = means[0].map((value, index) => priors[0] * value + priors[1] * means[1][index]);
  const centered: number[][] = [];
  for (const row of soil) centered.push(row.map((value, index) => value - means[0][index]));
  for (const row of plant) centered.push(row.map((value, index) => value - means[1][index]));
  const std = [0, 0, 0, 0];
  for (const row of centered) for (let d = 0; d < 4; d++) std[d] += row[d] * row[d];
  for (let d = 0; d < 4; d++) std[d] = Math.sqrt(std[d] / n) || 1;
  const scaled = centered.map((row) => row.map((value, d) => Math.sqrt(1 / n) * (value / std[d])));
  const { S, Vt } = svdRows(scaled);
  const tol = 1e-4;
  const rank = S.filter((value) => value > tol).length || 1;
  const scalings = Array.from({ length: 4 }, () => Array(rank).fill(0));
  for (let feature = 0; feature < 4; feature++) {
    for (let k = 0; k < rank; k++) scalings[feature][k] = Vt[k][feature] / std[feature] / S[k];
  }
  const fac = 1;
  const between: number[][] = [];
  for (let klass = 0; klass < 2; klass++) {
    const weight = Math.sqrt(n * priors[klass] * fac);
    const diff = means[klass].map((value, index) => weight * (value - xbar[index]));
    const projected = Array(rank).fill(0);
    for (let k = 0; k < rank; k++) for (let d = 0; d < 4; d++) projected[k] += diff[d] * scalings[d][k];
    between.push(projected);
  }
  const second = svdRows(between);
  const rank2 = Math.max(1, second.S.filter((value) => value > tol * second.S[0]).length);
  const scalings2 = Array.from({ length: 4 }, () => Array(rank2).fill(0));
  for (let feature = 0; feature < 4; feature++) {
    for (let k = 0; k < rank2; k++) {
      for (let j = 0; j < rank; j++) scalings2[feature][k] += scalings[feature][j] * second.Vt[k][j];
    }
  }
  const coef = [0, 1].map((klass) => {
    const row = Array(rank2).fill(0);
    for (let k = 0; k < rank2; k++) for (let d = 0; d < 4; d++) row[k] += (means[klass][d] - xbar[d]) * scalings2[d][k];
    return row;
  });
  const intercept = coef.map((row, klass) => -0.5 * row.reduce((sum, value) => sum + value * value, 0) + Math.log(priors[klass]));
  const coefFull = [0, 1].map((klass) => {
    const row = Array(4).fill(0);
    for (let d = 0; d < 4; d++) for (let k = 0; k < rank2; k++) row[d] += coef[klass][k] * scalings2[d][k];
    return row;
  });
  const interceptFull = intercept.map((value, klass) => value - dot(xbar, coefFull[klass]));
  const w = coefFull[1].map((value, index) => value - coefFull[0][index]);
  const b = interceptFull[1] - interceptFull[0];
  return (sample: number[]) => {
    const decision = dot(sample, w) + b;
    return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, decision))));
  };
}

function svdRows(rows: number[][]) {
  const n = rows.length;
  const dim = rows[0]?.length ?? 0;
  const gram = Array.from({ length: dim }, () => Array(dim).fill(0));
  for (const row of rows) {
    for (let a = 0; a < dim; a++) for (let b = 0; b < dim; b++) gram[a][b] += row[a] * row[b];
  }
  const { values, vectors } = jacobiEigen(gram);
  const order = values.map((value, index) => index).sort((a, b) => values[b] - values[a]);
  const S = order.map((index) => Math.sqrt(Math.max(values[index], 0)));
  const Vt = order.map((index) => vectors[index].slice());
  void n;
  return { S, Vt };
}

function jacobiEigen(matrix: number[][]) {
  const n = matrix.length;
  const a = matrix.map((row) => row.slice());
  const v: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let iter = 0; iter < 32; iter++) {
    let p = 0;
    let q = 1;
    let max = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (Math.abs(a[i][j]) > max) {
          max = Math.abs(a[i][j]);
          p = i;
          q = j;
        }
      }
    }
    if (max < 1e-15) break;
    const app = a[p][p];
    const aqq = a[q][q];
    const apq = a[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t = Math.sign(tau) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    a[p][p] = app - t * apq;
    a[q][q] = aqq + t * apq;
    a[p][q] = a[q][p] = 0;
    for (let k = 0; k < n; k++) {
      if (k === p || k === q) continue;
      const aik = a[k][p];
      const akq = a[k][q];
      a[k][p] = a[p][k] = c * aik - s * akq;
      a[k][q] = a[q][k] = s * aik + c * akq;
    }
    for (let k = 0; k < n; k++) {
      const vip = v[k][p];
      const viq = v[k][q];
      v[k][p] = c * vip - s * viq;
      v[k][q] = s * vip + c * viq;
    }
  }
  return { values: a.map((row, index) => row[index]), vectors: a.map((_, index) => v.map((row) => row[index])) };
}

function phaseCrossCorrelation(A: { re: Float64Array }, B: { re: Float64Array }, h: number, w: number) {
  const meanA = sum(A.re) / A.re.length;
  const meanB = sum(B.re) / B.re.length;
  const ref = A.re.map((value) => value - meanA);
  const mov = B.re.map((value) => value - meanB);
  const Fa = fft2(ref, h, w);
  const Fb = fft2(mov, h, w);
  const prodRe = new Float64Array(h * w);
  const prodIm = new Float64Array(h * w);
  for (let i = 0; i < prodRe.length; i++) {
    prodRe[i] = Fa.re[i] * Fb.re[i] + Fa.im[i] * Fb.im[i];
    prodIm[i] = Fa.im[i] * Fb.re[i] - Fa.re[i] * Fb.im[i];
  }
  const corr = ifft2(prodRe, prodIm, h, w);
  let peak = -Infinity;
  let py = 0;
  let px = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const value = Math.hypot(corr.re[y * w + x], corr.im[y * w + x]);
      if (value > peak) {
        peak = value;
        py = y;
        px = x;
      }
    }
  }
  const midY = Math.trunc(h / 2);
  const midX = Math.trunc(w / 2);
  let sy = py > midY ? py - h : py;
  let sx = px > midX ? px - w : px;
  const up = 10;
  sy = Math.round(sy * up) / up;
  sx = Math.round(sx * up) / up;
  const region = Math.ceil(up * 1.5);
  const dftShift = Math.trunc(region / 2);
  const upCorr = upsampledDft(prodRe, prodIm, h, w, region, region, up, dftShift - sy * up, dftShift - sx * up);
  let best = -Infinity;
  let by = 0;
  let bx = 0;
  let ccRe = 0;
  let ccIm = 0;
  for (let y = 0; y < region; y++) {
    for (let x = 0; x < region; x++) {
      const value = Math.hypot(upCorr.re[y * region + x], upCorr.im[y * region + x]);
      if (value > best) {
        best = value;
        by = y;
        bx = x;
        ccRe = upCorr.re[y * region + x];
        ccIm = upCorr.im[y * region + x];
      }
    }
  }
  sy += (by - dftShift) / up;
  sx += (bx - dftShift) / up;
  const srcAmp = Fa.re.reduce((sum, value, index) => sum + value * value + Fa.im[index] * Fa.im[index], 0);
  const tgtAmp = Fb.re.reduce((sum, value, index) => sum + value * value + Fb.im[index] * Fb.im[index], 0);
  const amp = srcAmp * tgtAmp;
  const err = amp === 0 ? 1 : Math.sqrt(Math.abs(1 - (ccRe * ccRe + ccIm * ccIm) / amp));
  return { dy: sy, dx: sx, err };
}

function fft2(src: Float64Array, h: number, w: number) {
  const re = src.slice();
  const im = new Float64Array(src.length);
  for (let y = 0; y < h; y++) dft1(re.subarray(y * w, y * w + w), im.subarray(y * w, y * w + w), false);
  const colRe = new Float64Array(h);
  const colIm = new Float64Array(h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      colRe[y] = re[y * w + x];
      colIm[y] = im[y * w + x];
    }
    dft1(colRe, colIm, false);
    for (let y = 0; y < h; y++) {
      re[y * w + x] = colRe[y];
      im[y * w + x] = colIm[y];
    }
  }
  return { re, im };
}

function ifft2(reIn: Float64Array, imIn: Float64Array, h: number, w: number) {
  const re = reIn.slice();
  const im = imIn.slice();
  for (let y = 0; y < h; y++) dft1(re.subarray(y * w, y * w + w), im.subarray(y * w, y * w + w), true);
  const colRe = new Float64Array(h);
  const colIm = new Float64Array(h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      colRe[y] = re[y * w + x];
      colIm[y] = im[y * w + x];
    }
    dft1(colRe, colIm, true);
    for (let y = 0; y < h; y++) {
      re[y * w + x] = colRe[y];
      im[y * w + x] = colIm[y];
    }
  }
  return { re, im };
}

function dft1(re: Float64Array, im: Float64Array, inverse: boolean) {
  const n = re.length;
  if (n > 1 && (n & (n - 1)) === 0) {
    radix2(re, im, inverse);
    return;
  }
  const outRe = new Float64Array(n);
  const outIm = new Float64Array(n);
  const sign = inverse ? 1 : -1;
  for (let k = 0; k < n; k++) {
    let sr = 0;
    let si = 0;
    for (let t = 0; t < n; t++) {
      const ang = sign * 2 * Math.PI * k * t / n;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      sr += re[t] * c - im[t] * s;
      si += re[t] * s + im[t] * c;
    }
    outRe[k] = sr;
    outIm[k] = si;
  }
  const scale = inverse ? 1 / n : 1;
  for (let i = 0; i < n; i++) {
    re[i] = outRe[i] * scale;
    im[i] = outIm[i] * scale;
  }
}

function radix2(re: Float64Array, im: Float64Array, inverse: boolean) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (2 * Math.PI / len) * (inverse ? 1 : -1);
    const wRe = Math.cos(ang);
    const wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let j = 0; j < len / 2; j++) {
        const k = i + j + len / 2;
        const vr = re[k] * curRe - im[k] * curIm;
        const vi = re[k] * curIm + im[k] * curRe;
        re[k] = re[i + j] - vr;
        im[k] = im[i + j] - vi;
        re[i + j] += vr;
        im[i + j] += vi;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) {
    re[i] /= n;
    im[i] /= n;
  }
}

function upsampledDft(re: Float64Array, im: Float64Array, h: number, w: number, outH: number, outW: number, upsample: number, offY: number, offX: number) {
  const first = contract(re, im, h, w, outW, w, upsample, offX, true);
  const second = contract(first.re, first.im, outW, h, outH, h, upsample, offY, false);
  const outRe = new Float64Array(outH * outW);
  const outIm = new Float64Array(outH * outW);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      outRe[y * outW + x] = second.re[x * outH + y];
      outIm[y * outW + x] = -second.im[x * outH + y];
    }
  }
  return { re: outRe, im: outIm };
}

function contract(re: Float64Array, im: Float64Array, rows: number, cols: number, out: number, n: number, upsample: number, offset: number, alongRows: boolean) {
  const freq = fftfreq(n, upsample);
  const outRe = new Float64Array(out * (alongRows ? rows : cols));
  const outIm = new Float64Array(outRe.length);
  for (let i = 0; i < out; i++) {
    const pos = i - offset;
    for (let r = 0; r < (alongRows ? rows : cols); r++) {
      let sr = 0;
      let si = 0;
      for (let k = 0; k < n; k++) {
        const ang = -2 * Math.PI * pos * freq[k];
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const index = alongRows ? r * cols + k : k * cols + r;
        sr += c * re[index] - s * im[index];
        si += c * im[index] + s * re[index];
      }
      const dest = alongRows ? i * rows + r : i * cols + r;
      outRe[dest] = sr;
      outIm[dest] = si;
    }
  }
  return { re: outRe, im: outIm };
}

function fftfreq(n: number, d: number) {
  const out = new Float64Array(n);
  const val = 1 / (n * d);
  const half = Math.floor((n - 1) / 2) + 1;
  for (let i = 0; i < half; i++) out[i] = i * val;
  for (let i = half; i < n; i++) out[i] = (i - n) * val;
  return out;
}

function cropClip(src: Float64Array, _h: number, w: number, r0: number, c0: number, ts: number) {
  const tile = new Float64Array(ts * ts);
  let hi = -Infinity;
  for (let y = 0; y < ts; y++) for (let x = 0; x < ts; x++) hi = Math.max(hi, src[(r0 + y) * w + c0 + x]);
  const cap = numpyPercentile(Array.from({ length: ts * ts }, (_, i) => src[(r0 + Math.floor(i / ts)) * w + c0 + (i % ts)]), 99);
  for (let y = 0; y < ts; y++) {
    for (let x = 0; x < ts; x++) tile[y * ts + x] = Math.min(cap, Math.max(0, src[(r0 + y) * w + c0 + x]));
  }
  void hi;
  return { re: tile };
}

function shiftImage(src: Float64Array, h: number, w: number, shy: number, shx: number, order: 0 | 1, outside: number) {
  const out = new Float64Array(h * w);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) out[y * w + x] = sampleLinear(src, h, w, y - shy, x - shx, order === 1, outside);
  }
  return out;
}

function sampleLinear(src: Float64Array, h: number, w: number, row: number, col: number, linear: boolean, outside = NaN) {
  if (!linear) {
    const y = Math.round(row);
    const x = Math.round(col);
    if (y < 0 || x < 0 || y >= h || x >= w) return outside;
    return src[y * w + x];
  }
  if (row < 0 || col < 0 || row > h - 1 || col > w - 1) {
    const y = Math.max(0, Math.min(h - 1, row));
    const x = Math.max(0, Math.min(w - 1, col));
    return src[Math.round(y) * w + Math.round(x)];
  }
  const y0 = Math.floor(row);
  const x0 = Math.floor(col);
  const y1 = Math.min(h - 1, y0 + 1);
  const x1 = Math.min(w - 1, x0 + 1);
  const ty = row - y0;
  const tx = col - x0;
  const a = src[y0 * w + x0] * (1 - tx) + src[y0 * w + x1] * tx;
  const b = src[y1 * w + x0] * (1 - tx) + src[y1 * w + x1] * tx;
  return a * (1 - ty) + b * ty;
}

function correlateValid(a: Float64Array, ah: number, aw: number, k: Float64Array, kh: number, kw: number) {
  const oh = ah - kh + 1;
  const ow = aw - kw + 1;
  const fh = nextPow2(ah + kh - 1);
  const fw = nextPow2(aw + kw - 1);
  const image = new Float64Array(fh * fw);
  const kernel = new Float64Array(fh * fw);
  for (let y = 0; y < ah; y++) image.set(a.subarray(y * aw, y * aw + aw), y * fw);
  for (let y = 0; y < kh; y++) kernel.set(k.subarray(y * kw, y * kw + kw), y * fw);
  const left = fft2(image, fh, fw);
  const right = fft2(kernel, fh, fw);
  const prodRe = new Float64Array(fh * fw);
  const prodIm = new Float64Array(fh * fw);
  for (let i = 0; i < prodRe.length; i++) {
    prodRe[i] = left.re[i] * right.re[i] + left.im[i] * right.im[i];
    prodIm[i] = left.im[i] * right.re[i] - left.re[i] * right.im[i];
  }
  const corr = ifft2(prodRe, prodIm, fh, fw);
  const out = new Float64Array(oh * ow);
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) out[y * ow + x] = corr.re[y * fw + x];
  }
  return out;
}

function nextPow2(value: number) {
  let p = 1;
  while (p < value) p <<= 1;
  return p;
}

function reflectIndex(index: number, length: number) {
  if (length <= 1) return 0;
  const period = 2 * (length - 1);
  let wrapped = ((index % period) + period) % period;
  if (wrapped >= length) wrapped = period - wrapped;
  return wrapped;
}

function lstsq3(X: number[][], y: Float64Array, keep: boolean[]) {
  const a = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const b = [0, 0, 0];
  for (let i = 0; i < X.length; i++) {
    if (!keep[i]) continue;
    for (let r = 0; r < 3; r++) {
      b[r] += X[i][r] * y[i];
      for (let c = 0; c < 3; c++) a[r * 3 + c] += X[i][r] * X[i][c];
    }
  }
  return solve3(a, b);
}

function solve3(a: number[], b: number[]) {
  const m = [
    [a[0], a[1], a[2], b[0]],
    [a[3], a[4], a[5], b[1]],
    [a[6], a[7], a[8], b[2]],
  ];
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row;
    [m[col], m[pivot]] = [m[pivot], m[col]];
    const div = m[col][col] || 1e-12;
    for (let c = col; c < 4; c++) m[col][c] /= div;
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const factor = m[row][col];
      for (let c = col; c < 4; c++) m[row][c] -= factor * m[col][c];
    }
  }
  return [m[0][3], m[1][3], m[2][3]];
}

function sampleClass(indices: number[], count: number, seed: number) {
  if (indices.length <= count) return indices;
  return sampleIndices(indices.length, count, seed).map((i) => indices[i]);
}

function sampleIndices(length: number, count: number, seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const index = Array.from({ length }, (_, i) => i);
  for (let i = 0; i < count; i++) {
    const j = i + Math.floor(next() * (length - i));
    [index[i], index[j]] = [index[j], index[i]];
  }
  return index.slice(0, count);
}

function zscoreMasked(src: Float64Array, valid: Uint8Array) {
  let n = 0;
  let mean = 0;
  for (let i = 0; i < src.length; i++) if (valid[i] && Number.isFinite(src[i])) {
    mean += src[i];
    n += 1;
  }
  mean = n ? mean / n : 0;
  let variance = 0;
  for (let i = 0; i < src.length; i++) if (valid[i] && Number.isFinite(src[i])) variance += (src[i] - mean) ** 2;
  const scale = (n ? Math.sqrt(variance / n) : 1) + 1e-9;
  const out = new Float64Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = Number.isFinite(src[i]) ? (src[i] - mean) / scale : NaN;
  return out;
}

function corrcoef(a: Float64Array, b: Float64Array, size: number, margin: number) {
  let n = 0;
  let sa = 0;
  let sb = 0;
  let sa2 = 0;
  let sb2 = 0;
  let sab = 0;
  for (let y = margin; y < size - margin; y++) {
    for (let x = margin; x < size - margin; x++) {
      const va = a[y * size + x];
      const vb = b[y * size + x];
      sa += va;
      sb += vb;
      sa2 += va * va;
      sb2 += vb * vb;
      sab += va * vb;
      n += 1;
    }
  }
  const va = sa2 - (sa * sa) / n;
  const vb = sb2 - (sb * sb) / n;
  if (va <= 0 || vb <= 0) return 0;
  return (sab - (sa * sb) / n) / Math.sqrt(va * vb);
}

function linspace(start: number, stop: number, count: number) {
  if (count <= 1) return [Math.round(start)];
  return Array.from({ length: count }, (_, index) => Math.round(start + ((stop - start) * index) / (count - 1)));
}

function range(start: number, stop: number, step: number) {
  const out: number[] = [];
  for (let value = start; value <= stop + 1e-9; value += step) out.push(value);
  return Float64Array.from(out);
}

function boundsOf(plots: Plot[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const plot of plots) for (const [x, y] of plot.rings[0]) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

function crop(src: Float64Array, width: number, row: number, col: number, h: number, w: number) {
  const out = new Float64Array(h * w);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = src[(row + y) * width + col + x];
  return out;
}

function sub(a: Float64Array, b: Float64Array) {
  const out = new Float64Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] - b[i];
  return out;
}

function mul(a: Float64Array, b: Float64Array) {
  const out = new Float64Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] * b[i];
  return out;
}

function clip(src: Float64Array, lo: number, hi: number) {
  const out = new Float64Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = Math.max(lo, Math.min(hi, src[i]));
  return out;
}

function sum(values: ArrayLike<number>) {
  let total = 0;
  for (let i = 0; i < values.length; i++) total += values[i];
  return total;
}

function dot(a: number[], b: number[]) {
  return a.reduce((total, value, index) => total + value * b[index], 0);
}

function meanVec(rows: number[][]) {
  const out = Array(rows[0].length).fill(0);
  for (const row of rows) for (let i = 0; i < out.length; i++) out[i] += row[i];
  return out.map((value) => value / rows.length);
}

function picked(values: Float64Array, keep: boolean[]) {
  const out: number[] = [];
  for (let i = 0; i < values.length; i++) if (keep[i]) out.push(values[i]);
  return out;
}

function median(values: number[]) {
  const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (!sorted.length) return NaN;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function quantile(values: number[], q: number) {
  const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (!sorted.length) return NaN;
  const index = (sorted.length - 1) * q;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  return sorted[lo] * (1 - (index - lo)) + sorted[hi] * (index - lo);
}

function stddev(values: number[]) {
  if (values.length < 2) return 0;
  const mean = values.reduce((total, value) => total + value, 0) / values.length;
  return Math.sqrt(values.reduce((total, value) => total + (value - mean) ** 2, 0) / values.length);
}
