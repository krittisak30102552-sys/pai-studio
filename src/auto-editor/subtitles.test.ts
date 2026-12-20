import { describe, expect, it } from "vitest"
import { groupTimedWords, graphemeSegments, wrapThaiText, type TimedWord } from "./subtitles"
import { alignOriginalScript } from "./alignment"

const measure = (value: string) => Array.from(value).length

describe("PAI Auto Editor subtitle timing", () => {
  it("groups word timestamps without splitting protected English product terms", () => {
    const words: TimedWord[] = [
      { text: "Blox", start: 0, end: 0.35 },
      { text: " Fruits", start: 0.35, end: 0.8 },
      { text: " อยู่", start: 0.82, end: 1.1 },
      { text: "ตรงนี้", start: 1.1, end: 1.45 },
    ]
    const captions = groupTimedWords(words, measure, { maxWidth: 20, maxDuration: 2.4 })
    expect(captions.map(item => item.text).join(" ")).toContain("Blox Fruits")
    expect(captions.every(item => item.end > item.start)).toBe(true)
  })

  it("breaks caption groups across real long pauses", () => {
    const captions = groupTimedWords([
      { text: "สวัสดี", start: 0, end: 0.5 },
      { text: "ครับ", start: 0.52, end: 0.8 },
      { text: "วันนี้", start: 2.1, end: 2.5 },
    ], measure)
    expect(captions).toHaveLength(2)
    expect(captions[1].start).toBe(2.1)
  })

  it("wraps Thai without separating grapheme clusters", () => {
    const text = "กิ๊บติดผมสีสวย"
    const lines = wrapThaiText(text, 4, measure, 3)
    expect(lines.join("")).toBe(text)
    expect(lines.flatMap(graphemeSegments).join("")).toBe(text)
  })

  it("uses original script wording with times from recognized words", () => {
    const script = "วันนี้เรามีสินค้า"
    const words: TimedWord[] = [
      { text: "วันนี้", start: 0.2, end: 0.7 },
      { text: "เรา", start: 0.7, end: 0.9 },
      { text: "มี", start: 0.9, end: 1.1 },
      { text: "สินค้า", start: 1.1, end: 1.8 },
    ]
    const result = alignOriginalScript(script, words, measure)
    expect(result.matchRatio).toBe(1)
    expect(result.unmatchedGroups).toBe(0)
    expect(result.captions.map(item => item.text).join("")).toBe(script)
    expect(result.captions[0].start).toBe(0.2)
    expect(result.captions[result.captions.length - 1].end).toBe(1.8)
  })

  it("keeps spaces between adjacent English words when ASR omits them", () => {
    const captions = groupTimedWords([
      { text: "iPhone", start: 0, end: 0.3 }, { text: "16", start: 0.3, end: 0.5 }, { text: "Pro", start: 0.5, end: 0.8 },
    ], measure)
    expect(captions.map(item => item.text).join("")).toBe("iPhone 16 Pro")
  })

  it("reconstructs Thai ASR fragments without inserting spaces", () => {
    const captions = groupTimedWords([
      { text: "กา", start: 0, end: 0.2 }, { text: "รัน", start: 0.2, end: 0.4 }, { text: "ตี", start: 0.4, end: 0.6 },
    ], measure)
    expect(captions.map(item => item.text).join("")).toBe("การันตี")
  })

  it("reports mismatched source scripts rather than inventing word times", () => {
    const result = alignOriginalScript(
      "ข้อความที่ไม่ตรงกับเสียงเลย",
      [{ text: "hello", start: 0.2, end: 0.8 }],
      measure,
    )
    expect(result.matchRatio).toBeLessThan(1)
    expect(result.unmatchedGroups).toBeGreaterThan(0)
  })
})
