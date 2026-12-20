import { useEffect, useRef, useState } from "react"
import { alignOriginalScript } from "./auto-editor/alignment"
import { groupTimedWords, type Caption, type TimedWord } from "./auto-editor/subtitles"
import { renderVideoWithSubtitles, type RenderResult } from "./auto-editor/video-renderer"

export interface AutoEditorProject {
  video: File
  narration: File
  transcript: string
  words: TimedWord[]
  captions: Caption[]
  fps: 30 | 60
  captionSource: 'ai' | 'manual'
}

interface AutoEditorProps {
  onOpenProEditor: (project?: AutoEditorProject) => void
}

interface PreparedModel {
  modelId: string
  dtype: string
  totalBytes: number
  cached: boolean
  dtypes: string[]
}

type WorkerMessage =
  | { type: "status"; message: string; detail?: string }
  | { type: "prepared"; modelId: string; dtype: string; totalBytes: number; cached: boolean; dtypes: string[] }
  | { type: "model-progress"; status: string; progress?: number; file?: string; loaded?: number; total?: number }
  | { type: "runtime"; device: string }
  | { type: "transcribed"; text: string; words: TimedWord[]; timingWarnings?: number; droppedWords?: number }
  | { type: "error"; message: string }

type Phase = "idle" | "checking" | "consent" | "loading" | "transcribing" | "alignment" | "rendering" | "done" | "error"

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "ขนาดไฟล์ยังไม่พร้อมให้ตรวจสอบ"
  if (bytes >= 1024 ** 3) return `ประมาณ ${(bytes / 1024 ** 3).toFixed(2)} GB`
  return `ประมาณ ${(bytes / 1024 ** 2).toFixed(1)} MB`
}


async function decodeAudioTo16k(file: File, context: AudioContext): Promise<Float32Array> {
  const decoded = await context.decodeAudioData(await file.arrayBuffer())
  const sourceLength = decoded.length
  const sourceRate = decoded.sampleRate
  const targetLength = Math.max(1, Math.ceil(sourceLength * 16000 / sourceRate))
  const mono = new Float32Array(sourceLength)
  for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
    const channelData = decoded.getChannelData(channel)
    for (let index = 0; index < sourceLength; index++) mono[index] += channelData[index] / decoded.numberOfChannels
  }
  const output = new Float32Array(targetLength)
  const ratio = sourceRate / 16000
  for (let index = 0; index < targetLength; index++) {
    const position = index * ratio
    const left = Math.min(sourceLength - 1, Math.floor(position))
    const right = Math.min(sourceLength - 1, left + 1)
    const amount = position - left
    output[index] = mono[left] * (1 - amount) + mono[right] * amount
  }
  return output
}

export default function AutoEditor({ onOpenProEditor }: AutoEditorProps) {
  const [video, setVideo] = useState<File | null>(null)
  const [narration, setNarration] = useState<File | null>(null)
  const [videoUrl, setVideoUrl] = useState("")
  const [script, setScript] = useState("")
  const [fps, setFps] = useState<30 | 60>(60)
  const [phase, setPhase] = useState<Phase>("idle")
  const [status, setStatus] = useState("เลือกวิดีโอและเสียงพากย์เพื่อเริ่มต้น")
  const [progress, setProgress] = useState<number | null>(null)
  const [prepared, setPrepared] = useState<PreparedModel | null>(null)
  const [recognizedText, setRecognizedText] = useState("")
  const [recognizedWords, setRecognizedWords] = useState<TimedWord[]>([])
  const [captions, setCaptions] = useState<Caption[]>([])
  const [alignmentWarning, setAlignmentWarning] = useState("")
  const [timingNote, setTimingNote] = useState("")
  const [rendered, setRendered] = useState<RenderResult | null>(null)
  const [renderUrl, setRenderUrl] = useState("")
  const [runtime, setRuntime] = useState("")
  const [error, setError] = useState("")
  const workerRef = useRef<Worker | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const videoUrlRef = useRef("")
  const renderUrlRef = useRef("")

  useEffect(() => {
    return () => {
      workerRef.current?.terminate()
      abortRef.current?.abort()
      if (audioContextRef.current && audioContextRef.current.state !== "closed") void audioContextRef.current.close()
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current)
      if (renderUrlRef.current) URL.revokeObjectURL(renderUrlRef.current)
    }
  }, [])

  function getWorker(): Worker {
    if (workerRef.current) return workerRef.current
    const worker = new Worker(new URL("./auto-editor/transcription.worker.js", import.meta.url), { type: "module" })
    worker.onmessage = event => {
      const message = event.data as WorkerMessage
      if (message.type === "status") {
        setStatus(message.message)
        if (message.detail) setError(message.detail)
      } else if (message.type === "prepared") {
        setPrepared(message)
        setPhase("consent")
        setProgress(null)
        setStatus(message.cached ? "โมเดล Whisper อยู่ในแคชของเบราว์เซอร์แล้ว" : "ตรวจสอบโมเดลเสร็จแล้ว พร้อมขออนุญาตดาวน์โหลด")
        if (message.cached) void beginTranscription()
      } else if (message.type === "model-progress") {
        if (message.status === "progress_total" && typeof message.progress === "number") {
          setProgress(Math.max(0, Math.min(1, message.progress / 100)))
          setStatus("กำลังดาวน์โหลดไฟล์โมเดล AI...")
        } else if (message.status === "progress" && typeof message.progress === "number") {
          setProgress(Math.max(0, Math.min(1, message.progress / 100)))
        }
      } else if (message.type === "runtime") {
        setRuntime(message.device === "webgpu" ? "WebGPU" : "WASM CPU")
      } else if (message.type === "transcribed") {
        if ((message.timingWarnings ?? 0) > 0 || (message.droppedWords ?? 0) > 0) {
          setTimingNote(`กู้คืนเวลา ${message.timingWarnings ?? 0} จุด และไม่สามารถจัดเวลาได้ ${message.droppedWords ?? 0} คำ โปรดตรวจทานคำบรรยายก่อนส่งออก`)
        }
        setRecognizedText(message.text)
        setRecognizedWords(message.words)
        void processTranscription(message.words, message.text)
      } else if (message.type === "error") {
        setError(message.message)
        setStatus("ไม่สามารถประมวลผลต่อได้")
        setPhase("error")
      }
    }
    worker.onerror = event => {
      worker.terminate()
      if (workerRef.current === worker) workerRef.current = null
      setError(event.message || "เกิดข้อผิดพลาดใน AI Worker")
      setPhase("error")
      setStatus("AI Worker หยุดทำงาน")
    }
    workerRef.current = worker
    return worker
  }

  function setVideoFile(file: File | null) {
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current)
    videoUrlRef.current = file ? URL.createObjectURL(file) : ""
    setVideoUrl(videoUrlRef.current)
    setVideo(file)
    resetResult()
  }

  function resetResult() {
    if (renderUrlRef.current) URL.revokeObjectURL(renderUrlRef.current)
    renderUrlRef.current = ""
    setRenderUrl("")
    setRendered(null)
    setCaptions([])
    setRecognizedText("")
    setRecognizedWords([])
    setAlignmentWarning("")
    setTimingNote("")
    setError("")
    setProgress(null)
    setPrepared(null)
    setPhase("idle")
    setStatus("เลือกวิดีโอและเสียงพากย์เพื่อเริ่มต้น")
  }

  async function activateAudioContext(): Promise<AudioContext> {
    const Ctor = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) throw new Error("เบราว์เซอร์นี้ไม่รองรับ Web Audio API")
    if (!audioContextRef.current || audioContextRef.current.state === "closed") {
      audioContextRef.current = new Ctor({ sampleRate: 48000 })
    }
    await audioContextRef.current.resume()
    return audioContextRef.current
  }

  async function start() {
    setError("")
    setAlignmentWarning("")
    setTimingNote("")
    if (!video || !narration) {
      setError("กรุณาเลือกทั้งไฟล์วิดีโอและไฟล์เสียงพากย์ก่อน")
      return
    }

    try {
      await activateAudioContext()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "เปิด AudioContext ไม่สำเร็จ")
      return
    }

    if (!prepared) {
      setPhase("checking")
      setStatus("กำลังตรวจสอบโมเดล AI และขนาดไฟล์ดาวน์โหลด...")
      setProgress(null)
      getWorker().postMessage({ type: "prepare" })
      return
    }

    if (!prepared.cached) {
      setPhase("consent")
      setError("")
      return
    }
    await beginTranscription()
  }

  async function approveModelDownload() {
    if (!prepared) return
    if (!prepared.cached) {
      const accepted = window.confirm(
        `อนุญาตให้ดาวน์โหลดโมเดล ${prepared.modelId} (${formatBytes(prepared.totalBytes)}) จาก Hugging Face เพื่อใช้ถอดเสียงในอุปกรณ์นี้หรือไม่? ไฟล์วิดีโอและเสียงของคุณจะไม่ถูกอัปโหลด`
      )
      if (!accepted) return
    }
    await beginTranscription()
  }

  async function beginTranscription() {
    if (!narration) return
    try {
      setError("")
      setPhase("loading")
      setProgress(null)
      setStatus("กำลังอ่านและแปลงเสียงเป็น 16 kHz mono...")
      const context = await activateAudioContext()
      const audio = await decodeAudioTo16k(narration, context)
      if (!audio.length) throw new Error("ไฟล์เสียงไม่มีข้อมูลสำหรับถอดเสียง")
      setPhase("transcribing")
      setStatus("กำลังเตรียมโมเดลและถอดเสียงภาษาไทย...")
      const worker = getWorker()
      worker.postMessage({ type: "transcribe", audio }, [audio.buffer as ArrayBuffer])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "เตรียมเสียงไม่สำเร็จ")
      setPhase("error")
    }
  }

  function makeMeasureText() {
    const canvas = document.createElement("canvas")
    const context = canvas.getContext("2d")
    if (!context) throw new Error("เบราว์เซอร์ไม่สามารถวัดความกว้างข้อความได้")
    context.font = '800 72px Kanit, "Noto Sans Thai", Tahoma, sans-serif'
    return (text: string) => context.measureText(text).width
  }

  async function processTranscription(words: TimedWord[], transcript: string) {
    try {
      if (!words.length) throw new Error("AI ไม่พบคำพูดที่มี Timestamp ในไฟล์เสียงนี้")
      setStatus("กำลังจัดกลุ่มคำตาม Timestamp และความกว้างข้อความ...")
      await document.fonts.load("800 72px Kanit").catch(() => undefined)
      await document.fonts.ready
      const measureText = makeMeasureText()
      let nextCaptions: Caption[]
      if (script.trim()) {
        const aligned = alignOriginalScript(script, words, measureText)
        if (aligned.matchRatio < 0.82 || aligned.unmatchedGroups > 0) {
          setRecognizedWords(words)
          setRecognizedText(transcript)
          setAlignmentWarning(
            `บทพูดต้นฉบับจับคู่กับเสียงได้ ${Math.round(aligned.matchRatio * 100)}% และมี ${aligned.unmatchedGroups} ช่วงที่ไม่มีเวลาพูดตรงกัน ระบบหยุดก่อน Render เพื่อไม่ใส่เวลาเดาให้ข้อความที่ไม่ตรงเสียง`
          )
          setPhase("alignment")
          setStatus("พบความคลาดเคลื่อนระหว่างบทพูดกับเสียง")
          setCaptions(aligned.captions)
          return
        }
        nextCaptions = aligned.captions
      } else {
        nextCaptions = groupTimedWords(words, measureText, { maxWidth: 864, maxDuration: 2.4, maxGraphemes: 24 })
      }
      if (!nextCaptions.length) throw new Error("ไม่สามารถสร้างคำบรรยายจาก Timestamp ที่ได้รับได้")
      setCaptions(nextCaptions)
      await render(nextCaptions)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "สร้างคำบรรยายไม่สำเร็จ")
      setPhase("error")
    }
  }

  async function render(nextCaptions: Caption[]) {
    if (!video || !narration) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    try {
      setPhase("rendering")
      setProgress(0)
      setStatus("กำลังเตรียมฟอนต์และรวมวิดีโอกับเสียงพากย์...")
      const audioContext = audioContextRef.current
      if (!audioContext || audioContext.state === "closed") throw new Error("AudioContext ปิดก่อนเริ่ม Render กรุณากดเริ่มตัดต่ออีกครั้ง")
      const result = await renderVideoWithSubtitles({
        video,
        narration,
        audioContext,
        captions: nextCaptions,
        fps,
        signal: controller.signal,
        onStatus: setStatus,
        onProgress: setProgress,
      })
      const url = URL.createObjectURL(result.blob)
      if (renderUrlRef.current) URL.revokeObjectURL(renderUrlRef.current)
      renderUrlRef.current = url
      setRenderUrl(url)
      setRendered(result)
      setPhase("done")
      setProgress(1)
      setStatus("สร้างวิดีโอพร้อมคำบรรยายสำเร็จ")
    } catch (cause) {
      if (controller.signal.aborted) {
        setPhase("idle")
        setStatus("ยกเลิกการประมวลผลแล้ว")
        setProgress(null)
      } else {
        setPhase("error")
        setError(cause instanceof Error ? cause.message : "Render วิดีโอไม่สำเร็จ")
      }
    }
  }

  function useAiTranscript() {
    if (!recognizedWords.length) return
    try {
      const captionsFromTranscript = groupTimedWords(recognizedWords, makeMeasureText(), {
        maxWidth: 864,
        maxDuration: 2.4,
        maxGraphemes: 30,
      })
      setAlignmentWarning("")
      setCaptions(captionsFromTranscript)
      void render(captionsFromTranscript)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "จัดคำบรรยายไม่สำเร็จ")
      setPhase("error")
    }
  }

  function cancelProcessing() {
    abortRef.current?.abort()
    workerRef.current?.postMessage({ type: "cancel" })
    workerRef.current?.terminate()
    workerRef.current = null
    if (audioContextRef.current && audioContextRef.current.state !== "closed") void audioContextRef.current.close()
    audioContextRef.current = null
    setPrepared(null)
    setPhase("idle")
    setProgress(null)
    setStatus("ยกเลิกการประมวลผลแล้ว")
  }

  function newClip() {
    cancelProcessing()
    setVideoFile(null)
    setNarration(null)
    setScript("")
    resetResult()
  }

  function openInProEditor() {
    if (!rendered || !video || !narration || !captions.length) return
    onOpenProEditor({
      video, narration, transcript: recognizedText, words: recognizedWords,
      captions, fps, captionSource: script.trim() ? "manual" : "ai",
    })
  }

  const busy = ["checking", "loading", "transcribing", "rendering"].includes(phase)
  const needsPermission = phase === "consent" && prepared && !prepared.cached
  const canStart = Boolean(video && narration) && !busy

  return (
    <main className="auto-editor">
      <header className="auto-header">
        <div className="auto-brand">
          <span className="auto-brand-mark">P</span>
          <span><b>PAI STUDIO</b><small>AUTO EDITOR</small></span>
        </div>
        <button className="auto-pro-link" onClick={() => onOpenProEditor()}>เปิด PRO EDITOR</button>
      </header>

      <section className="auto-content">
        <div className="auto-intro">
          <span className="auto-eyebrow">PAI AUTO EDITOR</span>
          <h1>สร้างคลิปพร้อมคำบรรยายอัตโนมัติ</h1>
          <p>ใส่วิดีโอและเสียงพากย์ แล้วให้ระบบถอดเสียงภาษาไทย จัดคำบรรยาย และเรนเดอร์เป็นไฟล์วิดีโอให้โดยอัตโนมัติ</p>
        </div>

            {timingNote && <div className="auto-warning">{timingNote}</div>}

        {phase !== "done" ? (
          <section className="auto-work-card">
            <div className="auto-upload-grid">
              <label className="auto-upload-field">
                <span className="auto-field-title">1. เลือกคลิปวิดีโอ</span>
                <span className="auto-drop-zone"><b>{video ? "เลือกวิดีโอแล้ว" : "คลิกเพื่อเลือกวิดีโอ"}</b><small>{video ? `${video.name} · ${(video.size / 1024 / 1024).toFixed(1)} MB` : "MP4, WebM หรือ MOV"}</small></span>
                <input type="file" accept="video/mp4,video/webm,video/quicktime" disabled={busy} onChange={event => setVideoFile(event.target.files?.[0] ?? null)} />
              </label>
              <label className="auto-upload-field">
                <span className="auto-field-title">2. เลือกเสียงพากย์</span>
                <span className="auto-drop-zone"><b>{narration ? "เลือกเสียงพากย์แล้ว" : "คลิกเพื่อเลือกเสียงพากย์"}</b><small>{narration ? `${narration.name} · ${(narration.size / 1024 / 1024).toFixed(1)} MB` : "MP3, WAV, M4A หรือ WebM"}</small></span>
                <input type="file" accept="audio/mpeg,audio/wav,audio/mp4,audio/x-m4a,audio/webm" disabled={busy} onChange={event => { setNarration(event.target.files?.[0] ?? null); resetResult() }} />
              </label>
            </div>

            <label className="auto-script-field">
              <span className="auto-field-title">3. บทพูดต้นฉบับ <small>ไม่บังคับ</small></span>
              <textarea rows={4} disabled={busy} value={script} onChange={event => setScript(event.target.value)} placeholder="ใส่บทพูดต้นฉบับเพื่อให้ระบบใช้ข้อความของคุณและจับคู่เวลากับเสียงจริง หรือเว้นว่างเพื่อใช้ข้อความที่ AI ถอดเสียง..." />
            </label>

            <div className="auto-options-row">
              <label>เฟรมเรตส่งออก
                <select value={fps} onChange={event => setFps(Number(event.target.value) as 30 | 60)}>
                  <option value={60}>60 FPS (ค่าเริ่มต้น)</option>
                  <option value={30}>30 FPS (อุปกรณ์ที่ประมวลผลไม่ไหว)</option>
                </select>
              </label>
              <span className="auto-privacy-note">ไฟล์วิดีโอและเสียงประมวลผลในเบราว์เซอร์ ไม่ส่งขึ้นเซิร์ฟเวอร์</span>
            </div>

            {prepared && (
              <div className="auto-model-note">
                <b>โมเดล AI: Whisper multilingual (Tiny)</b>
                <span>{prepared.modelId} · {prepared.dtype} · {formatBytes(prepared.totalBytes)}</span>
                <small>{prepared.cached ? "พบโมเดลในแคชแล้ว ไม่ต้องดาวน์โหลดซ้ำ" : "ต้องดาวน์โหลดไฟล์โมเดลก่อนใช้งานครั้งแรก"}</small>
              </div>
            )}

            {phase === "alignment" && alignmentWarning && (
              <div className="auto-warning">
                <b>ตรวจพบบทพูดกับเสียงไม่ตรงกัน</b>
                <p>{alignmentWarning}</p>
                <button className="auto-secondary" onClick={useAiTranscript}>ใช้ข้อความที่ AI ถอดเสียงแทน</button>
              </div>
            )}

            {busy && (
              <div className="auto-progress-panel">
                <div className="auto-progress-title"><span>{status}</span>{progress !== null && phase === "rendering" ? <b>{Math.round(progress * 100)}%</b> : null}</div>
                {progress !== null && <progress max="1" value={progress} />}
                {runtime && phase === "rendering" && <small>AI Runtime: {runtime}</small>}
              </div>
            )}

            {error && <div className="auto-error">{error}</div>}

            {needsPermission ? (
              <button className="auto-primary" onClick={approveModelDownload}>
                อนุญาตดาวน์โหลดโมเดลและเริ่มถอดเสียง
              </button>
            ) : phase === "consent" && prepared?.cached ? (
              <button className="auto-primary" onClick={approveModelDownload}>เริ่มถอดเสียงภาษาไทย</button>
            ) : (
              <button className="auto-primary" disabled={!canStart || phase === "alignment"} onClick={start}>
                {phase === "checking" ? "กำลังตรวจสอบโมเดล..." : "เริ่มตัดต่ออัตโนมัติ"}
              </button>
            )}
            {busy && <button className="auto-cancel" onClick={cancelProcessing}>ยกเลิกการประมวลผล</button>}
          </section>
        ) : (
          <section className="auto-result-card">
            <div className="auto-result-heading"><span className="auto-success-mark">✓</span><div><h2>สร้างวิดีโอสำเร็จแล้ว</h2><p>{rendered?.width} × {rendered?.height} · {rendered?.fps} FPS · {rendered?.mimeType}</p></div></div>
            {renderUrl && <video className="auto-result-video" src={renderUrl} controls playsInline />}
            <div className="auto-result-actions">
              <a className="auto-primary" href={renderUrl} download={rendered?.filename || "pai-auto-caption.webm"}>ดาวน์โหลดวิดีโอ</a>
              <button className="auto-secondary" onClick={newClip}>สร้างคลิปใหม่</button>
              <button className="auto-secondary" onClick={openInProEditor}>แก้ไขเพิ่มเติมใน PRO EDITOR</button>
            </div>
          </section>
        )}

        <div className="auto-footnote">
          <b>การประมวลผลและความเป็นส่วนตัว</b>
          <p>ระบบใช้ Whisper multilingual ผ่าน Transformers.js และ ONNX Runtime ภายในเบราว์เซอร์ โมเดลจะดาวน์โหลดจาก Hugging Face เมื่อผู้ใช้อนุญาตเท่านั้น ไฟล์เสียงและวิดีโอที่เลือกจะไม่ถูกอัปโหลด</p>
          <p>อุปกรณ์ที่ไม่มี WebGPU จะใช้ WASM CPU ซึ่งอาจใช้เวลานาน การบันทึก MP4 ขึ้นอยู่กับ Codec ที่เบราว์เซอร์รองรับ หากไม่รองรับจะส่งออกเป็น WebM</p>
          {recognizedText && <details><summary>ข้อความที่ AI ถอดเสียงได้</summary><p>{recognizedText}</p></details>}
          {captions.length > 0 && <details><summary>ช่วงคำบรรยายที่สร้าง ({captions.length} ช่วง)</summary><ul>{captions.map(item => <li key={item.id}>{item.start.toFixed(2)}–{item.end.toFixed(2)} · {item.text}</li>)}</ul></details>}
        </div>
      </section>
    </main>
  )
}
