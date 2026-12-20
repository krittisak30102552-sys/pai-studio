import { alignScriptToTranscript, type AlignScriptOptions } from "./script-alignment";

type AlignRequest = {
  type: "align";
  jobId: number;
  input: Omit<AlignScriptOptions, "signal">;
};

type WorkerScope = {
  onmessage: ((event: MessageEvent<AlignRequest>) => void) | null;
  postMessage(message: unknown): void;
};

const scope = self as unknown as WorkerScope;
let activeJobId = 0;

scope.onmessage = event => {
  const message = event.data;
  if (!message || message.type !== "align") return;

  activeJobId = message.jobId;
  const jobId = activeJobId;

  try {
    const result = alignScriptToTranscript(message.input);
    if (jobId !== activeJobId) return;
    scope.postMessage({
      type: "result",
      jobId,
      result,
    });
  } catch (cause) {
    if (jobId !== activeJobId) return;
    scope.postMessage({
      type: "error",
      jobId,
      message: cause instanceof Error ? cause.message : String(cause),
    });
  }
};
