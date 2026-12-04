/// <reference lib="webworker" />
import { GridTooLargeError } from "@/lib/grid";
import { runChunk, type ChunkRequest } from "@/lib/chunk";

self.onmessage = async (event: MessageEvent<{ id: number; request: ChunkRequest }>) => {
  const { id, request } = event.data;
  try {
    const result = await runChunk(
      request,
      (label) => self.postMessage({ type: "phase", id, label }),
      (done) => self.postMessage({ type: "plot", id, done }),
    );
    self.postMessage({ type: "result", id, result });
  } catch (error) {
    self.postMessage({
      type: "error",
      id,
      message: error instanceof Error ? error.message : "The run failed.",
      code: error instanceof GridTooLargeError ? "grid" : undefined,
      resolution: error instanceof GridTooLargeError ? error.minimumResolution : undefined,
    });
  }
};
