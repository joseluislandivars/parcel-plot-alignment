"use client";

import { GeoJSONSource, Map, setWorkerUrl } from "maplibre-gl";
import { useEffect, useRef } from "react";
import { BASEMAPS, type BasemapId } from "@/components/map/basemaps";
import "maplibre-gl/dist/maplibre-gl.css";

setWorkerUrl("/maplibre-gl-worker.mjs");

export type MapImage = {
  url: string;
  coordinates: [[number, number], [number, number], [number, number], [number, number]];
};

export function MapCanvas({
  basemap,
  original,
  shifted,
  image,
  zoom,
}: {
  basemap: BasemapId;
  original: GeoJSON.FeatureCollection | null;
  shifted: GeoJSON.FeatureCollection | null;
  image: MapImage | null;
  zoom: { dir: 1 | -1; n: number } | null;
}) {
  const node = useRef<HTMLDivElement>(null);
  const mapRef = useRef<Map | null>(null);
  const dataRef = useRef({ original, shifted, image });
  useEffect(() => {
    dataRef.current = { original, shifted, image };
  }, [original, shifted, image]);

  useEffect(() => {
    if (!node.current || mapRef.current) return;
    const map = new Map({
      container: node.current,
      style: BASEMAPS[basemap],
      center: [-94.1, 30.07],
      zoom: 14,
      attributionControl: { compact: true },
    });
    map.on("load", () => applyData(map, dataRef.current));
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
    // The map is created once. Basemap changes are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    map.setStyle(BASEMAPS[basemap]);
    map.once("style.load", () => applyData(map, dataRef.current));
  }, [basemap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map?.isStyleLoaded() || !map.getSource("original")) return;
    (map.getSource("original") as GeoJSONSource).setData(original ?? empty());
    (map.getSource("shifted") as GeoJSONSource).setData(shifted ?? empty());
    syncImage(map, image);
    const bounds = boundsOf(shifted ?? original);
    if (bounds) map.fitBounds(bounds, { padding: 48, duration: 400, maxZoom: 20 });
  }, [original, shifted, image]);

  useEffect(() => {
    if (!zoom || !mapRef.current) return;
    mapRef.current.zoomTo(mapRef.current.getZoom() + zoom.dir, { duration: 200 });
  }, [zoom]);

  return <div ref={node} className="map-root absolute inset-0" />;
}

function empty(): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

function applyData(
  map: Map,
  data: { original: GeoJSON.FeatureCollection | null; shifted: GeoJSON.FeatureCollection | null; image: MapImage | null },
) {
  if (!map.getSource("original")) {
    map.addSource("original", { type: "geojson", data: data.original ?? empty() });
    map.addSource("shifted", { type: "geojson", data: data.shifted ?? empty() });
    map.addLayer({
      id: "original-line",
      type: "line",
      source: "original",
      paint: { "line-color": "#ffffff", "line-width": 1.5, "line-dasharray": [2, 1.4] },
    });
    map.addLayer({
      id: "shifted-line",
      type: "line",
      source: "shifted",
      paint: { "line-color": ["case", ["==", ["get", "ok"], 1], "#0071e3", "#b45309"], "line-width": 2 },
    });
  } else {
    (map.getSource("original") as GeoJSONSource).setData(data.original ?? empty());
    (map.getSource("shifted") as GeoJSONSource).setData(data.shifted ?? empty());
  }
  syncImage(map, data.image);
}

function syncImage(map: Map, image: MapImage | null) {
  if (!map.isStyleLoaded()) return;
  if (map.getLayer("ortho")) map.removeLayer("ortho");
  if (map.getSource("ortho")) map.removeSource("ortho");
  if (!image) return;
  map.addSource("ortho", { type: "image", url: image.url, coordinates: image.coordinates });
  const before = map.getLayer("original-line") ? "original-line" : undefined;
  map.addLayer({ id: "ortho", type: "raster", source: "ortho" }, before);
}

function boundsOf(data: GeoJSON.FeatureCollection | null): [[number, number], [number, number]] | null {
  if (!data?.features.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const visit = (coords: unknown) => {
    if (!Array.isArray(coords)) return;
    if (typeof coords[0] === "number") {
      minX = Math.min(minX, coords[0] as number);
      minY = Math.min(minY, coords[1] as number);
      maxX = Math.max(maxX, coords[0] as number);
      maxY = Math.max(maxY, coords[1] as number);
      return;
    }
    coords.forEach(visit);
  };
  for (const feature of data.features) visit(feature.geometry && "coordinates" in feature.geometry ? feature.geometry.coordinates : null);
  if (!Number.isFinite(minX)) return null;
  return [
    [minX, minY],
    [maxX, maxY],
  ];
}
