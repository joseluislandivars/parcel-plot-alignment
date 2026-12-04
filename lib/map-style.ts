/** Drop camera fields so a basemap style cannot move the map. */
export function styleKeepingCamera<T extends {
  center?: unknown;
  zoom?: unknown;
  bearing?: unknown;
  pitch?: unknown;
  roll?: unknown;
}>(style: T): Omit<T, "center" | "zoom" | "bearing" | "pitch" | "roll"> {
  const next = { ...style };
  delete next.center;
  delete next.zoom;
  delete next.bearing;
  delete next.pitch;
  delete next.roll;
  return next;
}
