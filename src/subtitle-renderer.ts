import type { ProjectSettings } from './types'

const BASE_WIDTH = 1080

type TextSegment = { segment: string; isWordLike?: boolean }
type SegmenterLike = { segment(input: string): Iterable<TextSegment> }
type SegmenterCtor = new (locales?: string | string[], options?: { granularity: 'word' | 'grapheme' }) => SegmenterLike

export interface SubtitleAnimationState {
  scale: number
  opacity: number
  offsetY: number
}

function segmentText(text: string, granularity: 'word' | 'grapheme'): TextSegment[] {
  const Segmenter = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter
  if (Segmenter) {
    try {
      return Array.from(new Segmenter('th', { granularity }).segment(text), item => ({
        segment: item.segment,
        isWordLike: item.isWordLike ?? (granularity === 'grapheme' && !/^\s+$/u.test(item.segment)),
      }))
    } catch {
      // Fall through to a grapheme-safe fallback for older browsers.
    }
  }

  if (granularity === 'grapheme') {
    const result: TextSegment[] = []
    for (const point of Array.from(text)) {
      if (result.length && (/\p{M}/u.test(point) || point === '\u200d' || result[result.length - 1].segment.endsWith('\u200d'))) {
        result[result.length - 1].segment += point
      } else {
        result.push({ segment: point, isWordLike: !/^\s+$/u.test(point) })
      }
    }
    return result
  }
  return Array.from(text, segment => ({ segment, isWordLike: !/^\s+$/u.test(segment) }))
}

function protectedWordTokens(text: string): TextSegment[] {
  const pattern = /Blox\s+Fruits|TikTok\s+Shop|Roblox|Cyborg|T\d+\s*\+\s*\d+|\d+(?:[,.]\d+)?\s*(?:บาท|FPS)(?=$|[\s,.;!?])|\d+(?:[,.]\d+)?p\b/gi
  const items: TextSegment[] = []
  let cursor = 0
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? cursor
    if (index > cursor) items.push(...segmentText(text.slice(cursor, index), 'word'))
    items.push({ segment: match[0], isWordLike: true })
    cursor = index + match[0].length
  }
  if (cursor < text.length) items.push(...segmentText(text.slice(cursor), 'word'))
  return items
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  return Math.min(max, Math.max(min, finite(value, fallback)))
}

export function getSubtitleFont(style: ProjectSettings['subtitleStyle'], width = BASE_WIDTH): string {
  const safeWidth = clamp(width, 1, 16384, BASE_WIDTH)
  const fontSize = clamp(style.fontSize, 24, 180, 72) * safeWidth / BASE_WIDTH
  const weight = Math.round(clamp(style.fontWeight, 300, 900, 800) / 100) * 100
  const family = (style.fontFamily || 'Kanit').replace(/["\\]/g, '')
  return weight + ' ' + fontSize + 'px "' + family + '", "Noto Sans Thai", Tahoma, system-ui, sans-serif'
}

/** Load the selected font and wait for the browser's font set before measuring or drawing. */
export async function ensureSubtitleFont(style: ProjectSettings['subtitleStyle']): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return
  const font = getSubtitleFont(style, BASE_WIDTH)
  try {
    await document.fonts.load(font)
    await document.fonts.ready
  } catch {
    // Canvas and CSS use the Thai-capable fallback stack if the preferred face is unavailable.
  }
}

function measure(context: CanvasRenderingContext2D, text: string): number {
  const width = context.measureText(text).width
  return Number.isFinite(width) && width >= 0 ? width : 0
}

function splitOversizedToken(
  context: CanvasRenderingContext2D,
  token: string,
  maxWidth: number,
): string[] {
  const graphemes = segmentText(token, 'grapheme').map(item => item.segment)
  const result: string[] = []
  let current = ''
  for (const grapheme of graphemes) {
    const candidate = current + grapheme
    if (current && measure(context, candidate) > maxWidth) {
      result.push(current)
      current = grapheme
    } else {
      current = candidate
    }
  }
  if (current) result.push(current)
  return result.length ? result : [token]
}

/** Wrap at Thai word boundaries and keep known product/game terms together where they fit. */
export function wrapSubtitleText(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const safeMaxWidth = clamp(maxWidth, 1, 16384, BASE_WIDTH * 0.8)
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
      const candidateWidth = measure(context, candidate.trim())
      if (line.trim() && token.isWordLike && candidateWidth > safeMaxWidth) {
        output.push(line.trimEnd())
        line = ''
        pendingWhitespace = ''
      } else {
        line = candidate
        pendingWhitespace = ''
        continue
      }

      if (measure(context, value) <= safeMaxWidth) {
        line = value
      } else {
        const pieces = splitOversizedToken(context, value, safeMaxWidth)
        output.push(...pieces.slice(0, -1))
        line = pieces[pieces.length - 1]
      }
    }

    line += pendingWhitespace
    if (line.trim()) output.push(line.trim())
  }
  return output.length ? output : ['']
}

/** Calculate deterministic caption motion from project time, shared by Preview and Export. */
export function getSubtitleAnimationState(
  animation: ProjectSettings['captionAnimation'],
  elapsedSeconds: number,
): SubtitleAnimationState {
  const elapsed = Math.max(0, finite(elapsedSeconds, 0))
  const progress = clamp(elapsed / 0.2, 0, 1, 1)
  const easeOut = 1 - Math.pow(1 - progress, 3)

  switch (animation) {
    case 'fade':
      return { scale: 1, opacity: clamp(elapsed / 0.22, 0, 1, 1), offsetY: 0 }
    case 'slideUp':
      return { scale: 1, opacity: 1, offsetY: 20 * (1 - easeOut) }
    case 'slideDown':
      return { scale: 1, opacity: 1, offsetY: -20 * (1 - easeOut) }
    case 'zoom':
      return { scale: 0.78 + 0.22 * easeOut, opacity: 1, offsetY: 0 }
    case 'bounce': {
      const damped = 1 + Math.sin(progress * Math.PI * 2.5) * 0.09 * (1 - progress)
      return { scale: clamp(damped, 0.85, 1.12, 1), opacity: 1, offsetY: 0 }
    }
    case 'pop':
      if (elapsed <= 0.12) {
        const t = clamp(elapsed / 0.12, 0, 1, 0)
        return { scale: 0.85 + (1.06 - 0.85) * (1 - Math.pow(1 - t, 3)), opacity: 1, offsetY: 0 }
      }
      return { scale: 1.06 + (1 - 1.06) * clamp((elapsed - 0.12) / 0.08, 0, 1, 1), opacity: 1, offsetY: 0 }
    case 'none':
    default:
      return { scale: 1, opacity: 1, offsetY: 0 }
  }
}

/** The same 1080px coordinate system is used in Preview and Export. */
export function drawSubtitle(
  context: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  text: string,
  settings: ProjectSettings,
  elapsedSeconds = 1,
  styleOverride?: ProjectSettings['subtitleStyle'],
): void {
  if (!text.trim() || canvas.width <= 0 || canvas.height <= 0) return
  const style = styleOverride ?? settings.subtitleStyle
  const scaleX = clamp(canvas.width / BASE_WIDTH, 0.001, 16, 1)
  const scaleY = clamp(canvas.height / 1920, 0.001, 16, 1)
  const fontSize = clamp(style.fontSize, 24, 180, 72) * scaleX
  const outline = clamp(style.outline, 0, 24, 6) * scaleX
  const shadow = clamp(style.shadow, 0, 24, 4) * scaleX
  const opacity = clamp(style.opacity, 0, 1, 1)
  const lineSpacing = clamp(style.lineSpacing, 0.8, 1.8, 1.12)
  const maxWidth = canvas.width * 0.8
  const align = style.alignment === 'left' || style.alignment === 'right' ? style.alignment : 'center'
  const x = clamp(style.x, 5, 95, 50) / 100 * canvas.width
  const y = clamp(style.y, 5, 95, 72) / 100 * canvas.height
  const lineHeight = Math.max(1, fontSize * lineSpacing)
  const motion = getSubtitleAnimationState(settings.captionAnimation, elapsedSeconds)

  context.save()
  try {
    context.globalAlpha = opacity * clamp(motion.opacity, 0, 1, 1)
    context.translate(x, y + clamp(motion.offsetY, -100, 100, 0) * scaleY)
    context.scale(clamp(motion.scale, 0.5, 1.5, 1), clamp(motion.scale, 0.5, 1.5, 1))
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
    const lineWidths = lines.map(line => measure(context, line))
    const widest = Math.min(maxWidth, Math.max(0, ...lineWidths))
    const blockHeight = lines.length * lineHeight

    if (style.background) {
      const paddingX = 24 * scaleX
      const paddingY = 14 * scaleY
      const left = align === 'left' ? -paddingX : align === 'right' ? -widest - paddingX : -widest / 2 - paddingX
      context.save()
      context.fillStyle = 'rgba(0,0,0,' + clamp(style.backgroundOpacity, 0, 1, 0.7) + ')'
      context.fillRect(left, -blockHeight / 2 - paddingY, widest + paddingX * 2, blockHeight + paddingY * 2)
      context.restore()
    }

    lines.forEach((line, index) => {
      const lineY = (index - (lines.length - 1) / 2) * lineHeight
      if (outline > 0) {
        context.shadowColor = 'transparent'
        context.shadowBlur = 0
        context.strokeText(line, 0, lineY, maxWidth)
      }
      context.fillStyle = style.color || '#ffffff'
      context.shadowColor = shadow > 0 ? 'rgba(0,0,0,.72)' : 'transparent'
      context.shadowBlur = shadow
      context.fillText(line, 0, lineY, maxWidth)
    })
  } finally {
    context.restore()
  }
}
