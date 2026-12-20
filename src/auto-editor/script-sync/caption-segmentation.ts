import { countGraphemes } from "./normalize-thai";
import type {
  AlignedScriptToken,
  CaptionSettings,
  ScriptAlignmentResult,
  SmartCaptionBlock,
  TimingSource,
} from "./types";

function uid(): string {
  return globalThis.crypto?.randomUUID?.() ??
    `caption-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function sourceFor(tokens: AlignedScriptToken[]): TimingSource {
  if (tokens.some(token => token.timingSource === "segment-estimated")) return "segment-estimated";
  if (tokens.some(token => token.timingSource === "anchor-interpolated")) return "anchor-interpolated";
  return tokens[0]?.timingSource ?? "unresolved";
}

/**
 * Only groups contiguous, timing-backed script tokens. An unresolved token
 * flushes the current caption so its text cannot be smuggled into a timed
 * substring spanning an unmatched source range.
 */
export function createCaptionBlocks(
  alignment: ScriptAlignmentResult,
  settings: CaptionSettings,
  measureText?: (text: string) => number,
): SmartCaptionBlock[] {
  const output: SmartCaptionBlock[] = [];
  let group: AlignedScriptToken[] = [];

  const flush = () => {
    if (!group.length) return;
    const first = group[0];
    const last = group[group.length - 1];
    const text = alignment.originalScript.slice(first.sourceStart, last.sourceEnd);
    const start = Math.min(...group.map(token => token.start ?? 0));
    const end = Math.max(...group.map(token => token.end ?? 0));
    if (text.trim() && end > start) {
      output.push({
        id: uid(),
        text,
        start,
        end,
        estimated: group.some(token => token.estimated),
        timingSource: sourceFor(group),
        scriptTokenIds: group.map(token => token.scriptTokenId),
        asrTokenIds: [...new Set(group.flatMap(token => token.asrTokenIds))],
        needsReview: group.some(token => token.needsReview),
        manuallyEdited: false,
      });
    }
    group = [];
  };

  for (const token of alignment.alignedTokens) {
    const hasValidTime =
      token.start !== null &&
      token.end !== null &&
      Number.isFinite(token.start) &&
      Number.isFinite(token.end) &&
      token.start >= 0 &&
      token.end > token.start;

    if (!hasValidTime || token.timingSource === "unresolved" || token.matchStatus === "unmatched") {
      flush();
      continue;
    }

    const next = [...group, token];
    const first = group[0] ?? token;
    const candidate = alignment.originalScript.slice(first.sourceStart, token.sourceEnd);
    const gap = group.length
      ? (token.start ?? 0) - (group[group.length - 1].end ?? 0)
      : 0;
    const width = measureText?.(candidate) ?? countGraphemes(candidate);
    const tooMany =
      next.length > settings.targetMaxWords ||
      countGraphemes(candidate) > settings.maxGraphemes;
    const tooWide = width > settings.maxWidth;
    const tooLong = (token.end ?? 0) - (first.start ?? 0) > settings.maxDuration;
    const pause = settings.respectSpeechPauses &&
      group.length > 0 &&
      gap > settings.pauseThreshold;

    if (group.length && (tooMany || tooWide || tooLong || pause)) flush();
    group.push(token);
  }

  flush();
  return output;
}
