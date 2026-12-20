export interface RawTimedWord { text: string; start: unknown; end: unknown }
export interface NormalizedTimedWord { text: string; start: number; end: number; estimated?: boolean }
export interface NormalizedWordResult { words: NormalizedTimedWord[]; repaired: number; dropped: number }

export function readTimestamp(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (typeof value !== "number" && typeof value !== "string") return null
  if (typeof value === "string" && !value.trim()) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function estimateWordDuration(text: string): number {
  const Segmenter = (Intl as unknown as {
    Segmenter?: new (locale?: string | string[], options?: { granularity: "grapheme" }) => { segment(input: string): Iterable<unknown> }
  }).Segmenter
  let size = Array.from(text).length
  if (Segmenter) {
    try { size = Array.from(new Segmenter("th", { granularity: "grapheme" }).segment(text)).length }
    catch { /* code-point fallback */ }
  }
  return Math.max(0.12, Math.min(1.2, size * 0.12))
}

/** Null endpoints are never coerced to zero. Missing endpoints are estimated within audio bounds. */
export function normalizeWordTimestamps(input: RawTimedWord[], audioDuration: number): NormalizedWordResult {
  const duration = Number.isFinite(audioDuration) && audioDuration > 0 ? audioDuration : 0
  if (!duration) return { words: [], repaired: 0, dropped: input.filter(word => word.text.trim()).length }
  const raw = input.map(word => ({ text: String(word.text ?? ""), start: readTimestamp(word.start), end: readTimestamp(word.end) }))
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

    if (candidateStart === null || candidateStart > duration) {
      const nextStart = raw.slice(index + 1).find(candidate => candidate.start !== null && candidate.start > previousEnd)?.start ?? null
      if (previousEnd > 0) candidateStart = previousEnd
      else if (candidateEnd !== null && candidateEnd > 0) candidateStart = Math.max(0, candidateEnd - estimate)
      else if (nextStart !== null) candidateStart = Math.max(0, nextStart - estimate)
      else candidateStart = 0
      changed = true
    }

    const start = Math.max(previousEnd, Math.min(duration, candidateStart))
    if (candidateEnd === null || candidateEnd > duration || candidateEnd <= start) {
      const nextStart = raw.slice(index + 1).find(candidate => candidate.start !== null && candidate.start > start)?.start ?? null
      const guessedEnd = nextStart !== null ? Math.min(nextStart, start + 1.2) : Math.min(duration, start + estimate)
      candidateEnd = Math.min(duration, Math.max(start + Math.min(0.04, duration - start), guessedEnd))
      changed = true
    }

    if (!(Number.isFinite(start) && Number.isFinite(candidateEnd) && start >= 0 && candidateEnd > start && candidateEnd <= duration)) {
      dropped++
      continue
    }
    if (changed) repaired++
    words.push({ text: item.text, start, end: candidateEnd, ...(changed ? { estimated: true } : {}) })
    previousEnd = candidateEnd
  }
  return { words, repaired, dropped }
}
