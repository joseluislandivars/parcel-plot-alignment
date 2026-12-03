/// <reference lib="webworker" />
import { fromBlob } from "geotiff";
import { stretchToBytes } from "@/lib/stretch";
self.onmessage = async (event: MessageEvent<{ file: File; bands: number[]; multi: boolean }>) => {
  try {
    const tiff = await fromBlob(event.data.file);
    const base = await tiff.getImage();
    const factor = Math.max(1, base.getWidth() / 1024, base.getHeight() / 1024);
    const width = Math.max(1, Math.ceil(base.getWidth() / factor));
    const height = Math.max(1, Math.ceil(base.getHeight() / factor));
    let image = base;
    for (let i = 1; i < await tiff.getImageCount(); i++) {
      const candidate = await tiff.getImage(i);
      if (candidate.getWidth() >= width && candidate.getHeight() >= height && candidate.getWidth() < image.getWidth()) image = candidate;
    }
    const planes = event.data.bands.map(() => new Float32Array(width * height));
    // Bounded output blocks avoid allocating the full source raster when there is no overview.
    const step = Math.max(8, Math.min(128, Math.floor(2048 / Math.max(image.getWidth() / width, image.getHeight() / height))));
    for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) {
      const w = Math.min(step, width - x), h = Math.min(step, height - y);
      const window: [number, number, number, number] = [Math.floor(x * image.getWidth() / width), Math.floor(y * image.getHeight() / height), Math.ceil((x + w) * image.getWidth() / width), Math.ceil((y + h) * image.getHeight() / height)];
      const data = await image.readRasters({ window, width: w, height: h, samples: event.data.bands, interleave: false });
      const channels = data as unknown as ArrayLike<number>[];
      for (let b = 0; b < planes.length; b++) for (let row = 0; row < h; row++) for (let col = 0; col < w; col++) planes[b][(y + row) * width + x + col] = channels[b][row * w + col];
    }
    const rgb = event.data.multi ? stretchToBytes(planes) : planes.map((p) => Uint8Array.from(p, (v) => Math.max(0, Math.min(255, Math.round(v)))));
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) { rgba[i * 4] = rgb[0][i]; rgba[i * 4 + 1] = rgb[1][i]; rgba[i * 4 + 2] = rgb[2][i]; rgba[i * 4 + 3] = 255; }
    self.postMessage({ width, height, rgba }, [rgba.buffer]);
  } catch (error) { self.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
};
