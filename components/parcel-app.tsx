"use client";

import { Info, Layers, Minus, Plus } from "lucide-react";
import proj4 from "proj4";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast, Toaster } from "sonner";
import { LanguageToggle, useDocumentLanguage, useFill, useT } from "@/components/locale";
import { BASEMAP_LABELS, type BasemapId } from "@/components/map/basemaps";
import { MapCanvas, type MapImage } from "@/components/map/MapCanvas";
import { Button } from "@/components/ui/button";
import { describeBands, type BandRoles, type OrthoBands } from "@/lib/bands";
import { assertBoundaryFiles, parseBoundary, reprojectGeoJson } from "@/lib/boundary";
import { readRasterInfo, type RasterInfo } from "@/lib/raster";
import { suggestedParameters } from "@/lib/suggestions";
import { PARAMETER_HELP } from "@/lib/parameter-help";
import { cn } from "@/lib/cn";
import { sameCrs, type Crs } from "@/lib/crs";
import { csvText, geopackageBlob, geojsonText, shapefileZip, summaryText } from "@/lib/export";
import type { RunResult } from "@/lib/pipeline";
import { DEFAULT_PARAMS, type Params, type Plot, type WarningCode } from "@/lib/types";

const MANUAL = "https://agrilifelearn.tamu.edu/s/product/unmanned-aircraft-system-uas-manual/01t4x000005G3ZxAAK";

const PARAM_FIELDS: { key: keyof Params; label: string; step: string }[] = [
  { key: "res", label: "Resolution (m)", step: "0.005" },
  { key: "search", label: "Search (m)", step: "0.1" },
  { key: "ring", label: "Ring (m)", step: "0.05" },
  { key: "expand", label: "Expand (m)", step: "0.05" },
  { key: "edgeWin", label: "Edge window (m)", step: "0.05" },
  { key: "widthTol", label: "Width tolerance", step: "0.05" },
  { key: "minContrast", label: "Minimum contrast", step: "0.1" },
  { key: "clampU", label: "Clamp along (m)", step: "0.05" },
  { key: "clampV", label: "Clamp across (m)", step: "0.05" },
  { key: "nbTol", label: "Neighbor tolerance (m)", step: "0.05" },
];

export function ParcelApp() {
  const t = useT();
  const fillText = useFill();
  useDocumentLanguage();
  const [boundaryFile, setBoundaryFile] = useState<File | null>(null);
  const [rgbFile, setRgbFile] = useState<File | null>(null);
  const [bandInfo, setBandInfo] = useState<OrthoBands | null>(null);
  const [bandPick, setBandPick] = useState<BandRoles>({ red: 2, green: 1, blue: 0 });
  const [dsmFile, setDsmFile] = useState<File | null>(null);
  const [chmFile, setChmFile] = useState<File | null>(null);
  const [dtmFile, setDtmFile] = useState<File | null>(null);
  const [params, setParams] = useState<Params>(DEFAULT_PARAMS);
  const [rasterInfo, setRasterInfo] = useState<RasterInfo | null>(null);
  const [inputImage, setInputImage] = useState<MapImage | null>(null);
  const [showOriginal, setShowOriginal] = useState(true);
  const [showShifted, setShowShifted] = useState(true);
  const [edited, setEdited] = useState<Set<keyof Params>>(new Set());
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ pct: number; label: string } | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const [parsed, setParsed] = useState<{ plots: Plot[]; crs: Crs } | null>(null);
  const [basemap, setBasemap] = useState<BasemapId>("satellite");
  const [mapMenuOpen, setMapMenuOpen] = useState(false);
  const [zoom, setZoom] = useState<{ dir: 1 | -1; n: number } | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const workerRef = useRef<Worker | null>(null);
  const mapMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!mapMenuOpen) return;
    const dismiss = (event: PointerEvent) => { if (!mapMenuRef.current?.contains(event.target as Node)) setMapMenuOpen(false); };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [mapMenuOpen]);

  async function chooseBoundary(file: File | null) {
    setBoundaryFile(file);
    setParsed(null);
    setResult(null);
    if (!file) {
      setParsed(null);
      return;
    }
    try {
      const boundary = await parseBoundary(file.name, await file.arrayBuffer());
      setParsed(rgbFile ? reprojectGeoJson(boundary, (await readRasterInfo(rgbFile)).crs) : boundary);
    } catch (error) {
      setParsed(null);
      toast.error(t(error instanceof Error ? error.message : "The run failed."));
    }
  }

  async function chooseBoundaryFiles(files: File[]) {
    if (!files.length) return;
    try {
      assertBoundaryFiles(files);
      await chooseBoundary(files[0]);
    } catch (error) {
      setBoundaryFile(null);
      setParsed(null);
      setResult(null);
      toast.error(t(error instanceof Error ? error.message : "The run failed."));
    }
  }

  async function chooseOrtho(file: File | null) {
    setRgbFile(file);
    setInputImage(null);
    setBandInfo(null);
    setRasterInfo(null);
    if (!file) return;
    try {
      const [info, raster] = await Promise.all([describeBands(file), readRasterInfo(file)]);
      setRasterInfo(raster);
      setBandInfo(info);
      setBandPick(info.roles ?? { red: -1, green: -1, blue: -1 });
      if (boundaryFile) {
        const boundary = await parseBoundary(boundaryFile.name, await boundaryFile.arrayBuffer());
        setParsed(reprojectGeoJson(boundary, (await readRasterInfo(file)).crs));
      }
    } catch (error) {
      setBandInfo(null);
      setParsed(null);
      toast.error(t(error instanceof Error ? error.message : "The run failed."));
    }
  }

  const suggestions = useMemo(() => parsed && rasterInfo && !parsed.crs.geographic && sameCrs(parsed.crs, rasterInfo.crs) ? suggestedParameters(parsed.plots, rasterInfo, params.search) : null, [parsed, rasterInfo, params.search]);
  useEffect(() => {
    if (!suggestions) return;
    // Keep manual edits while updating automatic suggestions.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setParams((current) => { const next = { ...current }; for (const [key, value] of Object.entries(suggestions)) if (!edited.has(key as keyof Params)) (next as unknown as Record<string, unknown>)[key] = value; return next; });
  }, [suggestions, edited]);

  const original = useMemo(() => toFeatures(parsed?.plots ?? null, parsed?.crs ?? null, null), [parsed]);
  const shifted = useMemo(() => {
    if (!result) return null;
    const moved = result.boundary.plots.map((plot) => {
      const shift = result.shifts.find((item) => item.id === plot.id);
      if (!shift) return plot;
      return {
        ...plot,
        rings: plot.rings.map((ring) => ring.map(([x, y]) => [x + shift.dx, y + shift.dy])),
      };
    });
    return toFeatures(moved, result.boundary.crs, result.shifts);
  }, [result]);

  useEffect(() => {
    if (!rgbFile || !rasterInfo?.crs.proj4 || !bandInfo) return;
    const roles = bandInfo.kind === "multi" ? bandPick : { red: 0, green: 1, blue: 2 };
    if ([roles.red, roles.green, roles.blue].some((n) => n < 0)) return;
    const worker = new Worker(new URL("../workers/preview.worker.ts", import.meta.url));
    worker.onmessage = (event: MessageEvent<{ width: number; height: number; rgba: Uint8ClampedArray; error?: string }>) => {
      if (event.data.error) { toast.error(event.data.error); return; }
      const canvas = document.createElement("canvas"); canvas.width = event.data.width; canvas.height = event.data.height;
      const ctx = canvas.getContext("2d"); if (!ctx) return;
      ctx.putImageData(new ImageData(new Uint8ClampedArray(event.data.rgba), canvas.width, canvas.height), 0, 0);
      const project = (x: number, y: number) => proj4(rasterInfo.crs.proj4 as string, "WGS84", [x, y]) as [number, number];
      setInputImage({ url: canvas.toDataURL("image/png"), coordinates: [project(rasterInfo.minX, rasterInfo.maxY), project(rasterInfo.maxX, rasterInfo.maxY), project(rasterInfo.maxX, rasterInfo.minY), project(rasterInfo.minX, rasterInfo.minY)] });
    };
    worker.postMessage({ file: rgbFile, bands: [roles.red, roles.green, roles.blue], multi: bandInfo.kind === "multi" });
    return () => worker.terminate();
  }, [rgbFile, rasterInfo, bandInfo, bandPick]);
  const image = inputImage ?? previewImage(result);

  async function run() {
    if (!boundaryFile || !rgbFile || !dsmFile) {
      toast.error(t("Choose a boundary, an orthomosaic, and a DSM."));
      return;
    }
    workerRef.current?.terminate();
    let worker: Worker;
    try {
      worker = new Worker(new URL("../workers/recenter.worker.ts", import.meta.url));
    } catch (error) {
      console.error(error);
      toast.error(t(error instanceof Error ? error.message : "The run failed."));
      return;
    }
    workerRef.current = worker;
    setRunning(true);
    setProgress({ pct: 2, label: "Opening the files" });
    setResult(null);
    worker.onmessage = (event: MessageEvent<{ type: string; pct?: number; label?: string; message?: string; resolution?: number; result?: RunResult }>) => {
      if (event.data.type === "resolution" && event.data.resolution != null) {
        const resolution = event.data.resolution;
        setEdited((current) => new Set(current).add("res"));
        setParams((current) => ({ ...current, res: resolution }));
      } else if (event.data.type === "progress" && event.data.label) {
        setProgress({ pct: event.data.pct ?? 0, label: event.data.label });
      } else if (event.data.type === "result" && event.data.result) {
        setResult(event.data.result);
        setRunning(false);
        setProgress(null);
        worker.terminate();
      } else if (event.data.type === "error") {
        toast.error(t(event.data.message || "The run failed."));
        setRunning(false);
        setProgress(null);
        worker.terminate();
      }
    };
    worker.onerror = () => {
      toast.error(t("The run failed."));
      setRunning(false);
      setProgress(null);
    };
    worker.postMessage({
      boundaryName: boundaryFile.name,
      boundary: await boundaryFile.arrayBuffer(),
      rgb: rgbFile,
      bands: bandInfo?.kind === "multi" ? bandPick : null,
      dsm: dsmFile,
      chm: chmFile,
      dtm: dtmFile,
      params,
    });
  }

  async function download(kind: "geojson" | "shp" | "gpkg" | "csv" | "summary") {
    if (!result) return;
    const { plots, crs } = result.boundary;
    if (kind === "geojson") saveText("plots_recentered.geojson", geojsonText(plots, result.shifts, crs));
    if (kind === "csv") saveText("plots_recentered.csv", csvText(result.shifts, plots));
    if (kind === "summary") saveText("parcel_summary.txt", summaryText(result.shifts, result.method));
    if (kind === "shp") saveBlob("plots_recentered.zip", await shapefileZip(plots, result.shifts, crs));
    if (kind === "gpkg") saveBlob("plots_recentered.gpkg", await geopackageBlob(plots, result.shifts, crs));
  }

  return (
    <main className="relative h-dvh">
      <Toaster theme="light" position="top-center" />
      <MapCanvas basemap={basemap} original={original} shifted={shifted} showOriginal={showOriginal} showShifted={showShifted} image={image} zoom={zoom} />
      <div className="map-chrome">
        <div className="glass pointer-events-auto flex items-center gap-3 rounded-2xl px-3 py-2">
          <div className="min-w-0">
            <div className="text-[15px] font-semibold tracking-tight">Parcel</div>
            <div className="text-xs text-muted">{t("Re-center plot boundaries on the orthomosaic.")}</div>
          </div>
          <LanguageToggle />
        </div>
        <div className="pointer-events-auto flex gap-2">
          <div className="glass flex h-10 overflow-hidden rounded-2xl">
            <IconButton label={t("Zoom in")} onClick={() => setZoom((item) => ({ dir: 1, n: (item?.n ?? 0) + 1 }))}>
              <Plus className="h-4 w-4" />
            </IconButton>
            <IconButton label={t("Zoom out")} onClick={() => setZoom((item) => ({ dir: -1, n: (item?.n ?? 0) + 1 }))}>
              <Minus className="h-4 w-4" />
            </IconButton>
          </div>
          <div ref={mapMenuRef} className="relative glass flex h-10 rounded-2xl" onKeyDown={(event) => { if (event.key === "Escape") setMapMenuOpen(false); }}>
            <IconButton label={t("Map style")} onClick={() => setMapMenuOpen((open) => !open)}><Layers className="h-4 w-4" /></IconButton>
            {mapMenuOpen ? <div role="menu" className="absolute left-0 top-12 z-50 grid w-40 rounded-xl bg-white p-1 shadow-lg">
              {BASEMAP_LABELS.map((item) => <button key={item.id} type="button" role="menuitemradio" aria-checked={basemap === item.id} className={cn("rounded-lg px-2 py-1.5 text-left text-sm", basemap === item.id && "bg-black/5 font-medium")} onClick={() => { setBasemap(item.id); setMapMenuOpen(false); }}>{t(item.label)}</button>)}
            </div> : null}
          </div>
        </div>
      </div>
      <div className="sheet-frame">
        <section className="results-sheet glass flex flex-col rounded-3xl">
          <div className="flex items-center justify-between px-4 pt-4">
            <h1 className="text-lg font-semibold tracking-tight">Parcel</h1>
            <span className="text-xs text-muted">{t("Files stay in this browser.")}</span>
          </div>
          <div className="flex flex-col gap-1 px-4 py-2">
            <FileSlot label={t("Boundary")} hint={t("Zipped shapefile, GeoPackage, or GeoJSON.")} file={boundaryFile} accept=".zip,.gpkg,.geojson,.json" onFiles={(files) => void chooseBoundaryFiles(files)} onFile={(file) => void chooseBoundary(file)} />
            <FileSlot label={t("Orthomosaic")} hint="GeoTIFF." note={t("RGB GeoTIFF with red, green and blue as bands 1–3, or a multispectral GeoTIFF.")} file={rgbFile} accept=".tif,.tiff" onFile={(file) => void chooseOrtho(file)} />
            {bandInfo?.kind === "multi" ? <BandPicker info={bandInfo} value={bandPick} onChange={setBandPick} t={t} /> : null}
            <FileSlot label={t("DSM")} hint="GeoTIFF" file={dsmFile} accept=".tif,.tiff" onFile={setDsmFile} />
            <FileSlot label={t("CHM, optional")} hint="GeoTIFF" file={chmFile} accept=".tif,.tiff" onFile={setChmFile} />
            <FileSlot label={t("DTM, optional")} hint="GeoTIFF" file={dtmFile} accept=".tif,.tiff" onFile={setDtmFile} />
            <button type="button" className="flex items-center gap-1 self-start text-xs text-muted" onClick={() => setDetailsOpen(true)} title={t("Ground control")} aria-label={t("Ground control")}><Info className="h-4 w-4" />{t("Ground control")}</button>
          </div>
          <div className="border-t border-black/5 px-4 py-2">
            <h2 className="mb-1 text-sm font-medium">{t("Parameters")}</h2>
            <div className="grid grid-cols-3 gap-x-2 gap-y-1">
              {PARAM_FIELDS.map((field) => (
                <label key={field.key} className="field">
                  <span className="flex items-center">{t(field.label)}<ParameterInfo text={t(PARAMETER_HELP[field.key])} />{suggestions && field.key in suggestions && !edited.has(field.key) ? <span className="text-[10px]">{t("Auto")}</span> : null}</span>
                  <input
                    type="number"
                    step={field.step}
                    value={params[field.key]}
                    onChange={(event) => { setEdited((current) => new Set(current).add(field.key)); setParams((current) => ({ ...current, [field.key]: Number(event.target.value) })); }}
                  />
                </label>
              ))}
              <label className="field">
                <span className="flex items-center">{t("Rows, optional")}<ParameterInfo text={t(PARAMETER_HELP.rows)} /></span>
                <input
                  type="text"
                  placeholder={t("1-4, 8")}
                  value={params.rows}
                  onChange={(event) => setParams((current) => ({ ...current, rows: event.target.value }))}
                />
              </label>
            </div>
            {suggestions ? <button type="button" className="mt-2 text-xs text-blue" onClick={() => { setEdited(new Set()); setParams((current) => ({ ...current, ...suggestions })); }}>{t("Reset to suggested")}</button> : null}
            <Button className="mt-3 w-full" variant="primary" disabled={running} onClick={() => void run()}>
              {running ? t("Running") : t("Run")}
            </Button>
            {progress ? (
              <div className="mt-3">
                <div className="mb-1 flex justify-between text-xs text-muted">
                  <span>{t(progress.label)}</span>
                  <span>{Math.round(progress.pct)}%</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-black/10">
                  <div className="h-full bg-blue" style={{ width: `${progress.pct}%` }} />
                </div>
              </div>
            ) : null}
          </div>
          {result ? (
            <div className="border-t border-black/5 px-4 py-3">
              <div className="mb-2 flex gap-4 text-sm">
                <label><input type="checkbox" checked={showOriginal} onChange={(event) => setShowOriginal(event.target.checked)} /> {t("Original")}</label>
                <label><input type="checkbox" checked={showShifted} onChange={(event) => setShowShifted(event.target.checked)} /> {t("Re-centered")}</label>
              </div>
              <details><summary className="cursor-pointer text-sm font-medium">{t("Summary")}</summary>
              <p className="mt-1 text-sm">{t(result.method === "chm" ? "Provided CHM" : result.method === "dtm" ? "DSM − DTM, phase correlation and a plane" : "DSM − rolling 5th percentile")}</p>
              <p className="text-sm text-muted">
                {fillText("Median shift {m} m", { m: num(medianShift(result)) })}
                {" · "}
                {fillText("95th {p} m", { p: num(quantileShift(result, 0.95)) })}
                {" · "}
                {fillText("Max {m} m", { m: num(maxShift(result)) })}
              </p>
              <ul className="mt-2 flex flex-col gap-1 text-[13px] text-muted">
                {result.warnings.map((warning, index) => (
                  <li key={index}>{warningLine(warning, fillText)}</li>
                ))}
              </ul>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" onClick={() => void download("shp")}>{t("Shapefile")}</Button>
                <Button size="sm" onClick={() => void download("gpkg")}>{t("GeoPackage")}</Button>
                <Button size="sm" onClick={() => void download("geojson")}>{t("GeoJSON")}</Button>
                <Button size="sm" onClick={() => void download("csv")}>{t("CSV")}</Button>
                <Button size="sm" onClick={() => void download("summary")}>{t("Summary")}</Button>
              </div>
              <h2 className="mb-1 mt-4 text-sm font-medium">{t("Plots")}</h2>
              <ul className="max-h-40 overflow-auto text-sm">
                {result.shifts.slice(0, 40).map((shift) => (
                  <li key={shift.id} className="flex justify-between gap-3 border-t border-black/5 py-1">
                    <span>{shift.id}</span>
                    <span className={cn("text-muted", shift.flag !== "ok" && "text-[#b45309]")}>
                      {shift.shiftM.toFixed(2)} m · {shift.flag.split(";").filter(Boolean).map((part) => t(part)).join("; ")}
                    </span>
                  </li>
                ))}
              </ul>
              </details>
            </div>
          ) : null}
        </section>
      </div>
      {detailsOpen ? (
        <div className="absolute inset-0 z-40 grid place-items-center bg-black/20 p-4" onClick={() => setDetailsOpen(false)}>
          <div className="glass max-w-md rounded-3xl p-5" onClick={(event) => event.stopPropagation()} role="dialog" aria-labelledby="gcp-title">
            <h2 id="gcp-title" className="text-base font-semibold">{t("Ground control")}</h2>
            <ul className="mt-2 flex list-disc flex-col gap-2 pl-4 text-sm leading-snug">
              <li>{t("A phone GPS is typically off by 3–5 m or more. That is not enough for plant height or biomass.")}</li>
              <li>{t("Survey GCPs with a GNSS receiver and RTK, on a tripod over the target center (for example an Emlid RS2+). That typically gets about 1–2 cm horizontal and 2–3 cm vertical.")}</li>
              <li>{t("One correction service is u-blox Thingstream PointPerfect Flex, which sends RTCM over NTRIP/IP. That is only a suggestion.")}</li>
              <li>{t("Without a GNSS receiver, keep the GCPs in the same spots and process every flight with the same GCP coordinate file; the dates will line up with each other, but not with true ground positions.")}</li>
              <li>{t("Even with an RTK drone, survey a few targets with GNSS on a tripod and use them as checkpoints; it's the standard way to verify the map's accuracy.")}</li>
              <li>
                {t("The field procedure is in the free UAS manual.")}{" "}
                <a className="text-blue" href={MANUAL} target="_blank" rel="noreferrer">{t("UAS manual")}</a>
              </li>
            </ul>
            <Button className="mt-4" onClick={() => setDetailsOpen(false)}>{t("Close")}</Button>
          </div>
        </div>
      ) : null}
      <div className="pointer-events-none absolute bottom-14 left-14 z-20 hidden items-center gap-3 rounded-full bg-white/90 px-3 py-1.5 text-xs text-ink shadow md:flex">
        <span>{t("Original")}</span>
        <span className="h-0 w-6 border-t border-dashed border-amber-500" />
        <span className="text-blue">{t("Re-centered")}</span>
        <span className="h-0.5 w-6 bg-blue" />
      </div>
    </main>
  );
}

function ParameterInfo({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const pinned = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLSpanElement>(null);
  const show = () => { const rect = trigger.current?.getBoundingClientRect(); if (rect) setPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 240)), top: rect.bottom + 2 }); setOpen(true); };
  const close = () => { if (!pinned.current) setOpen(false); };
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (pinned.current && !trigger.current?.contains(event.target as Node) && !popup.current?.contains(event.target as Node)) { pinned.current = false; setOpen(false); } };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  return <span className="inline-flex">
    <button ref={trigger} type="button" aria-label={text} aria-expanded={open} className="grid h-8 w-7 shrink-0 place-items-center rounded-full text-muted" onMouseEnter={show} onMouseLeave={close} onFocus={show} onBlur={close} onKeyDown={(event) => { if (event.key === "Escape") { pinned.current = false; setOpen(false); } }} onClick={(event) => { event.preventDefault(); pinned.current = !pinned.current; if (pinned.current) show(); else setOpen(false); }}><Info className="h-3.5 w-3.5" aria-hidden /></button>
    {open ? createPortal(<span ref={popup} role="tooltip" style={{ left: position.left, top: position.top }} className="fixed z-50 w-max max-w-[16rem] rounded-lg bg-white px-2 py-1 text-xs leading-snug text-ink shadow">{text}</span>, document.body) : null}
  </span>;
}

function BandPicker({
  info,
  value,
  onChange,
  t,
}: {
  info: OrthoBands;
  value: BandRoles;
  onChange: (value: BandRoles) => void;
  t: (text: string) => string;
}) {
  const options = Array.from({ length: info.count }, (_, index) => ({ index, label: info.names[index] ? `${index + 1} · ${info.names[index]}` : String(index + 1) }));
  const keys: { key: keyof BandRoles; label: string }[] = [
    { key: "red", label: "Red band" },
    { key: "green", label: "Green band" },
    { key: "blue", label: "Blue band" },
    { key: "rededge", label: "RedEdge band" },
    { key: "nir", label: "NIR band" },
  ];
  return (
    <div>
      <p className="mb-1 text-xs leading-snug text-muted">{t("Multispectral. Choose the red, green and blue bands.")}</p>
      <div className="grid grid-cols-3 gap-2">
        {keys.map(({ key, label }) => (
          <label key={key} className="field">
            <span>{t(label)}</span>
            <select value={value[key] == null || value[key] === -1 ? "" : value[key]} onChange={(event) => onChange({ ...value, [key]: event.target.value === "" ? (key === "red" || key === "green" || key === "blue" ? -1 : undefined) : Number(event.target.value) })}>
              <option value="">{t("Not selected")}</option>
              {options.map((option) => (
                <option key={option.index} value={option.index}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="grid h-10 w-10 place-items-center text-ink hover:bg-black/5">
      {children}
    </button>
  );
}

function FileSlot({
  label,
  hint,
  note,
  file,
  accept,
  onFile,
  multiple,
  onFiles,
}: {
  label: string;
  hint: string;
  note?: string;
  file: File | null;
  accept: string;
  onFile: (file: File | null) => void;
  multiple?: boolean;
  onFiles?: (files: File[]) => void;
}) {
  return (
    <div className="file-row" onDragOver={onFiles ? (event) => event.preventDefault() : undefined} onDrop={onFiles ? (event) => { event.preventDefault(); onFiles(Array.from(event.dataTransfer.files)); } : undefined}>
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <span className="shrink-0 text-sm">{label}</span>
        <ParameterInfo text={note ? `${hint} ${note}` : hint} />
        <span className="truncate text-xs text-muted" title={file?.name}>{file?.name}</span>
      </div>
      <label>
        <input
          className="sr-only"
          type="file"
          aria-label={label}
          multiple={multiple}
          accept={accept}
          onChange={(event) => {
            if (onFiles) onFiles(Array.from(event.target.files ?? []));
            else onFile(event.target.files?.[0] ?? null);
            event.target.value = "";
          }}
        />
        <span className="inline-flex h-8 items-center rounded-full bg-black/5 px-3 text-[13px]">{label}</span>
      </label>
    </div>
  );
}

function toFeatures(plots: Plot[] | null, crs: Crs | null, shifts: RunResult["shifts"] | null): GeoJSON.FeatureCollection | null {
  if (!plots || !crs?.proj4) return null;
  try {
    return {
      type: "FeatureCollection",
      features: plots.map((plot) => {
        const shift = shifts?.find((item) => item.id === plot.id);
        return {
          type: "Feature",
          properties: { id: plot.id, ok: !shift || shift.flag === "ok" ? 1 : 0 },
          geometry: {
            type: "Polygon",
            coordinates: plot.rings.map((ring) => ring.map(([x, y]) => proj4(crs.proj4 as string, "WGS84", [x, y]))),
          },
        };
      }),
    };
  } catch {
    return null;
  }
}

function previewImage(result: RunResult | null): MapImage | null {
  if (!result?.boundary.crs.proj4) return null;
  const { grid, preview } = result;
  const canvas = document.createElement("canvas");
  canvas.width = preview.width;
  canvas.height = preview.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const image = ctx.createImageData(preview.width, preview.height);
  for (let i = 0, j = 0; i < preview.rgb.length; i += 3, j += 4) {
    image.data[j] = preview.rgb[i];
    image.data[j + 1] = preview.rgb[i + 1];
    image.data[j + 2] = preview.rgb[i + 2];
    image.data[j + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  const project = (x: number, y: number) => proj4(result.boundary.crs.proj4 as string, "WGS84", [x, y]) as [number, number];
  const west = grid.originX;
  const east = grid.originX + grid.width * grid.res;
  const north = grid.originY;
  const south = grid.originY - grid.height * grid.res;
  return {
    url: canvas.toDataURL("image/jpeg", 0.82),
    coordinates: [project(west, north), project(east, north), project(east, south), project(west, south)],
  };
}

function warningLine(warning: WarningCode, fillText: (template: string, values: Record<string, string | number>) => string) {
  if (warning.code === "gsd-ortho") return fillText("The orthomosaic ground sample distance is {gsd} m. It is typically 0.03 m or finer.", { gsd: warning.gsd.toFixed(3) });
  if (warning.code === "gsd-dsm") return fillText("The DSM ground sample distance is {gsd} m. It is typically 0.10 m or finer.", { gsd: warning.gsd.toFixed(3) });
  if (warning.code === "units") return fillText("Horizontal units are feet. Distances here are typically meters, and the shifts are written in the file units.", {});
  if (warning.code === "no-vertical") return fillText("The DSM has no vertical datum. Heights are typically meters from the GNSS survey.", {});
  if (warning.code === "datum-old") return fillText("The datum looks like NAD27. A current GNSS datum such as WGS84, NAD83, or ITRF is typical.", {});
  if (warning.code === "alley") return fillText("Heights between the plots are high (median {h} m). Alleys are typically near zero, so the canopy height can be biased.", { h: warning.h.toFixed(2) });
  if (warning.code === "shift") return fillText("The median shift is {m} m. A leftover shift is typically under 0.3 m. Check the ground control.", { m: warning.m.toFixed(2) });
  return fillText("{n} of {total} plots were clamped. Clamps are typically rare.", { n: warning.n, total: warning.total });
}

function medianShift(result: RunResult) {
  return quantileShift(result, 0.5);
}

function maxShift(result: RunResult) {
  return Math.max(0, ...result.shifts.map((shift) => shift.shiftM));
}

function quantileShift(result: RunResult, q: number) {
  const values = result.shifts.filter((shift) => shift.flag !== "skipped").map((shift) => shift.shiftM).sort((a, b) => a - b);
  if (!values.length) return 0;
  const index = (values.length - 1) * q;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  return values[lo] * (1 - (index - lo)) + values[hi] * (index - lo);
}

function num(value: number) {
  return Number.isFinite(value) ? value.toFixed(2) : "0";
}

function saveText(name: string, text: string) {
  saveBlob(name, new Blob([text], { type: "text/plain" }));
}

function saveBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
