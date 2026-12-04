import { boundsOf } from "@/lib/geometry";
import { ParcelError, type Grid, type Plot } from "@/lib/types";

export const MAX_GRID_CELLS = 70_000_000;

export class GridTooLargeError extends ParcelError {
  constructor(public readonly minimumResolution: number) {
    super("The working grid is too large. Use a coarser resolution or a smaller area.");
  }
}

/** Resolution in the plots' coordinate units, including the exact rounded grid dimensions. */
export function minimumGridResolution(plots: Plot[], margin: number): number {
  const box = boundsOf(plots);
  const width = (box.maxX + margin) - (box.minX - margin);
  const height = (box.maxY + margin) - (box.minY - margin);
  const fits = (res: number) => Math.ceil(width / res) * Math.ceil(height / res) <= MAX_GRID_CELLS;
  let low = 0, high = Math.max(width, height);
  for (let i = 0; i < 80; i++) {
    const mid = (low + high) / 2;
    if (fits(mid)) high = mid; else low = mid;
  }
  // Guard against a final floating-point round-down when displayed and re-used.
  return high * (1 + 1e-12);
}

/** Grid geometry for these plots. Does not apply the cell cap. */
export function measureGrid(plots: Plot[], res: number, margin: number): Grid {
  if (!(res > 0)) throw new ParcelError("Resolution has to be greater than zero.");
  const box = boundsOf(plots);
  const minX = box.minX - margin;
  const maxY = box.maxY + margin;
  const width = Math.ceil((box.maxX + margin - minX) / res);
  const height = Math.ceil((maxY - (box.minY - margin)) / res);
  if (width < 2 || height < 2) throw new ParcelError("The plots do not cover any ground.");
  return { originX: minX, originY: maxY, res, width, height };
}

export function makeGrid(plots: Plot[], res: number, margin: number, metresPerUnit = 1): Grid {
  const grid = measureGrid(plots, res, margin);
  if (grid.width * grid.height > MAX_GRID_CELLS) throw new GridTooLargeError(minimumGridResolution(plots, margin) * metresPerUnit);
  return grid;
}
