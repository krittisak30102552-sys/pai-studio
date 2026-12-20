import { describe, expect, it } from "vitest"
import { normalizeWordTimestamps, readTimestamp } from "./timestamps"

describe("safe ASR timestamp normalization", () => {
  it("does not coerce null endpoints to zero", () => {
    expect(readTimestamp(null)).toBeNull()
    expect(readTimestamp(undefined)).toBeNull()
    expect(readTimestamp("")).toBeNull()
    expect(readTimestamp("0.25")).toBe(0.25)
  })

  it("repairs a final word missing its end within the audio duration", () => {
    const result = normalizeWordTimestamps([
      { text: "สวัสดี", start: 0.2, end: 0.65 }, { text: "ครับ", start: 0.7, end: null },
    ], 3)
    expect(result.words).toHaveLength(2)
    expect(result.words[1].start).toBe(0.7)
    expect(result.words[1].end).toBeGreaterThan(0.7)
    expect(result.words[1].end).toBeLessThanOrEqual(3)
    expect(result.words[1].estimated).toBe(true)
    expect(result.dropped).toBe(0)
  })

  it("keeps text and marks a missing start as estimated", () => {
    const result = normalizeWordTimestamps([
      { text: "คำแรก", start: null, end: 0.5 }, { text: "คำถัดไป", start: 0.6, end: 1 },
    ], 2)
    expect(result.words[0].text).toBe("คำแรก")
    expect(result.words[0].start).toBeGreaterThanOrEqual(0)
    expect(result.words[0].start).toBeLessThan(0.5)
    expect(result.words[0].estimated).toBe(true)
    expect(result.repaired).toBe(1)
  })

  it("reports words that cannot be timed if audio duration is invalid", () => {
    const result = normalizeWordTimestamps([{ text: "ข้อความ", start: null, end: null }], 0)
    expect(result.words).toHaveLength(0)
    expect(result.dropped).toBe(1)
  })
})
