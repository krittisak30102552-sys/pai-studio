export interface SpeechRange {
  start: number
  end: number
  meanRms: number
}

export interface AudioAnalysisOptions {
  windowMs?: number
  mergeGapMs?: number
  minimumSpeechMs?: number
  edgePaddingMs?: number
}

export interface AudioAnalysisResult {
  duration: number
  sampleRate: number
  windowMs: number
  threshold: number
  noiseFloor: number
  peakRms: number
  speechRanges: SpeechRange[]
  voicedDuration: number
}

export interface TimedScriptSegment {
  text: string
  graphemeCount?: number
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback
}

function quantile(values: number[], proportion: number): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.max(0, Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * proportion)))
  return sorted[index]
}

/**
 * Detect approximate voiced regions from decoded PCM samples.
 * This measures energy only; it does not recognize words or verify the script.
 */
export function analyzePcmSamples(
  channels: readonly Float32Array[],
  sampleRate: number,
  options: AudioAnalysisOptions = {},
): AudioAnalysisResult {
  const validChannels = channels.filter(channel => channel && channel.length > 0)
  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 0
  const sampleCount = validChannels.length
    ? Math.min(...validChannels.map(channel => channel.length))
    : 0
  const duration = safeRate > 0 ? sampleCount / safeRate : 0
  const windowMs = Math.max(10, Math.min(100, finite(options.windowMs ?? 25, 25)))
  const windowSamples = Math.max(1, Math.round(safeRate * windowMs / 1000))
  const rmsValues: number[] = []

  if (safeRate > 0 && sampleCount > 0) {
    for (let start = 0; start < sampleCount; start += windowSamples) {
      const end = Math.min(sampleCount, start + windowSamples)
      let sumSquares = 0
      let count = 0
      for (const channel of validChannels) {
        for (let index = start; index < end; index++) {
          const sample = finite(channel[index], 0)
          sumSquares += sample * sample
          count += 1
        }
      }
      rmsValues.push(count ? Math.sqrt(sumSquares / count) : 0)
    }
  }

  const peakRms = rmsValues.length ? Math.max(...rmsValues) : 0
  const noiseFloor = quantile(rmsValues, 0.2)
  const threshold = Math.max(0.001, noiseFloor * 2.2, peakRms * 0.075)
  const active = rmsValues.map(value => value >= threshold)
  const mergeGapMs = Math.max(0, finite(options.mergeGapMs ?? 150, 150))
  const minimumSpeechMs = Math.max(0, finite(options.minimumSpeechMs ?? 80, 80))
  const edgePaddingMs = Math.max(0, finite(options.edgePaddingMs ?? 45, 45))
  const mergeWindows = Math.floor(mergeGapMs / windowMs)
  const ranges: SpeechRange[] = []

  let index = 0
  while (index < active.length) {
    if (!active[index]) {
      index += 1
      continue
    }

    const startIndex = index
    let lastActive = index
    let gap = 0
    let sum = rmsValues[index]
    let count = 1
    index += 1

    while (index < active.length) {
      if (active[index]) {
        lastActive = index
        sum += rmsValues[index]
        count += 1
        gap = 0
      } else {
        gap += 1
        if (gap > mergeWindows) break
      }
      index += 1
    }

    const rawStart = startIndex * windowMs / 1000
    const rawEnd = Math.min(duration, (lastActive + 1) * windowMs / 1000)
    if ((rawEnd - rawStart) * 1000 < minimumSpeechMs) continue

    const padded: SpeechRange = {
      start: Math.max(0, rawStart - edgePaddingMs / 1000),
      end: Math.min(duration, rawEnd + edgePaddingMs / 1000),
      meanRms: count ? sum / count : 0,
    }
    const previous = ranges[ranges.length - 1]
    if (previous && padded.start <= previous.end) {
      const previousDuration = previous.end - previous.start
      const nextDuration = padded.end - padded.start
      const totalDuration = previousDuration + nextDuration
      previous.meanRms = totalDuration > 0
        ? (previous.meanRms * previousDuration + padded.meanRms * nextDuration) / totalDuration
        : Math.max(previous.meanRms, padded.meanRms)
      previous.end = Math.max(previous.end, padded.end)
    } else {
      ranges.push(padded)
    }
  }

  const voicedDuration = ranges.reduce((sum, range) => sum + Math.max(0, range.end - range.start), 0)
  return {
    duration,
    sampleRate: safeRate,
    windowMs,
    threshold,
    noiseFloor,
    peakRms,
    speechRanges: ranges,
    voicedDuration,
  }
}

function countGraphemes(text: string): number {
  const Segmenter = (Intl as unknown as {
    Segmenter?: new (locales?: string | string[], options?: { granularity: 'grapheme' }) =>
      { segment(input: string): Iterable<{ segment: string }> }
  }).Segmenter
  if (Segmenter) {
    try {
      return Array.from(new Segmenter('th', { granularity: 'grapheme' }).segment(text)).length
    } catch {
      // Use Unicode code points if this runtime has no usable Segmenter.
    }
  }
  return Array.from(text).length
}

/**
 * Place original script segments over the detected voiced timeline.
 * Segment durations are weighted by grapheme count, while silence gaps remain gaps.
 */
export function alignSegmentsToSpeech(
  segments: readonly TimedScriptSegment[],
  analysis: AudioAnalysisResult,
): Array<{ text: string; start: number; end: number; estimated: true; timingSource: 'audio-assisted' }> {
  const ranges = analysis.speechRanges
    .filter(range => Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start)
    .map(range => ({
      start: Math.max(0, range.start),
      end: Math.min(analysis.duration, range.end),
    }))
    .filter(range => range.end > range.start)

  if (!segments.length || !ranges.length) return []
  const rangeDurations = ranges.map(range => range.end - range.start)
  const voicedDuration = rangeDurations.reduce((sum, value) => sum + value, 0)
  if (!(voicedDuration > 0) || !(analysis.duration > 0)) return []

  const mapVoicedOffset = (offset: number, preferNext: boolean): number => {
    const bounded = Math.max(0, Math.min(voicedDuration, offset))
    let elapsed = 0
    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index]
      const length = rangeDurations[index]
      const edge = elapsed + length
      if (bounded < edge || (!preferNext && bounded <= edge) || index === ranges.length - 1) {
        return Math.min(range.end, Math.max(range.start, range.start + bounded - elapsed))
      }
      elapsed = edge
    }
    return ranges[ranges.length - 1].end
  }

  const weights = segments.map(segment => Math.max(1, finite(segment.graphemeCount ?? countGraphemes(segment.text), 1)))
  const totalWeight = weights.reduce((sum, value) => sum + value, 0) || 1
  let cumulative = 0

  return segments.map((segment, index) => {
    const startOffset = voicedDuration * cumulative / totalWeight
    cumulative += weights[index]
    const endOffset = index === segments.length - 1
      ? voicedDuration
      : voicedDuration * cumulative / totalWeight
    const start = mapVoicedOffset(startOffset, true)
    const end = mapVoicedOffset(endOffset, false)

    return {
      text: segment.text,
      start: Math.max(0, Math.min(analysis.duration, start)),
      end: Math.max(start, Math.min(analysis.duration, end)),
      estimated: true,
      timingSource: 'audio-assisted' as const,
    }
  })
}
