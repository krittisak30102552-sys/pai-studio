import { describe, expect, it } from "vitest"
import {
  inspectTimestampEvidence,
  normalizeSegmentTimestamps,
  normalizeWordTimestamps,
  readTimestamp,
} from "./timestamps"

describe("timestamp evidence", () => {
  it("distinguishes null, undefined, empty strings and valid zero", () => {
    expect(readTimestamp(null)).toBeNull()
    expect(readTimestamp(undefined)).toBeNull()
    expect(readTimestamp("")).toBeNull()
    expect(readTimestamp("   ")).toBeNull()
    expect(readTimestamp(0)).toBe(0)
    expect(readTimestamp("0")).toBe(0)
    expect(readTimestamp("0.25")).toBe(0.25)
  })

  it("accepts valid word timing including a zero start", () => {
    const evidence = inspectTimestampEvidence([
      { text: "สวัสดี", start: 0, end: 0.4 },
      { text: "ครับ", start: 0.42, end: 0.8 },
    ], 2)
    expect(evidence.reliable).toBe(true)
    expect(evidence.fullyTimed).toBe(true)
  })

  it("rejects all-null timestamps instead of inventing word timings", () => {
    const evidence = inspectTimestampEvidence([
      { text: "คำแรก", start: null, end: null },
      { text: "คำสอง", start: undefined, end: undefined },
    ], 2)
    expect(evidence.hasRealEvidence).toBe(false)
    expect(evidence.reliable).toBe(false)
  })

  it("rejects repeated [0, 0] timestamps", () => {
    const evidence = inspectTimestampEvidence([
      { text: "หนึ่ง", start: 0, end: 0 },
      { text: "สอง", start: 0, end: 0 },
    ], 2)
    expect(evidence.validPairs).toBe(0)
    expect(evidence.reliable).toBe(false)
  })

  it("rejects timestamps outside the source audio", () => {
    const evidence = inspectTimestampEvidence([
      { text: "เกินเวลา", start: 3, end: 4 },
    ], 2)
    expect(evidence.invalidBounds).toBeGreaterThan(0)
    expect(evidence.reliable).toBe(false)
  })

  it("flags non-monotonic and severely overlapping timestamps", () => {
    const evidence = inspectTimestampEvidence([
      { text: "หนึ่ง", start: 0, end: 1 },
      { text: "สอง", start: 0.2, end: 1.2 },
      { text: "สาม", start: 0.1, end: 1.4 },
    ], 3)
    expect(evidence.severeOverlaps).toBeGreaterThan(0)
    expect(evidence.nonMonotonic).toBeGreaterThan(0)
    expect(evidence.reliable).toBe(false)
  })
})

describe("word timestamp normalization", () => {
  it("repairs a final word missing its end but keeps the original text", () => {
    const result = normalizeWordTimestamps([
      { text: "สวัสดี", start: 0.2, end: 0.65 },
      { text: "ครับ", start: 0.7, end: null },
    ], 3)
    expect(result.words).toHaveLength(2)
    expect(result.words[1].text).toBe("ครับ")
    expect(result.words[1].start).toBe(0.7)
    expect(result.words[1].end).toBeGreaterThan(0.7)
    expect(result.words[1].end).toBeLessThanOrEqual(3)
    expect(result.words[1].estimated).toBe(true)
    expect(result.dropped).toBe(0)
  })

  it("marks a repaired missing start as estimated", () => {
    const result = normalizeWordTimestamps([
      { text: "คำแรก", start: null, end: 0.5 },
      { text: "คำถัดไป", start: 0.6, end: 1 },
    ], 2)
    expect(result.words[0].text).toBe("คำแรก")
    expect(result.words[0].start).toBeGreaterThanOrEqual(0)
    expect(result.words[0].start).toBeLessThan(0.5)
    expect(result.words[0].estimated).toBe(true)
    expect(result.repaired).toBe(1)
  })

  it("does not coerce null timestamps into zero when no boundary exists", () => {
    const result = normalizeWordTimestamps([
      { text: "ไม่มีเวลา", start: null, end: null },
    ], 2)
    expect(result.words).toHaveLength(0)
    expect(result.dropped).toBe(1)
  })

  it("reports all nonempty words dropped when audio duration is invalid", () => {
    const result = normalizeWordTimestamps([
      { text: "ข้อความ", start: null, end: null },
    ], 0)
    expect(result.words).toHaveLength(0)
    expect(result.dropped).toBe(1)
  })
})

describe("segment timestamp normalization", () => {
  it("preserves real speech segments longer than 1.2 seconds", () => {
    const result = normalizeSegmentTimestamps([
      { text: "ประโยคยาว", start: 0.5, end: 4.6 },
      { text: "อีกประโยค", start: 5, end: 9.2 },
    ], 10)
    expect(result.segments[0].end - result.segments[0].start).toBeCloseTo(4.1)
    expect(result.segments[1].end - result.segments[1].start).toBeCloseTo(4.2)
  })

  it("uses the next real segment start to estimate a missing intermediate end", () => {
    const result = normalizeSegmentTimestamps([
      { text: "ช่วงแรก", start: 0.2, end: null },
      { text: "ช่วงถัดไป", start: 2.5, end: 4.8 },
    ], 6)
    expect(result.segments).toHaveLength(2)
    expect(result.segments[0].end).toBe(2.5)
    expect(result.segments[0].estimated).toBe(true)
    expect(result.segments[1].start).toBe(2.5)
  })

  it("does not stretch a final segment with no end to the audio duration", () => {
    const result = normalizeSegmentTimestamps([
      { text: "ช่วงที่จบไม่สมบูรณ์", start: 1, end: null },
    ], 8)
    expect(result.segments).toHaveLength(0)
    expect(result.dropped).toBe(1)
  })

  it("keeps segment text in the raw transcript path even when timing is dropped", () => {
    const text = "ประโยคสุดท้าย"
    const result = normalizeSegmentTimestamps([
      { text, start: null, end: null },
    ], 8)
    expect(result.segments).toHaveLength(0)
    expect(text).toBe("ประโยคสุดท้าย")
  })
})
