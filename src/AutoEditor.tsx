import { useEffect, useRef, useState } from "react"

import { alignOriginalScript } from "./auto-editor/alignment"

import {
  groupTimedWords,
  type Caption,
  type TimedWord,
} from "./auto-editor/subtitles"

import {
  renderVideoWithSubtitles,
  type RenderResult,
} from "./auto-editor/video-renderer"

// ============================================================
// PAI STUDIO — AUTO EDITOR
// Whisper Timestamped + Segment Fallback
// ============================================================

export interface AutoEditorProject {
  video: File
  narration: File
  transcript: string
  words: TimedWord[]
  captions: Caption[]
  fps: 30 | 60
  captionSource: "ai" | "manual"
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
  sizeKnown?: boolean
}

type Phase =
  | "idle"
  | "checking"
  | "consent"
  | "loading"
  | "transcribing"
  | "grouping"
  | "alignment"
  | "rendering"
  | "done"
  | "error"

type TimingMode = "word" | "segment" | "estimated"

interface TranscriptionData {
  text: string
  words: TimedWord[]
  segments: TimedWord[]
  timingMode: "word" | "segment"
  timingWarnings?: number
  droppedWords?: number
  processingSeconds?: number
  fallbackReason?: string
}

type WorkerMessage =
  | {
      type: "status"
      message: string
      detail?: string
    }
  | ({
      type: "prepared"
    } & PreparedModel)
  | {
      type: "model-progress"
      status: string
      progress?: number
      file?: string
      loaded?: number
      total?: number
    }
  | {
      type: "runtime"
      device: string
    }
  | {
      type: "transcribed"
      text: string
      words: TimedWord[]
      segments?: TimedWord[]
      timingMode?: "word"
      timingWarnings?: number
      droppedWords?: number
      processingSeconds?: number
    }
  | {
      type: "segment-transcribed"
      text: string
      words: TimedWord[]
      segments: TimedWord[]
      timingMode: "segment"
      timingWarnings?: number
      droppedWords?: number
      processingSeconds?: number
      fallbackReason?: string
    }
  | {
      type: "partial-transcript"
      text: string
      timingMode: "unavailable"
    }
  | {
      type: "error"
      message: string
      detail?: string
    }

interface ProcessingJob {
  controller: AbortController
  worker: Worker
  video: File
  narration: File
  script: string
  fps: 30 | 60
}

const INITIAL_STATUS =
  "เลือกวิดีโอและเสียงพากย์เพื่อเริ่มต้น"

const CAPTION_OPTIONS = {
  maxWidth: 864,
  maxDuration: 2.4,
  maxGraphemes: 24,
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "ยังไม่ทราบขนาดดาวน์โหลดทั้งหมด"
  }

  if (bytes >= 1024 ** 3) {
    return `ประมาณ ${(bytes / 1024 ** 3).toFixed(2)} GB`
  }

  return `ประมาณ ${(bytes / 1024 ** 2).toFixed(1)} MB`
}

function formatTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  const minutes = Math.floor(safe / 60)
  const remainder = safe % 60

  if (minutes === 0) {
    return `${remainder} วินาที`
  }

  return `${minutes} นาที ${remainder} วินาที`
}

function errorMessage(
  cause: unknown,
  fallback: string
): string {
  return cause instanceof Error
    ? cause.message
    : fallback
}

function makeMeasureText() {
  const canvas = document.createElement("canvas")
  const context = canvas.getContext("2d")

  if (!context) {
    throw new Error(
      "เบราว์เซอร์ไม่สามารถวัดความกว้างข้อความได้"
    )
  }

  context.font =
    '800 72px Kanit, "Noto Sans Thai", Tahoma, sans-serif'

  return (text: string) =>
    context.measureText(text).width
}

// ============================================================
// AUDIO DECODING
// ============================================================

async function decodeAudioTo16k(
  file: File,
  context: AudioContext
): Promise<Float32Array> {
  const buffer = await file.arrayBuffer()
  const decoded = await context.decodeAudioData(buffer)

  if (!decoded.length || !decoded.numberOfChannels) {
    throw new Error("ไฟล์เสียงไม่มีข้อมูลสำหรับถอดเสียง")
  }

  const sourceLength = decoded.length
  const sourceRate = decoded.sampleRate

  const targetLength = Math.max(
    1,
    Math.ceil(sourceLength * 16000 / sourceRate)
  )

  const mono = new Float32Array(sourceLength)

  for (
    let channel = 0;
    channel < decoded.numberOfChannels;
    channel++
  ) {
    const channelData =
      decoded.getChannelData(channel)

    for (
      let index = 0;
      index < sourceLength;
      index++
    ) {
      mono[index] +=
        channelData[index] / decoded.numberOfChannels
    }
  }

  const output = new Float32Array(targetLength)
  const ratio = sourceRate / 16000

  for (
    let index = 0;
    index < targetLength;
    index++
  ) {
    const position = index * ratio

    const left = Math.min(
      sourceLength - 1,
      Math.floor(position)
    )

    const right = Math.min(
      sourceLength - 1,
      left + 1
    )

    const amount = position - left

    output[index] =
      mono[left] * (1 - amount) +
      mono[right] * amount
  }

  return output
}

// ============================================================
// SEGMENT FALLBACK
//
// Preserve real speech segment boundaries.
// Only internal caption boundaries are estimated when needed.
// ============================================================

function countGraphemes(text: string): number {
  if (typeof Intl.Segmenter === "undefined") {
    return Array.from(text).length
  }

  const segmenter = new Intl.Segmenter("th", {
    granularity: "grapheme",
  })

  return Array.from(segmenter.segment(text)).length
}

function splitSegmentText(
  text: string,
  measureText: (text: string) => number
): string[] {
  const source = text.trim()

  if (!source) return []

  if (typeof Intl.Segmenter === "undefined") {
    return [source]
  }

  const segmenter = new Intl.Segmenter("th", {
    granularity: "word",
  })

  const parts = Array.from(
    segmenter.segment(source),
    item => item.segment
  )

  const groups: string[] = []

  let current = ""

  for (const part of parts) {
    const candidate = current + part

    const tooWide =
      measureText(candidate.trim()) >
      CAPTION_OPTIONS.maxWidth

    const tooMany =
      countGraphemes(candidate.trim()) >
      CAPTION_OPTIONS.maxGraphemes

    if (
      current.trim() &&
      part.trim() &&
      (tooWide || tooMany)
    ) {
      groups.push(current.trim())
      current = part
    } else {
      current = candidate
    }
  }

  if (current.trim()) {
    groups.push(current.trim())
  }

  return groups
}

function captionsFromSegments(
  segments: TimedWord[],
  measureText: (text: string) => number
): {
  captions: Caption[]
  estimated: boolean
} {
  const result: Caption[] = []

  let estimated = false

  const sorted = [...segments].sort(
    (a, b) => a.start - b.start
  )

  for (const segment of sorted) {
    if (
      !segment.text.trim() ||
      !Number.isFinite(segment.start) ||
      !Number.isFinite(segment.end) ||
      segment.start < 0 ||
      segment.end <= segment.start
    ) {
      throw new Error(
        "พบช่วงเสียงที่มีเวลาไม่ถูกต้อง กรุณาตรวจสอบข้อความที่ถอดได้"
      )
    }

    const previous = result[result.length - 1]

    if (
      previous &&
      segment.start < previous.end - 0.001
    ) {
      throw new Error(
        "พบช่วงเวลาคำพูดซ้อนกัน ไม่สามารถสร้างซับสำรองอย่างน่าเชื่อถือได้"
      )
    }

    const groups = splitSegmentText(
      segment.text,
      measureText
    )

    if (!groups.length) continue

    const duration = segment.end - segment.start

    if (groups.length > 1) {
      estimated = true
    }

    const weights = groups.map(group =>
      Math.max(1, countGraphemes(group))
    )

    const totalWeight = weights.reduce(
      (sum, weight) => sum + weight,
      0
    )

    let accumulated = 0
    let currentStart = segment.start

    for (
      let index = 0;
      index < groups.length;
      index++
    ) {
      accumulated += weights[index]

      const currentEnd =
        index === groups.length - 1
          ? segment.end
          : segment.start +
            duration * (accumulated / totalWeight)

      if (currentEnd <= currentStart) {
        throw new Error(
          "ช่วงเวลาสั้นเกินไปสำหรับการแบ่งข้อความ"
        )
      }

      result.push({
        id:
          globalThis.crypto?.randomUUID?.() ??
          `segment-${result.length}-${currentStart}`,
        text: groups[index],
        start: currentStart,
        end: currentEnd,
      })

      currentStart = currentEnd
    }
  }

  return {
    captions: result,
    estimated,
  }
}

// ============================================================
// MAIN COMPONENT
// ============================================================

export default function AutoEditor({
  onOpenProEditor,
}: AutoEditorProps) {
  const [video, setVideo] =
    useState<File | null>(null)

  const [narration, setNarration] =
    useState<File | null>(null)

  const [script, setScript] = useState("")

  const [fps, setFps] =
    useState<30 | 60>(60)

  const [phase, setPhase] =
    useState<Phase>("idle")

  const [status, setStatus] =
    useState(INITIAL_STATUS)

  const [progress, setProgress] =
    useState<number | null>(null)

  const [prepared, setPrepared] =
    useState<PreparedModel | null>(null)

  const [recognizedText, setRecognizedText] =
    useState("")

  const [recognizedWords, setRecognizedWords] =
    useState<TimedWord[]>([])

  const [captions, setCaptions] =
    useState<Caption[]>([])

  const [captionSource, setCaptionSource] =
    useState<"ai" | "manual">("ai")

  const [alignmentWarning, setAlignmentWarning] =
    useState("")

  const [timingNote, setTimingNote] =
    useState("")

  const [timingMode, setTimingMode] =
    useState<TimingMode | null>(null)

  const [rendered, setRendered] =
    useState<RenderResult | null>(null)

  const [renderUrl, setRenderUrl] =
    useState("")

  const [runtime, setRuntime] =
    useState("")

  const [error, setError] =
    useState("")

  const [technicalDetail, setTechnicalDetail] =
    useState("")

  const [elapsed, setElapsed] =
    useState(0)

  const [aiSeconds, setAiSeconds] =
    useState<number | null>(null)

  const jobRef =
    useRef<ProcessingJob | null>(null)

  const audioContextRef =
    useRef<AudioContext | null>(null)

  const renderUrlRef =
    useRef("")

  const pendingResultRef =
    useRef<TranscriptionData | null>(null)

  const renderControllerRef =
    useRef<AbortController | null>(null)

  const timerStartRef =
    useRef(0)

  const busy = [
    "checking",
    "loading",
    "transcribing",
    "grouping",
    "rendering",
  ].includes(phase)

  const canEdit =
    Boolean(video && narration) &&
    captions.length > 0 &&
    phase !== "alignment"

  // ==========================================================
  // TIMER
  // ==========================================================

  useEffect(() => {
    if (!busy) return

    const update = () => {
      const seconds =
        (performance.now() - timerStartRef.current) /
        1000

      setElapsed(Math.max(0, Math.floor(seconds)))
    }

    update()

    const timer = window.setInterval(update, 1000)

    return () => {
      window.clearInterval(timer)
    }
  }, [busy])

  // ==========================================================
  // CLEANUP
  // ==========================================================

  useEffect(() => {
    return () => {
      const job = jobRef.current

      jobRef.current = null

      job?.controller.abort()
      job?.worker.terminate()

      renderControllerRef.current?.abort()

      const context = audioContextRef.current

      if (context && context.state !== "closed") {
        void context.close().catch(() => undefined)
      }

      if (renderUrlRef.current) {
        URL.revokeObjectURL(renderUrlRef.current)
      }
    }
  }, [])

  function isCurrent(job: ProcessingJob): boolean {
    return (
      jobRef.current === job &&
      !job.controller.signal.aborted
    )
  }

  function stopCurrentJob() {
    const job = jobRef.current

    jobRef.current = null

    if (job) {
      job.controller.abort()
      job.worker.terminate()
    }

    renderControllerRef.current?.abort()
    renderControllerRef.current = null
  }

  function clearRenderedVideo() {
    if (renderUrlRef.current) {
      URL.revokeObjectURL(renderUrlRef.current)
    }

    renderUrlRef.current = ""

    setRenderUrl("")
    setRendered(null)
  }

  function resetResult() {
    stopCurrentJob()

    clearRenderedVideo()

    pendingResultRef.current = null

    setCaptions([])
    setRecognizedText("")
    setRecognizedWords([])
    setCaptionSource("ai")
    setAlignmentWarning("")
    setTimingNote("")
    setTimingMode(null)
    setError("")
    setTechnicalDetail("")
    setRuntime("")
    setPrepared(null)
    setProgress(null)
    setElapsed(0)
    setAiSeconds(null)
    setPhase("idle")
    setStatus(INITIAL_STATUS)
  }

  function failJob(
    job: ProcessingJob,
    message: string,
    detail?: string
  ) {
    if (!isCurrent(job)) return

    job.worker.terminate()

    setError(message)

    if (detail) {
      setTechnicalDetail(detail)
    }

    setStatus("ไม่สามารถประมวลผลต่อได้")
    setProgress(null)
    setPhase("error")
  }

  // ==========================================================
  // AUDIO CONTEXT
  // ==========================================================

  async function activateAudioContext():
    Promise<AudioContext> {
    const Ctor =
      window.AudioContext ||
      (
        window as typeof window & {
          webkitAudioContext?: typeof AudioContext
        }
      ).webkitAudioContext

    if (!Ctor) {
      throw new Error(
        "เบราว์เซอร์นี้ไม่รองรับ Web Audio API"
      )
    }

    if (
      !audioContextRef.current ||
      audioContextRef.current.state === "closed"
    ) {
      audioContextRef.current = new Ctor({
        sampleRate: 48000,
      })
    }

    const context = audioContextRef.current

    if (context.state === "suspended") {
      await context.resume()
    }

    return context
  }

  // ==========================================================
  // WORKER MESSAGE HANDLER
  // ==========================================================

  function attachWorker(job: ProcessingJob) {
    const worker = job.worker

    worker.onmessage = event => {
      if (!isCurrent(job)) return

      const message = event.data as WorkerMessage

      switch (message.type) {
        case "status": {
          setStatus(message.message)

          // Clear completed download progress when moving
          // to a different processing stage.

          setProgress(null)

          if (message.detail) {
            setTechnicalDetail(message.detail)
          }

          return
        }

        case "prepared": {
          setPrepared(message)
          setProgress(null)

          if (message.cached) {
            setStatus(
              "พบโมเดล AI ในแคชของเบราว์เซอร์แล้ว"
            )

            void beginTranscription(job)
          } else {
            setPhase("consent")

            setStatus(
              "ตรวจสอบโมเดลเสร็จแล้ว กรุณาอนุญาตดาวน์โหลด"
            )
          }

          return
        }

        case "model-progress": {
          if (
            typeof message.progress === "number" &&
            Number.isFinite(message.progress)
          ) {
            const value = Math.max(
              0,
              Math.min(1, message.progress / 100)
            )

            if (
              message.status === "progress_total"
            ) {
              setProgress(value)

              setStatus(
                "กำลังดาวน์โหลดโมเดล AI..."
              )
            } else if (
              message.status === "progress"
            ) {
              setProgress(value)

              setStatus(
                "กำลังดาวน์โหลดไฟล์โมเดล AI..."
              )
            }
          }

          return
        }

        case "runtime": {
          setRuntime(
            message.device === "webgpu"
              ? "WebGPU"
              : "WASM CPU"
          )

          setProgress(null)

          return
        }

        case "partial-transcript": {
          setRecognizedText(message.text)

          setTimingNote(
            "AI ถอดข้อความได้ แต่ยังไม่สามารถระบุเวลาคำพูดได้"
          )

          return
        }

        case "transcribed": {
          // Stop accepting additional worker messages.

          worker.onmessage = null
          worker.onerror = null
          worker.terminate()

          const result: TranscriptionData = {
            text: message.text,
            words: message.words,
            segments: [],
            timingMode: "word",
            timingWarnings: message.timingWarnings,
            droppedWords: message.droppedWords,
            processingSeconds:
              message.processingSeconds,
          }

          void receiveTranscription(job, result)

          return
        }

        case "segment-transcribed": {
          // This worker version sends a compatibility error
          // immediately after segment-transcribed.
          // Detach the listener before consuming the result.

          worker.onmessage = null
          worker.onerror = null
          worker.terminate()

          const result: TranscriptionData = {
            text: message.text,
            words: [],
            segments: message.segments,
            timingMode: "segment",
            timingWarnings: message.timingWarnings,
            droppedWords: message.droppedWords,
            processingSeconds:
              message.processingSeconds,
            fallbackReason:
              message.fallbackReason,
          }

          void receiveTranscription(job, result)

          return
        }

        case "error": {
          failJob(
            job,
            message.message,
            message.detail
          )

          return
        }
      }
    }

    worker.onerror = event => {
      if (!isCurrent(job)) return

      failJob(
        job,
        "ระบบประมวลผล AI หยุดทำงาน กรุณาลองใหม่",
        event.message
      )
    }
  }

  // ==========================================================
  // START
  // ==========================================================

  async function start() {
    if (busy) return

    if (!video || !narration) {
      setError(
        "กรุณาเลือกทั้งวิดีโอและเสียงพากย์ก่อน"
      )

      return
    }

    resetResult()

    timerStartRef.current = performance.now()

    setPhase("checking")

    setStatus(
      "กำลังตรวจสอบโมเดล AI และขนาดดาวน์โหลด..."
    )

    try {
      const worker = new Worker(
        new URL(
          "./auto-editor/transcription.worker.js",
          import.meta.url
        ),
        { type: "module" }
      )

      const job: ProcessingJob = {
        controller: new AbortController(),
        worker,
        video,
        narration,
        script,
        fps,
      }

      jobRef.current = job

      attachWorker(job)

      try {
        await activateAudioContext()

        if (!isCurrent(job)) return

        worker.postMessage({
          type: "prepare",
        })
      } catch (cause) {
        failJob(
          job,
          errorMessage(
            cause,
            "ไม่สามารถเปิดระบบเสียงได้"
          )
        )
      }
    } catch (cause) {
      setError(
        errorMessage(
          cause,
          "สร้าง AI Worker ไม่สำเร็จ"
        )
      )

      setProgress(null)
      setPhase("error")
    }
  }

  async function approveModelDownload() {
    const job = jobRef.current

    if (!job || !prepared || !isCurrent(job)) {
      return
    }

    if (!prepared.cached) {
      const accepted = window.confirm(
        `อนุญาตดาวน์โหลดโมเดล AI\n\n` +
        `${prepared.modelId}\n` +
        `${formatBytes(prepared.totalBytes)}\n\n` +
        `โมเดลจะถูกใช้ถอดเสียงในอุปกรณ์นี้ ` +
        `ไฟล์วิดีโอและเสียงของคุณจะไม่ถูกอัปโหลด`
      )

      if (!accepted) return
    }

    timerStartRef.current = performance.now()
    setElapsed(0)

    await beginTranscription(job)
  }

  // ==========================================================
  // TRANSCRIPTION
  // ==========================================================

  async function beginTranscription(
    job: ProcessingJob
  ) {
    if (!isCurrent(job)) return

    try {
      setError("")
      setProgress(null)
      setPhase("loading")

      setStatus(
        "กำลังอ่านและแปลงเสียงสำหรับ AI..."
      )

      const context =
        await activateAudioContext()

      if (!isCurrent(job)) return

      const audio = await decodeAudioTo16k(
        job.narration,
        context
      )

      if (!isCurrent(job)) return

      if (!audio.length) {
        throw new Error(
          "ไม่พบข้อมูลเสียงสำหรับถอดคำพูด"
        )
      }

      setPhase("transcribing")

      setStatus(
        "กำลังเตรียมโมเดลและวิเคราะห์เสียงภาษาไทย..."
      )

      job.worker.postMessage(
        {
          type: "transcribe",
          audio,
        },
        [audio.buffer as ArrayBuffer]
      )
    } catch (cause) {
      failJob(
        job,
        errorMessage(
          cause,
          "ไม่สามารถอ่านไฟล์เสียงได้"
        )
      )
    }
  }

  // ==========================================================
  // RECEIVE AI RESULT
  // ==========================================================

  async function receiveTranscription(
    job: ProcessingJob,
    result: TranscriptionData
  ) {
    if (!isCurrent(job)) return

    pendingResultRef.current = result

    setRecognizedText(result.text)
    setRecognizedWords(result.words)
    setTimingMode(result.timingMode)

    setAiSeconds(
      result.processingSeconds ?? null
    )

    setProgress(null)
    setPhase("grouping")

    const notices: string[] = []

    if (result.timingMode === "segment") {
      notices.push(
        "กำลังใช้เวลาระดับช่วงพูดแทนเวลาระดับคำ"
      )
    }

    if ((result.timingWarnings ?? 0) > 0) {
      notices.push(
        `กู้คืนข้อมูลเวลา ${result.timingWarnings} จุด`
      )
    }

    if ((result.droppedWords ?? 0) > 0) {
      notices.push(
        `มีข้อมูล ${result.droppedWords} ชิ้นที่จัดเวลาไม่ได้ กรุณาตรวจสอบข้อความ`
      )
    }

    setTimingNote(notices.join(" • "))

    if (result.fallbackReason) {
      setTechnicalDetail(result.fallbackReason)
    }

    await processTranscription(job, result, false)
  }

  // ==========================================================
  // CAPTION GENERATION
  // ==========================================================

  async function processTranscription(
    job: ProcessingJob,
    result: TranscriptionData,
    forceAiText: boolean
  ) {
    if (!isCurrent(job)) return

    try {
      setPhase("grouping")
      setProgress(null)

      setStatus(
        "กำลังแบ่งคำภาษาไทยและจัดข้อความตามเสียง..."
      )

      await document.fonts
        .load("800 72px Kanit")
        .catch(() => undefined)

      await document.fonts.ready

      if (!isCurrent(job)) return

      const measureText = makeMeasureText()

      const useScript =
        Boolean(job.script.trim()) && !forceAiText

      let nextCaptions: Caption[] = []

      if (result.timingMode === "segment") {
        if (!result.segments.length) {
          throw new Error(
            "AI ไม่พบช่วงเวลาคำพูดที่ใช้งานได้"
          )
        }

        if (useScript) {
          setAlignmentWarning(
            "โมเดลนี้ให้เวลาได้เฉพาะระดับช่วงเสียง " +
            "จึงยังไม่สามารถจับคู่บทพูดต้นฉบับในระดับคำได้อย่างน่าเชื่อถือ " +
            "คุณสามารถเลือกใช้ข้อความที่ AI ถอดเสียงแทนได้"
          )

          setPhase("alignment")
          setStatus("ต้องตรวจสอบการจับคู่บทพูด")

          return
        }

        const grouped = captionsFromSegments(
          result.segments,
          measureText
        )

        nextCaptions = grouped.captions

        if (grouped.estimated) {
          setTimingMode("estimated")

          setTimingNote(previous =>
            [
              previous,
              "เวลาภายในบางช่วงเป็นค่าประมาณจากขอบเขตเสียง กรุณาตรวจสอบก่อนส่งออก",
            ].filter(Boolean).join(" • ")
          )
        }

        setCaptionSource("ai")
      } else {
        if (!result.words.length) {
          throw new Error(
            "AI ไม่พบคำพูดที่มีเวลาระดับคำ"
          )
        }

        if (useScript) {
          const aligned = alignOriginalScript(
            job.script,
            result.words,
            measureText
          )

          if (
            aligned.matchRatio < 0.82 ||
            aligned.unmatchedGroups > 0
          ) {
            setAlignmentWarning(
              `บทพูดจับคู่กับเสียงได้ ` +
              `${Math.round(aligned.matchRatio * 100)}% ` +
              `และมี ${aligned.unmatchedGroups} ช่วงที่จับคู่เวลาไม่ได้ ` +
              `ระบบหยุดก่อนสร้างวิดีโอเพื่อป้องกันซับผิดเวลา`
            )

            setStatus(
              "พบความคลาดเคลื่อนระหว่างบทพูดกับเสียง"
            )

            setPhase("alignment")

            return
          }

          nextCaptions = aligned.captions

          setCaptionSource("manual")
        } else {
          nextCaptions = groupTimedWords(
            result.words,
            measureText,
            CAPTION_OPTIONS
          )

          setCaptionSource("ai")
        }
      }

      if (!nextCaptions.length) {
        throw new Error(
          "ไม่สามารถสร้างคำบรรยายจากข้อมูลเวลาที่ได้รับได้"
        )
      }

      if (!isCurrent(job)) return

      setAlignmentWarning("")
      setCaptions(nextCaptions)

      await render(job, nextCaptions)
    } catch (cause) {
      failJob(
        job,
        errorMessage(
          cause,
          "สร้างคำบรรยายไม่สำเร็จ"
        )
      )
    }
  }

  function useAiTranscript() {
    const job = jobRef.current
    const result = pendingResultRef.current

    if (!job || !result || !isCurrent(job)) {
      return
    }

    timerStartRef.current = performance.now()

    setError("")
    setAlignmentWarning("")
    setElapsed(0)

    void processTranscription(job, result, true)
  }

  // ==========================================================
  // VIDEO RENDERING
  // ==========================================================

  async function render(
    job: ProcessingJob,
    nextCaptions: Caption[]
  ) {
    if (!isCurrent(job)) return

    renderControllerRef.current?.abort()

    const controller = new AbortController()

    renderControllerRef.current = controller

    const renderActive = () =>
      isCurrent(job) &&
      !controller.signal.aborted &&
      renderControllerRef.current === controller

    try {
      setPhase("rendering")
      setProgress(0)

      setStatus(
        "กำลังรวมวิดีโอ เสียงพากย์ และคำบรรยาย..."
      )

      const audioContext = audioContextRef.current

      if (
        !audioContext ||
        audioContext.state === "closed"
      ) {
        throw new Error(
          "ระบบเสียงปิดก่อนเริ่มสร้างวิดีโอ"
        )
      }

      const result = await renderVideoWithSubtitles({
        video: job.video,
        narration: job.narration,
        audioContext,
        captions: nextCaptions,
        fps: job.fps,
        signal: controller.signal,

        onStatus: message => {
          if (renderActive()) {
            setStatus(message)
          }
        },

        onProgress: value => {
          if (
            renderActive() &&
            typeof value === "number" &&
            Number.isFinite(value)
          ) {
            setProgress(
              Math.max(0, Math.min(1, value))
            )
          }
        },
      })

      if (!renderActive()) return

      if (!result.blob || result.blob.size === 0) {
        throw new Error(
          "ไฟล์วิดีโอที่สร้างไม่มีข้อมูล"
        )
      }

      clearRenderedVideo()

      const url = URL.createObjectURL(result.blob)

      renderUrlRef.current = url

      setRenderUrl(url)
      setRendered(result)
      setProgress(1)

      setStatus(
        "สร้างวิดีโอพร้อมคำบรรยายสำเร็จ"
      )

      setPhase("done")
    } catch (cause) {
      if (!renderActive()) return

      setProgress(null)

      setError(
        errorMessage(
          cause,
          "สร้างวิดีโอไม่สำเร็จ"
        ) +
        " — ข้อความที่ AI สร้างไว้ยังอยู่ " +
        "คุณสามารถเปิดแก้ไขใน PRO EDITOR ได้"
      )

      setPhase("error")
    }
  }

  // ==========================================================
  // CANCEL AND PROJECT MANAGEMENT
  // ==========================================================

  function cancelProcessing() {
    stopCurrentJob()

    const context = audioContextRef.current

    audioContextRef.current = null

    if (context && context.state !== "closed") {
      void context.close().catch(() => undefined)
    }

    setPrepared(null)
    setProgress(null)
    setError("")
    setAlignmentWarning("")
    setPhase("idle")

    setStatus(
      "ยกเลิกการประมวลผลแล้ว"
    )
  }

  function newClip() {
    cancelProcessing()

    setVideo(null)
    setNarration(null)
    setScript("")

    resetResult()
  }

  function openInProEditor() {
    if (
      !video ||
      !narration ||
      !captions.length
    ) {
      return
    }

    stopCurrentJob()

    onOpenProEditor({
      video,
      narration,
      transcript: recognizedText,
      words: recognizedWords,
      captions,
      fps: jobFps(),
      captionSource,
    })
  }

  function jobFps(): 30 | 60 {
    return rendered?.fps === 30
      ? 30
      : rendered?.fps === 60
        ? 60
        : fps
  }

  const needsPermission =
    phase === "consent" &&
    prepared !== null &&
    !prepared.cached

  const canStart =
    Boolean(video && narration) &&
    !busy &&
    phase !== "consent"

  const timingLabel =
    timingMode === "word"
      ? "เวลาระดับคำ"
      : timingMode === "segment"
        ? "เวลาระดับช่วงเสียง"
        : timingMode === "estimated"
          ? "เวลาช่วงเสียงพร้อมค่าประมาณภายใน"
          : ""

  // ==========================================================
  // USER INTERFACE
  // ==========================================================

  return (
    <main className="auto-editor">
      <header className="auto-header">
        <div className="auto-brand">
          <span className="auto-brand-mark">P</span>

          <span>
            <b>PAI STUDIO</b>
            <small>AUTO EDITOR</small>
          </span>
        </div>

        <button
          className="auto-pro-link"
          disabled={busy}
          onClick={() => {
            if (canEdit) {
              openInProEditor()
            } else {
              onOpenProEditor()
            }
          }}
        >
          เปิด PRO EDITOR
        </button>
      </header>

      <section className="auto-content">
        <div className="auto-intro">
          <span className="auto-eyebrow">
            PAI AUTO EDITOR
          </span>

          <h1>สร้างคลิปพร้อมคำบรรยายอัตโนมัติ</h1>

          <p>
            เพิ่มวิดีโอและเสียงพากย์
            แล้วให้ AI ถอดเสียงภาษาไทย
            จัดข้อความตามเสียง
            และสร้างคลิปให้โดยอัตโนมัติ
          </p>
        </div>

        {timingNote && (
          <div className="auto-warning">
            {timingNote}
          </div>
        )}

        {phase !== "done" ? (
          <section className="auto-work-card">
            <div className="auto-upload-grid">
              <label className="auto-upload-field">
                <span className="auto-field-title">
                  1. เลือกคลิปวิดีโอ
                </span>

                <span className="auto-drop-zone">
                  <b>
                    {video
                      ? "เลือกวิดีโอแล้ว"
                      : "คลิกเพื่อเลือกวิดีโอ"}
                  </b>

                  <small>
                    {video
                      ? `${video.name} · ${(video.size / 1024 / 1024).toFixed(1)} MB`
                      : "MP4, WebM หรือ MOV"}
                  </small>
                </span>

                <input
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime"
                  disabled={busy}
                  onChange={event => {
                    const file =
                      event.target.files?.[0]

                    if (!file) return

                    resetResult()
                    setVideo(file)

                    event.target.value = ""
                  }}
                />
              </label>

              <label className="auto-upload-field">
                <span className="auto-field-title">
                  2. เลือกเสียงพากย์
                </span>

                <span className="auto-drop-zone">
                  <b>
                    {narration
                      ? "เลือกเสียงพากย์แล้ว"
                      : "คลิกเพื่อเลือกเสียงพากย์"}
                  </b>

                  <small>
                    {narration
                      ? `${narration.name} · ${(narration.size / 1024 / 1024).toFixed(1)} MB`
                      : "MP3, WAV, M4A หรือ WebM"}
                  </small>
                </span>

                <input
                  type="file"
                  accept="audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a,audio/webm,audio/ogg,audio/aac"
                  disabled={busy}
                  onChange={event => {
                    const file =
                      event.target.files?.[0]

                    if (!file) return

                    resetResult()
                    setNarration(file)

                    event.target.value = ""
                  }}
                />
              </label>
            </div>

            <label className="auto-script-field">
              <span className="auto-field-title">
                3. บทพูดต้นฉบับ
                <small> ไม่บังคับ</small>
              </span>

              <textarea
                rows={4}
                disabled={
                  busy || phase === "consent"
                }
                value={script}
                onChange={event => {
                  if (
                    phase === "alignment" ||
                    phase === "error" ||
                    captions.length > 0
                  ) {
                    resetResult()
                  }

                  setScript(event.target.value)
                }}
                placeholder="เว้นว่างได้เลย AI จะฟังเสียงและสร้างข้อความให้โดยอัตโนมัติ..."
              />
            </label>

            <div className="auto-options-row">
              <label>
                เฟรมเรตส่งออก

                <select
                  value={fps}
                  disabled={
                    busy || phase === "consent"
                  }
                  onChange={event =>
                    setFps(
                      Number(event.target.value) as
                        | 30
                        | 60
                    )
                  }
                >
                  <option value={60}>
                    60 FPS (ค่าเริ่มต้น)
                  </option>

                  <option value={30}>
                    30 FPS (ประหยัดทรัพยากร)
                  </option>
                </select>
              </label>

              <span className="auto-privacy-note">
                ประมวลผลในอุปกรณ์ของคุณ
                ไม่ส่งไฟล์ขึ้นเซิร์ฟเวอร์
              </span>
            </div>

            {prepared && (
              <div className="auto-model-note">
                <b>
                  โมเดล AI: Whisper Multilingual
                  {prepared.modelId.includes(
                    "timestamped"
                  )
                    ? " — Timestamped"
                    : ""}
                </b>

                <span>
                  {prepared.modelId}
                  {" · "}
                  {prepared.dtype}
                  {" · "}
                  {formatBytes(prepared.totalBytes)}
                </span>

                <small>
                  {prepared.cached
                    ? "พบโมเดลในแคชของเบราว์เซอร์แล้ว"
                    : phase === "consent"
                      ? "ต้องดาวน์โหลดโมเดลก่อนใช้งานครั้งแรก"
                      : "ใช้โมเดลประมวลผลภายในอุปกรณ์"}
                </small>
              </div>
            )}

            {phase === "alignment" &&
              alignmentWarning && (
                <div className="auto-warning">
                  <b>
                    ตรวจสอบบทพูดกับเสียงพากย์
                  </b>

                  <p>{alignmentWarning}</p>

                  <button
                    className="auto-secondary"
                    onClick={useAiTranscript}
                  >
                    ใช้ข้อความที่ AI ถอดเสียงแทน
                  </button>

                  <button
                    className="auto-secondary"
                    onClick={resetResult}
                  >
                    กลับไปแก้ไขบทพูด
                  </button>
                </div>
              )}

            {busy && (
              <div
                className="auto-progress-panel"
                role="status"
                aria-live="polite"
              >
                <div className="auto-progress-title">
                  <span>{status}</span>

                  {progress !== null &&
                    phase === "rendering" && (
                      <b>
                        {Math.round(progress * 100)}%
                      </b>
                    )}
                </div>

                {progress !== null ? (
                  <progress
                    max={1}
                    value={progress}
                  />
                ) : (
                  <progress
                    aria-label="กำลังประมวลผล"
                  />
                )}

                <small>
                  ใช้เวลาแล้ว {formatTime(elapsed)}
                </small>

                {runtime && (
                  <small>
                    ระบบประมวลผล AI: {runtime}
                  </small>
                )}

                {timingLabel && (
                  <small>
                    รูปแบบการจับเวลา: {timingLabel}
                  </small>
                )}

                {phase === "rendering" && (
                  <small>
                    กรุณาเปิดแท็บนี้ไว้ระหว่างสร้างวิดีโอ
                  </small>
                )}
              </div>
            )}

            {error && (
              <div
                className="auto-error"
                role="alert"
              >
                {error}
              </div>
            )}

            {canEdit && !busy && (
              <button
                className="auto-secondary"
                onClick={openInProEditor}
              >
                แก้ไขข้อความใน PRO EDITOR
              </button>
            )}

            {needsPermission ? (
              <button
                className="auto-primary"
                onClick={approveModelDownload}
              >
                อนุญาตดาวน์โหลดโมเดลและเริ่มถอดเสียง
              </button>
            ) : (
              phase !== "alignment" && (
                <button
                  className="auto-primary"
                  disabled={!canStart}
                  onClick={start}
                >
                  {busy
                    ? "กำลังประมวลผล..."
                    : phase === "error"
                      ? "ลองประมวลผลอีกครั้ง"
                      : "เริ่มตัดต่ออัตโนมัติ"}
                </button>
              )
            )}

            {(busy || phase === "consent") && (
              <button
                className="auto-cancel"
                onClick={cancelProcessing}
              >
                ยกเลิกการประมวลผล
              </button>
            )}
          </section>
        ) : (
          <section className="auto-result-card">
            <div className="auto-result-heading">
              <span className="auto-success-mark">
                ✓
              </span>

              <div>
                <h2>สร้างวิดีโอสำเร็จแล้ว</h2>

                <p>
                  {rendered?.width} × {rendered?.height}
                  {" · "}
                  {rendered?.fps} FPS
                  {" · "}
                  {rendered?.mimeType}
                </p>

                <p>
                  คำบรรยาย {captions.length} ชุด
                </p>

                {timingLabel && (
                  <p>{timingLabel}</p>
                )}

                {aiSeconds !== null && (
                  <p>
                    AI ใช้เวลา {aiSeconds.toFixed(2)}
                    {" "}วินาที
                  </p>
                )}
              </div>
            </div>

            {renderUrl && (
              <video
                className="auto-result-video"
                src={renderUrl}
                controls
                playsInline
              />
            )}

            <div className="auto-result-actions">
              <a
                className="auto-primary"
                href={renderUrl}
                download={
                  rendered?.filename ||
                  "pai-auto-caption.webm"
                }
              >
                ดาวน์โหลดวิดีโอ
              </a>

              <button
                className="auto-secondary"
                onClick={openInProEditor}
              >
                แก้ไขเพิ่มเติมใน PRO EDITOR
              </button>

              <button
                className="auto-secondary"
                onClick={newClip}
              >
                สร้างคลิปใหม่
              </button>
            </div>
          </section>
        )}

        <div className="auto-footnote">
          <b>
            การประมวลผลและความเป็นส่วนตัว
          </b>

          <p>
            ระบบใช้ Whisper Multilingual ผ่าน
            Transformers.js และ ONNX Runtime
            ภายในเบราว์เซอร์
            ไฟล์เสียงและวิดีโอจะไม่ถูกอัปโหลด
          </p>

          <p>
            อุปกรณ์ที่ไม่มี WebGPU จะใช้ WASM CPU
            ซึ่งอาจใช้เวลานานกว่า
            การส่งออก MP4 ขึ้นอยู่กับการรองรับของเบราว์เซอร์
          </p>

          {(prepared ||
            runtime ||
            technicalDetail) && (
            <details>
              <summary>
                รายละเอียดการประมวลผล AI
              </summary>

              {prepared && (
                <>
                  <p>
                    โมเดล: {prepared.modelId}
                  </p>

                  <p>
                    รูปแบบโมเดล: {prepared.dtype}
                  </p>
                </>
              )}

              {runtime && (
                <p>
                  ระบบประมวลผล: {runtime}
                </p>
              )}

              {timingLabel && (
                <p>
                  การจับเวลา: {timingLabel}
                </p>
              )}

              {aiSeconds !== null && (
                <p>
                  เวลาประมวลผล AI:
                  {" "}
                  {aiSeconds.toFixed(2)} วินาที
                </p>
              )}

              <p>
                ข้อมูลเวลาระดับคำ:
                {" "}
                {recognizedWords.length} ชิ้น
              </p>

              <p>
                จำนวนคำบรรยาย:
                {" "}
                {captions.length} ชุด
              </p>

              {technicalDetail && (
                <p
                  style={{
                    overflowWrap: "anywhere",
                    whiteSpace: "pre-wrap",
                  }}
                >
                  {technicalDetail}
                </p>
              )}
            </details>
          )}

          {recognizedText && (
            <details>
              <summary>
                ข้อความที่ AI ถอดเสียงได้
              </summary>

              <p
                style={{
                  whiteSpace: "pre-wrap",
                  overflowWrap: "anywhere",
                }}
              >
                {recognizedText}
              </p>
            </details>
          )}

          {captions.length > 0 && (
            <details>
              <summary>
                ช่วงคำบรรยายที่สร้าง
                {" "}
                ({captions.length} ช่วง)
              </summary>

              <ul>
                {captions.map(item => (
                  <li key={item.id}>
                    {item.start.toFixed(2)}
                    –
                    {item.end.toFixed(2)}
                    {" · "}
                    {item.text}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </section>
    </main>
  )
}
