import type { Caption } from "./subtitles";

export function createManualCaptionAtTime(
  captions: Caption[],
  currentTime: number,
  id: string,
): Caption[] | null {
  if (!Number.isFinite(currentTime)) return null;

  const ordered = [...captions].sort((a, b) => a.start - b.start);
  const time = Math.max(0, currentTime);
  const previousEnd = ordered
    .filter(item => item.start <= time)
    .reduce((latest, item) => Math.max(latest, item.end), 0);
  const start = Math.max(time, previousEnd);
  const next = ordered.find(item => item.start >= start);
  const end = Math.min(start + 0.8, next?.start ?? start + 0.8);

  if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < 0.12) {
    return null;
  }

  const caption: Caption = {
    id,
    text: "",
    start,
    end,
    estimated: false,
    timingSource: "manual",
    manuallyEdited: true,
    needsReview: true,
    scriptTokenIds: [],
    asrTokenIds: [],
  };

  const insertionIndex = ordered.findIndex(item => item.start > start);
  if (insertionIndex < 0) return [...ordered, caption];
  return [...ordered.slice(0, insertionIndex), caption, ...ordered.slice(insertionIndex)];
}
