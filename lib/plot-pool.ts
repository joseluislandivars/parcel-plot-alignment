import { GridTooLargeError } from "@/lib/grid";

/** Leave one core for the UI, and never start more than four plot workers. */
export function plotWorkerCount() {
  const cores = typeof navigator !== "undefined" && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
  return Math.max(1, Math.min(4, cores - 1));
}

const PHASES = [
  "Opening the files",
  "Checking the layers",
  "Reading the orthomosaic",
  "Reading the DSM",
  "Reading the DTM",
  "Building canopy height",
  "Building the plant feature",
  "Fitting each row",
  "Fitting plot edges",
  "Done",
];

export type PlotJob<T> = {
  request: T;
  plots: number;
};

type WorkerResult = { type: "result"; id: number; result: unknown };
type WorkerPhase = { type: "phase"; id: number; label: string };
type WorkerPlot = { type: "plot"; id: number; done: number };
type WorkerFailure = { type: "error"; id: number; message: string; code?: string; resolution?: number };

export async function mapPlotJobs<T, R>(options: {
  jobs: PlotJob<T>[];
  run: (request: T, onPhase: (label: string) => void, onPlot: (done: number) => void) => Promise<R>;
  createWorker: (() => Worker) | null;
  onProgress?: (pct: number, label: string) => void;
}): Promise<R[]> {
  const total = options.jobs.reduce((sum, job) => sum + job.plots, 0) || 1;
  const done = options.jobs.map(() => 0);
  let phase = "Reading the orthomosaic";
  const emit = (label?: string) => {
    if (label && PHASES.indexOf(label) >= PHASES.indexOf(phase)) phase = label;
    const finished = done.reduce((sum, value) => sum + value, 0);
    options.onProgress?.(28 + (64 * finished) / total, phase);
  };
  const count = Math.min(plotWorkerCount(), options.jobs.length);
  if (!options.createWorker || typeof Worker === "undefined" || count <= 1) {
    const results: R[] = [];
    for (let index = 0; index < options.jobs.length; index++) {
      const job = options.jobs[index];
      results.push(await options.run(job.request, (label) => emit(label), (value) => {
        done[index] = value;
        emit();
      }));
      done[index] = job.plots;
      emit();
    }
    return results;
  }
  let workers: Worker[] = [];
  try {
    workers = Array.from({ length: count }, () => options.createWorker!());
  } catch {
    return mapPlotJobs({ ...options, createWorker: null });
  }
  const results = new Array<R>(options.jobs.length);
  const queue = options.jobs.map((job, index) => ({ job, index }));
  try {
    await Promise.all(workers.map(async (worker) => {
      while (queue.length) {
        const next = queue.shift();
        if (!next) break;
        const result = await runOnWorker<T, R>(worker, next.index, next.job.request, (label) => emit(label), (value) => {
          done[next.index] = value;
          emit();
        });
        results[next.index] = result;
        done[next.index] = next.job.plots;
        emit();
      }
    }));
  } catch (error) {
    if (results.every((item) => item === undefined)) return mapPlotJobs({ ...options, createWorker: null });
    throw error;
  } finally {
    for (const worker of workers) worker.terminate();
  }
  return results;
}

function runOnWorker<T, R>(worker: Worker, id: number, request: T, onPhase: (label: string) => void, onPlot: (done: number) => void) {
  return new Promise<R>((resolve, reject) => {
    const onMessage = (event: MessageEvent<WorkerResult | WorkerPhase | WorkerPlot | WorkerFailure>) => {
      if (event.data.id !== id) return;
      if (event.data.type === "phase") onPhase(event.data.label);
      else if (event.data.type === "plot") onPlot(event.data.done);
      else if (event.data.type === "result") {
        cleanup();
        resolve(event.data.result as R);
      } else if (event.data.type === "error") {
        cleanup();
        reject(event.data.code === "grid" ? new GridTooLargeError(event.data.resolution ?? 0) : new Error(event.data.message));
      }
    };
    const onError = () => {
      cleanup();
      reject(new Error("The run failed."));
    };
    const cleanup = () => {
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
    };
    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    worker.postMessage({ id, request });
  });
}
