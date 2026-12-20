import type { ScriptAlignmentResult } from "../../auto-editor/script-sync/types";

export default function AlignmentSummary({ result }: { result: ScriptAlignmentResult }) {
  const unmatchedScript = result.alignedTokens.filter(token => token.matchStatus === "unmatched");
  const unmatchedSpeech = result.unmatchedTranscript;

  return (
    <section className="auto-alignment-summary">
      <b>สรุปการจับคู่บทพูดกับเสียง</b>
      <div className="auto-alignment-metrics">
        <span>จับคู่ข้อความ {(result.coverage * 100).toFixed(0)}%</span>
        <span>มีเวลา {(result.timingCoverage * 100).toFixed(0)}%</span>
        <span>เวลาประมาณ {result.estimatedTokenCount}</span>
        <span>ต้องตรวจ {result.unmatchedTokenCount}</span>
      </div>
      {result.numericMismatches.length > 0 && (
        <div className="auto-warning">
          <b>พบราคาหรือตัวเลขที่ต่างกัน</b>
          {result.numericMismatches.map((item, index) => (
            <p key={index}>บท: {item.scriptText} · เสียง: {item.transcriptText}</p>
          ))}
        </div>
      )}
      {unmatchedScript.length > 0 && (
        <div className="auto-warning" role="status">
          <b>ข้อความในบทที่ยังจับคู่กับเสียงไม่ได้</b>
          <ul>{unmatchedScript.map(token => <li key={token.scriptTokenId}>{token.original}</li>)}</ul>
        </div>
      )}
      {unmatchedSpeech.length > 0 && (
        <div className="auto-warning" role="status">
          <b>ข้อความที่ได้ยิน แต่ไม่มีในบทต้นฉบับ</b>
          <p>{unmatchedSpeech.join(" · ")}</p>
        </div>
      )}
      {result.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
      <small>Coverage เป็นค่าประมาณการจับคู่ข้อความ ไม่ใช่ Accuracy ของเวลาเสียงพูด</small>
    </section>
  );
}
