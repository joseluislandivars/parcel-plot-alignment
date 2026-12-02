import { copyFileSync, mkdirSync } from "node:fs";

mkdirSync("public", { recursive: true });
copyFileSync("node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs", "public/maplibre-gl-worker.mjs");
copyFileSync("node_modules/sql.js/dist/sql-wasm.wasm", "public/sql-wasm.wasm");
