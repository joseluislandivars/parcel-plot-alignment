import { beforeEach, expect, it, vi } from "vitest";
import { GridTooLargeError } from "@/lib/grid";

const { runParcel } = vi.hoisted(() => ({ runParcel: vi.fn() }));
vi.mock("@/lib/pipeline", () => ({ runParcel }));
const send = vi.fn();
vi.stubGlobal("self", { postMessage: send });
await import("@/workers/recenter.worker");
const worker = self as unknown as { onmessage: (event: { data: unknown }) => Promise<void> };

beforeEach(() => { send.mockClear(); runParcel.mockReset(); });

it("retries the size failure once at the supplied resolution", async () => {
  runParcel.mockRejectedValueOnce(new GridTooLargeError(0.13)).mockResolvedValueOnce({ preview: { rgb: new Uint8Array([1, 2, 3]) } });
  await worker.onmessage({ data: { params: { res: 0.0035 } } });
  expect(runParcel).toHaveBeenCalledTimes(2);
  expect(runParcel.mock.calls[1][0].params.res).toBe(0.13);
  expect(send).toHaveBeenCalledWith({ type: "resolution", resolution: 0.13 });
  expect(send.mock.calls.at(-1)?.[0].type).toBe("result");
});

it("reports the existing message if the retry is still too large", async () => {
  runParcel.mockRejectedValue(new GridTooLargeError(0.13));
  await worker.onmessage({ data: { params: { res: 0.0035 } } });
  expect(runParcel).toHaveBeenCalledTimes(2);
  expect(send.mock.calls.at(-1)?.[0]).toEqual({ type: "error", message: "The working grid is too large. Use a coarser resolution or a smaller area." });
});
