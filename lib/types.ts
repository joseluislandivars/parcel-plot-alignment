export type Ring = number[][];

/** Outer ring first, holes after. Coordinates stay in the source CRS. */
export type Plot = {
  id: string;
  rings: Ring[];
  properties?: Record<string, unknown>;
  /** Trial row. Assigned from the boundary when the file has one. */
  row?: number;
  /** Position of the plot along its row. */
  col?: number;
};

export type Params = {
  res: number;
  search: number;
  ring: number;
  expand: number;
  edgeWin: number;
  widthTol: number;
  minContrast: number;
  clampU: number;
  clampV: number;
  nbTol: number;
  rows: string;
};

export const DEFAULT_PARAMS: Params = {
  res: 0.025,
  search: 1.5,
  ring: 0.3,
  expand: 0.6,
  edgeWin: 0.4,
  widthTol: 0.25,
  minContrast: 1.5,
  clampU: 0.5,
  clampV: 0.3,
  nbTol: 0.15,
  rows: "",
};

export const ALLEY_WARN_M = 0.2;
export const SHIFT_WARN_M = 0.3;
export const CLAMP_WARN_FRACTION = 0.1;
export const GSD_ORTHO_WARN_M = 0.05;
export const GSD_DSM_WARN_M = 0.1;

export type WarningCode =
  | { code: "gsd-ortho"; gsd: number }
  | { code: "gsd-dsm"; gsd: number }
  | { code: "units"; unit: string }
  | { code: "no-vertical" }
  | { code: "datum-old" }
  | { code: "alley"; h: number }
  | { code: "shift"; m: number }
  | { code: "clamps"; n: number; total: number };

export type PlotShift = {
  id: string;
  row: number;
  dx: number;
  dy: number;
  shiftM: number;
  flag: string;
};

export type ChmMethod = "dtm" | "rolling" | "chm";

export type Grid = {
  originX: number;
  originY: number;
  res: number;
  width: number;
  height: number;
};

export class ParcelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParcelError";
  }
}
