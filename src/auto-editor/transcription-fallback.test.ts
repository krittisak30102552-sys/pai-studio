import { describe, expect, it } from "vitest"
import {
  createPartialTranscriptMessage,
  createTranscriptionSuccessMessage,
  isWordTimestampCompatibilityError,
  shouldCacheWordTimestampFailure,
} from "./transcription-fallback"

const metadata = {
  modelId: "onnx-community/whisper-tiny_timestamped",
  modelRevision: "517244293732ee2d58139af5814231b7e6830a0d",
  dtype: "q8",
  device: "wasm",
  processingSeconds: 2.4,
  audioDuration: 6,
  sampleRate: 16000,
  version: "1.3.1",
  buildSha: "0123456789abcdef0123456789abcdef01234567",
}

describe("Whisper timestamp fallback classification", () => {
  it("recognizes the cross-attention production error", () => {
    expect(isWordTimestampCompatibilityError(
      "Model outputs must contain cross attentions to extract timestamps."
    )).toBe(true)
  })

  it("recognizes output_attentions and alignment-head compatibility errors", () => {
    expect(isWordTimestampCompatibilityError(
      "output_attentions is not available"
    )).toBe(true)
    expect(isWordTimestampCompatibilityError(
      "generation config has no alignment_heads"
    )).toBe(true)
  })

  it("does not turn network errors into timestamp compatibility failures", () => {
    expect(isWordTimestampCompatibilityError(new Error("Failed to fetch"))).toBe(false)
    expect(shouldCacheWordTimestampFailure({
      error: new Error("NetworkError when attempting to fetch resource"),
    })).toBe(false)
  })

  it("does not cache memory errors or cancellation", () => {
    expect(shouldCacheWordTimestampFailure({
      error: new Error("Out of memory"),
    })).toBe(false)
    expect(shouldCacheWordTimestampFailure({
      error: new Error("Model outputs must contain cross attentions"),
      cancelled: true,
    })).toBe(false)
  })

  it("caches a transcript with non-empty chunks but no reliable timestamps", () => {
    expect(shouldCacheWordTimestampFailure({
      normalized: {
        text: "ทดสอบภาษาไทย",
        originalChunkCount: 2,
        evidence: { nonEmptyCount: 2, validPairs: 0, reliable: false },
      },
    })).toBe(true)
  })

  it("does not cache silent audio, empty transcripts or missing chunks", () => {
    expect(shouldCacheWordTimestampFailure({
      normalized: {
        text: "",
        originalChunkCount: 0,
        evidence: { nonEmptyCount: 0, validPairs: 0, reliable: false },
      },
    })).toBe(false)
    expect(shouldCacheWordTimestampFailure({
      normalized: {
        text: "คำพูด",
        originalChunkCount: 0,
        evidence: { nonEmptyCount: 0, validPairs: 0, reliable: false },
      },
    })).toBe(false)
  })

  it("does not cache a fully reliable Word-level result", () => {
    expect(shouldCacheWordTimestampFailure({
      normalized: {
        text: "คำพูด",
        originalChunkCount: 1,
        evidence: { nonEmptyCount: 1, validPairs: 1, reliable: true },
      },
    })).toBe(false)
  })
})

describe("transcript-only terminal result", () => {
  it("preserves a real transcript without claiming timing or emitting an error field", () => {
    const result = createPartialTranscriptMessage("ข้อความจริงจาก ASR", metadata, "No reliable timing evidence")
    if (result.type !== "partial-transcript") {
      throw new Error("Expected a partial-transcript terminal event")
    }
    expect(result.text).toBe("ข้อความจริงจาก ASR")
    expect(result.timingMode).toBe("unavailable")
    expect(result).not.toHaveProperty("error")
    expect(result).not.toHaveProperty("words")
    expect(result).not.toHaveProperty("segments")
  })
})

describe("single terminal success event", () => {
  it("emits a transcript-only terminal event when timing evidence is unavailable", () => {
    const result = createTranscriptionSuccessMessage({
      text: "ข้อความจาก ASR",
      words: [],
      segments: [],
      timingMode: "unavailable",
      fallbackReason: "No reliable timestamp evidence",
    }, metadata)
    if (result.type !== "partial-transcript") {
      throw new Error("Expected a partial-transcript terminal event")
    }
    expect(result.text).toBe("ข้อความจาก ASR")
    expect(result.timingMode).toBe("unavailable")
    expect(result).not.toHaveProperty("error")
    expect(result).not.toHaveProperty("words")
    expect(result).not.toHaveProperty("segments")
  })

  it("emits a single Segment success shape without converting segments into words", () => {
    const result = createTranscriptionSuccessMessage({
      text: "ประโยคภาษาไทย",
      words: [],
      segments: [{ text: "ประโยคภาษาไทย", start: 0.2, end: 3.7 }],
      timingMode: "segment",
      fallbackReason: "cross attention unavailable",
    }, metadata)

    if (result.type !== "segment-transcribed") {
      throw new Error("Expected a segment-transcribed terminal event")
    }
    expect(result.words).toEqual([])
    expect(result.segments).toHaveLength(1)
    expect(result.timingMode).toBe("segment")
    expect(result).not.toHaveProperty("error")
  })

  it("emits a Word success shape only for a Word result", () => {
    const result = createTranscriptionSuccessMessage({
      text: "สวัสดีครับ",
      words: [{ text: "สวัสดี", start: 0, end: 0.5 }],
      segments: [],
      timingMode: "word",
    }, metadata)

    if (result.type !== "transcribed") {
      throw new Error("Expected a transcribed terminal event")
    }
    expect(result.words).toHaveLength(1)
    expect(result.segments).toEqual([])
    expect(result.timingMode).toBe("word")
  })
})
