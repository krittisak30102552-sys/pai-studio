import { groupScriptByWidth, type Caption, type TextMeasure, type TimedWord } from "./subtitles"

interface Token {
  text: string
  start: number
  end: number
}

function wordTokens(text: string): Token[] {
  if (typeof Intl.Segmenter === "undefined") {
    return Array.from(text.matchAll(/[\p{L}\p{N}]+/gu), match => ({
      text: match[0],
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
    }))
  }
  return Array.from(new Intl.Segmenter("th", { granularity: "word" }).segment(text))
    .filter(part => part.isWordLike)
    .map(part => ({ text: part.segment, start: part.index, end: part.index + part.segment.length }))
}

function normalizeToken(value: string): string {
  return value.toLocaleLowerCase("en").replace(/[^\p{L}\p{M}\p{N}]+/gu, "")
}

function editDistance(a: string, b: string): number {
  const left = Array.from(a)
  const right = Array.from(b)
  const row = Array.from({ length: right.length + 1 }, (_, i) => i)
  for (let i = 1; i <= left.length; i++) {
    let diagonal = row[0]
    row[0] = i
    for (let j = 1; j <= right.length; j++) {
      const previous = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (left[i - 1] === right[j - 1] ? 0 : 1))
      diagonal = previous
    }
  }
  return row[right.length]
}

export interface ScriptAlignmentResult {
  captions: Caption[]
  matchedTokens: number
  totalTokens: number
  matchRatio: number
  unmatchedGroups: number
}

export function alignOriginalScript(
  script: string,
  recognizedWords: TimedWord[],
  measureText: TextMeasure,
): ScriptAlignmentResult {
  const scriptTokens = wordTokens(script)
  const asrTokens = recognizedWords.flatMap(word => wordTokens(word.text).map(token => ({
    ...token,
    audioStart: word.start,
    audioEnd: word.end,
  })))

  if (!scriptTokens.length || !asrTokens.length) {
    return { captions: [], matchedTokens: 0, totalTokens: scriptTokens.length, matchRatio: 0, unmatchedGroups: 0 }
  }

  const rows = scriptTokens.length + 1
  const columns = asrTokens.length + 1
  const score = Array.from({ length: rows }, () => new Float64Array(columns))
  const step = Array.from({ length: rows }, () => new Uint8Array(columns))
  const gapPenalty = 0.9

  for (let i = 1; i < rows; i++) {
    score[i][0] = i * gapPenalty
    step[i][0] = 1
  }
  for (let j = 1; j < columns; j++) {
    score[0][j] = j * gapPenalty
    step[0][j] = 2
  }

  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < columns; j++) {
      const a = normalizeToken(scriptTokens[i - 1].text)
      const b = normalizeToken(asrTokens[j - 1].text)
      const maxLength = Math.max(a.length, b.length, 1)
      const substitution = editDistance(a, b) / maxLength
      const diagonal = score[i - 1][j - 1] + substitution
      const deletion = score[i - 1][j] + gapPenalty
      const insertion = score[i][j - 1] + gapPenalty
      if (diagonal <= deletion && diagonal <= insertion) {
        score[i][j] = diagonal
        step[i][j] = 0
      } else if (deletion <= insertion) {
        score[i][j] = deletion
        step[i][j] = 1
      } else {
        score[i][j] = insertion
        step[i][j] = 2
      }
    }
  }

  const matched = new Map<number, TimedWord>()
  let i = scriptTokens.length
  let j = asrTokens.length
  while (i > 0 || j > 0) {
    const direction = step[i][j]
    if (i > 0 && j > 0 && direction === 0) {
      const a = normalizeToken(scriptTokens[i - 1].text)
      const b = normalizeToken(asrTokens[j - 1].text)
      const similarity = 1 - editDistance(a, b) / Math.max(a.length, b.length, 1)
      if (similarity >= 0.55) {
        matched.set(i - 1, {
          text: scriptTokens[i - 1].text,
          start: asrTokens[j - 1].audioStart,
          end: asrTokens[j - 1].audioEnd,
        })
      }
      i -= 1
      j -= 1
    } else if (i > 0 && (direction === 1 || j === 0)) {
      i -= 1
    } else if (j > 0) {
      j -= 1
    } else {
      break
    }
  }

  const groups = groupScriptByWidth(script, measureText)
  const captions: Caption[] = []
  let unmatchedGroups = 0
  for (const group of groups) {
    const indices = scriptTokens
      .map((token, index) => token.start < group.endOffset && token.end > group.startOffset ? index : -1)
      .filter(index => index >= 0)
    const times = indices.map(index => matched.get(index)).filter((word): word is TimedWord => Boolean(word))
    if (!times.length) {
      unmatchedGroups += 1
      continue
    }
    captions.push({
      id: crypto.randomUUID?.() ?? `script-${group.startOffset}-${group.endOffset}`,
      text: group.text,
      start: Math.min(...times.map(word => word.start)),
      end: Math.max(...times.map(word => word.end)),
    })
  }

  const matchedTokens = matched.size
  return {
    captions,
    matchedTokens,
    totalTokens: scriptTokens.length,
    matchRatio: matchedTokens / scriptTokens.length,
    unmatchedGroups,
  }
}
