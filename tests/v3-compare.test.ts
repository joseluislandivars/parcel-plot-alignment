import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fitV3 } from "@/lib/v3";
import { DEFAULT_PARAMS, type Plot } from "@/lib/types";

describe("v3 port against the Python script", () => {
  it("matches per-plot dx and dy on the same synthetic field", () => {
    const dir = "/tmp/v3-case";
    execFileSync("python3", ["tests/v3_reference.py", dir], { cwd: process.cwd(), stdio: "inherit" });
    const meta = JSON.parse(readFileSync(`${dir}/case.json`, "utf8")) as {
      H: number;
      W: number;
      res: number;
      minx: number;
      maxy: number;
      method: string;
      results: { id: string; dx: number; dy: number; flag: string }[];
      plots: { id: string; row: number; col: number; ring: number[][] }[];
    };
    const read = (name: string) => {
      const buffer = readFileSync(`${dir}/${name}.f32`);
      const copy = new Float32Array(buffer.byteLength / 4);
      const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      for (let i = 0; i < copy.length; i++) copy[i] = view.getFloat32(i * 4, true);
      return copy;
    };
    const z = read("z");
    const dtm = read("dtm");
    const rgb = [byte(read("r")), byte(read("g")), byte(read("b"))] as [Uint8Array, Uint8Array, Uint8Array];
    const plots: Plot[] = meta.plots.map((plot) => ({
      id: plot.id,
      row: plot.row,
      col: plot.col,
      rings: [[...plot.ring, plot.ring[0]]],
    }));
    const result = fitV3({
      plots,
      rgb,
      dsm: z,
      dtm,
      grid: { originX: meta.minx, originY: meta.maxy, res: meta.res, width: meta.W, height: meta.H },
      params: { ...DEFAULT_PARAMS, res: meta.res },
      rowFilter: null,
    });
    const diffs = meta.results.map((expected) => {
      const got = result.shifts.find((shift) => shift.id === expected.id);
      return {
        id: expected.id,
        ddx: (got?.dx ?? NaN) - expected.dx,
        ddy: (got?.dy ?? NaN) - expected.dy,
        flag: got?.flag,
        pyFlag: expected.flag,
      };
    });
    const abs = diffs.flatMap((diff) => [Math.abs(diff.ddx), Math.abs(diff.ddy)]).sort((a, b) => a - b);
    const median = abs[Math.floor(abs.length / 2)];
    const max = abs[abs.length - 1];
    console.log(JSON.stringify({ method: result.method, py: meta.method, median, max, diffs }, null, 2));
    expect(median).toBeLessThan(0.02);
    expect(max).toBeLessThan(0.05);
  });
});

function byte(values: Float32Array) {
  const out = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = Math.max(0, Math.min(255, Math.round(values[i])));
  return out;
}
