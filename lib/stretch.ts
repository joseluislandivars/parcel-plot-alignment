/**
 * Turns three float bands (any bit depth, or reflectance) into the 8-bit planes the RGB fit expects:
 * each band is stretched linearly from its 0.5th to its 99.5th percentile to 1..250, and pixels
 * that are empty in any of the three become 0.
 */
export function stretchToBytes(planes: Float32Array[]): [Uint8Array, Uint8Array, Uint8Array] {
  const n = planes[0].length;
  const valid = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let ok = 1;
    for (const plane of planes) {
      const value = plane[i];
      if (!(value > 0 && value < 65535)) ok = 0;
    }
    valid[i] = ok;
  }
  const out = planes.map(() => new Uint8Array(n)) as [Uint8Array, Uint8Array, Uint8Array];
  planes.forEach((plane, band) => {
    const [lo, hi] = percentiles(plane, valid, 0.005, 0.995);
    const span = hi > lo ? hi - lo : 1;
    const target = out[band];
    for (let i = 0; i < n; i++) {
      if (!valid[i]) continue;
      const scaled = ((plane[i] - lo) / span) * 249 + 1;
      target[i] = Math.floor(Math.max(1, Math.min(250, scaled)));
    }
  });
  return out;
}

function percentiles(plane: Float32Array, valid: Uint8Array, qLo: number, qHi: number): [number, number] {
  let count = 0;
  for (let i = 0; i < plane.length; i++) if (valid[i]) count++;
  if (!count) return [0, 1];
  const stride = Math.max(1, Math.floor(count / 1_000_000));
  const sample = new Float32Array(Math.ceil(count / stride));
  let k = 0;
  let seen = 0;
  for (let i = 0; i < plane.length; i++) {
    if (!valid[i]) continue;
    if (seen++ % stride === 0) sample[k++] = plane[i];
  }
  const sorted = sample.subarray(0, k).sort();
  const at = (q: number) => {
    const index = (sorted.length - 1) * q;
    const lo = Math.floor(index);
    const hi = Math.ceil(index);
    return sorted[lo] * (1 - (index - lo)) + sorted[hi] * (index - lo);
  };
  return [at(qLo), at(qHi)];
}
