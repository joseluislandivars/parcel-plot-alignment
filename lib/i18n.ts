export type Locale = "en" | "es";

const STORAGE_KEY = "parcel-locale";
let locale: Locale | null = null;
const listeners = new Set<() => void>();

export function getLocale(): Locale {
  if (locale) return locale;
  if (typeof window === "undefined") return "en";
  locale = window.localStorage.getItem(STORAGE_KEY) === "es" ? "es" : "en";
  return locale;
}

export function setLocale(next: Locale) {
  locale = next;
  if (typeof window !== "undefined") window.localStorage.setItem(STORAGE_KEY, next);
  for (const listener of listeners) listener();
}

export function subscribeLocale(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** English source text to Latin American Spanish. Product names stay as written. */
export const ES: Record<string, string> = {
  "Auto": "Automático",
  "Reset to suggested": "Restablecer sugerencias",
  "Sets the working pixel size. Lower it for finer detail; raise it to process faster.": "Define el tamaño del píxel de trabajo. Redúcelo para obtener más detalle; auméntalo para procesar más rápido.",
  "Sets how far Parcel searches for a plot. Raise it for larger offsets; lower it to avoid nearby plots.": "Define hasta dónde busca Parcel una parcela. Auméntalo para desplazamientos mayores; redúcelo para evitar parcelas cercanas.",
  "Sets the width of the area around each plot used as background. Raise it for wider gaps; lower it for narrow gaps.": "Define el ancho del área alrededor de cada parcela que se usa como fondo. Auméntalo para espacios anchos; redúcelo para espacios estrechos.",
  "Sets how far the search area extends around each plot. Raise it for larger offsets; lower it when plots are close.": "Define cuánto se extiende el área de búsqueda alrededor de cada parcela. Auméntalo para desplazamientos mayores; redúcelo cuando las parcelas estén cerca.",
  "Sets the window used to find plot edges. Raise it for broader edges; lower it for finer detail.": "Define la ventana para encontrar los bordes de las parcelas. Auméntala para bordes más anchos; redúcela para obtener más detalle.",
  "Sets how much plot width may vary during fitting. Raise it for irregular plots; lower it to keep widths consistent.": "Define cuánto puede variar el ancho de las parcelas durante el ajuste. Auméntalo para parcelas irregulares; redúcelo para mantener anchos uniformes.",
  "Sets the minimum contrast needed to accept an edge. Raise it to reject weak edges; lower it when plants and soil look similar.": "Define el contraste mínimo para aceptar un borde. Auméntalo para rechazar bordes débiles; redúcelo cuando las plantas y el suelo se vean similares.",
  "Limits movement along the plot row. Raise it for larger expected shifts; lower it to keep plots closer to their starting positions.": "Limita el movimiento a lo largo de la fila. Auméntalo si esperas desplazamientos mayores; redúcelo para mantener las parcelas cerca de sus posiciones iniciales.",
  "Limits movement across the plot row. Raise it for larger expected shifts; lower it to keep plots closer to their starting positions.": "Limita el movimiento a través de la fila. Auméntalo si esperas desplazamientos mayores; redúcelo para mantener las parcelas cerca de sus posiciones iniciales.",
  "Sets how much a plot may differ from its neighbors. Raise it for uneven shifts; lower it for more consistent rows.": "Define cuánto puede diferir una parcela de sus vecinas. Auméntalo para desplazamientos desiguales; redúcelo para obtener filas más uniformes.",
  "Limits the run to the rows listed here. Leave it empty to process every row.": "Limita la ejecución a las filas indicadas aquí. Déjalo vacío para procesar todas las filas.",

  Language: "Idioma",
  Parcel: "Parcel",
  "Re-center plot boundaries on the orthomosaic.": "Vuelve a centrar los límites de las parcelas sobre el ortomosaico.",
  "Files stay in this browser.": "Los archivos se quedan en este navegador.",
  Boundary: "Límites",
  "Upload shapefiles as a .zip that includes the .shp, .shx, .dbf and .prj files.": "Sube los shapefiles como un archivo .zip que incluya los archivos .shp, .shx, .dbf y .prj.",
  "Zipped shapefile, GeoPackage, or GeoJSON.": "Shapefile comprimido, GeoPackage o GeoJSON.",
  Orthomosaic: "Ortomosaico",
  DSM: "MDS",
  "DTM, optional": "MDT, opcional",
  "Survey GCPs with RTK GNSS on a tripod. A phone GPS is typically off by meters.": "Mide los GCP con GNSS RTK en un trípode. El GPS de un teléfono suele desviarse metros.",
  "UAS manual": "Manual de UAS",
  Details: "Detalles",
  "Ground control": "Control terrestre",
  "A phone GPS is typically off by 3–5 m or more. That is not enough for plant height or biomass.": "El GPS de un teléfono suele desviarse 3–5 m o más. No alcanza para altura de planta ni biomasa.",
  "Survey GCPs with a GNSS receiver and RTK, on a tripod over the target center (for example an Emlid RS2+). That typically gets about 1–2 cm horizontal and 2–3 cm vertical.": "Mide los GCP con un receptor GNSS y RTK, en un trípode sobre el centro del blanco (por ejemplo un Emlid RS2+). Suele lograr unos 1–2 cm en horizontal y 2–3 cm en vertical.",
  "One correction service is u-blox Thingstream PointPerfect Flex, which sends RTCM over NTRIP/IP. That is only a suggestion.": "Un servicio de corrección es u-blox Thingstream PointPerfect Flex, que envía RTCM por NTRIP/IP. Es solo una sugerencia.",
  "Without a GNSS receiver, keep the GCPs in the same spots and process every flight with the same GCP coordinate file; the dates will line up with each other, but not with true ground positions.": "Sin receptor GNSS, mantenga los GCP en los mismos lugares y procese todos los vuelos con el mismo archivo de coordenadas de GCP; las fechas coincidirán entre sí, pero no con la posición real en el terreno.",
  "Even with an RTK drone, survey a few targets with GNSS on a tripod and use them as checkpoints; it's the standard way to verify the map's accuracy.": "Incluso con un dron RTK, levante algunos blancos con GNSS sobre trípode y úselos como puntos de verificación; es la forma estándar de comprobar la precisión del mapa.",
  "RGB GeoTIFF with red, green and blue as bands 1–3, or a multispectral GeoTIFF.": "GeoTIFF RGB con rojo, verde y azul en las bandas 1–3, o un GeoTIFF multiespectral.",
  "Multispectral. Red is band {r}, green is band {g}, blue is band {b}, from the band names.": "Multiespectral. El rojo es la banda {r}, el verde la banda {g} y el azul la banda {b}, según los nombres de las bandas.",
  "Multispectral. Choose the red, green and blue bands.": "Multiespectral. Elige las bandas roja, verde y azul.",
  "Red band": "Banda roja",
  "Green band": "Banda verde",
  "Blue band": "Banda azul",
  "Choose which bands are red, green and blue.": "Elige qué bandas son roja, verde y azul.",
  "Red, green and blue need three different bands.": "El rojo, el verde y el azul necesitan tres bandas distintas.",
  "The field procedure is in the free UAS manual.": "El procedimiento de campo está en el manual de UAS gratuito.",
  Close: "Cerrar",
  Parameters: "Parámetros",
  "Resolution (m)": "Resolución (m)",
  "Search (m)": "Búsqueda (m)",
  "Ring (m)": "Anillo (m)",
  "Expand (m)": "Expansión (m)",
  "Edge window (m)": "Ventana del borde (m)",
  "Width tolerance": "Tolerancia de ancho",
  "Minimum contrast": "Contraste mínimo",
  "Clamp along (m)": "Tope a lo largo (m)",
  "Clamp across (m)": "Tope a lo ancho (m)",
  "Neighbor tolerance (m)": "Tolerancia entre vecinos (m)",
  "Rows, optional": "Hileras, opcional",
  "1-4, 8": "1-4, 8",
  Run: "Ejecutar",
  Running: "Ejecutando",
  "Choose a boundary, an orthomosaic, and a DSM.": "Elige límites, un ortomosaico y un MDS.",
  Original: "Original",
  "Re-centered": "Recentado",
  Flagged: "Con aviso",
  Downloads: "Descargas",
  GeoJSON: "GeoJSON",
  Shapefile: "Shapefile",
  GeoPackage: "GeoPackage",
  CSV: "CSV",
  Summary: "Resumen",
  Plots: "Parcelas",
  "Shift {m} m": "Desplazamiento {m} m",
  "Zoom in": "Acercar",
  "Zoom out": "Alejar",
  "Map style": "Estilo del mapa",
  Satellite: "Satélite",
  Cloudless: "Sin nubes",
  Streets: "Calles",
  None: "Ninguno",
  "The orthomosaic ground sample distance is {gsd} m. It is typically 0.03 m or finer.": "La distancia de muestreo del ortomosaico es {gsd} m. Suele ser 0,03 m o más fina.",
  "The DSM ground sample distance is {gsd} m. It is typically 0.10 m or finer.": "La distancia de muestreo del MDS es {gsd} m. Suele ser 0,10 m o más fina.",
  "Horizontal units are feet. Distances here are typically meters, and the shifts are written in the file units.": "Las unidades horizontales son pies. Aquí las distancias suelen ser metros, y los desplazamientos se escriben en las unidades del archivo.",
  "The DSM has no vertical datum. Heights are typically meters from the GNSS survey.": "El MDS no tiene datum vertical. Las alturas suelen ser metros del levantamiento GNSS.",
  "The datum looks like NAD27. A current GNSS datum such as WGS84, NAD83, or ITRF is typical.": "El datum parece NAD27. Lo típico es un datum GNSS actual, como WGS84, NAD83 o ITRF.",
  "Heights between the plots are high (median {h} m). Alleys are typically near zero, so the canopy height can be biased.": "Las alturas entre parcelas son altas (mediana {h} m). Los callejones suelen estar cerca de cero, así que la altura del dosel puede quedar sesgada.",
  "The median shift is {m} m. A leftover shift is typically under 0.3 m. Check the ground control.": "El desplazamiento mediano es {m} m. Un desplazamiento residual suele ser menor de 0,3 m. Revisa el control terrestre.",
  "{n} of {total} plots were clamped. Clamps are typically rare.": "{n} de {total} parcelas quedaron en el tope. Los topes suelen ser pocos.",
  "DSM − DTM, phase correlation and a plane": "MDS − MDT, correlación de fase y un plano",
  "DSM − rolling 5th percentile": "MDS − percentil 5 móvil",
  "Median shift {m} m": "Desplazamiento mediano {m} m",
  "95th {p} m": "Percentil 95 {p} m",
  "Max {m} m": "Máximo {m} m",
  "Opening the files": "Abriendo los archivos",
  "Checking the layers": "Revisando las capas",
  "Reading the orthomosaic": "Leyendo el ortomosaico",
  "Reading the DSM": "Leyendo el MDS",
  "Reading the DTM": "Leyendo el MDT",
  "Building canopy height": "Calculando la altura del dosel",
  "Building the plant feature": "Calculando el rasgo de vegetación",
  "Fitting each row": "Ajustando cada hilera",
  "Fitting plot edges": "Ajustando los bordes",
  Done: "Listo",
  "The boundary has no coordinate system.": "Los límites no tienen sistema de coordenadas.",
  "The orthomosaic has no coordinate system.": "El ortomosaico no tiene sistema de coordenadas.",
  "The DSM has no coordinate system.": "El MDS no tiene sistema de coordenadas.",
  "The DTM has no coordinate system.": "El MDT no tiene sistema de coordenadas.",
  "These coordinates are in degrees. Use a projected CRS in meters.": "Estas coordenadas están en grados. Usa un CRS proyectado en metros.",
  "The boundary and the rasters use different coordinate systems.": "Los límites y los rásteres usan sistemas de coordenadas distintos.",
  "The orthomosaic and the DSM use different coordinate systems.": "El ortomosaico y el MDS usan sistemas de coordenadas distintos.",
  "The DTM coordinate system does not match the DSM.": "El sistema de coordenadas del MDT no coincide con el MDS.",
  "{n} plots sit outside the orthomosaic.": "{n} parcelas quedan fuera del ortomosaico.",
  "{n} plots sit outside the DSM.": "{n} parcelas quedan fuera del MDS.",
  "{n} plots sit outside the DTM.": "{n} parcelas quedan fuera del MDT.",
  "The row list is too long.": "La lista de hileras es demasiado larga.",
  "Rows should look like 1-4, 8.": "Las hileras deben verse como 1-4, 8.",
  "None of those rows are in this boundary.": "Esas hileras no están en estos límites.",
  "Resolution has to be greater than zero.": "La resolución tiene que ser mayor que cero.",
  "The plots do not cover any ground.": "Las parcelas no cubren terreno.",
  "The working grid is too large. Use a coarser resolution or a smaller area.": "La cuadrícula de trabajo es demasiado grande. Usa una resolución más gruesa o un área menor.",
  "Use a zipped shapefile, a GeoPackage, or a GeoJSON file.": "Usa un shapefile comprimido, un GeoPackage o un GeoJSON.",
  "No polygon was found in this file.": "No se encontró un polígono en este archivo.",
  "A plot is missing an id.": "A una parcela le falta el id.",
  "A plot has invalid geometry.": "Una parcela tiene geometría inválida.",
  "A plot ring is not closed.": "Un anillo de parcela no está cerrado.",
  "A plot ring crosses itself.": "Un anillo de parcela se cruza.",
  "A plot has zero area.": "Una parcela tiene área cero.",
  "Two plots share the same id.": "Dos parcelas comparten el mismo id.",
  "Could not reproject the GeoJSON to the orthomosaic coordinate system.": "No se pudo reproyectar el GeoJSON al sistema de coordenadas del ortomosaico.",
  "CHM, optional": "MDC, opcional",
  "Provided CHM": "MDC proporcionado",
  "RedEdge band": "Banda de borde rojo",
  "NIR band": "Banda NIR",
  "Not selected": "Sin seleccionar",
  "The run failed.": "La ejecución falló.",
  "This coordinate system cannot be shown on the map. Downloads keep the original coordinates.": "Este sistema de coordenadas no se puede mostrar en el mapa. Las descargas conservan las coordenadas originales.",
  ok: "ok",
  "low-contrast": "poco contraste",
  width: "ancho",
  "clamp-u": "tope a lo largo",
  "clamp-v": "tope a lo ancho",
  neighbor: "vecino",
  weak: "débil",
  skipped: "omitida",
  u_weak: "débil a lo largo",
  v_weak: "débil a lo ancho",
  u_clamped: "tope a lo largo",
  v_clamped: "tope a lo ancho",
  u_nb_outlier: "vecino a lo largo",
  v_nb_outlier: "vecino a lo ancho",
};

export function translate(localeId: Locale, text: string) {
  if (localeId === "es") return ES[text] ?? text;
  return text;
}

export function fill(localeId: Locale, template: string, values: Record<string, string | number>) {
  return translate(localeId, template).replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ""));
}
