export interface TimestampEvidenceLike {
  nonEmptyCount?: number
  validPairs?: number
  reliable?: boolean
}

export interface NormalizedAttemptLike {
  text?: string
  originalChunkCount?: number
  evidence?: TimestampEvidenceLike
}

export interface TranscriptionResultLike {
  text: string
  words: Array<Record<string, unknown>>
  segments: Array<Record<string, unknown>>
  timingMode: "word" | "segment" | "unavailable"
  timingWarnings?: number
  droppedWords?: number
  fallbackReason?: string | null
}

export interface TranscriptionMetadata {
  modelId: string
  modelRevision: string
  dtype: string
  device: string
  processingSeconds: number
  audioDuration: number
  sampleRate: number
  version: string
  buildSha: string
}

/** Only classify explicit Word-timestamp/attention compatibility failures. */
export function isWordTimestampCompatibilityError(error: unknown): boolean {
  const message = (
    error && typeof error === "object" && "message" in error
      ? String((error as { message?: unknown }).message ?? "")
      : String(error ?? "")
  ).toLowerCase()

  return [
    "cross attentions",
    "cross-attentions",
    "cross_attentions",
    "output_attentions",
    "alignment_heads",
    "alignment heads",
  ].some(fragment => message.includes(fragment))
}

/**
 * Do not persist a capability failure for cancellation, network, memory or
 * silent/no-output cases. Persist only a specific attention error or an
 * actual transcript/chunk result whose raw timing evidence is unusable.
 */
export function shouldCacheWordTimestampFailure(input: {
  error?: unknown
  normalized?: NormalizedAttemptLike | null
  cancelled?: boolean
}): boolean {
  if (input.cancelled) return false
  if (input.error !== undefined && input.error !== null) {
    return isWordTimestampCompatibilityError(input.error)
  }

  const result = input.normalized
  if (!result || !String(result.text ?? "").trim()) return false
  if (!Number.isInteger(result.originalChunkCount) || (result.originalChunkCount ?? 0) <= 0) {
    return false
  }
  if (!result.evidence || (result.evidence.nonEmptyCount ?? 0) <= 0) {
    return false
  }

  return result.evidence.reliable !== true
}

/**
 * Map one completed ASR result to exactly one terminal success event.
 * Segment-level output stays separate from TimedWord and is never followed
 * by an artificial fatal error.
 */
export function createTranscriptionSuccessMessage(
  result: TranscriptionResultLike,
  metadata: TranscriptionMetadata,
) {
  const shared = {
    text: result.text,
    timingWarnings: result.timingWarnings,
    droppedWords: result.droppedWords,
    ...metadata,
  }

  if (result.timingMode === "unavailable") {
    return createPartialTranscriptMessage(
      result.text,
      metadata,
      result.fallbackReason ?? "AI ถอดข้อความได้ แต่ไม่พบ Timestamp ที่เชื่อถือได้",
    )
  }

  if (result.timingMode === "segment") {
    return {
      type: "segment-transcribed" as const,
      ...shared,
      words: [],
      segments: result.segments,
      timingMode: "segment" as const,
      fallbackReason: result.fallbackReason ?? null,
    }
  }

  return {
    type: "transcribed" as const,
    ...shared,
    words: result.words,
    segments: [],
    timingMode: "word" as const,
  }
}

export interface PartialTranscriptMetadata {
  modelId: string
  modelRevision: string
  dtype: string
  device: string
  processingSeconds: number
  audioDuration: number
  sampleRate: number
  version: string
  buildSha: string
}

export function createPartialTranscriptMessage(
  text: string,
  metadata: PartialTranscriptMetadata,
  detail: string,
) {
  return {
    type: "partial-transcript" as const,
    text,
    timingMode: "unavailable" as const,
    ...metadata,
    detail,
  }
}
