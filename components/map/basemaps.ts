import type { StyleSpecification } from "maplibre-gl";

export type BasemapId = "satellite" | "none";

export const BASEMAPS: Record<BasemapId, StyleSpecification> = {
  satellite: {
    version: 8,
    sources: {
      satellite: {
        type: "raster",
        tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
        tileSize: 256,
        maxzoom: 19,
        attribution: "Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community",
      },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#d7d2c8" } },
      { id: "satellite", type: "raster", source: "satellite" },
    ],
  },
  none: {
    version: 8,
    sources: {},
    layers: [{ id: "background", type: "background", paint: { "background-color": "#e6e4df" } }],
  },
};
