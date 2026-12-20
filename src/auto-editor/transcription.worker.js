const TRANSFORMERS_CDN = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";
const MODEL_ID = "onnx-community/whisper-tiny";
let canceled = false;
let cachedModule = null;
let selectedDtype = "q8";

async function loadLibrary() {
  if (!cachedModule) {
    cachedModule = await import(/* @vite-ignore */ TRANSFORMERS_CDN);
  }
  return cachedModule;
}

function send(message) {
  self.postMessage(message);
}

self.onmessage = async event => {
  const message = event.data;
  if (!message || !message.type) return;

  if (message.type === "cancel") {
    canceled = true;
    return;
  }

  if (message.type === "prepare") {
    canceled = false;
    try {
      send({ type: "status", message: "กำลังตรวจสอบไฟล์โมเดลและขนาดดาวน์โหลด..." });
      const { ModelRegistry, env } = await loadLibrary();
      env.useBrowserCache = true;
      env.allowLocalModels = false;
      const dtypes = await ModelRegistry.get_available_dtypes(MODEL_ID);
      const preferredDtypes = ["q4", "q8", "fp16", "fp32"];
      selectedDtype = preferredDtypes.find(dtype => dtypes.includes(dtype)) || dtypes[0];
      if (!selectedDtype) throw new Error("โมเดลนี้ไม่มีไฟล์ ONNX quantization ที่รองรับใน Transformers.js");
      const options = { dtype: selectedDtype };
      const files = await ModelRegistry.get_pipeline_files("automatic-speech-recognition", MODEL_ID, options);
      const metadata = await Promise.all(files.map(async file => {
        try {
          return await ModelRegistry.get_file_metadata(MODEL_ID, file);
        } catch {
          return null;
        }
      }));
      const totalBytes = metadata.reduce((sum, item) => sum + (Number(item?.size) || 0), 0);
      const cached = await ModelRegistry.is_pipeline_cached("automatic-speech-recognition", MODEL_ID, options);
      if (!canceled) send({
        type: "prepared",
        modelId: MODEL_ID,
        dtype: selectedDtype,
        totalBytes,
        cached,
        dtypes,
      });
    } catch (error) {
      send({ type: "error", message: error instanceof Error ? error.message : "ตรวจสอบโมเดลไม่สำเร็จ" });
    }
    return;
  }

  if (message.type === "transcribe") {
    canceled = false;
    try {
      const { pipeline, env } = await loadLibrary();
      env.useBrowserCache = true;
      env.allowLocalModels = false;
      if (env.backends?.onnx?.wasm) env.backends.onnx.wasm.numThreads = 1;

      const progress_callback = info => {
        if (canceled) return;
        send({
          type: "model-progress",
          status: info?.status || "progress",
          progress: Number.isFinite(info?.progress) ? info.progress : undefined,
          file: info?.file || info?.name || "",
          loaded: Number.isFinite(info?.loaded) ? info.loaded : undefined,
          total: Number.isFinite(info?.total) ? info.total : undefined,
        });
      };

      let transcriber;
      const canUseWebGPU = typeof navigator !== "undefined" && "gpu" in navigator;
      if (canUseWebGPU) {
        try {
          send({ type: "status", message: "กำลังเตรียม Whisper บน WebGPU..." });
          transcriber = await pipeline("automatic-speech-recognition", MODEL_ID, {
            dtype: selectedDtype,
            device: "webgpu",
            progress_callback,
          });
          send({ type: "runtime", device: "webgpu" });
        } catch (webgpuError) {
          if (canceled) return;
          send({
            type: "status",
            message: "WebGPU ใช้ไม่ได้บนอุปกรณ์นี้ กำลังเปลี่ยนเป็น WASM CPU...",
            detail: webgpuError instanceof Error ? webgpuError.message : String(webgpuError),
          });
        }
      }

      if (!transcriber) {
        transcriber = await pipeline("automatic-speech-recognition", MODEL_ID, {
          dtype: selectedDtype,
          progress_callback,
        });
        send({ type: "runtime", device: "wasm" });
      }

      if (canceled) return;
      send({ type: "status", message: "โมเดลพร้อมแล้ว กำลังถอดเสียงภาษาไทย..." });
      const output = await transcriber(message.audio, {
        language: "thai",
        task: "transcribe",
        return_timestamps: "word",
        chunk_length_s: 30,
        stride_length_s: 5,
      });
      if (canceled) return;

      const chunks = Array.isArray(output?.chunks) ? output.chunks : [];
      const audioDuration = message.audio.length / 16000;
      const rawWords = chunks.map(chunk => ({
        text: String(chunk?.text || ""),
        start: Array.isArray(chunk?.timestamp) ? Number(chunk.timestamp[0]) : NaN,
        end: Array.isArray(chunk?.timestamp) ? Number(chunk.timestamp[1]) : NaN,
      }));
      const words = rawWords.map((word, index) => {
        const nextStart = rawWords.slice(index + 1).find(item => Number.isFinite(item.start))?.start;
        const resolvedEnd = Number.isFinite(word.end) ? word.end : Number.isFinite(nextStart) ? nextStart : audioDuration;
        return { ...word, end: Math.min(audioDuration, resolvedEnd) };
      }).filter(word =>
        word.text.trim() &&
        Number.isFinite(word.start) &&
        Number.isFinite(word.end) &&
        word.end > word.start
      ).sort((a, b) => a.start - b.start);
      send({
        type: "transcribed",
        text: String(output?.text || ""),
        words,
      });
    } catch (error) {
      if (!canceled) send({ type: "error", message: error instanceof Error ? error.message : "ถอดเสียงไม่สำเร็จ" });
    }
  }
};
