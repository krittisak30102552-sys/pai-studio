import { useEffect, useRef, useState } from "react"
import { APP_VERSION, BUILD_SHA } from "./build-info"
import {
  getStudioDiagnostics,
  resetStudioDiagnostics,
  updateStudioDiagnostics,
} from "./studio-diagnostics"
import { getWorkerIdentityError } from "./auto-editor/worker-identity"
import {
  alignScriptInWorker,
  createCaptionBlocks,
  createCaptionSettings,
  validateCaptionSettings,
  validateCaptionBlocks,
  type AutoEditorMode,
  type CaptionPreset,
  type CaptionSettings,
  type ScriptAlignmentResult,
} from "./auto-editor/script-sync"
import AutoModeSelector from "./components/auto-editor/AutoModeSelector"
import ScriptInput from "./components/auto-editor/ScriptInput"
import CaptionPresetSelector from "./components/auto-editor/CaptionPresetSelector"
import AlignmentSummary from "./components/auto-editor/AlignmentSummary"
import QuickCaptionEditor from "./components/auto-editor/QuickCaptionEditor"
import AutoPreview from "./components/auto-editor/AutoPreview"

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
  originalScript?: string
  words: TimedWord[]
  captions: Caption[]
  fps: 30 | 60
  captionSource: "ai" | "manual"
  timingMode?: "word" | "segment" | "estimated"
  mode?: AutoEditorMode
  segments?: TimedWord[]
  alignment?: ScriptAlignmentResult
  captionSettings?: CaptionSettings
  resolution?: 720 | 1080
}

interface AutoEditorProps {
  onOpenProEditor: (project?: AutoEditorProject) => void
}

interface PreparedModel {
  modelId: string
  modelRevision?: string
  dtype: string
  totalBytes: number
  cached: boolean
  dtypes: string[]
  sizeKnown?: boolean
  version?: string
  buildSha?: string
}

type Phase =

  | "idle"
  | "checking"
  | "consent"
  | "loading"
  | "transcribing"
  | "grouping"
  | "alignment"
  | "review-required"
  | "preview-ready"
  | "rendering"
  | "done"
  | "error"

type TimingMode = "word" | "segment" | "estimated"

interface TranscriptionData {
  text: string
  words: TimedWord[]
  segments: TimedWord[]
  timingMode: "word" | "segment" | "unavailable" | "unavailable"
  timingWarnings?: number
  droppedWords?: number
  processingSeconds?: number
  fallbackReason?: string
  modelId?: string
  modelRevision?: string
  dtype?: string
  device?: string
  audioDuration?: number
  sampleRate?: number
}

type WorkerMessage =
  | {
      type: "worker-ready"
      version: string
      buildSha: string
      modelId: string
      modelRevision?: string
    }
  | {
      type: "status"
      message: string
      detail?: string
    }
  | ({ type: "prepared" } & PreparedModel)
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
      modelId?: string
      dtype?: string
      modelLoadingSeconds?: number
      version?: string
      buildSha?: string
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
      audioDuration?: number
      sampleRate?: number
      modelId?: string
      modelRevision?: string
      dtype?: string
      device?: string
      version?: string
      buildSha?: string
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
      audioDuration?: number
      sampleRate?: number
      fallbackReason?: string
      modelId?: string
      modelRevision?: string
      dtype?: string
      device?: string
      version?: string
      buildSha?: string
    }
  | {
      type: "partial-transcript"
      text: string
      timingMode: "unavailable"
      detail?: string
      modelId?: string
      dtype?: string
      device?: string
      version?: string
      buildSha?: string
    }
  | {
      type: "error"
      message: string
      detail?: string
      modelId?: string
      dtype?: string
      version?: string
      buildSha?: string
    }

interface TranscriptionData {
  text: string
  words: TimedWord[]
  segments: TimedWord[]
  timingMode: "word" | "segment"
  timingWarnings?: number
  droppedWords?: number
  processingSeconds?: number
  fallbackReason?: string
  modelId?: string
  modelRevision?: string
  dtype?: string
  device?: string
}

interface ProcessingJob {
  jobId: number
  controller: AbortController
  worker: Worker
  video: File
  narration: File
  script: string
  fps: 30 | 60
  mode: AutoEditorMode
  resolution: 720 | 1080
  workerIdentityVerified: boolean
  handshakeTimer: number | null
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

      const captionEstimated =
        groups.length > 1 || segment.estimated === true
      if (captionEstimated) estimated = true

      result.push({
        id:
          globalThis.crypto?.randomUUID?.() ??
          `segment-${result.length}-${currentStart}`,
        text: groups[index],
        start: currentStart,
        end: currentEnd,
        estimated: captionEstimated,
        timingMode: captionEstimated ? "estimated" : "segment",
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
  const [mode, setMode] = useState<AutoEditorMode>("script-sync")
  const [preset, setPreset] = useState<CaptionPreset>("tiktok")
  const [captionSettings, setCaptionSettings] = useState<CaptionSettings>(() => createCaptionSettings("tiktok"))
  const [alignmentResult, setAlignmentResult] = useState<ScriptAlignmentResult | null>(null)
  const [reviewAcknowledged, setReviewAcknowledged] = useState(false)
  const [resolution, setResolution] = useState<720 | 1080>(1080)
  const [previewTime, setPreviewTime] = useState(0)
  const [previewSeekRequest, setPreviewSeekRequest] = useState({ time: 0, id: 0 })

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

  const [recognizedSegments, setRecognizedSegments] =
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

  const jobIdRef = useRef(0)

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

  const canOpenManualPro =
    Boolean(video && narration && recognizedText) &&
    captions.length === 0 &&
    !busy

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

      if (job?.handshakeTimer !== null && job?.handshakeTimer !== undefined) {
        window.clearTimeout(job.handshakeTimer)
      }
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

  function clearHandshakeTimer(job: ProcessingJob) {
    if (job.handshakeTimer !== null) {
      window.clearTimeout(job.handshakeTimer)
      job.handshakeTimer = null
    }
  }

  function stopCurrentJob() {
    const job = jobRef.current

    jobRef.current = null

    if (job) {
      clearHandshakeTimer(job)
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
    setAlignmentResult(null)
    setReviewAcknowledged(false)
    setPreviewTime(0)
    setRecognizedText("")
    setRecognizedWords([])
    setRecognizedSegments([])
    setCaptionSource("ai")
    setAlignmentWarning("")
    setTimingNote("")
    setTimingMode(null)
    resetStudioDiagnostics()
    updateStudioDiagnostics({ status: "รอเริ่มประมวลผล" })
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

    clearHandshakeTimer(job)
    job.worker.terminate()

    updateStudioDiagnostics({
      status: "ประมวลผลไม่สำเร็จ",
      error: message,
      modelId: jobRef.current ? getStudioDiagnostics().modelId : null,
    })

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
        case "worker-ready": {
          clearHandshakeTimer(job)
          updateStudioDiagnostics({
            workerBuild: message.buildSha,
            modelId: message.modelId,
            modelRevision: message.modelRevision ?? null,
            status: "ตรวจพบ AI Worker แล้ว",
          })

          const identityError = getWorkerIdentityError(
            APP_VERSION,
            BUILD_SHA,
            message,
          )

          if (identityError) {
            failJob(
              job,
              "หน้าเว็บกับ AI Worker เป็นคนละเวอร์ชัน กรุณาโหลดหน้าเว็บใหม่",
              `${identityError}\nWeb: ${BUILD_SHA}\nWorker: ${message.buildSha}`,
            )
            return
          }

          job.workerIdentityVerified = true
          return
        }

        case "status": {
          setStatus(message.message)
          setProgress(null)
          updateStudioDiagnostics({ status: message.message })
          if (message.detail) setTechnicalDetail(message.detail)
          return
        }

        case "prepared": {
          if (!job.workerIdentityVerified) {
            failJob(
              job,
              "ไม่สามารถยืนยันเวอร์ชันของ AI Worker ได้",
              "Worker identity handshake was not received before model preparation.",
            )
            return
          }

          setPrepared(message)
          setProgress(null)
          updateStudioDiagnostics({
            modelId: message.modelId,
            modelRevision: message.modelRevision ?? null,
            dtype: message.dtype,
            status: "ตรวจสอบข้อมูลโมเดลสำเร็จ",
          })

          if (message.cached) {
            setStatus("พบโมเดล AI ในแคชของเบราว์เซอร์แล้ว")
            void beginTranscription(job)
          } else {
            setPhase("consent")
            setStatus("ตรวจสอบโมเดลเสร็จแล้ว กรุณาอนุญาตดาวน์โหลด")
          }
          return
        }

        case "model-progress": {
          if (
            typeof message.progress === "number" &&
            Number.isFinite(message.progress)
          ) {
            const value = Math.max(0, Math.min(1, message.progress / 100))
            if (message.status === "progress_total") {
              setProgress(value)
              setStatus("กำลังดาวน์โหลดโมเดล AI...")
            } else if (message.status === "progress") {
              setProgress(value)
              setStatus("กำลังดาวน์โหลดไฟล์โมเดล AI...")
            }
          }
          return
        }

        case "runtime": {
          const deviceName =
            message.device === "webgpu"
              ? "WebGPU"
              : message.device === "wasm"
                ? "WASM CPU"
                : message.device

          setRuntime(deviceName)
          setProgress(null)
          updateStudioDiagnostics({
            device: deviceName,
            modelId: message.modelId ?? prepared?.modelId ?? null,
            dtype: message.dtype ?? prepared?.dtype ?? null,
            modelLoadingSeconds: message.modelLoadingSeconds ?? null,
            status: "เตรียมระบบประมวลผลแล้ว",
          })
          return
        }

        case "partial-transcript": {
          setRecognizedText(message.text)
          setRecognizedWords([])
          setRecognizedSegments([])
          setCaptions([])
          setTimingMode(null)
          setTimingNote("AI ถอดข้อความได้ แต่ไม่พบเวลาที่เชื่อถือได้ คุณสามารถเปิด PRO EDITOR เพื่อจัดเวลาเองหรือทดลองวิเคราะห์ใหม่")
          setAlignmentWarning("")
          setProgress(null)
          setPhase("review-required")
          setStatus("ถอดข้อความได้ แต่ยังจับเวลาไม่ได้")
          updateStudioDiagnostics({
            timingMode: "unavailable",
            status: "ถอดข้อความได้ แต่ไม่มี Timestamp ที่เชื่อถือได้",
            error: message.detail ?? null,
            fallbackUsed: true,
            fallbackReason: message.detail ?? "Timestamp evidence unavailable",
            wordCount: 0,
            segmentCount: 0,
            captionCount: 0,
          })
          return
        }

        case "transcribed": {
          clearHandshakeTimer(job)
          worker.onmessage = null
          worker.onerror = null
          worker.onmessageerror = null
          worker.terminate()

          const result: TranscriptionData = {
            text: message.text,
            words: message.words,
            segments: [],
            timingMode: "word",
            timingWarnings: message.timingWarnings,
            droppedWords: message.droppedWords,
            processingSeconds: message.processingSeconds,
            audioDuration: message.audioDuration,
            sampleRate: message.sampleRate,
            modelId: message.modelId,
            modelRevision: message.modelRevision,
            dtype: message.dtype,
            device: message.device,
          }

          updateStudioDiagnostics({
            modelId: message.modelId ?? prepared?.modelId ?? null,
            modelRevision: message.modelRevision ?? null,
            dtype: message.dtype ?? prepared?.dtype ?? null,
            device: message.device ?? null,
            timingMode: "word",
            processingSeconds: message.processingSeconds ?? null,
            wordCount: message.words.length,
            segmentCount: 0,
            fallbackUsed: false,
            fallbackReason: null,
            status: "ถอดเสียงสำเร็จด้วยเวลาระดับคำ",
            error: null,
          })

          void receiveTranscription(job, result)
          return
        }

        case "segment-transcribed": {
          clearHandshakeTimer(job)
          worker.onmessage = null
          worker.onerror = null
          worker.onmessageerror = null
          worker.terminate()

          const result: TranscriptionData = {
            text: message.text,
            words: [],
            segments: message.segments,
            timingMode: "segment",
            timingWarnings: message.timingWarnings,
            droppedWords: message.droppedWords,
            processingSeconds: message.processingSeconds,
            audioDuration: message.audioDuration,
            sampleRate: message.sampleRate,
            fallbackReason: message.fallbackReason,
            modelId: message.modelId,
            modelRevision: message.modelRevision,
            dtype: message.dtype,
            device: message.device,
          }

          updateStudioDiagnostics({
            modelId: message.modelId ?? prepared?.modelId ?? null,
            modelRevision: message.modelRevision ?? null,
            dtype: message.dtype ?? prepared?.dtype ?? null,
            device: message.device ?? null,
            timingMode: "segment",
            processingSeconds: message.processingSeconds ?? null,
            wordCount: 0,
            segmentCount: message.segments.length,
            fallbackUsed: true,
            fallbackReason: message.fallbackReason ?? "Word timestamps unavailable",
            status: "ถอดเสียงสำเร็จด้วยเวลาระดับช่วงเสียง",
            error: null,
          })

          void receiveTranscription(job, result)
          return
        }

        case "error": {
          updateStudioDiagnostics({
            status: "ประมวลผลไม่สำเร็จ",
            error: message.detail ?? message.message,
            modelId: message.modelId ?? getStudioDiagnostics().modelId,
            dtype: message.dtype ?? getStudioDiagnostics().dtype,
          })
          failJob(job, message.message, message.detail)
          return
        }
      }
    }

    worker.onerror = event => {
      if (!isCurrent(job)) return
      clearHandshakeTimer(job)
      failJob(
        job,
        "ระบบประมวลผล AI หยุดทำงาน กรุณาลองใหม่",
        event.message,
      )
    }

    worker.onmessageerror = () => {
      if (!isCurrent(job)) return
      clearHandshakeTimer(job)
      failJob(
        job,
        "ไม่สามารถอ่านข้อมูลตอบกลับจาก AI Worker ได้",
        "Worker message could not be deserialized.",
      )
    }
  }

  // ==========================================================
  // START
  // ==========================================================

  async function start() {
    if (busy) return

    if (!video || !narration) {
      setError("กรุณาเลือกทั้งวิดีโอและเสียงพากย์ก่อน")
      return
    }
    if (mode === "script-sync" && !script.trim()) {
      setError("กรุณาวางบทพูดต้นฉบับ หรือเปลี่ยนไปใช้โหมดถอดเสียงเป็นข้อความ")
      return
    }

    resetResult()
    resetStudioDiagnostics()
    updateStudioDiagnostics({
      status: "กำลังตรวจสอบ AI Worker",
      editorMode: mode,
      captionPreset: preset,
      analysisSeconds: null,
      alignmentSeconds: null,
      segmentationSeconds: null,
      scriptTokenCount: 0,
      matchedTokenCount: 0,
      unmatchedTokenCount: 0,
      estimatedTimingCount: 0,
      textMatchCoverage: null,
      timingCoverage: null,
      exportStatus: "idle",
    })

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
        jobId: ++jobIdRef.current,
        controller: new AbortController(),
        worker,
        video,
        narration,
        script,
        fps,
        mode,
        resolution,
        workerIdentityVerified: false,
        handshakeTimer: null,
      }

      jobRef.current = job

      attachWorker(job)
      job.handshakeTimer = window.setTimeout(() => {
        if (!isCurrent(job) || job.workerIdentityVerified) return
        failJob(
          job,
          "ไม่สามารถยืนยันเวอร์ชันของ AI Worker ได้ภายในเวลาที่กำหนด",
          "Worker identity handshake timed out after 10 seconds.",
        )
      }, 10000)

      try {
        await activateAudioContext()

        if (!isCurrent(job)) return

        worker.postMessage({
          type: "prepare",
          jobId: job.jobId,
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
      updateStudioDiagnostics({
        status: "สร้าง AI Worker ไม่สำเร็จ",
        error: errorMessage(cause, "สร้าง AI Worker ไม่สำเร็จ"),
      })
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

      updateStudioDiagnostics({
        audioDuration: audio.length / 16000,
        sampleRate: 16000,
        status: "กำลังวิเคราะห์เสียงภาษาไทย",
      })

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
    setRecognizedSegments(result.segments)
    setTimingMode(result.timingMode === "unavailable" ? null : result.timingMode)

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

    clearRenderedVideo()

    try {
      setPhase("grouping")
      setProgress(null)
      setStatus("กำลังจับคู่บทพูดกับข้อความที่ AI ฟังได้...")

      await document.fonts.load("800 72px Kanit").catch(() => undefined)
      await document.fonts.ready
      if (!isCurrent(job)) return

      const originalScript = forceAiText || job.mode === "auto-transcribe"
        ? result.text
        : job.script
      const duration = result.audioDuration ??
        Math.max(0, ...result.words.map(item => item.end), ...result.segments.map(item => item.end))

      const alignmentStartedAt = performance.now()
      const aligned = await alignScriptInWorker({
        originalScript,
        transcript: result.text,
        words: result.words.map((item, index) => ({
          id: `word-${index}`,
          text: item.text,
          start: item.start,
          end: item.end,
          source: "asr-word" as const,
        })),
        segments: result.segments.map((item, index) => ({
          id: `segment-${index}`,
          text: item.text,
          start: item.start,
          end: item.end,
          source: "asr-segment" as const,
        })),
        duration,
      }, job.controller.signal)

      if (!isCurrent(job)) return
      const alignmentSeconds = Math.max(0, (performance.now() - alignmentStartedAt) / 1000)
      updateStudioDiagnostics({
        alignmentSeconds,
        scriptTokenCount: aligned.alignedTokens.length,
        matchedTokenCount: aligned.matchedTokenCount,
        unmatchedTokenCount: aligned.unmatchedTokenCount,
        textMatchCoverage: aligned.coverage,
        timingCoverage: aligned.timingCoverage,
      })
      setAlignmentResult(aligned)

      const settings = validateCaptionSettings(captionSettings)
      setCaptionSettings(settings)
      const segmentationStartedAt = performance.now()
      const blocks = createCaptionBlocks(aligned, settings, makeMeasureText())
      const segmentationSeconds = Math.max(0, (performance.now() - segmentationStartedAt) / 1000)
      const blockValidation = validateCaptionBlocks(aligned, blocks)
      const nextCaptions: Caption[] = blocks.map(block => ({
        ...block,
        timingMode: block.estimated
          ? "estimated"
          : block.timingSource === "asr-segment"
            ? "segment"
            : "word",
      }))

      const needsReview = job.mode === "script-sync" && (
        aligned.coverage < 0.9 ||
        aligned.unmatchedTokenCount > 0 ||
        aligned.unmatchedTranscript.length > 0 ||
        aligned.numericMismatches.length > 0 ||
        aligned.timingCount < aligned.alignedTokens.length ||
        !blockValidation.valid
      )

      setCaptions(nextCaptions)
      setCaptionSource(job.mode === "script-sync" && !forceAiText ? "manual" : "ai")
      setReviewAcknowledged(false)
      setPreviewTime(0)
      setAlignmentWarning(needsReview
        ? "พบข้อความบางส่วนที่อาจไม่ตรงกับเสียงพากย์ กรุณาตรวจสอบก่อนส่งออก"
        : "")

      const finalTimingMode: TimingMode | null =
        nextCaptions.some(item => item.estimated) || aligned.timingMode === "mixed"
          ? "estimated"
          : aligned.timingMode === "word" || aligned.timingMode === "segment"
            ? aligned.timingMode
            : null
      setTimingMode(finalTimingMode)

      if (aligned.timingMode === "unavailable" || nextCaptions.length === 0) {
        setTimingNote("AI ถอดข้อความได้ แต่ไม่พบ Timing Evidence ที่เชื่อถือได้ จึงยังไม่สร้างคำบรรยายที่มีเวลาเทียม")
        setPhase("review-required")
        setStatus("ถอดข้อความแล้ว แต่ยังจับเวลาไม่ได้")
        updateStudioDiagnostics({
          timingMode: "unavailable",
          captionCount: 0,
          status: "ไม่มี Timing Evidence ที่เชื่อถือได้",
          analysisSeconds: timerStartRef.current ? Math.max(0, (performance.now() - timerStartRef.current) / 1000) : null,
          segmentationSeconds,
          estimatedTimingCount: aligned.estimatedTokenCount,
        })
        return
      }

      setPhase(needsReview ? "review-required" : "preview-ready")
      setStatus(needsReview ? "พบข้อความที่ควรตรวจสอบ" : "พร้อมตรวจสอบและแก้ไขข้อความ")

      const estimated = nextCaptions.filter(item => item.estimated).length
      setTimingNote([
        ...aligned.warnings,
        estimated ? `มี ${estimated} ช่วงที่ใช้เวลาโดยประมาณ` : "",
      ].filter(Boolean).join(" • "))

      updateStudioDiagnostics({
        timingMode: finalTimingMode ?? "unavailable",
        captionCount: nextCaptions.length,
        status: needsReview ? "ต้องตรวจสอบการจับคู่" : "พร้อมตรวจสอบและแก้ไขข้อความ",
        analysisSeconds: timerStartRef.current ? Math.max(0, (performance.now() - timerStartRef.current) / 1000) : null,
        segmentationSeconds,
        estimatedTimingCount: aligned.estimatedTokenCount,
        error: null,
      })
    } catch (cause) {
      if (!isCurrent(job)) return
      if (cause instanceof DOMException && cause.name === "AbortError") return
      failJob(job, errorMessage(cause, "จับคู่ข้อความกับเสียงไม่สำเร็จ"))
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

    if (!nextCaptions.length || nextCaptions.some((caption, index) =>
      !Number.isFinite(caption.start) ||
      !Number.isFinite(caption.end) ||
      caption.start < 0 ||
      caption.end <= caption.start ||
      (index > 0 && caption.start < nextCaptions[index - 1].end - 0.02)
    )) {
      setError("มีคำบรรยายที่เวลาไม่ถูกต้องหรือซ้อนทับกัน กรุณาตรวจสอบก่อนส่งออก")
      setPhase("review-required")
      updateStudioDiagnostics({
        status: "ส่งออกไม่ได้: ต้องแก้ไข Timing ของคำบรรยาย",
        error: "Invalid or overlapping caption timing",
      })
      return
    }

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
      updateStudioDiagnostics({
        exportStatus: "rendering",
        status: "กำลังสร้างไฟล์วิดีโอ",
        error: null,
      })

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
        resolution: job.resolution,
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
      updateStudioDiagnostics({
        captionCount: nextCaptions.length,
        exportStatus: "success",
        status: "สร้างวิดีโอพร้อมคำบรรยายสำเร็จ",
        error: null,
      })

      setPhase("done")
    } catch (cause) {
      if (!renderActive()) return

      setProgress(null)

      const renderError = errorMessage(cause, "สร้างวิดีโอไม่สำเร็จ")
      setError(
        renderError +
        " — ข้อความที่ AI สร้างไว้ยังอยู่ " +
        "คุณสามารถเปิดแก้ไขใน PRO EDITOR ได้"
      )
      updateStudioDiagnostics({
        status: "Render ไม่สำเร็จ แต่คำบรรยายยังอยู่",
        error: renderError,
        exportStatus: "error",
        captionCount: nextCaptions.length,
      })

      setPhase("error")
    }
  }

  // ==========================================================
  // CANCEL AND PROJECT MANAGEMENT
  // ==========================================================

  function cancelProcessing() {
    const wasExporting = phase === "rendering"
    stopCurrentJob()
    resetStudioDiagnostics()
    updateStudioDiagnostics({
      status: "ยกเลิกการประมวลผลแล้ว",
      exportStatus: wasExporting ? "cancelled" : "idle",
    })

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
    if (!video || !narration || (!captions.length && !recognizedText)) return
    const activeJob = jobRef.current
    const selectedFps = activeJob?.fps ?? fps
    stopCurrentJob()

    onOpenProEditor({
      video,
      narration,
      transcript: recognizedText,
      originalScript: script,
      words: recognizedWords,
      segments: recognizedSegments,
      captions,
      fps: selectedFps,
      captionSource,
      mode,
      alignment: alignmentResult ?? undefined,
      captionSettings,
      resolution,
      timingMode: captions.length === 0
        ? undefined
        : captions.some(caption => caption.estimated)
          ? "estimated"
          : timingMode ?? "word",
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

  function seekPreview(time: number) {
    setPreviewTime(time)
    setPreviewSeekRequest(previous => ({ time, id: previous.id + 1 }))
  }

  const canStart =
    Boolean(video && narration) &&
    (mode === "auto-transcribe" || Boolean(script.trim())) &&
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
          disabled={busy && !canEdit}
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

          <h1>AI SCRIPT SYNC — จับข้อความให้ตรงเสียง</h1>

          <p>
            เลือกคลิปสินค้า เสียงพากย์ และบทพูด
            ให้ AI วิเคราะห์เสียงจริง จับคู่ข้อความ
            และแบ่งคำบรรยายก่อนดูตัวอย่างและส่งออก
          </p>
        </div>

        {timingNote && (
          <div className="auto-warning">
            {timingNote}
          </div>
        )}

        {phase !== "done" ? (
          <section className="auto-work-card">
            <AutoModeSelector
              mode={mode}
              disabled={busy || phase === "consent"}
              onChange={nextMode => {
                if (nextMode === mode) return
                if ((captions.length > 0 || alignmentResult) && !window.confirm("การเปลี่ยนโหมดจะต้องจับคู่ข้อความใหม่ แต่ไฟล์และบทพูดที่กรอกไว้จะยังอยู่ ต้องการเปลี่ยนโหมดหรือไม่?")) return
                const activeJob = jobRef.current
                const cachedResult = pendingResultRef.current
                setMode(nextMode)
                updateStudioDiagnostics({ editorMode: nextMode, status: "เปลี่ยนโหมดแล้ว กำลังจัดผลวิเคราะห์เดิม" })
                setError("")
                setStatus(nextMode === "script-sync"
                  ? "กำลังจับคู่บทพูดกับผลถอดเสียงเดิม"
                  : "กำลังจัดคำบรรยายจาก Transcript เดิม")
                if (activeJob && cachedResult && activeJob.narration === narration && !activeJob.controller.signal.aborted) {
                  activeJob.mode = nextMode
                  clearRenderedVideo()
                  void processTranscription(activeJob, cachedResult, false)
                } else {
                  resetResult()
                }
              }}
            />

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

                    const activeJob = jobRef.current
                    const cachedResult = pendingResultRef.current
                    setVideo(file)
                    clearRenderedVideo()
                    if (activeJob && cachedResult && activeJob.narration === narration && !activeJob.controller.signal.aborted) {
                      activeJob.video = file
                      setPhase("preview-ready")
                    } else {
                      resetResult()
                    }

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

            <ScriptInput
              mode={mode}
              value={script}
              disabled={busy || phase === "consent"}
              onChange={value => {
                if (value === script) return
                if (captions.some(item => item.manuallyEdited) &&
                  !window.confirm("การแก้บทพูดจะต้องจับคู่ข้อความใหม่และอาจเปลี่ยนคำบรรยายที่แก้ไขไว้ ต้องการดำเนินการหรือไม่?")) return
                setScript(value)
                const activeJob = jobRef.current
                const cachedResult = pendingResultRef.current
                if (activeJob && cachedResult && activeJob.narration === narration && !activeJob.controller.signal.aborted) {
                  activeJob.script = value
                  clearRenderedVideo()
                  void processTranscription(activeJob, cachedResult, false)
                } else {
                  resetResult()
                }
              }}
            />

            <CaptionPresetSelector
              preset={preset}
              settings={captionSettings}
              disabled={busy || phase === "consent"}
              onPresetChange={nextPreset => {
                if (nextPreset === preset) return
                if (captions.some(item => item.manuallyEdited) &&
                  !window.confirm("การแบ่งข้อความใหม่อาจเปลี่ยนข้อความที่คุณแก้ไขไว้ ต้องการแบ่งใหม่จากผลวิเคราะห์เดิมหรือไม่?")) return
                const nextSettings = createCaptionSettings(nextPreset)
                setPreset(nextPreset)
                updateStudioDiagnostics({ captionPreset: nextPreset, status: "กำลังแบ่งคำบรรยายจากผลวิเคราะห์เดิม" })
                setCaptionSettings(nextSettings)
                if (alignmentResult) {
                  const next = createCaptionBlocks(alignmentResult, nextSettings, makeMeasureText())
                  setCaptions(next.map(item => ({
                    ...item,
                    timingMode: item.estimated ? "estimated" : item.timingSource === "asr-segment" ? "segment" : "word",
                  })))
                  clearRenderedVideo()
                  setReviewAcknowledged(false)
                  setPhase(alignmentResult.unmatchedTokenCount || alignmentResult.numericMismatches.length ? "review-required" : "preview-ready")
                }
              }}
              onSettingsChange={nextSettings => {
                const validated = validateCaptionSettings(nextSettings)
                setCaptionSettings(validated)
                updateStudioDiagnostics({ captionPreset: "custom", status: "กำลังแบ่งคำบรรยายจากผลวิเคราะห์เดิม" })
                if (alignmentResult) {
                  const next = createCaptionBlocks(alignmentResult, validated, makeMeasureText())
                  setCaptions(next.map(item => ({
                    ...item,
                    timingMode: item.estimated ? "estimated" : item.timingSource === "asr-segment" ? "segment" : "word",
                  })))
                  clearRenderedVideo()
                  setReviewAcknowledged(false)
                  setPhase("review-required")
                }
              }}
            />

            <div className="auto-options-row">
              <label>
                ความละเอียด
                <select
                  value={resolution}
                  disabled={busy || phase === "consent"}
                  onChange={event => {
                    setResolution(Number(event.target.value) as 720 | 1080)
                    clearRenderedVideo()
                  }}
                >
                  <option value={1080}>1080p</option>
                  <option value={720}>720p</option>
                </select>
              </label>
              <label>
                เฟรมเรตส่งออก

                <select
                  value={fps}
                  disabled={
                    busy || phase === "consent"
                  }
                  onChange={event => {
                    setFps(Number(event.target.value) as 30 | 60)
                    clearRenderedVideo()
                  }}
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

            {phase === "review-required" && alignmentResult && (
              <AlignmentSummary result={alignmentResult} />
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

            {phase === "review-required" && alignmentWarning && (
              <div className="auto-warning" role="status">
                {alignmentWarning}
                {captions.length > 0 && (
                  <button type="button" className="auto-secondary" onClick={() => {
                    setReviewAcknowledged(true)
                    setPhase("preview-ready")
                    setStatus("ยืนยันใช้เฉพาะข้อความที่จับเวลาได้แล้ว")
                  }}>
                    ใช้เฉพาะข้อความที่จับเวลาได้
                  </button>
                )}
                <button type="button" className="auto-secondary" onClick={useAiTranscript}>
                  ใช้ข้อความที่ AI ถอดได้แทน
                </button>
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

            {(canEdit || canOpenManualPro) && (
              <button type="button" className="auto-secondary" onClick={openInProEditor}>
                {canEdit ? "แก้ไขข้อความใน PRO EDITOR" : "ส่งข้อความไป PRO เพื่อจัดเวลาและเพิ่มคำบรรยายเอง"}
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
                      : mode === "script-sync"
                        ? "เริ่มจับข้อความให้ตรงเสียง"
                        : "เริ่มถอดเสียงเป็นข้อความ"}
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

        {captions.length > 0 && (
          <>
            <AutoPreview
              video={video!}
              narration={narration!}
              captions={captions}
              onSeek={setPreviewTime}
              seekRequest={previewSeekRequest}
            />
            <QuickCaptionEditor
              captions={captions}
              currentTime={previewTime}
              disabled={busy}
              onSeek={seekPreview}
              onChange={nextCaptions => {
                clearRenderedVideo()
                setCaptions(nextCaptions)
                setReviewAcknowledged(true)
                setPhase("preview-ready")
                updateStudioDiagnostics({
                  captionCount: nextCaptions.length,
                  status: "แก้ไขคำบรรยายแล้ว กรุณาส่งออกใหม่",
                })
              }}
            />
            <div className="auto-preview-actions">
              <button
                type="button"
                className="auto-primary"
                disabled={busy || (phase === "review-required" && !reviewAcknowledged) || captions.length === 0 || !jobRef.current || captions.some((caption, index) => !Number.isFinite(caption.start) || !Number.isFinite(caption.end) || caption.start < 0 || caption.end <= caption.start || (index > 0 && caption.start < captions[index - 1].end - 0.02))}
                onClick={() => {
                  const activeJob = jobRef.current
                  if (activeJob && captions.length) void render(activeJob, captions)
                }}
              >
                ส่งออกวิดีโอ
              </button>
              <button type="button" className="auto-secondary" onClick={openInProEditor}>
                เปิดแก้ไขต่อใน PRO EDITOR
              </button>
            </div>
          </>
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
