import { describe, expect, it } from 'vitest'
import {
  deserializeAutoEditorMetadata,
  serializeAutoEditorMetadata,
  type AutoEditorMetadataState,
} from './db'
import type { CaptionSettings, ScriptAlignmentResult } from './auto-editor/script-sync/types'

const settings: CaptionSettings = {
  preset: 'tiktok',
  targetMinWords: 1,
  targetMaxWords: 3,
  maxGraphemes: 16,
  minDuration: 0.28,
  maxDuration: 1.5,
  maxLines: 1,
  pauseThreshold: 0.32,
  respectSpeechPauses: true,
  preserveProtectedPhrases: true,
  maxWidth: 864,
}

const alignment: ScriptAlignmentResult = {
  originalScript: 'กระเป๋ากบราคา 99 บาท',
  actualTranscript: 'กระเป๋ากบราคาเก้าสิบเก้าบาท',
  alignedTokens: [{
    scriptTokenId: 'price',
    original: '99 บาท',
    sourceStart: 12,
    sourceEnd: 19,
    asrTokenIds: ['asr-price'],
    start: 2.2,
    end: 3.2,
    timingSource: 'segment-estimated',
    matchStatus: 'normalized',
    similarity: 1,
    estimated: true,
    needsReview: true,
  }],
  matchedTokenCount: 4,
  unmatchedTokenCount: 0,
  estimatedTokenCount: 1,
  timingCount: 4,
  coverage: 1,
  timingCoverage: 1,
  estimatedRatio: 0.25,
  warnings: ['บางคำใช้เวลาประมาณภายใน Segment'],
  numericMismatches: [],
  unmatchedTranscript: [],
  timingMode: 'segment',
}

const complete: AutoEditorMetadataState = {
  autoEditorMode: 'script-sync',
  scriptAlignment: alignment,
  autoCaptionSettings: settings,
  autoResolution: 1080,
}

describe('AUTO Editor metadata serialization', () => {
  it('saves populated metadata', () => {
    expect(serializeAutoEditorMetadata(complete)).toEqual({
      autoEditorMode: 'script-sync',
      scriptAlignment: alignment,
      autoCaptionSettings: settings,
      autoResolution: 1080,
    })
  })

  it('omits null values rather than writing null into optional fields', () => {
    expect(serializeAutoEditorMetadata({
      autoEditorMode: null,
      scriptAlignment: null,
      autoCaptionSettings: null,
      autoResolution: null,
    })).toEqual({})
  })

  it('does not mutate the React metadata state while creating a saved snapshot', () => {
    const source: AutoEditorMetadataState = { ...complete }
    const savedSnapshot = serializeAutoEditorMetadata(source)

    expect(source).toEqual(complete)
    expect(savedSnapshot).not.toBe(source)
    expect(savedSnapshot).toEqual({
      autoEditorMode: 'script-sync',
      scriptAlignment: alignment,
      autoCaptionSettings: settings,
      autoResolution: 1080,
    })
  })

  it('restores an older project with missing metadata as empty React state', () => {
    expect(deserializeAutoEditorMetadata({})).toEqual({
      autoEditorMode: null,
      scriptAlignment: null,
      autoCaptionSettings: null,
      autoResolution: null,
    })
  })

  it('round-trips a full Script Alignment result', () => {
    expect(deserializeAutoEditorMetadata(serializeAutoEditorMetadata(complete)).scriptAlignment)
      .toEqual(alignment)
  })

  it('preserves CaptionSettings after save and load', () => {
    expect(deserializeAutoEditorMetadata(serializeAutoEditorMetadata(complete)).autoCaptionSettings)
      .toEqual(settings)
  })

  it('preserves AutoEditorMode after save and load', () => {
    expect(deserializeAutoEditorMetadata(serializeAutoEditorMetadata(complete)).autoEditorMode)
      .toBe('script-sync')
  })

  it('preserves 720p resolution', () => {
    const saved = serializeAutoEditorMetadata({ ...complete, autoResolution: 720 })
    expect(deserializeAutoEditorMetadata(saved).autoResolution).toBe(720)
  })

  it('preserves 1080p resolution', () => {
    expect(deserializeAutoEditorMetadata(serializeAutoEditorMetadata(complete)).autoResolution)
      .toBe(1080)
  })

  it('preserves Estimated Timing metadata nested in alignment tokens', () => {
    const restored = deserializeAutoEditorMetadata(serializeAutoEditorMetadata(complete))
    expect(restored.scriptAlignment?.alignedTokens[0].estimated).toBe(true)
    expect(restored.scriptAlignment?.alignedTokens[0].timingSource).toBe('segment-estimated')
  })

  it('preserves Original Script separately from normalized matching data', () => {
    const restored = deserializeAutoEditorMetadata(serializeAutoEditorMetadata(complete))
    expect(restored.scriptAlignment?.originalScript).toBe('กระเป๋ากบราคา 99 บาท')
  })

  it('preserves actual ASR Transcript separately from Original Script', () => {
    const restored = deserializeAutoEditorMetadata(serializeAutoEditorMetadata(complete))
    expect(restored.scriptAlignment?.actualTranscript).toBe('กระเป๋ากบราคาเก้าสิบเก้าบาท')
    expect(restored.scriptAlignment?.actualTranscript).not.toBe(restored.scriptAlignment?.originalScript)
  })

  it('keeps manual caption edits and base project script/transcript alongside metadata', () => {
    const subtitle = {
      id: 'caption-1',
      text: 'แก้ไขข้อความแล้ว',
      start: 1,
      end: 2,
      estimated: true,
      manuallyEdited: true,
      timingSource: 'segment-estimated' as const,
    }
    const savedProject = {
      script: alignment.originalScript,
      transcript: alignment.actualTranscript,
      subtitles: [subtitle],
      ...serializeAutoEditorMetadata(complete),
    }
    expect(savedProject.script).toBe('กระเป๋ากบราคา 99 บาท')
    expect(savedProject.transcript).toBe('กระเป๋ากบราคาเก้าสิบเก้าบาท')
    expect(savedProject.subtitles[0]).toEqual(subtitle)
  })

  it('omits only null metadata while keeping non-null fields', () => {
    expect(serializeAutoEditorMetadata({
      autoEditorMode: 'auto-transcribe',
      scriptAlignment: null,
      autoCaptionSettings: settings,
      autoResolution: null,
    })).toEqual({
      autoEditorMode: 'auto-transcribe',
      autoCaptionSettings: settings,
    })
  })

  it('normalizes legacy records that explicitly contain null metadata', () => {
    expect(deserializeAutoEditorMetadata({
      autoEditorMode: null,
      scriptAlignment: null,
      autoCaptionSettings: null,
      autoResolution: null,
    })).toEqual({
      autoEditorMode: null,
      scriptAlignment: null,
      autoCaptionSettings: null,
      autoResolution: null,
    })
  })
})
