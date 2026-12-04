import type { StyleSpecification } from "maplibre-gl";
export type BasemapId = "satellite" | "cloudless" | "streets" | "none";

export const BASEMAPS: Record<BasemapId, string | StyleSpecification> = {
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
  cloudless: {
    version: 8,
    sources: {
      cloudless: {
        type: "raster",
        tiles: [
          "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2021_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg",
        ],
        tileSize: 256,
        maxzoom: 16,
        attribution: "Sentinel-2 cloudless © ESA, produced by EOX",
      },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#d7d2c8" } },
      { id: "cloudless", type: "raster", source: "cloudless" },
    ],
  },
  streets: "https://tiles.openfreemap.org/styles/liberty",
  none: {
    version: 8,
    sources: {},
    layers: [{ id: "background", type: "background", paint: { "background-color": "#e6e4df" } }],
  },
};

export const BASEMAP_LABELS: { id: BasemapId; label: string }[] = [
  { id: "satellite", label: "Satellite" },
  { id: "cloudless", label: "Cloudless" },
  { id: "streets", label: "Streets" },
  { id: "none", label: "None" },
];
