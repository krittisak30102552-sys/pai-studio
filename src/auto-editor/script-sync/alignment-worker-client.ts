import type { AlignScriptOptions } from "./script-alignment";
import type { ScriptAlignmentResult } from "./types";

type AlignmentWorkerMessage =
  | { type: "result"; jobId: number; result: ScriptAlignmentResult }
  | { type: "error"; jobId: number; message: string };

let nextAlignmentJobId = 0;

function abortError(): Error {
  const error = new Error("การจับคู่ข้อความถูกยกเลิกแล้ว");
  error.name = "AbortError";
  return error;
}

/**
 * Run bounded sequence alignment off the React main thread. The worker is
 * terminated on cancellation so the synchronous DP loop cannot continue
 * blocking memory/CPU after the user leaves the analysis step.
 */
export function alignScriptInWorker(
  input: Omit<AlignScriptOptions, "signal">,
  signal?: AbortSignal,
): Promise<ScriptAlignmentResult> {
  if (signal?.aborted) return Promise.reject(abortError());

  return new Promise((resolve, reject) => {
    let worker: Worker;

    try {
      worker = new Worker(
        new URL("./alignment.worker.ts", import.meta.url),
        { type: "module" },
      );
    } catch (cause) {
      reject(cause instanceof Error ? cause : new Error(String(cause)));
      return;
    }

    const jobId = ++nextAlignmentJobId;
    let settled = false;

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };

    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };

    const onAbort = () => finish(() => reject(abortError()));

    worker.onmessage = (event: MessageEvent<AlignmentWorkerMessage>) => {
      const message = event.data;
      if (!message || message.jobId !== jobId) return;

      if (message.type === "result") {
        finish(() => resolve(message.result));
      } else {
        finish(() => reject(new Error(message.message)));
      }
    };

    worker.onerror = event => {
      finish(() => reject(new Error(event.message || "Alignment Worker failed")));
    };

    worker.onmessageerror = () => {
      finish(() => reject(new Error("ไม่สามารถอ่านผลจาก Alignment Worker ได้")));
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    if (signal?.aborted) {
      onAbort();
      return;
    }

    try {
      worker.postMessage({
        type: "align",
        jobId,
        input,
      });
    } catch (cause) {
      finish(() => reject(cause instanceof Error ? cause : new Error(String(cause))));
    }
  });
}
