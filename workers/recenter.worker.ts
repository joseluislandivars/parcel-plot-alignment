/// <reference lib="webworker" />
import { runParcel, type RunInput } from "@/lib/pipeline";

self.onmessage = async (event: MessageEvent<RunInput>) => {
  try {
    const result = await runParcel(event.data, (pct, label) => {
      self.postMessage({ type: "progress", pct, label });
    });
    const rgb = result.preview.rgb.slice();
    self.postMessage({ type: "result", result: { ...result, preview: { ...result.preview, rgb } } }, [rgb.buffer]);
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : "The run failed.",
    });
  }
};
