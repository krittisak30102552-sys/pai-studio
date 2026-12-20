import { describe, expect, it } from "vitest";
import { createManualCaptionAtTime } from "./quick-caption";
import type { Caption } from "./subtitles";

const caption = (id: string, start: number, end: number): Caption => ({
  id, text: id, start, end, timingMode: "word", timingSource: "asr-word",
});

describe("manual caption insertion", () => {
  it("inserts at the playhead in timeline order without overlapping neighbors", () => {
    const result = createManualCaptionAtTime([
      caption("first", 0, 1),
      caption("last", 2.5, 3),
    ], 1.5, "manual");
    expect(result?.map(item => item.id)).toEqual(["first", "manual", "last"]);
    expect(result?.[1].start).toBe(1.5);
    expect(result?.[1].end).toBe(2.3);
    expect(result?.[1].timingSource).toBe("manual");
  });

  it("places a new caption after the caption containing the playhead", () => {
    const result = createManualCaptionAtTime([
      caption("active", 0, 1),
      caption("next", 2, 3),
    ], 0.4, "manual");
    expect(result?.map(item => item.id)).toEqual(["active", "manual", "next"]);
    expect(result?.[1].start).toBe(1);
  });

  it("returns null when the next interval is too short", () => {
    const result = createManualCaptionAtTime([
      caption("previous", 0, 2),
      caption("next", 2.08, 3),
    ], 1, "manual");
    expect(result).toBeNull();
  });
});
