export interface RawTimedWord {
  text: string
  start: unknown
  end: unknown
}

export interface NormalizedTimedWord {
  text: string
  start: number
  end: number
  estimated?: boolean
  sourceStart?: number | null
  sourceEnd?: number | null
}

export interface NormalizedWordResult {
  words: NormalizedTimedWord[]
  repaired: number
  dropped: number
}

export interface NormalizedSegmentResult {
  segments: NormalizedTimedWord[]
  repaired: number
  dropped: number
}

export interface TimestampEvidence {
  nonEmptyCount: number
  validPairs: number
  validStarts: number
  validEnds: number
  nonMonotonic: number
  severeOverlaps: number
  invalidBounds: number
  hasRealEvidence: boolean
  fullyTimed: boolean
  reliable: boolean
}

export function readTimestamp(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (typeof value !== "number" && typeof value !== "string") return null
  if (typeof value === "string" && !value.trim()) return null

  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

/**
 * Checks timestamps returned by ASR before any repair function is allowed
 * to synthesize missing boundaries. Small rounding drift is tolerated.
 */
export function inspectTimestampEvidence(
  input: RawTimedWord[],
  audioDuration: number,
): TimestampEvidence {
  const duration = Number.isFinite(audioDuration) && audioDuration > 0
    ? audioDuration
    : 0

  let nonEmptyCount = 0
  let validPairs = 0
  let validStarts = 0
  let validEnds = 0
  let nonMonotonic = 0
  let severeOverlaps = 0
  let invalidBounds = 0
  let previousStart = Number.NEGATIVE_INFINITY
  let previousEnd = Number.NEGATIVE_INFINITY

  for (const item of input) {
    if (!String(item.text ?? "").trim()) continue
    nonEmptyCount += 1

    const start = readTimestamp(item.start)
    const end = readTimestamp(item.end)

    const startValid = start !== null && duration > 0 && start < duration + 0.1
    const endValid = end !== null && duration > 0 && end > 0 && end <= duration + 0.1

    if (start !== null && !startValid) invalidBounds += 1
    if (end !== null && !endValid) invalidBounds += 1

    if (startValid) {
      validStarts += 1
      if (start! < previousStart - 0.02) nonMonotonic += 1
      if (Number.isFinite(previousEnd) && start! < previousEnd - 0.2) {
        severeOverlaps += 1
      }
      previousStart = start!
    }

    if (endValid) validEnds += 1

    if (startValid && endValid && end! > start!) {
      validPairs += 1
      previousEnd = Math.max(previousEnd, end!)
    }
  }

  const hasRealEvidence = validPairs > 0
  const fullyTimed =
    nonEmptyCount > 0 &&
    validPairs === nonEmptyCount &&
    nonMonotonic === 0 &&
    severeOverlaps === 0 &&
    invalidBounds === 0

  const minimumPairs = Math.max(1, Math.ceil(nonEmptyCount * 0.8))
  const reliable =
    nonEmptyCount > 0 &&
    validPairs >= minimumPairs &&
    nonMonotonic === 0 &&
    severeOverlaps === 0 &&
    invalidBounds === 0

  return {
    nonEmptyCount,
    validPairs,
    validStarts,
    validEnds,
    nonMonotonic,
    severeOverlaps,
    invalidBounds,
    hasRealEvidence,
    fullyTimed,
    reliable,
  }
}

function estimateWordDuration(text: string): number {
  const Segmenter = (Intl as unknown as {
    Segmenter?: new (
      locale?: string | string[],
      options?: { granularity: "grapheme" }
    ) => { segment(input: string): Iterable<unknown> }
  }).Segmenter

  let size = Array.from(text).length
  if (Segmenter) {
    try {
      size = Array.from(new Segmenter("th", { granularity: "grapheme" }).segment(text)).length
    } catch {
      // Keep the Unicode code-point fallback.
    }
  }

  return Math.max(0.12, Math.min(1.2, size * 0.12))
}

/**
 * Word-level repair is intentionally conservative. Call this only after
 * inspectTimestampEvidence(...).reliable has passed.
 */
export function normalizeWordTimestamps(
  input: RawTimedWord[],
  audioDuration: number,
): NormalizedWordResult {
  const duration = Number.isFinite(audioDuration) && audioDuration > 0
    ? audioDuration
    : 0

  if (!duration) {
    return {
      words: [],
      repaired: 0,
      dropped: input.filter(word => String(word.text ?? "").trim()).length,
    }
  }

  const raw = input.map(word => ({
    text: String(word.text ?? ""),
    start: readTimestamp(word.start),
    end: readTimestamp(word.end),
  }))

  const words: NormalizedTimedWord[] = []
  let repaired = 0
  let dropped = 0
  let previousEnd = 0

  for (let index = 0; index < raw.length; index++) {
    const item = raw[index]
    if (!item.text.trim()) continue

    const estimate = estimateWordDuration(item.text)
    let candidateStart = item.start
    let candidateEnd = item.end
    let changed = false

    if (candidateStart === null || candidateStart >= duration) {
      const nextStart = raw
        .slice(index + 1)
        .find(candidate => candidate.start !== null && candidate.start > previousEnd)
        ?.start ?? null

      if (previousEnd > 0) {
        candidateStart = previousEnd
      } else if (candidateEnd !== null && candidateEnd > 0) {
        candidateStart = Math.max(0, candidateEnd - estimate)
      } else if (nextStart !== null) {
        candidateStart = Math.max(0, nextStart - estimate)
      } else {
        dropped += 1
        continue
      }
      changed = true
    }

    let start = Math.max(previousEnd, Math.min(duration, candidateStart))
    if (start !== candidateStart) changed = true

    if (candidateEnd === null || candidateEnd > duration + 0.1 || candidateEnd <= start) {
      const nextStart = raw
        .slice(index + 1)
        .find(candidate => candidate.start !== null && candidate.start > start)
        ?.start ?? null

      const guessedEnd = nextStart !== null
        ? Math.min(nextStart, start + 1.2)
        : Math.min(duration, start + estimate)

      candidateEnd = Math.min(
        duration,
        Math.max(start + Math.min(0.04, duration - start), guessedEnd),
      )
      changed = true
    }

    if (
      !Number.isFinite(start) ||
      !Number.isFinite(candidateEnd) ||
      start < 0 ||
      candidateEnd <= start ||
      candidateEnd > duration
    ) {
      dropped += 1
      continue
    }

    if (changed) repaired += 1

    words.push({
      text: item.text,
      start,
      end: candidateEnd,
      sourceStart: item.start,
      sourceEnd: item.end,
      ...(changed ? { estimated: true } : {}),
    })
    previousEnd = candidateEnd
  }

  return { words, repaired, dropped }
}

/**
 * Segment normalization keeps real multi-second speech intervals intact.
 * Missing intermediate ends may use the next real segment start, but a final
 * segment with no end is dropped rather than stretched to an invented duration.
 */
export function normalizeSegmentTimestamps(
  input: RawTimedWord[],
  audioDuration: number,
): NormalizedSegmentResult {
  const duration = Number.isFinite(audioDuration) && audioDuration > 0
    ? audioDuration
    : 0

  if (!duration) {
    return {
      segments: [],
      repaired: 0,
      dropped: input.filter(item => String(item.text ?? "").trim()).length,
    }
  }

  const raw = input
    .map(item => ({
      text: String(item.text ?? ""),
      start: readTimestamp(item.start),
      end: readTimestamp(item.end),
    }))
    .filter(item => item.text.trim())

  const segments: NormalizedTimedWord[] = []
  let repaired = 0
  let dropped = 0
  let previousEnd = 0

  for (let index = 0; index < raw.length; index++) {
    const item = raw[index]
    let start = item.start
    let end = item.end
    let estimated = false

    if (start === null || start >= duration + 0.1) {
      if (end !== null && end > previousEnd) {
        start = previousEnd
        estimated = true
      } else {
        dropped += 1
        continue
      }
    }

    start = Math.max(0, Math.min(duration, start))
    if (start < previousEnd - 0.2) {
      dropped += 1
      continue
    }
    if (start < previousEnd) {
      start = previousEnd
      estimated = true
    }

    if (end === null || end > duration + 0.1 || end <= start) {
      const nextStart = raw
        .slice(index + 1)
        .find(candidate => candidate.start !== null && candidate.start > start!)
        ?.start ?? null

      if (nextStart === null) {
        dropped += 1
        continue
      }

      end = Math.min(duration, nextStart)
      estimated = true
    } else {
      end = Math.min(duration, end)
    }

    if (!Number.isFinite(end) || end <= start || end > duration) {
      dropped += 1
      continue
    }

    if (estimated) repaired += 1
    segments.push({
      text: item.text,
      start,
      end,
      sourceStart: item.start,
      sourceEnd: item.end,
      ...(estimated ? { estimated: true } : {}),
    })
    previousEnd = end
  }

  return { segments, repaired, dropped }
}
