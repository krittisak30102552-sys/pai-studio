import { wrapThaiText, type Caption } from "./subtitles"

export interface RenderOptions {
  video: File
  narration: File
  audioContext: AudioContext
  captions: Caption[]
  fps: 30 | 60
  resolution?: 720 | 1080
  signal: AbortSignal
  onStatus: (message: string) => void
  onProgress: (progress: number) => void
}

export interface RenderResult {
  blob: Blob
  filename: string
  mimeType: string
  width: number
  height: number
  fps: number
  duration: number
}

function chooseMimeType(): string {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("เบราว์เซอร์นี้ไม่มี MediaRecorder สำหรับเรนเดอร์วิดีโอ")
  }
  const candidates = [
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ]
  return candidates.find(type => MediaRecorder.isTypeSupported(type)) || ""
}

function drawCover(video: HTMLVideoElement, context: CanvasRenderingContext2D, width: number, height: number) {
  const sourceWidth = video.videoWidth || width
  const sourceHeight = video.videoHeight || height
  const scale = Math.max(width / sourceWidth, height / sourceHeight)
  const drawWidth = sourceWidth * scale
  const drawHeight = sourceHeight * scale
  const x = (width - drawWidth) / 2
  const y = (height - drawHeight) / 2
  context.drawImage(video, x, y, drawWidth, drawHeight)
}

function drawCaption(
  context: CanvasRenderingContext2D,
  caption: Caption,
  elapsed: number,
  width: number,
  height: number,
) {
  let fontSize = 72
  const maxWidth = width * 0.8
  context.save()
  context.font = `800 ${fontSize}px Kanit, "Noto Sans Thai", Tahoma, sans-serif`
  let lines = wrapThaiText(caption.text, maxWidth, text => context.measureText(text).width, 2)
  while (fontSize > 48 && lines.some(line => context.measureText(line).width > maxWidth)) {
    fontSize -= 4
    context.font = `800 ${fontSize}px Kanit, "Noto Sans Thai", Tahoma, sans-serif`
    lines = wrapThaiText(caption.text, maxWidth, text => context.measureText(text).width, 2)
  }
  if (!lines.length) {
    context.restore()
    return
  }

  const relative = Math.max(0, elapsed - caption.start)
  let scale = 1
  if (relative < 0.12) scale = 0.85 + (1.05 - 0.85) * (relative / 0.12)
  else if (relative < 0.2) scale = 1.05 - 0.05 * ((relative - 0.12) / 0.08)

  const x = width * 0.5
  const y = height * 0.72
  const lineHeight = fontSize * 1.12
  const shadowBlur = 5

  context.translate(x, y)
  context.scale(scale, scale)
  context.font = `800 ${fontSize}px Kanit, "Noto Sans Thai", Tahoma, sans-serif`
  context.textAlign = "center"
  context.textBaseline = "middle"
  context.lineJoin = "round"
  context.lineWidth = 6
  context.strokeStyle = "#000000"
  context.fillStyle = "#ffffff"
  context.shadowColor = "rgba(0,0,0,.72)"
  context.shadowBlur = shadowBlur

  lines.forEach((line, index) => {
    const lineY = (index - (lines.length - 1) / 2) * lineHeight
    context.strokeText(line, 0, lineY, maxWidth)
    context.fillText(line, 0, lineY, maxWidth)
  })
  context.restore()
}

function waitForMetadata(video: HTMLVideoElement): Promise<void> {
  if (video.readyState >= 1 && Number.isFinite(video.duration)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      video.removeEventListener("loadedmetadata", onLoaded)
      video.removeEventListener("error", onError)
    }
    const onLoaded = () => { cleanup(); resolve() }
    const onError = () => { cleanup(); reject(new Error("อ่านข้อมูลวิดีโอไม่ได้ หรือ Codec ไม่รองรับ")) }
    video.addEventListener("loadedmetadata", onLoaded, { once: true })
    video.addEventListener("error", onError, { once: true })
  })
}

export async function renderVideoWithSubtitles(options: RenderOptions): Promise<RenderResult> {
  const mimeType = chooseMimeType()
  if (!mimeType) throw new Error("เบราว์เซอร์นี้ไม่มี MP4 หรือ WebM encoder ที่รองรับ MediaRecorder")

  const width = options.resolution === 720 ? 720 : 1080
  const height = width * 16 / 9
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d", { alpha: false })
  if (!context) throw new Error("สร้าง Canvas สำหรับเรนเดอร์ไม่ได้")

  options.onStatus("กำลังโหลดฟอนต์และตรวจสอบไฟล์...")
  try {
    await document.fonts.load('800 72px "Kanit"')
  } catch {
    // The fallback font stack below remains available if Kanit cannot be fetched.
  }
  await document.fonts.ready

  const videoUrl = URL.createObjectURL(options.video)
  const video = document.createElement("video")
  video.src = videoUrl
  video.preload = "auto"
  video.muted = true
  video.playsInline = true

  const audioContext = options.audioContext
  let audioSource: AudioBufferSourceNode | null = null
  let recorder: MediaRecorder | null = null
  let canvasStream: MediaStream | null = null
  let audioStream: MediaStream | null = null
  let animationFrame = 0
  const chunks: BlobPart[] = []

  try {
    await waitForMetadata(video)
    if (!video.videoWidth || !video.videoHeight || !Number.isFinite(video.duration)) {
      throw new Error("ข้อมูลความละเอียดหรือความยาววิดีโอไม่ถูกต้อง")
    }

    options.onStatus("กำลังเตรียมเสียงพากย์...")
    if (audioContext.state !== "running") await audioContext.resume()
    const audioBytes = await options.narration.arrayBuffer()
    const audioBuffer = await audioContext.decodeAudioData(audioBytes)
    const duration = audioBuffer.duration
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("อ่านความยาวเสียงพากย์ไม่ได้")

    const destination = audioContext.createMediaStreamDestination()
    audioSource = audioContext.createBufferSource()
    audioSource.buffer = audioBuffer
    audioSource.playbackRate.value = 1
    audioSource.connect(destination)
    audioStream = destination.stream

    canvasStream = canvas.captureStream(options.fps)
    for (const track of audioStream.getAudioTracks()) canvasStream.addTrack(track)

    const bitrate = { videoBitsPerSecond: 16_000_000, audioBitsPerSecond: 256_000 }
    recorder = new MediaRecorder(canvasStream, { mimeType, ...bitrate })

    const completed = new Promise<Blob>((resolve, reject) => {
      recorder!.ondataavailable = event => {
        if (event.data.size > 0) chunks.push(event.data)
      }
      recorder!.onerror = event => reject(new Error((event as ErrorEvent).message || "เกิดข้อผิดพลาดระหว่างบันทึกวิดีโอ"))
      recorder!.onstop = () => resolve(new Blob(chunks, { type: recorder!.mimeType || mimeType }))
    })

    let lastFrameDrawn = false
    let startAudioAt = 0
    const draw = () => {
      if (options.signal.aborted) {
        if (recorder?.state === "recording") recorder.stop()
        return
      }

      const elapsed = Math.max(0, audioContext!.currentTime - startAudioAt)
      if (video.duration > 0 && elapsed >= video.duration && !lastFrameDrawn) {
        video.pause()
        lastFrameDrawn = true
      }

      context!.fillStyle = "#000000"
      context!.fillRect(0, 0, width, height)
      if (video.readyState >= 2) drawCover(video, context!, width, height)

      const caption = options.captions.find(item => elapsed >= item.start && elapsed < item.end)
      if (caption) drawCaption(context!, caption, elapsed, width, height)

      options.onProgress(Math.min(1, elapsed / duration))
      if (elapsed >= duration) {
        if (recorder?.state === "recording") recorder.stop()
        return
      }
      animationFrame = requestAnimationFrame(draw)
    }

    if (options.signal.aborted) throw new DOMException("ยกเลิกการเรนเดอร์", "AbortError")
    options.onStatus("กำลังเรนเดอร์วิดีโอพร้อมเสียงและซับไตเติล...")
    await video.play()
    recorder.start(500)
    startAudioAt = audioContext.currentTime
    audioSource.start(startAudioAt)
    animationFrame = requestAnimationFrame(draw)

    const blob = await completed
    if (options.signal.aborted) throw new DOMException("ยกเลิกการเรนเดอร์", "AbortError")
    if (blob.size === 0) throw new Error("ไฟล์ที่เรนเดอร์มีขนาด 0 ไบต์")
    const extension = blob.type.includes("mp4") ? "mp4" : "webm"
    return {
      blob,
      filename: `pai-auto-caption-${new Date().toISOString().replace(/[:.]/g, "-")}.${extension}`,
      mimeType: blob.type || mimeType,
      width,
      height,
      fps: options.fps,
      duration,
    }
  } finally {
    cancelAnimationFrame(animationFrame)
    try { if (recorder && recorder.state !== "inactive") recorder.stop() } catch { /* cleanup after error */ }
    try { audioSource?.stop() } catch { /* already stopped */ }
    video.pause()
    video.removeAttribute("src")
    video.load()
    canvasStream?.getTracks().forEach(track => track.stop())
    audioStream?.getTracks().forEach(track => track.stop())
    // AudioContext lifetime belongs to the caller. AutoEditor reuses this context
    // for repeat exports after caption edits; closing it here would break the next export.
    // The owning component closes it when the editor is unmounted.
    URL.revokeObjectURL(videoUrl)
  }
}
