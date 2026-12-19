import { describe, expect, it } from 'vitest'
import { alignSegmentsToSpeech, analyzePcmSamples } from './audio-analysis'

function makeSpeechPcm(sampleRate = 1000): Float32Array {
  const samples = new Float32Array(sampleRate * 3)
  for (let index = 0; index < samples.length; index++) {
    const time = index / sampleRate
    const active = (time >= 0.5 && time < 1.2) || (time >= 1.65 && time < 2.35)
    if (active) samples[index] = Math.sin(2 * Math.PI * 220 * time) * 0.2
  }
  return samples
}

describe('การวิเคราะห์จังหวะเสียงจาก PCM', () => {
  it('ตรวจจับช่วงเสียงจริงและช่วงเงียบจาก RMS', () => {
    const analysis = analyzePcmSamples([makeSpeechPcm()], 1000, {
      windowMs: 25,
      mergeGapMs: 120,
      minimumSpeechMs: 80,
    })

    expect(analysis.duration).toBeCloseTo(3, 2)
    expect(analysis.speechRanges.length).toBe(2)
    expect(analysis.speechRanges[0].start).toBeGreaterThanOrEqual(0)
    expect(analysis.speechRanges[0].start).toBeLessThan(0.6)
    expect(analysis.speechRanges[0].end).toBeGreaterThan(1.1)
    expect(analysis.speechRanges[1].start).toBeGreaterThan(1.4)
    expect(analysis.speechRanges[1].end).toBeLessThanOrEqual(3)
    expect(analysis.voicedDuration).toBeGreaterThan(1)
    expect(analysis.threshold).toBeGreaterThan(0)
  })

  it('กระจายบทพูดต้นฉบับลงเฉพาะช่วงเสียงที่ตรวจพบ', () => {
    const analysis = analyzePcmSamples([makeSpeechPcm()], 1000)
    const captions = alignSegmentsToSpeech([
      { text: 'ใครที่เล่น Blox Fruits อยู่', graphemeCount: 20 },
      { text: 'แล้วกำลังมองหาของแบบนี้', graphemeCount: 18 },
      { text: 'พิกัดสินค้าอยู่ในตะกร้า', graphemeCount: 16 },
    ], analysis)

    expect(captions).toHaveLength(3)
    expect(captions.map(item => item.text)).toEqual([
      'ใครที่เล่น Blox Fruits อยู่',
      'แล้วกำลังมองหาของแบบนี้',
      'พิกัดสินค้าอยู่ในตะกร้า',
    ])
    expect(captions[0].start).toBeGreaterThanOrEqual(0)
    expect(captions[0].end).toBeGreaterThan(captions[0].start)
    expect(captions[2].end).toBeLessThanOrEqual(analysis.duration)
    expect(captions.every(item => item.timingSource === 'audio-assisted')).toBe(true)
  })

  it('ไม่สร้างช่วงพูดจากไฟล์ที่เงียบทั้งหมด', () => {
    const analysis = analyzePcmSamples([new Float32Array(2000)], 1000)
    expect(analysis.speechRanges).toHaveLength(0)
    expect(alignSegmentsToSpeech([{ text: 'บทพูด' }], analysis)).toHaveLength(0)
  })

  it('ป้องกันค่าผิดปกติจาก PCM โดยไม่สร้างเวลา NaN', () => {
    const samples = new Float32Array([NaN, Infinity, -Infinity, 0, 0.1, -0.1])
    const analysis = analyzePcmSamples([samples], 1000)
    expect(Number.isFinite(analysis.duration)).toBe(true)
    expect(Number.isFinite(analysis.threshold)).toBe(true)
    expect(analysis.speechRanges.every(range =>
      Number.isFinite(range.start) && Number.isFinite(range.end) && range.start >= 0 && range.end <= analysis.duration
    )).toBe(true)
  })
})
