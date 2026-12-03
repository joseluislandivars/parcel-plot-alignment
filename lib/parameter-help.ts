import type { Params } from "@/lib/types";
export const PARAMETER_HELP: Record<keyof Params, string> = {
  res: "Sets the working pixel size. Lower it for finer detail; raise it to process faster.",
  search: "Sets how far Parcel searches for a plot. Raise it for larger offsets; lower it to avoid nearby plots.",
  ring: "Sets the width of the area around each plot used as background. Raise it for wider gaps; lower it for narrow gaps.",
  expand: "Sets how far the search area extends around each plot. Raise it for larger offsets; lower it when plots are close.",
  edgeWin: "Sets the window used to find plot edges. Raise it for broader edges; lower it for finer detail.",
  widthTol: "Sets how much plot width may vary during fitting. Raise it for irregular plots; lower it to keep widths consistent.",
  minContrast: "Sets the minimum contrast needed to accept an edge. Raise it to reject weak edges; lower it when plants and soil look similar.",
  clampU: "Limits movement along the plot row. Raise it for larger expected shifts; lower it to keep plots closer to their starting positions.",
  clampV: "Limits movement across the plot row. Raise it for larger expected shifts; lower it to keep plots closer to their starting positions.",
  nbTol: "Sets how much a plot may differ from its neighbors. Raise it for uneven shifts; lower it for more consistent rows.",
  rows: "Limits the run to the rows listed here. Leave it empty to process every row.",
};
