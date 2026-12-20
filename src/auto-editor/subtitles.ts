export interface TimedWord {
  text: string
  start: number
  end: number
  estimated?: boolean
}

export interface Caption {
  id: string
  text: string
  start: number
  end: number
  estimated?: boolean
  timingMode?: "word" | "segment" | "estimated"
  timingSource?: "asr-word" | "asr-segment" | "anchor-interpolated" | "segment-estimated" | "manual" | "unresolved"
  needsReview?: boolean
  manuallyEdited?: boolean
  scriptTokenIds?: string[]
  asrTokenIds?: string[]
}

export interface TextMeasure {
  (text: string): number
}

const PROTECTED_PHRASES = [
  "bloxfruits",
  "tiktokshop",
  "roblox",
  "cyborg",
  "t107",
  "199บาท",
]

export function graphemeSegments(text: string): string[] {
  if (typeof Intl.Segmenter !== "undefined") {
    try {
      return Array.from(new Intl.Segmenter("th", { granularity: "grapheme" }).segment(text), part => part.segment)
    } catch { /* Use the Unicode-aware fallback. */ }
  }
  const result: string[] = []
  for (const point of Array.from(text)) {
    if (result.length && (/\p{M}/u.test(point) || point === "\u200d" || result[result.length - 1].endsWith("\u200d"))) result[result.length - 1] += point
    else result.push(point)
  }
  return result
}

function normalized(text: string): string {
  return text.toLocaleLowerCase("en").replace(/[\s\p{P}\p{S}]+/gu, "")
}

function mergeProtectedPhrases(words: TimedWord[]): TimedWord[] {
  const result: TimedWord[] = []
  for (let index = 0; index < words.length;) {
    let merged: TimedWord | null = null
    for (let count = 3; count >= 2; count--) {
      const group = words.slice(index, index + count)
      if (group.length !== count) continue
      const key = normalized(group.map(item => item.text).join(""))
      if (PROTECTED_PHRASES.includes(key)) {
        merged = {
          text: group.map(item => item.text.trim()).join(" "),
          start: group[0].start,
          end: group[group.length - 1].end,
        }
        index += count
        break
      }
    }
    if (merged) result.push(merged)
    else {
      result.push(words[index])
      index += 1
    }
  }
  return result
}

export function wrapThaiText(
  text: string,
  maxWidth: number,
  measureText: TextMeasure,
  maxLines = 2,
): string[] {
  if (!text) return []
  const limit = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : Number.POSITIVE_INFINITY
  const parts = typeof Intl.Segmenter !== "undefined"
    ? Array.from(new Intl.Segmenter("th", { granularity: "word" }).segment(text), part => part.segment)
    : graphemeSegments(text)
  const lines: string[] = []
  let line = ""

  const appendOversize = (part: string) => {
    for (const grapheme of graphemeSegments(part)) {
      if (line && measureText(line + grapheme) > limit) {
        lines.push(line)
        line = grapheme
      } else {
        line += grapheme
      }
    }
  }

  for (const part of parts) {
    if (!line) {
      if (measureText(part) <= limit) line = part
      else appendOversize(part)
      continue
    }
    if (measureText(line + part) <= limit) {
      line += part
      continue
    }
    lines.push(line)
    line = ""
    if (measureText(part) <= limit) line = part
    else appendOversize(part)
  }

  if (line) lines.push(line)
  if (lines.length > maxLines) {
    // Keep every source character. The renderer constrains the final line to maxWidth.
    return [...lines.slice(0, maxLines - 1), lines.slice(maxLines - 1).join("")]
  }
  return lines
}

function joinTimedWords(words: TimedWord[]): string {
  return words.reduce((result, word) => {
    const part = word.text
    const needsSpace = result.length > 0 && !/\s$/u.test(result) && !/^\s/u.test(part)
      && /[A-Za-z0-9]$/u.test(result) && /^[A-Za-z0-9]/u.test(part)
    return result + (needsSpace ? " " : "") + part
  }, "")
}

export function groupTimedWords(
  sourceWords: TimedWord[],
  measureText: TextMeasure,
  options: { maxWidth?: number; maxDuration?: number; maxGraphemes?: number } = {},
): Caption[] {
  const words = mergeProtectedPhrases(sourceWords
    .filter(word => word.text.trim() && Number.isFinite(word.start) && Number.isFinite(word.end) && word.end > word.start)
    .map(word => ({ ...word, text: word.text.replace(/\s+/g, " ") }))
    .sort((a, b) => a.start - b.start))

  const maxWidth = options.maxWidth ?? 864
  const maxDuration = options.maxDuration ?? 2.4
  const maxGraphemes = options.maxGraphemes ?? 30
  const captions: Caption[] = []
  let group: TimedWord[] = []

  const flush = () => {
    if (!group.length) return
    const text = joinTimedWords(group).replace(/\s+/g, " ").trim()
    const start = group[0].start
    const end = group[group.length - 1].end
    if (text && end > start) {
      const estimated = group.some(word => word.estimated === true)
      captions.push({
        id: crypto.randomUUID?.() ?? `${start}-${end}-${captions.length}`,
        text,
        start,
        end,
        estimated,
        timingMode: estimated ? "estimated" : "word",
      })
    }
    group = []
  }

  for (const word of words) {
    const currentText = joinTimedWords([...group, word])
    const currentStart = group[0]?.start ?? word.start
    const gap = group.length ? word.start - group[group.length - 1].end : 0
    const tooWide = measureText(currentText) > maxWidth
    const tooLong = word.end - currentStart > maxDuration
    const tooMany = graphemeSegments(currentText).length > maxGraphemes
    if (group.length && (gap > 0.75 || tooWide || tooLong || tooMany)) flush()
    group.push(word)
  }
  flush()
  return captions
}

export function groupScriptByWidth(
  script: string,
  measureText: TextMeasure,
  maxWidth = 864,
  maxGraphemes = 30,
): Array<{ text: string; startOffset: number; endOffset: number }> {
  if (!script.trim()) return []
  const parts = typeof Intl.Segmenter !== "undefined"
    ? Array.from(new Intl.Segmenter("th", { granularity: "word" }).segment(script), part => ({
        text: part.segment,
        startOffset: part.index,
        endOffset: part.index + part.segment.length,
      }))
    : graphemeSegments(script).map((text, index) => ({ text, startOffset: index, endOffset: index + text.length }))

  const result: Array<{ text: string; startOffset: number; endOffset: number }> = []
  let start = -1
  let end = -1
  let current = ""
  const flush = () => {
    if (start >= 0 && current.trim()) {
      result.push({ text: script.slice(start, end).trim(), startOffset: start, endOffset: end })
    }
    start = -1
    end = -1
    current = ""
  }

  for (const part of parts) {
    if (!current && /^\s+$/u.test(part.text)) continue
    const candidate = current + part.text
    if (current && (measureText(candidate.trim()) > maxWidth || graphemeSegments(candidate).length > maxGraphemes)) flush()
    if (start < 0) start = part.startOffset
    current += part.text
    end = part.endOffset
  }
  flush()
  return result
}
