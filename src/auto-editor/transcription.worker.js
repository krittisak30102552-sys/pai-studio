import {
  inspectTimestampEvidence,
  normalizeSegmentTimestamps,
  normalizeWordTimestamps,
} from "./timestamps";
import { APP_VERSION, BUILD_SHA } from "../build-info";

// ============================================================
// PAI STUDIO
// WHISPER TRANSCRIPTION WORKER
// Timestamp Compatibility Fix
// ============================================================

const TRANSFORMERS_CDN =
  "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";

const MODEL_ID =
  "onnx-community/whisper-tiny_timestamped";

const MODEL_REVISION = "main";
const TRANSFORMERS_VERSION = "4.3.2";
const CAPABILITY_CACHE = "pai-studio-whisper-capabilities-v1";

const PIPELINE_TASK = "automatic-speech-recognition";

const SAMPLE_RATE = 16000;

const PREFERRED_DTYPES = [
  "q8",
  "uint8",
  "fp32",
  "fp16",
  "q4",
];

let cachedModule = null;
let selectedDtype = null;
let activeJobId = 0;
let prepared = false;

const unsupportedWordModes = new Set();

// ============================================================
// BASIC UTILITIES
// ============================================================

function send(message) {
  self.postMessage(message);
}

function isActive(jobId) {
  return jobId === activeJobId;
}

function sendForJob(jobId, message) {
  if (isActive(jobId)) {
    send(message);
  }
}

function sendWorkerIdentity(jobId) {
  sendForJob(jobId, {
    type: "worker-ready",
    version: APP_VERSION,
    buildSha: BUILD_SHA,
    modelId: MODEL_ID,
    modelRevision: MODEL_REVISION,
  });
}

function getCapabilityCacheUrl(capabilityKey) {
  const encoded = encodeURIComponent(capabilityKey);
  return new URL(
    `/__pai_studio_capabilities__/${encoded}`,
    self.location.origin
  ).toString();
}

async function hasCachedWordTimestampFailure(capabilityKey) {
  if (unsupportedWordModes.has(capabilityKey)) return true;
  try {
    if (typeof caches === "undefined") return false;
    const cache = await caches.open(CAPABILITY_CACHE);
    return Boolean(await cache.match(getCapabilityCacheUrl(capabilityKey)));
  } catch {
    return false;
  }
}

async function cacheWordTimestampFailure(capabilityKey) {
  unsupportedWordModes.add(capabilityKey);
  try {
    if (typeof caches === "undefined") return;
    const cache = await caches.open(CAPABILITY_CACHE);
    await cache.put(
      getCapabilityCacheUrl(capabilityKey),
      new Response(JSON.stringify({
        wordTimestamps: false,
        modelId: MODEL_ID,
        revision: MODEL_REVISION,
        dtype: selectedDtype,
        transformersVersion: TRANSFORMERS_VERSION,
      }), { headers: { "Content-Type": "application/json" } })
    );
  } catch {
    // Keep the in-memory capability cache if CacheStorage is unavailable.
  }
}

function setStatus(jobId, message, detail) {
  sendForJob(jobId, {
    type: "status",
    message,
    detail,
  });
}

function getErrorMessage(error) {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error ?? "Unknown error");
}

function getElapsedSeconds(startTime) {
  return Number(
    ((performance.now() - startTime) / 1000).toFixed(2)
  );
}

// ============================================================
// LIBRARY LOADING
// ============================================================

async function loadLibrary() {
  if (!cachedModule) {
    cachedModule = await import(
      /* @vite-ignore */ TRANSFORMERS_CDN
    );
  }

  const { env } = cachedModule;

  env.useBrowserCache = true;
  env.allowLocalModels = false;

  if (env.backends?.onnx?.wasm) {
    env.backends.onnx.wasm.numThreads = 1;
  }

  return cachedModule;
}

// ============================================================
// ERROR DETECTION
// ============================================================

function isWordTimestampError(error) {
  const message = getErrorMessage(error).toLowerCase();

  return (
    message.includes("cross attentions") ||
    message.includes("cross-attentions") ||
    message.includes("cross_attentions") ||
    message.includes("output_attentions") ||
    message.includes("alignment_heads") ||
    message.includes("alignment heads")
  );
}

function isGPUError(error) {
  const message = getErrorMessage(error).toLowerCase();

  return (
    message.includes("webgpu") ||
    message.includes("gpu device") ||
    message.includes("gpu adapter") ||
    message.includes("gpuvalidationerror") ||
    message.includes("device lost") ||
    message.includes("device was lost") ||
    message.includes("shader module") ||
    message.includes("wgsl")
  );
}

function getThaiError(error) {
  const message = getErrorMessage(error);
  const lower = message.toLowerCase();

  if (isWordTimestampError(error)) {
    return (
      "โมเดล AI ไม่สามารถระบุเวลาระดับคำได้ " +
      "กรุณาตรวจสอบความเข้ากันได้ของโมเดล"
    );
  }

  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network error")
  ) {
    return (
      "ไม่สามารถเชื่อมต่อเพื่อดาวน์โหลดโมเดล AI ได้ " +
      "กรุณาตรวจสอบอินเทอร์เน็ตแล้วลองใหม่"
    );
  }

  if (
    lower.includes("404") ||
    lower.includes("not found") ||
    lower.includes("could not locate file")
  ) {
    return (
      "ไม่พบไฟล์โมเดล AI ที่จำเป็น " +
      "กรุณาตรวจสอบรุ่นโมเดลและไฟล์ ONNX"
    );
  }

  if (
    lower.includes("out of memory") ||
    lower.includes("memory allocation") ||
    lower.includes("bad_alloc")
  ) {
    return (
      "หน่วยความจำไม่เพียงพอสำหรับประมวลผล AI " +
      "กรุณาปิดแท็บหรือโปรแกรมที่ไม่จำเป็นแล้วลองใหม่"
    );
  }

  if (isGPUError(error)) {
    return (
      "ระบบประมวลผลกราฟิกไม่สามารถทำงานได้ " +
      "กรุณาลองวิเคราะห์ใหม่"
    );
  }

  if (/[\u0E00-\u0E7F]/u.test(message)) {
    return message;
  }

  return `เกิดข้อผิดพลาดในการประมวลผล AI: ${message}`;
}

function reportError(jobId, error) {
  if (!isActive(jobId)) return;

  console.error("[PAI AI] Processing error:", error);

  sendForJob(jobId, {
    type: "error",
    message: getThaiError(error),
    detail: getErrorMessage(error),
    modelId: MODEL_ID,
    dtype: selectedDtype,
    version: APP_VERSION,
    buildSha: BUILD_SHA,
  });
}

// ============================================================
// MODEL PREPARATION
// ============================================================

async function prepareModel(jobId) {
  prepared = false;
  selectedDtype = null;

  setStatus(
    jobId,
    "กำลังตรวจสอบโมเดล AI สำหรับจับเวลาเสียง..."
  );

  const { ModelRegistry } = await loadLibrary();

  if (!isActive(jobId)) return;

  if (!ModelRegistry) {
    throw new Error(
      "ไม่พบระบบตรวจสอบโมเดลใน Transformers.js"
    );
  }

  const registryOptions = { revision: MODEL_REVISION };
  const dtypes =
    await ModelRegistry.get_available_dtypes(MODEL_ID, registryOptions);

  if (!isActive(jobId)) return;

  if (!Array.isArray(dtypes) || dtypes.length === 0) {
    throw new Error(
      "ไม่พบไฟล์ ONNX ที่รองรับสำหรับโมเดลจับเวลาเสียง"
    );
  }

  const candidates = PREFERRED_DTYPES.filter(
    dtype => dtypes.includes(dtype)
  );

  if (candidates.length === 0) {
    throw new Error(
      "ไม่พบรูปแบบโมเดลที่รองรับในรายการที่กำหนด"
    );
  }

  let files = null;
  let lastError = null;

  for (const dtype of candidates) {
    if (!isActive(jobId)) return;

    try {
      const candidateFiles =
        await ModelRegistry.get_pipeline_files(
          PIPELINE_TASK,
          MODEL_ID,
          { dtype, revision: MODEL_REVISION }
        );

      if (!isActive(jobId)) return;

      const hasEncoder = Array.isArray(candidateFiles) &&
        candidateFiles.some(file => /encoder_model.*\.onnx$/i.test(file));
      const hasDecoder = Array.isArray(candidateFiles) &&
        candidateFiles.some(file => /decoder_model.*\.onnx$/i.test(file));

      if (
        Array.isArray(candidateFiles) &&
        candidateFiles.length > 0 &&
        hasEncoder &&
        hasDecoder
      ) {
        selectedDtype = dtype;
        files = candidateFiles;
        break;
      }
    } catch (error) {
      lastError = error;

      console.warn(
        "[PAI AI] ไม่สามารถเตรียม dtype:",
        dtype,
        getErrorMessage(error)
      );
    }
  }

  if (!selectedDtype || !files) {
    throw (
      lastError ||
      new Error(
        "ไม่สามารถเตรียมไฟล์โมเดลจับเวลาเสียงได้"
      )
    );
  }

  setStatus(
    jobId,
    "กำลังตรวจสอบขนาดและแคชของโมเดล AI..."
  );

  const metadata = await Promise.all(
    files.map(async file => {
      try {
        return await ModelRegistry.get_file_metadata(
          MODEL_ID,
          file,
          { revision: MODEL_REVISION }
        );
      } catch {
        return null;
      }
    })
  );

  if (!isActive(jobId)) return;

  const sizeKnown = metadata.every(
    item =>
      item !== null &&
      Number.isFinite(Number(item.size)) &&
      Number(item.size) > 0
  );

  const totalBytes = sizeKnown
    ? metadata.reduce(
        (sum, item) => sum + Number(item.size),
        0
      )
    : 0;

  let cached = false;

  try {
    cached = Boolean(
      await ModelRegistry.is_pipeline_cached(
        PIPELINE_TASK,
        MODEL_ID,
        { dtype: selectedDtype, revision: MODEL_REVISION }
      )
    );
  } catch (error) {
    console.warn(
      "[PAI AI] ตรวจสอบแคชไม่สำเร็จ:",
      getErrorMessage(error)
    );
  }

  if (!isActive(jobId)) return;

  prepared = true;

  console.info("[PAI AI] Model prepared:", {
    modelId: MODEL_ID,
    dtype: selectedDtype,
    availableDtypes: dtypes,
    totalBytes,
    sizeKnown,
    cached,
    files,
  });

  sendForJob(jobId, {
    type: "prepared",
    modelId: MODEL_ID,
    modelRevision: MODEL_REVISION,
    dtype: selectedDtype,
    totalBytes,
    sizeKnown,
    cached,
    dtypes,
    version: APP_VERSION,
    buildSha: BUILD_SHA,
  });
}

// ============================================================
// MODEL DOWNLOAD PROGRESS
// ============================================================

function createProgressCallback(jobId) {
  return info => {
    if (!isActive(jobId)) return;

    sendForJob(jobId, {
      type: "model-progress",

      status: info?.status || "progress",

      progress: Number.isFinite(info?.progress)
        ? info.progress
        : undefined,

      file: info?.file || info?.name || "",

      loaded: Number.isFinite(info?.loaded)
        ? info.loaded
        : undefined,

      total: Number.isFinite(info?.total)
        ? info.total
        : undefined,
    });
  };
}

// ============================================================
// WEBGPU SUPPORT
// ============================================================

async function supportsWebGPU() {
  try {
    if (
      typeof navigator === "undefined" ||
      !navigator.gpu ||
      typeof navigator.gpu.requestAdapter !== "function"
    ) {
      return false;
    }

    const adapter =
      await navigator.gpu.requestAdapter();

    return Boolean(adapter);
  } catch (error) {
    console.warn(
      "[PAI AI] WebGPU detection failed:",
      getErrorMessage(error)
    );

    return false;
  }
}

// ============================================================
// PIPELINE CREATION
// ============================================================

async function createTranscriber(jobId, device) {
  const { pipeline } = await loadLibrary();

  if (!isActive(jobId)) return null;

  const deviceName =
    device === "webgpu" ? "WebGPU" : "WASM CPU";

  setStatus(
    jobId,
    `กำลังเตรียม Whisper Timestamped บน ${deviceName}...`
  );

  const startTime = performance.now();

  const transcriber = await pipeline(
    PIPELINE_TASK,
    MODEL_ID,
    {
      dtype: selectedDtype,
      device,
      progress_callback: createProgressCallback(jobId),
      revision: MODEL_REVISION,
    }
  );

  if (!isActive(jobId)) {
    await disposeTranscriber(transcriber);
    return null;
  }

  console.info("[PAI AI] Pipeline ready:", {
    modelId: MODEL_ID,
    dtype: selectedDtype,
    requestedDevice: device,
    loadingSeconds: getElapsedSeconds(startTime),
  });

  sendForJob(jobId, {
    type: "runtime",
    device,
    modelId: MODEL_ID,
    dtype: selectedDtype,
    modelLoadingSeconds: getElapsedSeconds(startTime),
    version: APP_VERSION,
    buildSha: BUILD_SHA,
  });

  return transcriber;
}

async function disposeTranscriber(transcriber) {
  if (
    transcriber &&
    typeof transcriber.dispose === "function"
  ) {
    try {
      await transcriber.dispose();
    } catch (error) {
      console.warn(
        "[PAI AI] Pipeline cleanup failed:",
        getErrorMessage(error)
      );
    }
  }
}

// ============================================================
// TIMESTAMP NORMALIZATION
// ============================================================

function normalizeOutput(output, audioDuration, timingMode) {
  const chunks = Array.isArray(output?.chunks) ? output.chunks : [];
  const rawItems = chunks.map(chunk => ({
    text: String(chunk?.text ?? ""),
    start: Array.isArray(chunk?.timestamp) ? chunk.timestamp[0] : null,
    end: Array.isArray(chunk?.timestamp) ? chunk.timestamp[1] : null,
  }));
  const text = String(output?.text ?? "").trim() ||
    rawItems.map(item => item.text).join("").trim();
  const evidence = inspectTimestampEvidence(rawItems, audioDuration);

  if (!evidence.reliable) {
    return {
      text,
      items: [],
      repaired: 0,
      dropped: evidence.nonEmptyCount,
      originalChunkCount: chunks.length,
      evidence,
    };
  }

  if (timingMode === "word") {
    const normalized = normalizeWordTimestamps(rawItems, audioDuration);
    return {
      text,
      items: normalized.words,
      repaired: normalized.repaired,
      dropped: normalized.dropped,
      originalChunkCount: chunks.length,
      evidence,
    };
  }

  const normalized = normalizeSegmentTimestamps(rawItems, audioDuration);
  return {
    text,
    items: normalized.segments,
    repaired: normalized.repaired,
    dropped: normalized.dropped,
    originalChunkCount: chunks.length,
    evidence,
  };
}

// ============================================================
// WHISPER INFERENCE
// ============================================================

function getInferenceOptions(timestampMode) {
  return {
    language: "thai",
    task: "transcribe",

    return_timestamps:
      timestampMode === "word" ? "word" : true,

    chunk_length_s: 30,
    stride_length_s: 5,
  };
}

async function transcribeAudio(
  jobId,
  transcriber,
  audio,
  device
) {
  const audioDuration = audio.length / SAMPLE_RATE;

  const capabilityKey =
    `${MODEL_ID}@${MODEL_REVISION}:${selectedDtype}:${TRANSFORMERS_VERSION}:${device}`;

  let fallbackReason = null;
  let wordTranscript = "";
  const knownUnsupported = await hasCachedWordTimestampFailure(capabilityKey);
  if (!isActive(jobId)) return null;

  // ----------------------------------------------------------
  // PRIMARY: WORD-LEVEL TIMESTAMPS
  // ----------------------------------------------------------

  if (!knownUnsupported) {
    setStatus(
      jobId,
      "โมเดลพร้อมแล้ว กำลังถอดเสียงภาษาไทยและจับเวลาระดับคำ..."
    );

    try {
      const startTime = performance.now();

      const output = await transcriber(
        audio,
        getInferenceOptions("word")
      );

      if (!isActive(jobId)) return null;

      const normalized = normalizeOutput(
        output,
        audioDuration,
        "word"
      );
      wordTranscript = normalized.text;

      console.info("[PAI AI] Word inference completed:", {
        seconds: getElapsedSeconds(startTime),
        audioDuration,
        wordCount: normalized.items.length,
        originalChunks: normalized.originalChunkCount,
        repaired: normalized.repaired,
        dropped: normalized.dropped,
      });

      if (
        normalized.text &&
        normalized.items.length > 0 &&
        normalized.evidence.reliable
      ) {
        return {
          text: normalized.text,
          words: normalized.items,
          segments: [],
          timingMode: "word",
          timingWarnings: normalized.repaired,
          droppedWords: normalized.dropped,
        };
      }

      if (!normalized.text) {
        throw new Error(
          "AI ไม่พบข้อความจากเสียงพากย์ กรุณาตรวจสอบไฟล์เสียง"
        );
      }

      fallbackReason =
        "AI ถอดข้อความได้ แต่หลักฐานเวลาในระดับคำไม่เพียงพอ";
      await cacheWordTimestampFailure(capabilityKey);
    } catch (error) {
      if (!isActive(jobId)) return null;

      if (!isWordTimestampError(error)) {
        throw error;
      }

      fallbackReason = getErrorMessage(error);

      await cacheWordTimestampFailure(capabilityKey);

      console.warn(
        "[PAI AI] Word timestamps unavailable:",
        fallbackReason
      );
    }
  } else {
    fallbackReason =
      "โมเดลและระบบประมวลผลชุดนี้ไม่รองรับเวลาระดับคำ";
  }

  // ----------------------------------------------------------
  // FALLBACK: SEGMENT-LEVEL TIMESTAMPS
  // ----------------------------------------------------------

  if (!isActive(jobId)) return null;

  setStatus(
    jobId,
    "กำลังลองจับเวลาระดับช่วงเสียงด้วยวิธีสำรอง..."
  );

  const segmentStartTime = performance.now();

  let segmentOutput;
  try {
    segmentOutput = await transcriber(
      audio,
      getInferenceOptions("segment")
    );
  } catch (error) {
    if (!isActive(jobId)) return null;
    if (wordTranscript) {
      sendForJob(jobId, {
        type: "partial-transcript",
        text: wordTranscript,
        timingMode: "unavailable",
        modelId: MODEL_ID,
        dtype: selectedDtype,
        device,
        version: APP_VERSION,
        buildSha: BUILD_SHA,
        detail: getErrorMessage(error),
      });
      throw new Error(
        "AI ถอดข้อความได้ แต่การจับเวลาระดับช่วงเสียงไม่สำเร็จ ข้อความที่ถอดได้ยังคงอยู่"
      );
    }
    throw error;
  }

  if (!isActive(jobId)) return null;

  const normalizedSegments = normalizeOutput(
    segmentOutput,
    audioDuration,
    "segment"
  );

  console.info("[PAI AI] Segment inference completed:", {
    seconds: getElapsedSeconds(segmentStartTime),
    audioDuration,
    segmentCount: normalizedSegments.items.length,
    repaired: normalizedSegments.repaired,
    dropped: normalizedSegments.dropped,
  });

  if (
    normalizedSegments.text &&
    normalizedSegments.items.length > 0 &&
    normalizedSegments.evidence.reliable
  ) {
    return {
      text: normalizedSegments.text,
      words: [],
      segments: normalizedSegments.items,
      timingMode: "segment",
      timingWarnings: normalizedSegments.repaired,
      droppedWords: normalizedSegments.dropped,
      fallbackReason,
    };
  }

  if (normalizedSegments.text) {
    sendForJob(jobId, {
      type: "partial-transcript",
      text: normalizedSegments.text,
      timingMode: "unavailable",
    });

    throw new Error(
      "AI ถอดข้อความได้ แต่ไม่สามารถระบุเวลาคำพูดได้อย่างน่าเชื่อถือ"
    );
  }

  throw new Error(
    "ไม่พบข้อความหรือช่วงเวลาจากเสียงพากย์ กรุณาตรวจสอบไฟล์เสียง"
  );
}

// ============================================================
// MAIN PROCESSING
// ============================================================

async function processTranscription(jobId, message) {
  if (!prepared || !selectedDtype) {
    throw new Error(
      "ยังไม่ได้เตรียมโมเดล AI กรุณาเริ่มขั้นตอนเตรียมโมเดลก่อน"
    );
  }

  const audio = message.audio;

  if (
    !(audio instanceof Float32Array) ||
    audio.length === 0
  ) {
    throw new Error(
      "ไม่พบข้อมูลเสียงที่สามารถนำไปวิเคราะห์ได้"
    );
  }

  const totalStartTime = performance.now();

  const audioDuration = audio.length / SAMPLE_RATE;

  console.info("[PAI AI] Starting transcription:", {
    modelId: MODEL_ID,
    dtype: selectedDtype,
    audioDuration,
    sampleRate: SAMPLE_RATE,
  });

  let transcriber = null;
  let device = "wasm";

  try {
    const canUseWebGPU = await supportsWebGPU();

    if (!isActive(jobId)) return;

    // --------------------------------------------------------
    // TRY WEBGPU
    // --------------------------------------------------------

    if (canUseWebGPU) {
      try {
        transcriber = await createTranscriber(
          jobId,
          "webgpu"
        );

        device = "webgpu";
      } catch (error) {
        if (!isActive(jobId)) return;

        console.warn(
          "[PAI AI] WebGPU initialization failed:",
          getErrorMessage(error)
        );

        setStatus(
          jobId,
          "ไม่สามารถเตรียม WebGPU ได้ กำลังเปลี่ยนเป็น CPU...",
          getErrorMessage(error)
        );

        transcriber = null;
      }
    }

    if (!isActive(jobId)) return;

    // --------------------------------------------------------
    // FALLBACK TO WASM
    // --------------------------------------------------------

    if (!transcriber) {
      device = "wasm";

      transcriber = await createTranscriber(
        jobId,
        "wasm"
      );
    }

    if (!isActive(jobId) || !transcriber) return;

    let result;

    try {
      result = await transcribeAudio(
        jobId,
        transcriber,
        audio,
        device
      );
    } catch (error) {
      if (!isActive(jobId)) return;

      // Retry on CPU only for GPU-related runtime errors.

      if (
        device !== "webgpu" ||
        !isGPUError(error) ||
        isWordTimestampError(error)
      ) {
        throw error;
      }

      console.warn(
        "[PAI AI] WebGPU inference failed:",
        getErrorMessage(error)
      );

      setStatus(
        jobId,
        "WebGPU ประมวลผลไม่สำเร็จ กำลังลองใช้ CPU..."
      );

      await disposeTranscriber(transcriber);

      transcriber = null;

      if (!isActive(jobId)) return;

      device = "wasm";

      transcriber = await createTranscriber(
        jobId,
        "wasm"
      );

      if (!isActive(jobId) || !transcriber) return;

      result = await transcribeAudio(
        jobId,
        transcriber,
        audio,
        device
      );
    }

    if (!isActive(jobId) || !result) return;

    const totalSeconds =
      getElapsedSeconds(totalStartTime);

    console.info("[PAI AI] Processing completed:", {
      modelId: MODEL_ID,
      dtype: selectedDtype,
      device,
      timingMode: result.timingMode,
      wordCount: result.words.length,
      segmentCount: result.segments.length,
      audioDuration,
      processingSeconds: totalSeconds,
    });

    // --------------------------------------------------------
    // SEGMENT FALLBACK
    //
    // Keep segments separate from words.
    // AutoEditor must explicitly support this result.
    // --------------------------------------------------------

    if (result.timingMode === "segment") {
      sendForJob(jobId, {
        type: "segment-transcribed",
        text: result.text,
        words: [],
        segments: result.segments,
        timingMode: "segment",
        timingWarnings: result.timingWarnings,
        droppedWords: result.droppedWords,
        fallbackReason: result.fallbackReason,
        modelId: MODEL_ID,
        modelRevision: MODEL_REVISION,
        dtype: selectedDtype,
        device,
        processingSeconds: totalSeconds,
        version: APP_VERSION,
        buildSha: BUILD_SHA,
      });
      return;
    }

    // --------------------------------------------------------
    // SUCCESS: WORD TIMESTAMPS
    // --------------------------------------------------------

    setStatus(
      jobId,
      "ถอดเสียงภาษาไทยสำเร็จ กำลังจัดกลุ่มข้อความ..."
    );

    sendForJob(jobId, {
      type: "transcribed",
      text: result.text,
      words: result.words,
      segments: [],
      timingMode: result.timingMode,
      timingWarnings: result.timingWarnings,
      droppedWords: result.droppedWords,
      modelId: MODEL_ID,
      dtype: selectedDtype,
      device,
      processingSeconds: totalSeconds,
      modelId: MODEL_ID,
      modelRevision: MODEL_REVISION,
      dtype: selectedDtype,
      device,
      version: APP_VERSION,
      buildSha: BUILD_SHA,
    });
  } finally {
    await disposeTranscriber(transcriber);
  }
}

// ============================================================
// WORKER MESSAGE HANDLER
// ============================================================

self.onmessage = async event => {
  const message = event.data;

  if (!message || !message.type) return;

  if (message.type === "cancel") {
    activeJobId += 1;

    console.info("[PAI AI] Job canceled");

    return;
  }

  if (
    message.type !== "prepare" &&
    message.type !== "transcribe"
  ) {
    return;
  }

  const jobId = ++activeJobId;

  try {
    if (message.type === "prepare") {
      sendWorkerIdentity(jobId);
      await prepareModel(jobId);
      return;
    }

    if (message.type === "transcribe") {
      await processTranscription(jobId, message);
    }
  } catch (error) {
    reportError(jobId, error);
  }
};
