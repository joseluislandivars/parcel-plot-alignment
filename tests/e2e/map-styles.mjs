// Run against a built Parcel server: PARCEL_BOUNDARY_ZIP=... PARCEL_RGB=...
// PARCEL_DSM=... npm run test:map-styles. PARCEL_CHM and PARCEL_CHROME are optional.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const { PARCEL_BOUNDARY_ZIP, PARCEL_RGB, PARCEL_DSM, PARCEL_CHM, PARCEL_CHROME } = process.env;
assert.ok(PARCEL_BOUNDARY_ZIP && PARCEL_RGB && PARCEL_DSM, "Set PARCEL_BOUNDARY_ZIP, PARCEL_RGB and PARCEL_DSM");
const browser = await chromium.launch({ headless: true, ...(PARCEL_CHROME ? { executablePath: PARCEL_CHROME } : {}) });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  // Find the mounted MapLibre instance through React's hooks without exposing
  // a test-only global in the application. Assert real sources and layers.
  await page.addInitScript(() => {
    window.parcelMapState = (opacity) => {
      const node = document.querySelector(".map-root.maplibregl-map");
      if (!node) return null;
      const key = Object.keys(node).find((name) => name.startsWith("__reactFiber$"));
      let fiber = key && node[key];
      while (fiber) {
        let hook = fiber.memoizedState;
        while (hook) {
          const map = hook.memoizedState?.current;
          if (map && typeof map.getLayer === "function" && typeof map.getCenter === "function") {
            if (opacity != null && map.getLayer("ortho")) map.setPaintProperty("ortho", "raster-opacity", opacity);
            const ortho = map.getLayer("ortho"), original = map.getLayer("original-line"), shifted = map.getLayer("shifted-line");
            if (!ortho || !original || !shifted || !map.getSource("ortho")) return null;
            const center = map.getCenter();
            const sources = Object.keys(map.getStyle().sources).filter((name) => !["original", "shifted", "ortho"].includes(name));
            const basemap = sources.includes("satellite") ? "Satellite" : sources.includes("cloudless") ? "Cloudless" : sources.length ? "Streets" : "None";
            return { basemap, moving: map.isMoving(), center: [center.lng, center.lat], zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch(),
              raster: map.isSourceLoaded("ortho"), rasterVisibility: map.getLayoutProperty("ortho", "visibility") ?? "visible",
              opacity: map.getPaintProperty("ortho", "raster-opacity") ?? 1,
              original: map.getLayoutProperty("original-line", "visibility") ?? "visible",
              shifted: map.getLayoutProperty("shifted-line", "visibility") ?? "visible" };
          }
          hook = hook.next;
        }
        fiber = fiber.return;
      }
      return null;
    };
  });
  await page.goto(process.env.PARCEL_BASE_URL ?? "http://127.0.0.1:3847");
  await page.getByLabel("Boundary", { exact: true }).setInputFiles(PARCEL_BOUNDARY_ZIP);
  await page.getByLabel("Orthomosaic", { exact: true }).setInputFiles(PARCEL_RGB);
  await page.getByLabel("DSM", { exact: true }).setInputFiles(PARCEL_DSM);
  if (PARCEL_CHM) await page.getByLabel("CHM, optional", { exact: true }).setInputFiles(PARCEL_CHM);
  await page.waitForFunction(() => window.parcelMapState?.()?.raster === true, null, { timeout: 120000 });
  if (process.env.PARCEL_RESOLUTION) await page.locator(".field").filter({ hasText: "Resolution (m)" }).locator("input").fill(process.env.PARCEL_RESOLUTION);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.locator(".results-sheet summary").waitFor({ timeout: 600000 });
  await page.getByLabel("Original", { exact: true }).uncheck();
  await page.waitForFunction(() => { const state = window.parcelMapState?.(); return state?.original === "none" && !state.moving; });
  const initial = await page.evaluate(() => window.parcelMapState(0.63));
  assert.equal(initial.opacity, 0.63);
  assert.equal(initial.shifted, "visible");
  for (const style of ["Cloudless", "Streets", "None", "Satellite"]) {
    await page.getByRole("button", { name: "Map style" }).click();
    await page.getByRole("menuitemradio", { name: style, exact: true }).click();
    await page.waitForFunction((wanted) => { const state = window.parcelMapState?.(); return state?.basemap === wanted && !state.moving && state.raster && state.original === "none" && state.shifted === "visible"; }, style, { timeout: 60000 });
    // Allow at least one rendered frame after restoration.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const state = await page.evaluate(() => window.parcelMapState());
    assert.equal(state.rasterVisibility, initial.rasterVisibility, style);
    assert.equal(state.opacity, initial.opacity, style);
    for (const key of ["zoom", "bearing", "pitch"]) assert.ok(Math.abs(state[key] - initial[key]) < 1e-8, `${style} changed ${key}: ${initial[key]} -> ${state[key]}`);
    assert.ok(state.center.every((value, index) => Math.abs(value - initial.center[index]) < 1e-8), `${style} moved the map`);
    const canvas = await page.locator(".maplibregl-canvas").screenshot();
    assert.ok(canvas.length > 1000, `${style} did not render the map canvas`);
    console.log(`${style}: raster loaded and visible; overlays and camera preserved`);
  }
  console.log("Map style preservation passed");
} finally {
  await browser.close();
}
