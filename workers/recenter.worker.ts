/// <reference lib="webworker" />
import { GridTooLargeError } from "@/lib/grid";
import { runParcel, type RunInput } from "@/lib/pipeline";

self.onmessage = async (event: MessageEvent<RunInput>) => {
  try {
    const progress = (pct: number, label: string) => self.postMessage({ type: "progress", pct, label });
    let result;
    try {
      result = await runParcel(event.data, progress);
    } catch (error) {
      if (!(error instanceof GridTooLargeError)) throw error;
      const resolution = error.minimumResolution;
      self.postMessage({ type: "resolution", resolution });
      result = await runParcel({ ...event.data, params: { ...event.data.params, res: resolution } }, progress);
    }
    const rgb = result.preview.rgb.slice();
    self.postMessage({ type: "result", result: { ...result, preview: { ...result.preview, rgb } } }, [rgb.buffer]);
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : "The run failed.",
    });
  }
};
