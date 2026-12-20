import type { Caption } from "../../auto-editor/subtitles";
import { createManualCaptionAtTime } from "../../auto-editor/quick-caption";
import { splitTextAtWordBoundary } from "../../subtitles";

function uid(): string {
  return globalThis.crypto?.randomUUID?.() ?? `manual-${Date.now()}-${Math.random()}`;
}

export default function QuickCaptionEditor({
  captions, currentTime, onChange, onSeek, disabled = false,
}: {
  captions: Caption[];
  currentTime: number;
  onChange: (captions: Caption[]) => void;
  onSeek: (time: number) => void;
  disabled?: boolean;
}) {
  function update(id: string, patch: Partial<Caption>) {
    onChange(captions.map(item => item.id === id ? { ...item, ...patch } : item));
  }

  function split(item: Caption) {
    const parts = splitTextAtWordBoundary(item.text);
    if (!parts) return;
    const midpoint = (item.start + item.end) / 2;
    const common = {
      estimated: true,
      timingMode: "estimated" as const,
      timingSource: "anchor-interpolated" as const,
      manuallyEdited: true,
    };
    const first = { ...item, ...common, text: parts[0], end: midpoint };
    const second = { ...item, ...common, id: uid(), text: parts[1], start: midpoint };
    const index = captions.findIndex(value => value.id === item.id);
    onChange([...captions.slice(0, index), first, second, ...captions.slice(index + 1)]);
  }

  function merge(index: number) {
    if (index >= captions.length - 1) return;
    const first = captions[index], second = captions[index + 1];
    onChange([
      ...captions.slice(0, index),
      {
        ...first,
        text: `${first.text}${/[A-Za-z0-9]$/u.test(first.text) && /^[A-Za-z0-9]/u.test(second.text) ? " " : ""}${second.text}`,
        end: second.end,
        timingMode: undefined,
        timingSource: "manual",
        manuallyEdited: true,
        estimated: first.estimated || second.estimated,
        needsReview: first.needsReview || second.needsReview,
        scriptTokenIds: [...(first.scriptTokenIds ?? []), ...(second.scriptTokenIds ?? [])],
        asrTokenIds: [...new Set([...(first.asrTokenIds ?? []), ...(second.asrTokenIds ?? [])])],
      },
      ...captions.slice(index + 2),
    ]);
  }

  return (
    <section className="auto-quick-editor">
      <div className="auto-caption-heading">
        <div><b>แก้ไขคำบรรยาย</b><small>{captions.length} ช่วง · เลือกเพื่อเลื่อนไปยังเวลาเริ่ม</small></div>
        <button
          type="button"
          className="auto-secondary"
          disabled={disabled}
          onClick={() => {
            const next = createManualCaptionAtTime(captions, currentTime, uid());
            if (!next) {
              window.alert("ตำแหน่งนี้ไม่มีช่วงเวลาว่างพอสำหรับเพิ่มคำบรรยาย กรุณาเลือกเวลาอื่น");
              return;
            }
            onChange(next);
          }}
        >เพิ่มคำบรรยาย</button>
      </div>
      <div className="auto-caption-items">
        {captions.map((caption, index) => (
          <article key={caption.id} className={currentTime >= caption.start && currentTime < caption.end ? "auto-caption-item is-current" : "auto-caption-item"}>
            <span>{String(index + 1).padStart(2, "0")}</span>
            <div className="auto-quick-caption-fields">
              <small>{caption.start.toFixed(2)} – {caption.end.toFixed(2)} วินาที{caption.estimated ? " · เวลาประมาณ" : ""}{caption.needsReview ? " · ต้องตรวจ" : ""}</small>
              <textarea rows={2} disabled={disabled} value={caption.text} aria-label={`ข้อความคำบรรยาย ${index + 1}`} onChange={event => update(caption.id, { text: event.target.value, manuallyEdited: true })}/>
              <div className="auto-quick-caption-actions">
                <label>เริ่ม<input type="number" min={0} step={0.01} disabled={disabled} value={Number(caption.start.toFixed(2))} onChange={event => update(caption.id, { start: Number(event.target.value), timingMode: undefined, timingSource: "manual", manuallyEdited: true, estimated: false })}/></label>
                <label>จบ<input type="number" min={0} step={0.01} disabled={disabled} value={Number(caption.end.toFixed(2))} onChange={event => update(caption.id, { end: Number(event.target.value), timingMode: undefined, timingSource: "manual", manuallyEdited: true, estimated: false })}/></label>
                <button type="button" className="auto-secondary" onClick={() => onSeek(caption.start)}>ไปยังเวลา</button>
                <button type="button" className="auto-secondary" disabled={disabled} onClick={() => split(caption)}>แบ่ง</button>
                <button type="button" className="auto-secondary" disabled={disabled || index === captions.length - 1} onClick={() => merge(index)}>รวมถัดไป</button>
                <button type="button" className="auto-secondary" disabled={disabled} onClick={() => { if (window.confirm("ลบคำบรรยายช่วงนี้หรือไม่?")) onChange(captions.filter(item => item.id !== caption.id)); }}>ลบ</button>
              </div>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
