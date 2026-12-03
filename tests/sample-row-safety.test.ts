import { describe, expect, it } from "vitest";
import { protectPlotShifts } from "@/lib/shift-safety";
import { DEFAULT_PARAMS, type Plot } from "@/lib/types";
import sample from "./fixtures/sample-row-shifts.json";

// Sample Data 2 boundaries projected to UTM 14N and shifts from the previous output.
describe("sample field row safety", () => {
  it("keeps row 1 in place and avoids overlaps when the previous shifts are proposed", () => {
    const plots: Plot[] = sample.map(({ id, row, col, rings }) => ({ id, row, col, rings }));
    const proposed = sample.map(({ id, row, dx, dy }) => ({ id, row, dx, dy, shiftM: Math.hypot(dx, dy), flag: "ok" }));
    const shifts = protectPlotShifts(plots, proposed, DEFAULT_PARAMS);
    for (const shift of shifts.filter((s) => s.row === 1)) expect(Math.abs(shift.dy)).toBeLessThanOrEqual(DEFAULT_PARAMS.clampV + 1e-9);
    for (let i = 0; i < plots.length; i++) for (let j = i + 1; j < plots.length; j++) {
      const a = plots[i].rings[0].map(([x, y]) => [x + shifts[i].dx, y + shifts[i].dy]);
      const b = plots[j].rings[0].map(([x, y]) => [x + shifts[j].dx, y + shifts[j].dy]);
      // The separating-axis test checks every edge of both convex sample boxes.
      const separated = [a, b].some((ring) => ring.slice(1).some((point, k) => {
        const dx = point[0] - ring[k][0], dy = point[1] - ring[k][1], length = Math.hypot(dx, dy);
        const project = (p: number[]) => (-dy * p[0] + dx * p[1]) / length;
        const ap = a.map(project), bp = b.map(project);
        return Math.min(Math.max(...ap), Math.max(...bp)) - Math.max(Math.min(...ap), Math.min(...bp)) <= 1e-7;
      }));
      expect(separated, `${plots[i].id} overlaps ${plots[j].id}`).toBe(true);
    }
  });
});
