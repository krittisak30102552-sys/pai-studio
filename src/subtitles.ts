import type { Subtitle } from './types'

export const uid = (): string => crypto.randomUUID?.() ?? String(Date.now()) + '-' + String(Math.random())

export interface ScriptSegment {
  text: string
  sourceStart: number
  sourceEnd: number
  graphemeCount: number
  measuredWidth: number
}

export interface ScriptSegmentationOptions {
  maxWidthPx?: number
  fontSizePx?: number
  measureText?: (text: string) => number
  preserveEnglishTerms?: boolean
  preserveNumbersAndUnits?: boolean
}

type SegmentItem = { segment: string; index: number; isWordLike?: boolean }
type SegmenterLike = { segment(input: string): Iterable<SegmentItem> }
type SegmenterCtor = new (locales?: string | string[], options?: { granularity: 'word' | 'grapheme' }) => SegmenterLike

function getSegmenter(granularity: 'word' | 'grapheme'): SegmenterLike | null {
  const Segmenter = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter
  if (!Segmenter) return null
  try {
    return new Segmenter('th', { granularity })
  } catch {
    return null
  }
}

function fallbackGraphemes(text: string): string[] {
  const codePoints = Array.from(text)
  const result: string[] = []
  for (const point of codePoints) {
    if (result.length && (/\p{M}/u.test(point) || point === '\u200d' || result[result.length - 1].endsWith('\u200d'))) {
      result[result.length - 1] += point
    } else {
      result.push(point)
    }
  }
  return result
}

function graphemes(text: string): string[] {
  const segmenter = getSegmenter('grapheme')
  return segmenter
    ? Array.from(segmenter.segment(text), item => item.segment)
    : fallbackGraphemes(text)
}

function segmentPlainText(text: string, offset: number): SegmentItem[] {
  const segmenter = getSegmenter('word')
  if (segmenter) {
    return Array.from(segmenter.segment(text), item => ({
      segment: item.segment,
      index: item.index + offset,
      isWordLike: item.isWordLike ?? false,
    }))
  }
  let cursor = offset
  return fallbackGraphemes(text).map(segment => {
    const item = { segment, index: cursor, isWordLike: !/^\s+$/u.test(segment) && /[\p{L}\p{N}]/u.test(segment) }
    cursor += segment.length
    return item
  })
}

function tokenizeScript(
  text: string,
  options: Pick<ScriptSegmentationOptions, 'preserveEnglishTerms' | 'preserveNumbersAndUnits'> = {},
): SegmentItem[] {
  const protectedParts: string[] = []
  if (options.preserveEnglishTerms !== false) {
    protectedParts.push(String.raw\`Blox\s+Fruits\`, String.raw\`TikTok\s+Shop\`, 'Roblox', 'Cyborg')
  }
  if (options.preserveNumbersAndUnits !== false) {
    protectedParts.push(String.raw\`T\d+\s*\+\s*\d+\`, String.raw\`\d+(?:[,.]\d+)?\s*(?:บาท|FPS)(?=$|[\s,.;!?])\`, String.raw\`\d+(?:[,.]\d+)?p\b\`)
  }
  const protectedPattern = protectedParts.length
    ? new RegExp(protectedParts.join('|'), 'gi')
    : null
  if (!protectedPattern) return segmentPlainText(text, 0)

  const result: SegmentItem[] = []
  let cursor = 0
  for (const match of text.matchAll(protectedPattern)) {
    const value = match[0]
    const index = match.index ?? cursor
    if (index > cursor) result.push(...segmentPlainText(text.slice(cursor, index), cursor))
    result.push({ segment: value, index, isWordLike: true })
    cursor = index + value.length
  }
  if (cursor < text.length) result.push(...segmentPlainText(text.slice(cursor), cursor))
  return result
}

function countGraphemes(text: string): number {
  return graphemes(text).length
}

function fallbackMeasure(text: string, fontSize: number): number {
  return graphemes(text).reduce((width, cluster) => {
    if (/^\s+$/u.test(cluster)) return width + fontSize * 0.28
    if (/[\u0e00-\u0e7f]/u.test(cluster)) return width + fontSize * 0.92
    if (/[A-Z]/u.test(cluster)) return width + fontSize * 0.62
    return width + fontSize * 0.55
  }, 0)
}

/**
 * Split one unformatted script into readable phrases using Thai word boundaries
 * and actual measured text width when a browser canvas measurer is supplied.
 * Joining the returned text preserves the trimmed source content exactly.
 */
export function segmentScriptText(input: string, options: ScriptSegmentationOptions = {}): ScriptSegment[] {
  const normalized = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const leadingTrim = normalized.search(/\S|$/u)
  const source = normalized.trim()
  if (!source) return []

  const fontSize = Number.isFinite(options.fontSizePx) && (options.fontSizePx ?? 0) > 0
    ? options.fontSizePx as number
    : 72
  const maxWidth = Number.isFinite(options.maxWidthPx) && (options.maxWidthPx ?? 0) > 0
    ? options.maxWidthPx as number
    : 864
  const measure = options.measureText ?? ((value: string) => fallbackMeasure(value, fontSize))
  const tokens = tokenizeScript(source, options)
  const segments: ScriptSegment[] = []
  let current = ''
  let currentStart = 0
  let currentEnd = 0
  let pendingWhitespace = ''
  let pendingStart = 0
  let pendingEnd = 0

  const flush = () => {
    if (!current) return
    segments.push({
      text: current,
      sourceStart: leadingTrim + currentStart,
      sourceEnd: leadingTrim + currentEnd,
      graphemeCount: countGraphemes(current),
      measuredWidth: measure(current.trim()),
    })
    current = ''
  }

  for (const token of tokens) {
    const value = token.segment
    const start = token.index
    const end = start + value.length
    if (/^\s+$/u.test(value)) {
      if (!pendingWhitespace) pendingStart = start
      pendingWhitespace += value
      pendingEnd = end
      continue
    }

    const prefix = pendingWhitespace
    const candidate = current + prefix + value
    const rawWidth = measure(candidate.trim())
    const candidateWidth = Number.isFinite(rawWidth) && rawWidth >= 0 ? rawWidth : fallbackMeasure(candidate.trim(), fontSize)
    const shouldBreak = Boolean(current.trim()) && Boolean(token.isWordLike) && candidateWidth > maxWidth

    if (shouldBreak) {
      flush()
      current = prefix + value
      currentStart = prefix ? pendingStart : start
      currentEnd = end
    } else {
      if (!current) currentStart = prefix ? pendingStart : start
      current += prefix + value
      currentEnd = end
    }
    pendingWhitespace = ''
    pendingStart = 0
    pendingEnd = 0
  }

  if (pendingWhitespace) {
    if (!current) {
      current = pendingWhitespace
      currentStart = pendingStart
    } else {
      current += pendingWhitespace
    }
    currentEnd = pendingEnd
  }
  flush()
  return segments.filter(item => item.text.trim().length > 0)
}

/** Split a selected caption at the nearest Thai word boundary, never by UTF-16 unit. */
export function splitTextAtWordBoundary(text: string): [string, string] | null {
  const tokens = tokenizeScript(text)
  const boundaries: number[] = []
  for (let index = 0; index < tokens.length - 1; index++) {
    const token = tokens[index]
    const next = tokens[index + 1]
    if (token.isWordLike && next && next.index > 0) boundaries.push(next.index)
  }
  if (!boundaries.length) return null
  const midpoint = text.length / 2
  const splitAt = boundaries.reduce((best, value) =>
    Math.abs(value - midpoint) < Math.abs(best - midpoint) ? value : best
  )
  const first = text.slice(0, splitAt).trim()
  const second = text.slice(splitAt).trim()
  return first && second ? [first, second] : null
}

export function splitScriptLines(text: string): string[] {
  return text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n')
    .map(line => line.trim())
    .filter(Boolean)
}

export function estimateSubtitles(lines: string[], duration: number): Subtitle[] {
  if (!lines.length) return []
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 10
  const weights = lines.map(line => Math.max(1, countGraphemes(line)))
  const total = weights.reduce((sum, count) => sum + count, 0) || 1
  let cumulative = 0

  return lines.map((text, index) => {
    const start = safeDuration * cumulative / total
    cumulative += weights[index]
    const end = index === lines.length - 1 ? safeDuration : safeDuration * cumulative / total
    return {
      id: uid(),
      text,
      start: Math.max(0, start),
      end: Math.max(start, Math.min(safeDuration, end)),
      estimated: true,
    }
  })
}

export function parseSrt(input: string): Subtitle[] {
  const normalized = input.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim()
  if (!normalized) return []
  const subtitles: Subtitle[] = []
  normalized.split(/\n{2,}/).forEach(block => {
    const lines = block.split('\n')
    const timeLine = lines.find(line => /\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(line))
    const timeIndex = timeLine ? lines.indexOf(timeLine) : -1
    if (!timeLine || timeIndex < 0) return
    const match = timeLine.match(/(\d{1,2}:\d{2}:\d{2}[,.]\d{3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[,.]\d{3})/)
    if (!match) return
    const text = lines.slice(timeIndex + 1).join('\n').trim()
    if (!text) return
    subtitles.push({ id: uid(), text, start: srtTime(match[1]), end: srtTime(match[2]), estimated: false })
  })
  return subtitles
}

export function parseTranscript(input: string): Subtitle[] {
  const subtitles: Subtitle[] = []
  input.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n').forEach(line => {
    const match = line.trim().match(/^\s*\[([0-9]+(?:\.[0-9]+)?)\s*-\s*([0-9]+(?:\.[0-9]+)?)\]\s*(.*)$/)
    if (match) subtitles.push({ id: uid(), text: match[3].trim(), start: Number(match[1]), end: Number(match[2]), estimated: false })
  })
  return subtitles
}

export function srtTime(value: string): number {
  const parts = value.trim().replace(',', '.').split(':')
  if (parts.length !== 3) return 0
  return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2])
}

export function formatSrtTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const h = Math.floor(safe / 3600)
  const m = Math.floor((safe % 3600) / 60)
  const s = Math.floor(safe % 60)
  const ms = Math.round((safe - Math.floor(safe)) * 1000)
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0') + ',' + String(ms).padStart(3, '0')
}

export function formatTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const m = Math.floor(safe / 60)
  const s = Math.floor(safe % 60)
  const cs = Math.floor((safe % 1) * 100)
  return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0') + '.' + String(cs).padStart(2, '0')
}

export function validateSubtitles(subtitles: Subtitle[]) {
  const overlaps: string[] = []
  const invalid: string[] = []
  subtitles.forEach((caption, index) => {
    if (!caption.text.trim() || caption.start < 0 || caption.end <= caption.start) invalid.push(caption.id)
    if (index > 0 && caption.start < subtitles[index - 1].end) overlaps.push(caption.id)
  })
  return { overlaps, invalid }
}
