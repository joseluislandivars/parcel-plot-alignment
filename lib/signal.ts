/** In-place radix-2 FFT. `inverse` divides by n. */
function fft1d(re: Float64Array, im: Float64Array, inverse: boolean) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((Math.PI * 2) / len) * (inverse ? 1 : -1);
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const k = i + j + half;
        const vr = re[k] * wRe - im[k] * wIm;
        const vi = re[k] * wIm + im[k] * wRe;
        re[k] = re[i + j] - vr;
        im[k] = im[i + j] - vi;
        re[i + j] += vr;
        im[i + j] += vi;
        const nextRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextRe;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

function nextPow2(n: number) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

function fft2(re: Float64Array, im: Float64Array, w: number, h: number, inverse: boolean) {
  const rowRe = new Float64Array(w);
  const rowIm = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    const off = y * w;
    for (let x = 0; x < w; x++) {
      rowRe[x] = re[off + x];
      rowIm[x] = im[off + x];
    }
    fft1d(rowRe, rowIm, inverse);
    for (let x = 0; x < w; x++) {
      re[off + x] = rowRe[x];
      im[off + x] = rowIm[x];
    }
  }
  const colRe = new Float64Array(h);
  const colIm = new Float64Array(h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      colRe[y] = re[y * w + x];
      colIm[y] = im[y * w + x];
    }
    fft1d(colRe, colIm, inverse);
    for (let y = 0; y < h; y++) {
      re[y * w + x] = colRe[y];
      im[y * w + x] = colIm[y];
    }
  }
}

function binAverage(src: Float32Array, w: number, h: number, factor: number) {
  if (factor <= 1) return { data: src, w, h, factor: 1 };
  const bw = Math.ceil(w / factor);
  const bh = Math.ceil(h / factor);
  const data = new Float32Array(bw * bh);
  const count = new Uint16Array(bw * bh);
  for (let y = 0; y < h; y++) {
    const by = Math.floor(y / factor);
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const v = src[row + x];
      if (!Number.isFinite(v)) continue;
      const i = by * bw + Math.floor(x / factor);
      data[i] += v;
      count[i] += 1;
    }
  }
  for (let i = 0; i < data.length; i++) data[i] = count[i] ? data[i] / count[i] : 0;
  return { data, w: bw, h: bh, factor };
}

function parabolic(minus: number, mid: number, plus: number) {
  const denom = minus - 2 * mid + plus;
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-12) return 0;
  return Math.max(-0.5, Math.min(0.5, (0.5 * (minus - plus)) / denom));
}

/**
 * Translation of `template` that best matches `feature`.
 * Both arrays are the same size. dx is columns to the right, dy is rows down.
 */
export function correlateShift(
  feature: Float32Array,
  template: Float32Array,
  width: number,
  height: number,
  maxShift: number,
): { dx: number; dy: number; quality: number } {
  const cap = 1024 * 512;
  const factor = width * height > cap ? Math.ceil(Math.sqrt((width * height) / cap)) : 1;
  const binnedF = binAverage(feature, width, height, factor);
  const binnedT = binAverage(template, width, height, factor);
  const fw = binnedF.w;
  const fh = binnedF.h;
  const pw = nextPow2(fw);
  const ph = nextPow2(fh);
  const fre = new Float64Array(pw * ph);
  const fim = new Float64Array(pw * ph);
  const tre = new Float64Array(pw * ph);
  const tim = new Float64Array(pw * ph);
  let tMean = 0;
  let tCount = 0;
  for (let i = 0; i < binnedT.data.length; i++) {
    if (binnedT.data[i] !== 0) {
      tMean += binnedT.data[i];
      tCount += 1;
    }
  }
  tMean = tCount ? tMean / binnedT.data.length : 0;
  for (let y = 0; y < fh; y++) {
    for (let x = 0; x < fw; x++) {
      const i = y * fw + x;
      fre[y * pw + x] = binnedF.data[i];
      tre[y * pw + x] = binnedT.data[i] - tMean;
    }
  }
  fft2(fre, fim, pw, ph, false);
  fft2(tre, tim, pw, ph, false);
  for (let i = 0; i < fre.length; i++) {
    const re = fre[i] * tre[i] + fim[i] * tim[i];
    const im = fim[i] * tre[i] - fre[i] * tim[i];
    fre[i] = re;
    fim[i] = im;
  }
  fft2(fre, fim, pw, ph, true);
  const limit = Math.max(1, Math.ceil(maxShift / factor));
  let peak = -Infinity;
  let px = 0;
  let py = 0;
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let dy = -limit; dy <= limit; dy++) {
    const y = (dy + ph) % ph;
    for (let dx = -limit; dx <= limit; dx++) {
      const x = (dx + pw) % pw;
      const v = fre[y * pw + x];
      sum += v;
      sum2 += v * v;
      n += 1;
      if (v > peak) {
        peak = v;
        px = dx;
        py = dy;
      }
    }
  }
  const xm = fre[((py + ph) % ph) * pw + (((px - 1 + pw) % pw))];
  const xp = fre[((py + ph) % ph) * pw + (((px + 1 + pw) % pw))];
  const ym = fre[(((py - 1 + ph) % ph) * pw + ((px + pw) % pw))];
  const yp = fre[(((py + 1 + ph) % ph) * pw + ((px + pw) % pw))];
  const sx = px + parabolic(xm, peak, xp);
  const sy = py + parabolic(ym, peak, yp);
  const mean = sum / Math.max(1, n);
  const variance = Math.max(0, sum2 / Math.max(1, n) - mean * mean);
  const quality = variance > 0 ? (peak - mean) / Math.sqrt(variance) : 0;
  return { dx: sx * factor, dy: sy * factor, quality };
}

function resampleSquare(src: Float32Array, width: number, height: number, size: number) {
  const out = new Float64Array(size * size);
  for (let y = 0; y < size; y++) {
    const gy = ((y + 0.5) / size) * height - 0.5;
    const y0 = Math.max(0, Math.min(height - 1, Math.floor(gy)));
    const y1 = Math.max(0, Math.min(height - 1, y0 + 1));
    const ty = Math.max(0, Math.min(1, gy - y0));
    for (let x = 0; x < size; x++) {
      const gx = ((x + 0.5) / size) * width - 0.5;
      const x0 = Math.max(0, Math.min(width - 1, Math.floor(gx)));
      const x1 = Math.max(0, Math.min(width - 1, x0 + 1));
      const tx = Math.max(0, Math.min(1, gx - x0));
      const v00 = src[y0 * width + x0];
      const v10 = src[y0 * width + x1];
      const v01 = src[y1 * width + x0];
      const v11 = src[y1 * width + x1];
      const a = (Number.isFinite(v00) ? v00 : 0) * (1 - tx) + (Number.isFinite(v10) ? v10 : 0) * tx;
      const b = (Number.isFinite(v01) ? v01 : 0) * (1 - tx) + (Number.isFinite(v11) ? v11 : 0) * tx;
      out[y * size + x] = a * (1 - ty) + b * ty;
    }
  }
  return out;
}

/**
 * Pixel shift of `moving` relative to `fixed` (x right, y down).
 * `moving(col - dx, row - dy)` lines up with `fixed(col, row)`.
 */
export function phaseShift(
  fixed: Float32Array,
  moving: Float32Array,
  width: number,
  height: number,
): { dx: number; dy: number; quality: number } {
  const size = 256;
  const pad = 512;
  const a = resampleSquare(fixed, width, height, size);
  const b = resampleSquare(moving, width, height, size);
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < a.length; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= a.length;
  meanB /= a.length;
  const re = new Float64Array(pad * pad);
  const im = new Float64Array(pad * pad);
  const bre = new Float64Array(pad * pad);
  const bim = new Float64Array(pad * pad);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      re[(y + 128) * pad + (x + 128)] = a[y * size + x] - meanA;
      bre[(y + 128) * pad + (x + 128)] = b[y * size + x] - meanB;
    }
  }
  fft2(re, im, pad, pad, false);
  fft2(bre, bim, pad, pad, false);
  for (let i = 0; i < re.length; i++) {
    const cr = re[i] * bre[i] + im[i] * bim[i];
    const ci = im[i] * bre[i] - re[i] * bim[i];
    re[i] = cr;
    im[i] = ci;
  }
  fft2(re, im, pad, pad, true);
  const limit = 40;
  let peak = -Infinity;
  let px = 0;
  let py = 0;
  for (let dy = -limit; dy <= limit; dy++) {
    for (let dx = -limit; dx <= limit; dx++) {
      const v = re[((dy + pad) % pad) * pad + ((dx + pad) % pad)];
      if (v > peak) {
        peak = v;
        px = dx;
        py = dy;
      }
    }
  }
  const xm = re[((py + pad) % pad) * pad + ((px - 1 + pad) % pad)];
  const xp = re[((py + pad) % pad) * pad + ((px + 1 + pad) % pad)];
  const ym = re[(((py - 1 + pad) % pad) * pad + ((px + pad) % pad))];
  const yp = re[(((py + 1 + pad) % pad) * pad + ((px + pad) % pad))];
  const sx = (px + parabolic(xm, peak, xp)) * (width / size);
  const sy = (py + parabolic(ym, peak, yp)) * (height / size);
  return { dx: sx, dy: sy, quality: peak > 0 ? peak / (Math.abs(re[0]) + 1) : 0 };
}

export function fitPlane(xs: number[], ys: number[], zs: number[]) {
  const n = xs.length;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  let sxz = 0;
  let syz = 0;
  for (let i = 0; i < n; i++) {
    const x = xs[i];
    const y = ys[i];
    const z = zs[i];
    sx += x;
    sy += y;
    sz += z;
    sxx += x * x;
    syy += y * y;
    sxy += x * y;
    sxz += x * z;
    syz += y * z;
  }
  const m = [
    [n, sx, sy],
    [sx, sxx, sxy],
    [sy, sxy, syy],
  ];
  const b = [sz, sxz, syz];
  const sol = solve3(m, b);
  return sol ?? { a: n ? sz / n : 0, b: 0, c: 0 };
}

function solve3(m: number[][], b: number[]) {
  const a = m.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let r = col + 1; r < 3; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (Math.abs(a[pivot][col]) < 1e-12) return null;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const div = a[col][col];
    for (let c = col; c < 4; c++) a[col][c] /= div;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const f = a[r][col];
      for (let c = col; c < 4; c++) a[r][c] -= f * a[col][c];
    }
  }
  return { a: a[0][3], b: a[1][3], c: a[2][3] };
}

export function gaussianSmooth(src: Float32Array, width: number, height: number, sigma: number) {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float64Array(radius * 2 + 1);
  let weight = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp((-0.5 * i * i) / (sigma * sigma));
    kernel[i + radius] = v;
    weight += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= weight;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let wsum = 0;
      for (let k = -radius; k <= radius; k++) {
        const xx = x + k;
        if (xx < 0 || xx >= width) continue;
        const v = src[y * width + xx];
        if (!Number.isFinite(v)) continue;
        const kw = kernel[k + radius];
        sum += v * kw;
        wsum += kw;
      }
      tmp[y * width + x] = wsum > 0 ? sum / wsum : NaN;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let wsum = 0;
      for (let k = -radius; k <= radius; k++) {
        const yy = y + k;
        if (yy < 0 || yy >= height) continue;
        const v = tmp[yy * width + x];
        if (!Number.isFinite(v)) continue;
        const kw = kernel[k + radius];
        sum += v * kw;
        wsum += kw;
      }
      out[y * width + x] = wsum > 0 ? sum / wsum : NaN;
    }
  }
  return out;
}

function percentileOf(values: number[], p: number) {
  if (values.length === 0) return NaN;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

/** Ground estimate: 5th percentile inside a moving window, then bilinear back to the grid. */
export function rollingPercentile(
  src: Float32Array,
  width: number,
  height: number,
  res: number,
  windowM: number,
  pct = 0.05,
) {
  const cell = Math.max(1, Math.round(0.2 / res));
  const cw = Math.ceil(width / cell);
  const ch = Math.ceil(height / cell);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < src.length; i += 17) {
    const v = src[i];
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!Number.isFinite(lo) || hi <= lo) {
    return src.slice();
  }
  const binSize = Math.max(0.01, (hi - lo) / 400);
  const bins = Math.ceil((hi - lo) / binSize) + 1;
  const coarse = new Float32Array(cw * ch);
  const scratch: number[] = [];
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      scratch.length = 0;
      const y0 = cy * cell;
      const x0 = cx * cell;
      const y1 = Math.min(height, y0 + cell);
      const x1 = Math.min(width, x0 + cell);
      for (let y = y0; y < y1; y++) {
        const row = y * width;
        for (let x = x0; x < x1; x++) {
          const v = src[row + x];
          if (Number.isFinite(v)) scratch.push(v);
        }
      }
      coarse[cy * cw + cx] = percentileOf(scratch, pct);
    }
  }
  const win = Math.max(1, Math.round(windowM / (cell * res)));
  const half = Math.floor(win / 2);
  const groundC = new Float32Array(cw * ch);
  const hist = new Uint32Array(bins);
  for (let cy = 0; cy < ch; cy++) {
    const y0 = Math.max(0, cy - half);
    const y1 = Math.min(ch - 1, cy + half);
    const slide = (xFrom: number, xTo: number, sign: number) => {
      for (let y = y0; y <= y1; y++) {
        const v = coarse[y * cw + xFrom];
        if (!Number.isFinite(v)) continue;
        const b = Math.max(0, Math.min(bins - 1, Math.round((v - lo) / binSize)));
        hist[b] += sign;
      }
      void xTo;
    };
    hist.fill(0);
    const xStart = 0;
    const xLeft0 = Math.max(0, xStart - half);
    const xRight0 = Math.min(cw - 1, xStart + half);
    for (let x = xLeft0; x <= xRight0; x++) slide(x, x, 1);
    const read = () => {
      let total = 0;
      for (let i = 0; i < bins; i++) total += hist[i];
      if (total === 0) return NaN;
      const target = Math.max(1, Math.ceil(total * pct));
      let acc = 0;
      for (let i = 0; i < bins; i++) {
        acc += hist[i];
        if (acc >= target) return lo + i * binSize;
      }
      return hi;
    };
    groundC[cy * cw] = read();
    for (let cx = 1; cx < cw; cx++) {
      const remove = cx - 1 - half;
      const add = cx + half;
      if (remove >= 0) slide(remove, remove, -1);
      if (add < cw) slide(add, add, 1);
      groundC[cy * cw + cx] = read();
    }
  }
  const out = new Float32Array(width * height);
  const cellRes = cell * res;
  for (let y = 0; y < height; y++) {
    const gy = y / cell - 0.5;
    const y0 = Math.max(0, Math.min(ch - 1, Math.floor(gy)));
    const y1 = Math.max(0, Math.min(ch - 1, y0 + 1));
    const ty = Math.max(0, Math.min(1, gy - y0));
    for (let x = 0; x < width; x++) {
      const gx = x / cell - 0.5;
      const x0 = Math.max(0, Math.min(cw - 1, Math.floor(gx)));
      const x1 = Math.max(0, Math.min(cw - 1, x0 + 1));
      const tx = Math.max(0, Math.min(1, gx - x0));
      const v00 = groundC[y0 * cw + x0];
      const v10 = groundC[y0 * cw + x1];
      const v01 = groundC[y1 * cw + x0];
      const v11 = groundC[y1 * cw + x1];
      const a = v00 * (1 - tx) + v10 * tx;
      const b = v01 * (1 - tx) + v11 * tx;
      out[y * width + x] = a * (1 - ty) + b * ty;
    }
  }
  void cellRes;
  return out;
}

export function sampleGrid(data: Float32Array, width: number, height: number, col: number, row: number) {
  if (col < 0 || row < 0 || col > width - 1 || row > height - 1) return NaN;
  const c0 = Math.floor(col);
  const r0 = Math.floor(row);
  const c1 = Math.min(width - 1, c0 + 1);
  const r1 = Math.min(height - 1, r0 + 1);
  const tx = col - c0;
  const ty = row - r0;
  const v00 = data[r0 * width + c0];
  const v10 = data[r0 * width + c1];
  const v01 = data[r1 * width + c0];
  const v11 = data[r1 * width + c1];
  if (![v00, v10, v01, v11].every(Number.isFinite)) return NaN;
  return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
}
