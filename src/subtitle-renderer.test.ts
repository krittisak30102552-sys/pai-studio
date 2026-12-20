import { describe, expect, it } from 'vitest'
import { getSubtitleAnimationState, getSubtitleFont, wrapSubtitleText } from './subtitle-renderer'
import type { ProjectSettings } from './types'

const defaultStyle: ProjectSettings['subtitleStyle'] = {
  fontFamily: 'Kanit',
  fontSize: 72,
  fontWeight: 800,
  color: '#ffffff',
  outlineColor: '#000000',
  outline: 6,
  shadow: 4,
  background: false,
  backgroundOpacity: 0.7,
  x: 50,
  y: 72,
  alignment: 'center',
  lineSpacing: 1.12,
  opacity: 1,
}

function measureContext() {
  return {
    measureText: (text: string) => ({ width: Array.from(text).length * 10 }),
  } as CanvasRenderingContext2D
}

describe('Thai subtitle renderer', () => {
  it('uses a bounded font size and a Thai-capable fallback stack', () => {
    const font = getSubtitleFont({ ...defaultStyle, fontSize: Number.NaN }, 1080)
    expect(font).toContain('72px')
    expect(font).toContain('Noto Sans Thai')
    expect(font).toContain('Tahoma')
    expect(font).not.toContain('NaN')
  })

  it('calculates the default Pop animation from project time', () => {
    expect(getSubtitleAnimationState('pop', 0).scale).toBeCloseTo(0.85)
    expect(getSubtitleAnimationState('pop', 0.12).scale).toBeCloseTo(1.06)
    expect(getSubtitleAnimationState('pop', 0.2).scale).toBeCloseTo(1)
    expect(getSubtitleAnimationState('fade', 0).opacity).toBe(0)
    expect(getSubtitleAnimationState('fade', 1).opacity).toBe(1)
  })

  it('does not return invalid transform values for invalid elapsed time', () => {
    const state = getSubtitleAnimationState('bounce', Number.POSITIVE_INFINITY)
    expect(Number.isFinite(state.scale)).toBe(true)
    expect(Number.isFinite(state.opacity)).toBe(true)
    expect(Number.isFinite(state.offsetY)).toBe(true)
  })

  it('keeps protected tokens intact when they fit and wraps Thai words by measured width', () => {
    const lines = wrapSubtitleText(measureContext(), 'ใครที่เล่น Blox Fruits อยู่แล้วราคา 199 บาท', 200)
    expect(lines.join('')).toContain('Blox Fruits')
    expect(lines.join('')).toContain('199 บาท')
    expect(lines.join('').replace(/\s+/g, '')).toContain('ใครที่เล่น')
  })

  it('breaks a single oversized token at grapheme boundaries rather than overflowing', () => {
    const lines = wrapSubtitleText(measureContext(), 'เก่งมากมากมาก', 40)
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.join('')).toBe('เก่งมากมากมาก')
  })
})
