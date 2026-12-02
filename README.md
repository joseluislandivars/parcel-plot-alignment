# Parcel

[parcel-plot-alignment](https://github.com/joseluislandivars/parcel-plot-alignment)

Parcel re-centers UAV field-plot boundaries on an orthomosaic. The map is the main view. Drop in a boundary and the rasters, run the fit, and download the moved polygons. The shapes do not change. Each plot is only translated.

The fit runs in the browser. The files are not uploaded.

## Run it

```bash
npm install
npm run dev
```

Open http://127.0.0.1:3847. No API key is required. `npm test` runs the unit tests, and `npm run lint` checks the project. Installing the packages also copies MapLibre's map worker and the SQL.js WebAssembly file into `public/`.

## How to use it

- Choose a plot boundary: a zipped shapefile (`.shp`, `.dbf`, `.shx`, and `.prj`), a GeoPackage, or a GeoJSON file.
- Choose an RGB orthomosaic GeoTIFF and a DSM GeoTIFF. A DTM GeoTIFF is optional.
- If a raster has an external `.ovr`, choose that too. The name should match the raster (`mosaic.tif` and `mosaic.tif.ovr`).
- Edit the parameters if you need to. The defaults are the ones below. A row list such as `1-4, 8` runs only those rows.
- Run. The original boundaries and the re-centered boundaries draw on the orthomosaic. Flagged plots are marked.
- Download the re-centered boundary as a zipped shapefile, a GeoPackage, or GeoJSON, in the same CRS as the input. The CSV has one row per plot. The summary has the flag counts, the canopy-height method, and the median, 95th percentile, and maximum shift.

## Inputs

The orthomosaic, the DSM, and the DTM need to have been processed with ground control points surveyed with survey-grade RTK or PPK GNSS. The boundary and every raster have to share one projected CRS, in meters, and they have to cover the same ground. Parcel only corrects a small leftover shift. It does not georeference the flight.

RGB GeoTIFF with red, green and blue as bands 1–3, or a multispectral GeoTIFF. Other bands, including alpha, are ignored.

Multispectral orthomosaics work too. Parcel needs the red, green and blue bands; NIR, red edge and alpha are ignored, and any band order is fine. Band roles are read from the band names. If the file has none, choose the three bands in the app. Radiometric calibration is not needed to align plots, but it is recommended if you will compare vegetation indices across dates.

También funcionan los ortomosaicos multiespectrales. Parcel necesita las bandas roja, verde y azul; NIR, borde rojo y alfa se ignoran, y cualquier orden de bandas es válido. Los roles de las bandas se leen de sus nombres. Si el archivo no los tiene, elige las tres bandas en la app. La calibración radiométrica no es necesaria para alinear parcelas, pero se recomienda si vas a comparar índices de vegetación entre fechas.

Ground control, in short:

- A phone GPS is typically off by 3–5 m or more. That is not enough for plant height or biomass.
- Survey the GCPs with a GNSS receiver and RTK, on a tripod or bipod over the target center (for example an Emlid RS2+). That typically gets about 1–2 cm horizontal and 2–3 cm vertical.
- One correction service is u-blox Thingstream PointPerfect Flex, which sends RTCM corrections over NTRIP/IP. That is only a suggestion.
- Without a GNSS receiver, keep the GCPs in the same spots and process every flight with the same GCP coordinate file; the dates will line up with each other, but not with true ground positions.
- Even with an RTK drone, survey a few targets with GNSS on a tripod and use them as checkpoints; it's the standard way to verify the map's accuracy.
- Checkpoints are GCPs that are kept out of the bundle adjustment and used only to measure the leftover error.
- Bad GCP coordinates shift the map and can also stretch or tilt it, so true distances, areas and heights may be off by the same amount on every date.
- Draw plot boundaries on these mosaics, not on Google Earth or other base maps.

The field procedure is in the free manual: Landivar Scott, Jose Luis, and contributors. *Unmanned Aircraft Systems (UAS) Manual: A Guide to Collecting and Processing UAS Data for Agricultural Applications* (2nd ed.). Texas A&M AgriLife Research, 2026. [agrilifelearn.tamu.edu](https://agrilifelearn.tamu.edu/s/product/unmanned-aircraft-system-uas-manual/01t4x000005G3ZxAAK).

## Parameters

| Parameter | Default | What it does |
| --- | --- | --- |
| Resolution | 0.025 m | Working grid. Source rasters are read from an overview and resampled to this. |
| Search | 1.5 m | How far a row may move in the first fit. |
| Ring | 0.3 m | Alley ring inside each plot. The template is the interior minus that ring. |
| Expand | 0.6 m | How far past an edge the step fit looks for plant and alley. |
| Edge window | 0.4 m | How far the step may sit from the nominal edge. |
| Width tolerance | 0.25 | The two edges of a plot may not imply a width more than this fraction off. |
| Minimum contrast | 1.5 | The step is kept only when the inside of the feature is at least this much higher than the outside. |
| Clamp along | 0.5 m | Largest extra shift along the row after the row fit. |
| Clamp across | 0.3 m | Largest extra shift across the row. |
| Neighbor tolerance | 0.15 m | A plot farther than this from its four nearest neighbors takes their median shift. |
| Rows | empty | Optional row numbers, for a test run. |

## Method

Canopy height is the DSM minus a co-registered DTM. Registration is phase correlation of gradient-magnitude tiles, then a plane fit on bare ground. It is kept only when the tile shifts agree and the residual interquartile range is under 5 cm. Otherwise canopy height is the DSM minus a rolling 5th percentile in a 3 m window.

The feature is the z-score of canopy height plus half the z-score of a plant probability. The probability is a linear discriminant on brightness, yellowness, ExG−ExR, and texture, trained on the inner 60% of each plot against the alley just outside it. The feature is smoothed with a Gaussian of 0.05 m.

Stage 1 shifts each row as a rigid template: the plots, minus a ring of width `ring` outside them. Stage 2 fits a two-level step on the along-row and across-row profiles. A step is kept when its contrast is above the minimum and its width is within `width-tol` meters of the row. The shift is clamped, then a plot that disagrees with the four nearest plots in its row, by column, takes the row median. `dx` and `dy` are in the boundary CRS. `shift_m` is meters.

Before the run, Parcel blocks a missing CRS, a geographic CRS, a CRS mismatch, plots outside a raster, invalid geometry, and duplicate ids. It warns, and still runs, when the ground sample distance is coarser than typical, the horizontal unit is feet, the DSM has no vertical datum, the datum looks like NAD27, the alleys are high, the median shift is large, or many plots hit a clamp. Those ranges are typical, not hard limits.

Large rasters are read from an internal overview, or from an external `.ovr`, in windows. The full-resolution grid is not decoded into memory.

## Privacy

The boundary and the rasters stay in the browser. Nothing is sent to a server except the files that make up this app.

## Credit

Developed by Jose Luis Landivar Scott.

Parcel is a personal project and is not affiliated with or endorsed by Texas A&M AgriLife Research.

How to cite: Landivar Scott, Jose Luis. Parcel. 2026.

## License

Parcel is released under the MIT License. See [LICENSE](LICENSE).
