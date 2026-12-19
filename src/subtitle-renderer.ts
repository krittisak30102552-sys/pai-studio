import type { ProjectSettings } from './types'

const BASE_WIDTH = 1080

type TextSegment = { segment: string; isWordLike?: boolean }
type SegmenterLike = { segment(input: string): Iterable<TextSegment> }
type SegmenterCtor = new (locales?: string | string[], options?: { granularity: 'word' }) => SegmenterLike

function segmentWords(text: string): TextSegment[] {
  const Segmenter = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter
  if (Segmenter) {
    try {
      return Array.from(new Segmenter('th', { granularity: 'word' }).segment(text), item => ({
        segment: item.segment,
        isWordLike: item.isWordLike ?? false,
      }))
    } catch {
      // Fall through to a grapheme-safe fallback for older browsers.
    }
  }

  const graphemeSegmenter = (Intl as unknown as {
    Segmenter?: new (locales?: string | string[], options?: { granularity: 'grapheme' }) =>
      { segment(input: string): Iterable<{ segment: string }> }
  }).Segmenter
  if (graphemeSegmenter) {
    return Array.from(new graphemeSegmenter('th', { granularity: 'grapheme' }).segment(text), item => ({
      segment: item.segment,
      isWordLike: !/^\s+$/u.test(item.segment),
    }))
  }
  return Array.from(text, segment => ({ segment, isWordLike: !/^\s+$/u.test(segment) }))
}

function protectedWordTokens(text: string): TextSegment[] {
  const pattern = /Blox\s+Fruits|TikTok\s+Shop|T\d+\s*\+\s*\d+|\d+(?:[,.]\d+)?\s*(?:บาท|FPS|p)(?=$|[\s,.;!?])/gi
  const items: TextSegment[] = []
  let cursor = 0
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? cursor
    if (index > cursor) items.push(...segmentWords(text.slice(cursor, index)))
    items.push({ segment: match[0], isWordLike: true })
    cursor = index + match[0].length
  }
  if (cursor < text.length) items.push(...segmentWords(text.slice(cursor)))
  return items
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  return Math.min(max, Math.max(min, finite(value, fallback)))
}

export function getSubtitleFont(style: ProjectSettings['subtitleStyle'], width = BASE_WIDTH): string {
  const fontSize = clamp(style.fontSize, 24, 180, 72) * width / BASE_WIDTH
  const weight = Math.round(clamp(style.fontWeight, 300, 900, 800) / 100) * 100
  const family = (style.fontFamily || 'system-ui').replace(/["\\]/g, '')
  return weight + ' ' + fontSize + 'px "' + family + '", "Noto Sans Thai", system-ui, sans-serif'
}

/** Load the selected browser font before measuring or drawing captions. */
export async function ensureSubtitleFont(style: ProjectSettings['subtitleStyle']): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return
  const font = getSubtitleFont(style, BASE_WIDTH)
  try {
    await document.fonts.load(font)
    await document.fonts.ready
  } catch {
    // Canvas and CSS will use the declared Thai/system fallback stack.
  }
}

/** Wrap at Thai word boundaries and keep known product/game terms together. */
export function wrapSubtitleText(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const output: string[] = []
  const paragraphs = text.replace(/\r\n?/g, '\n').split('\n')

  for (const paragraph of paragraphs) {
    const tokens = protectedWordTokens(paragraph)
    let line = ''
    let pendingWhitespace = ''

    for (const token of tokens) {
      const value = token.segment
      if (/^\s+$/u.test(value)) {
        pendingWhitespace += value
        continue
      }

      const candidate = line + pendingWhitespace + value
      const width = context.measureText(candidate.trim()).width
      if (line.trim() && token.isWordLike && width > maxWidth) {
        output.push(line.trimEnd())
        line = pendingWhitespace + value
      } else {
        line = candidate
      }
      pendingWhitespace = ''
    }

    line += pendingWhitespace
    if (line.trim()) output.push(line.trim())
  }
  return output.length ? output : ['']
}

/** The same 1080px coordinate system is used in Preview and Export. */
export function drawSubtitle(
  context: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  text: string,
  settings: ProjectSettings,
): void {
  const style = settings.subtitleStyle
  const scaleX = canvas.width / BASE_WIDTH
  const scaleY = canvas.height / 1920
  const fontSize = clamp(style.fontSize, 24, 180, 72) * scaleX
  const outline = clamp(style.outline, 0, 24, 6) * scaleX
  const shadow = clamp(style.shadow, 0, 24, 4) * scaleX
  const opacity = clamp(style.opacity, 0, 1, 1)
  const lineSpacing = clamp(style.lineSpacing, 0.8, 1.8, 1.12)
  const maxWidth = canvas.width * 0.8
  const align = style.alignment === 'left' || style.alignment === 'right' ? style.alignment : 'center'
  const x = clamp(style.x, 0, 100, 50) / 100 * canvas.width
  const y = clamp(style.y, 0, 100, 72) / 100 * canvas.height
  const lineHeight = fontSize * lineSpacing

  context.save()
  try {
    context.globalAlpha = opacity
    context.font = getSubtitleFont(style, canvas.width)
    context.textAlign = align
    context.textBaseline = 'middle'
    context.lineJoin = 'round'
    context.miterLimit = 2
    context.lineWidth = outline
    context.strokeStyle = style.outlineColor || '#000000'
    context.fillStyle = style.color || '#ffffff'
    context.shadowColor = 'transparent'
    context.shadowBlur = 0

    const lines = wrapSubtitleText(context, text, maxWidth)
    const lineWidths = lines.map(line => context.measureText(line).width)
    const widest = Math.min(maxWidth, Math.max(0, ...lineWidths))
    const blockHeight = lines.length * lineHeight

    if (style.background) {
      const paddingX = 24 * scaleX
      const paddingY = 14 * scaleY
      const left = align === 'left' ? x - paddingX : align === 'right' ? x - widest - paddingX : x - widest / 2 - paddingX
      context.save()
      context.fillStyle = 'rgba(0,0,0,' + clamp(style.backgroundOpacity, 0, 1, 0.7) + ')'
      context.fillRect(left, y - blockHeight / 2 - paddingY, widest + paddingX * 2, blockHeight + paddingY * 2)
      context.restore()
    }

    lines.forEach((line, index) => {
      const lineY = y + (index - (lines.length - 1) / 2) * lineHeight
      if (outline > 0) {
        context.shadowColor = 'transparent'
        context.shadowBlur = 0
        context.strokeText(line, x, lineY, maxWidth)
      }
      context.fillStyle = style.color || '#ffffff'
      context.shadowColor = shadow > 0 ? 'rgba(0,0,0,.72)' : 'transparent'
      context.shadowBlur = shadow
      context.fillText(line, x, lineY, maxWidth)
    })
  } finally {
    context.restore()
  }
}
