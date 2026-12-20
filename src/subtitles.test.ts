import { describe, expect, it } from 'vitest'
import { estimateSubtitles, formatSrtTime, parseSrt, parseTranscript, segmentScriptText, splitScriptLines, splitTextAtWordBoundary, validateSubtitles } from './subtitles'

describe('ระบบซับไตเติลภาษาไทย', () => {
  it('แยกบรรทัดและเก็บคำไทยเดิมทุกคำ', () => {
    const lines = splitScriptLines('ครีมผิวขาว\r\nราคา 299 บาท\n\nใช้ดีมาก')
    expect(lines).toEqual(['ครีมผิวขาว', 'ราคา 299 บาท', 'ใช้ดีมาก'])
  })

  it('สร้างช่วงเวลาประมาณโดยไม่แก้ข้อความต้นฉบับ', () => {
    const lines = ['สินค้าใหม่', 'ส่งฟรีทั่วไทย ราคา 399 บาท']
    const captions = estimateSubtitles(lines, 10)
    expect(captions.map(item => item.text)).toEqual(lines)
    expect(captions.every(item => item.start >= 0 && item.end > item.start)).toBe(true)
    expect(captions.every(item => item.estimated)).toBe(true)
  })

  it('อ่าน SRT แบบเก็บข้อความและ timestamp', () => {
    const srt = '\uFEFF1\r\n00:00:01,250 --> 00:00:03,500\r\nแชมพูสำหรับผมแห้ง\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\nราคา 459 บาท'
    const captions = parseSrt(srt)
    expect(captions).toHaveLength(2)
    expect(captions[0].text).toBe('แชมพูสำหรับผมแห้ง')
    expect(captions[0].start).toBeCloseTo(1.25)
    expect(captions[1].text).toBe('ราคา 459 บาท')
    expect(formatSrtTime(3.5)).toBe('00:00:03,500')
  })

  it('อ่าน transcript.txt แบบช่วงเวลา', () => {
    const captions = parseTranscript('[0.00 - 2.50] สนใจสั่งซื้อได้เลย\n[2.50 - 5.00] พิกัดอยู่ในตะกร้า')
    expect(captions).toHaveLength(2)
    expect(captions[0]).toMatchObject({ text: 'สนใจสั่งซื้อได้เลย', start: 0, end: 2.5 })
  })

  it('ตรวจพบช่วงเวลาทับซ้อนและไม่ถูกต้อง', () => {
    const validation = validateSubtitles([
      { id: '1', text: 'หนึ่ง', start: 0, end: 3 },
      { id: '2', text: '', start: 2.5, end: 2 },
    ])
    expect(validation.overlaps).toContain('2')
    expect(validation.invalid).toContain('2')
  })
  it('แบ่งบทพูดยาวที่ไม่ได้ขึ้นบรรทัดใหม่โดยไม่ทำข้อความตกหล่น', () => {
    const script = 'ใครที่เล่น Blox Fruits อยู่แล้วกำลังมองหาของแบบนี้วันนี้เรามีสินค้ามาแนะนำให้ทุกคนเป็นสินค้าที่เหมาะสำหรับคนที่ชอบสะสมสามารถเข้าไปดูรายละเอียดเพิ่มเติมได้เลยพิกัดสินค้าอยู่ในตะกร้า'
    const segments = segmentScriptText(script, {
      maxWidthPx: 240,
      fontSizePx: 20,
      measureText: value => Array.from(value).length * 20,
    })

    expect(segments.length).toBeGreaterThan(1)
    expect(segments.map(item => item.text).join('')).toBe(script)
    expect(segments.every(item => item.measuredWidth <= 240)).toBe(true)
    expect(segments.some(item => item.text.includes('Blox Fruits'))).toBe(true)
  })

  it('แบ่งข้อความตามขอบเขตคำแทนการตัดครึ่งสตริง', () => {
    const source = 'ใครที่เล่น Blox Fruits อยู่แล้วกำลังมองหาของแบบนี้'
    const parts = splitTextAtWordBoundary(source)

    expect(parts).not.toBeNull()
    expect(parts?.[0]).toContain('ใครที่เล่น')
    expect(parts?.[1]).toContain('กำลังมองหา')
    expect(parts?.[0]).not.toMatch(/[เแโใไ]$/u)
  })

  it('คงวรรณยุกต์และอักขระภาษาไทยไว้ครบทุกตัว', () => {
    const script = 'เก่งมาก ๆ นะคะ ราคา 199 บาท'
    const segments = segmentScriptText(script, {
      maxWidthPx: 110,
      fontSizePx: 20,
      measureText: value => Array.from(value).length * 10,
    })

    expect(segments.map(item => item.text).join('')).toBe(script)
    expect(segments.every(item => item.graphemeCount > 0)).toBe(true)
  })

})
