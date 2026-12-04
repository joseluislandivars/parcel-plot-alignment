"use client";

import { GeoJSONSource, Map, setWorkerUrl } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { BASEMAPS, type BasemapId } from "@/components/map/basemaps";
import { styleKeepingCamera } from "@/lib/map-style";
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
  showOriginal,
  showShifted,
}: {
  basemap: BasemapId;
  showOriginal: boolean;
  showShifted: boolean;
  original: GeoJSON.FeatureCollection | null;
  shifted: GeoJSON.FeatureCollection | null;
  image: MapImage | null;
  zoom: { dir: 1 | -1; n: number } | null;
}) {
  const node = useRef<HTMLDivElement>(null);
  const [fallback, setFallback] = useState(false);
  const [fallbackZoom, setFallbackZoom] = useState(0);
  const mapRef = useRef<Map | null>(null);
  const dataRef = useRef({ original, shifted, image, showOriginal, showShifted });
  useEffect(() => { dataRef.current = { original, shifted, image, showOriginal, showShifted }; }, [original, shifted, image, showOriginal, showShifted]);
  const appliedBasemap = useRef(basemap);
  const rasterSettings = useRef<{ opacity: number; visibility: "visible" | "none" }>({ opacity: 1, visibility: "visible" });

  useEffect(() => {
    if (!node.current || mapRef.current) return;
    let map: Map;
    try {
      map = new Map({
      container: node.current,
      style: BASEMAPS[basemap],
      center: [-94.1, 30.07],
      zoom: 14,
      attributionControl: { compact: true },
      });
    } catch {
      // The renderer failed to initialize; switch to the SVG renderer.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFallback(true);
      return;
    }
    map.on("style.load", () => applyData(map, dataRef.current, rasterSettings.current));
    map.on("load", () => { const bounds = boundsOf(dataRef.current.shifted ?? dataRef.current.original) ?? imageBounds(dataRef.current.image); if (bounds) map.fitBounds(bounds, { padding: 48, duration: 0, maxZoom: 20 }); });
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
    if (!map || appliedBasemap.current === basemap) return;
    appliedBasemap.current = basemap;
    if (map.getLayer("ortho")) {
      const opacity = map.getPaintProperty("ortho", "raster-opacity");
      const visibility = map.getLayoutProperty("ortho", "visibility");
      rasterSettings.current = { opacity: typeof opacity === "number" ? opacity : 1, visibility: visibility === "none" ? "none" : "visible" };
    }
    map.setStyle(BASEMAPS[basemap], { transformStyle: (_previous, next) => styleKeepingCamera(next) });
  }, [basemap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getSource("original")) return;
    (map.getSource("original") as GeoJSONSource).setData(original ?? empty());
    (map.getSource("shifted") as GeoJSONSource).setData(shifted ?? empty());
    syncImage(map, image, rasterSettings.current);
    const bounds = boundsOf(shifted ?? original) ?? imageBounds(image);
    if (bounds) map.fitBounds(bounds, { padding: 48, duration: 400, maxZoom: 20 });
  }, [original, shifted, image]);

  useEffect(() => {
    const map = mapRef.current;
    if (map?.getLayer("original-line")) map.setLayoutProperty("original-line", "visibility", showOriginal ? "visible" : "none");
    if (map?.getLayer("shifted-line")) map.setLayoutProperty("shifted-line", "visibility", showShifted ? "visible" : "none");
  }, [showOriginal, showShifted, basemap]);

  useEffect(() => {
    if (!zoom) return;
    if (fallback) {
      // The zoom event is supplied by the parent control.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFallbackZoom((level) => Math.max(-5, Math.min(8, level + zoom.dir)));
      return;
    }
    if (!mapRef.current) return;
    mapRef.current.zoomTo(mapRef.current.getZoom() + zoom.dir, { duration: 200 });
  }, [zoom, fallback]);

  return fallback ? <FallbackMap original={original} shifted={shifted} image={image} zoom={fallbackZoom} showOriginal={showOriginal} showShifted={showShifted} /> : <div ref={node} className="map-root" style={{ position: "absolute", inset: 0 }} />;
}

function FallbackMap({ original, shifted, image, zoom, showOriginal, showShifted }: { original: GeoJSON.FeatureCollection | null; shifted: GeoJSON.FeatureCollection | null; image: MapImage | null; zoom: number; showOriginal: boolean; showShifted: boolean }) {
  const bounds = boundsOf(shifted ?? original) ?? imageBounds(image);
  if (!bounds) return <div className="map-root absolute inset-0" />;
  const [[west, south], [east, north]] = bounds;
  const pad = Math.max(east - west, north - south, 0.00001) * 0.15;
  const width = (east - west + 2 * pad) / 2 ** zoom, height = (north - south + 2 * pad) / 2 ** zoom;
  const x = (west + east - width) / 2, y = (-north - south - height) / 2;
  const paths = (data: GeoJSON.FeatureCollection | null) => data?.features.flatMap((feature, index) => {
    if (feature.geometry?.type !== "Polygon") return [];
    return feature.geometry.coordinates.map((ring, i) => <path key={`${index}-${i}`} d={ring.map(([lon, lat], n) => `${n ? "L" : "M"}${lon} ${-lat}`).join(" ") + " Z"} fill="none" stroke={data === shifted ? "#0071e3" : "#f59e0b"} strokeWidth={width / 500} />);
  });
  return <svg className="map-root absolute inset-0 h-full w-full" viewBox={`${x} ${y} ${width} ${height}`} preserveAspectRatio="xMidYMid meet">
    {image ? <image href={image.url} x={image.coordinates[0][0]} y={-image.coordinates[0][1]} width={image.coordinates[1][0] - image.coordinates[0][0]} height={image.coordinates[0][1] - image.coordinates[3][1]} preserveAspectRatio="none" /> : null}
    {showOriginal && paths(original)}{showShifted && paths(shifted)}
  </svg>;
}

function imageBounds(image: MapImage | null): [[number, number], [number, number]] | null {
  if (!image) return null;
  const xs = image.coordinates.map((p) => p[0]), ys = image.coordinates.map((p) => p[1]);
  return [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]];
}

function empty(): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

function applyData(
  map: Map,
  data: { original: GeoJSON.FeatureCollection | null; shifted: GeoJSON.FeatureCollection | null; image: MapImage | null; showOriginal: boolean; showShifted: boolean },
  rasterSettings: { opacity: number; visibility: "visible" | "none" },
) {
  if (!map.getSource("original")) {
    map.addSource("original", { type: "geojson", data: data.original ?? empty() });
    map.addSource("shifted", { type: "geojson", data: data.shifted ?? empty() });
    map.addLayer({
      id: "original-line",
      type: "line",
      source: "original",
      paint: { "line-color": "#f59e0b", "line-width": 1.5, "line-dasharray": [2, 1.4] },
    });
    map.addLayer({
      id: "shifted-line",
      type: "line",
      source: "shifted",
      paint: { "line-color": "#0071e3", "line-width": 2 },
    });
  } else {
    (map.getSource("original") as GeoJSONSource).setData(data.original ?? empty());
    (map.getSource("shifted") as GeoJSONSource).setData(data.shifted ?? empty());
  }
  map.setLayoutProperty("original-line", "visibility", data.showOriginal ? "visible" : "none");
  map.setLayoutProperty("shifted-line", "visibility", data.showShifted ? "visible" : "none");
  syncImage(map, data.image, rasterSettings);
}

function syncImage(map: Map, image: MapImage | null, settings: { opacity: number; visibility: "visible" | "none" }) {
  if (map.getLayer("ortho")) {
    const opacity = map.getPaintProperty("ortho", "raster-opacity");
    const visibility = map.getLayoutProperty("ortho", "visibility");
    settings.opacity = typeof opacity === "number" ? opacity : 1;
    settings.visibility = visibility === "none" ? "none" : "visible";
    map.removeLayer("ortho");
  }
  if (map.getSource("ortho")) map.removeSource("ortho");
  if (!image) return;
  map.addSource("ortho", { type: "image", url: image.url, coordinates: image.coordinates });
  const before = map.getLayer("original-line") ? "original-line" : undefined;
  map.addLayer({ id: "ortho", type: "raster", source: "ortho", paint: { "raster-opacity": settings.opacity }, layout: { visibility: settings.visibility } }, before);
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
