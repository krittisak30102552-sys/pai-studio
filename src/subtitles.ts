import type { Subtitle } from './types'

export const uid = (): string => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`

export function splitScriptLines(text: string): string[] {
  return text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n')
    .map(line => line.trim())
    .filter(Boolean)
}

export function estimateSubtitles(lines: string[], duration: number): Subtitle[] {
  const textWeight = lines.map(line => Array.from(line).length)
  const total = textWeight.reduce((sum, count) => sum + count, 0) || 1
  let cursor = 0
  return lines.map((text, index) => {
    const proportional = duration * textWeight[index] / total
    const minimum = index === lines.length - 1 ? 0.15 : 0.25
    const end = index === lines.length - 1 ? duration : Math.min(duration, cursor + Math.max(minimum, proportional))
    const subtitle = { id: uid(), text, start: cursor, end: Math.max(cursor + 0.15, end), estimated: true }
    cursor = subtitle.end
    return subtitle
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
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`
}

export function formatTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const m = Math.floor(safe / 60)
  const s = Math.floor(safe % 60)
  const cs = Math.floor((safe % 1) * 100)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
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
