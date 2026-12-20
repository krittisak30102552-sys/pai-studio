import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive, ChevronLeft, ChevronRight, Download, FileAudio, FileText, FolderPlus,
  ImagePlus, Layers3, Music2, Pause, Play, Plus, Redo2, RotateCcw, RotateCw,
  Scissors, Settings2, SkipBack, SkipForward, Subtitles, Trash2, Undo2,
  Upload, Volume2, VolumeX, WandSparkles, X, Maximize2, Check, Search,
  MousePointer2, Copy, Clock3, MonitorPlay, SlidersHorizontal
} from 'lucide-react'
import type { FitMode, ImageOverlay, ProjectSettings, Subtitle } from './types'
import {
  estimateSubtitles, formatSrtTime, formatTime, parseSrt, parseTranscript,
  segmentScriptText, splitTextAtWordBoundary, uid, validateSubtitles
} from './subtitles'
import { analyzePcmSamples, alignSegmentsToSpeech, analyzeVideoAudioTrack } from './audio-analysis'
import { drawSubtitle, ensureSubtitleFont, getSubtitleAnimationState, getSubtitleFont, wrapSubtitleText } from './subtitle-renderer'
import {
  deleteProject,
  deserializeAutoEditorMetadata,
  listProjects,
  saveProject,
  serializeAutoEditorMetadata,
  type SavedProject,
} from './db'
import AutoEditor, { type AutoEditorProject } from './AutoEditor'
import type { TimedWord } from './auto-editor/subtitles'
import type { AutoEditorMode, CaptionSettings, ScriptAlignmentResult } from './auto-editor/script-sync/types'

const defaultSettings: ProjectSettings = {
  width: 1080, height: 1920, fps: 60, fit: 'crop',
  videoScale: 1, videoX: 0, videoY: 0, muteOriginal: true,
  originalVolume: 0.6, narrationVolume: 1, musicVolume: 0.25,
  lengthPolicy: 'freeze', longVideoPolicy: 'trim', safeZone: false,
  subtitleMode: 'script', subtitleLength: 'medium',
  autoSplitSubtitles: true, preserveEnglishTerms: true, preserveNumbersAndUnits: true,
  subtitleStyle: {
    fontFamily: 'Kanit', fontSize: 72, fontWeight: 800, color: '#ffffff',
    outlineColor: '#000000', outline: 6, shadow: 4, background: false,
    backgroundOpacity: 0.7, x: 50, y: 72, alignment: 'center',
    lineSpacing: 1.12, opacity: 1,
  },
  cta: { enabled: false, text: 'พิกัดสินค้าอยู่ในตะกร้า', x: 50, y: 14, color: '#fff20a', start: 0, end: 5 },
  captionAnimation: 'pop',
}

type MediaKind = 'video' | 'narration' | 'music'

export default function App() {
  const [screen, setScreen] = useState<'home' | 'editor' | 'auto'>('home')
  const [projectId, setProjectId] = useState<string>(uid())
  const [projectName, setProjectName] = useState('โปรเจกต์ใหม่')
  const [projects, setProjects] = useState<SavedProject[]>([])
  const [settings, setSettings] = useState<ProjectSettings>(defaultSettings)
  const [subtitles, setSubtitles] = useState<Subtitle[]>([])
  const [script, setScript] = useState('')
  const [transcript, setTranscript] = useState('')
  const [timedWords, setTimedWords] = useState<TimedWord[]>([])
  const [timedSegments, setTimedSegments] = useState<TimedWord[]>([])
  const [autoEditorMode, setAutoEditorMode] = useState<AutoEditorMode | null>(null)
  const [scriptAlignment, setScriptAlignment] = useState<ScriptAlignmentResult | null>(null)
  const [autoCaptionSettings, setAutoCaptionSettings] = useState<CaptionSettings | null>(null)
  const [autoResolution, setAutoResolution] = useState<720 | 1080 | null>(null)
  const [overlays, setOverlays] = useState<ImageOverlay[]>([])
  const [media, setMedia] = useState<Record<MediaKind, File | null>>({ video: null, narration: null, music: null })
  const [missingMediaNames, setMissingMediaNames] = useState<Record<MediaKind, string>>({ video: '', narration: '', music: '' })
  const [mediaUrls, setMediaUrls] = useState<Record<MediaKind, string>>({ video: '', narration: '', music: '' })
  const [duration, setDuration] = useState(0)
  const [narrationDuration, setNarrationDuration] = useState(0)
  const [audioTimingStatus, setAudioTimingStatus] = useState('พร้อมประมาณจังหวะจากเสียงพากย์')
  const [currentTime, setCurrentTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [activeTab, setActiveTab] = useState<'media' | 'text' | 'style' | 'effects' | 'export'>('media')
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false)
  const [selectedSubtitle, setSelectedSubtitle] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState(0)
  const [exportResult, setExportResult] = useState<{ url: string; name: string } | null>(null)
  const [undoStack, setUndoStack] = useState<Subtitle[][]>([])
  const [redoStack, setRedoStack] = useState<Subtitle[][]>([])
  const videoRef = useRef<HTMLVideoElement>(null)
  const narrationRef = useRef<HTMLAudioElement>(null)
  const musicRef = useRef<HTMLAudioElement>(null)
  const exportRecorderRef = useRef<MediaRecorder | null>(null)
  const exportCancelRequestedRef = useRef(false)
  const exportRevisionRef = useRef(0)

  useEffect(() => {
    listProjects().then(setProjects).catch(() => setProjects([]))
  }, [])

  useEffect(() => {
    return () => {
      Object.values(mediaUrls).forEach(url => url && URL.revokeObjectURL(url))
      overlays.forEach(overlay => overlay.url && URL.revokeObjectURL(overlay.url))
    }
  }, [])

  useEffect(() => {
    exportRevisionRef.current += 1
    if (exportResult) setExportResult(null)
  }, [projectId, subtitles, settings, overlays, media])

  useEffect(() => {
    const url = exportResult?.url
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [exportResult?.url])

  useEffect(() => {
    if (!playing) {
      if (videoRef.current) videoRef.current.currentTime = currentTime
      if (narrationRef.current) narrationRef.current.currentTime = currentTime
      if (musicRef.current) musicRef.current.currentTime = currentTime
    }
  }, [currentTime, playing])

  useEffect(() => {
    if (!narrationRef.current) return
    narrationRef.current.volume = settings.narrationVolume
  }, [settings.narrationVolume])
  useEffect(() => {
    if (!musicRef.current) return
    musicRef.current.volume = settings.musicVolume
  }, [settings.musicVolume])
  useEffect(() => {
    if (!videoRef.current) return
    videoRef.current.muted = settings.muteOriginal
    videoRef.current.volume = settings.originalVolume
  }, [settings.muteOriginal, settings.originalVolume])

  useEffect(() => {
    void ensureSubtitleFont(settings.subtitleStyle)
  }, [settings.subtitleStyle.fontFamily, settings.subtitleStyle.fontSize, settings.subtitleStyle.fontWeight])

  useEffect(() => {
    if (screen !== 'editor') return
    const timer = window.setTimeout(() => {
      const saved: SavedProject = {
        id: projectId,
        name: projectName,
        updatedAt: Date.now(),
        settings,
        subtitles,
        overlays: overlays.map(overlay => ({ ...overlay, url: '' })),
        script,
        transcript,
        timedWords,
        timedSegments,
        ...serializeAutoEditorMetadata({
          autoEditorMode,
          scriptAlignment,
          autoCaptionSettings,
          autoResolution,
        }),
        videoBlob: media.video ?? undefined,
        narrationBlob: media.narration ?? undefined,
        musicBlob: media.music ?? undefined,
        videoName: media.video?.name,
        narrationName: media.narration?.name,
        musicName: media.music?.name,
        imageBlobs: Object.fromEntries(overlays.flatMap(overlay => overlay.file ? [[overlay.id, overlay.file]] : [])),
      }
      saveProjectWithRelinkFallback(saved)
        .then(result => {
          setProjects(current => [result.project, ...current.filter(item => item.id !== result.project.id)].sort((a, b) => b.updatedAt - a.updatedAt))
          if (!result.mediaStored) setError('พื้นที่จัดเก็บไม่พอสำหรับไฟล์สื่อ ระบบบันทึกข้อมูลโปรเจกต์แล้ว แต่ต้องเลือกไฟล์ต้นฉบับใหม่เมื่อเปิดโปรเจกต์ครั้งถัดไป')
        })
        .catch(() => setError('บันทึกโปรเจกต์ไม่สำเร็จ พื้นที่จัดเก็บของเบราว์เซอร์อาจไม่เพียงพอ'))
    }, 700)
    return () => window.clearTimeout(timer)
  }, [projectId, settings, subtitles, overlays, script, transcript, timedWords, timedSegments, autoEditorMode, scriptAlignment, autoCaptionSettings, autoResolution, projectName, media, screen])

  const activeSubtitle = subtitles.find(caption => currentTime >= caption.start && currentTime < caption.end)
  const activeSubtitleStyle = activeSubtitle?.style ?? settings.subtitleStyle
  const previewAnimation = activeSubtitle
    ? getSubtitleAnimationState(settings.captionAnimation, currentTime - activeSubtitle.start)
    : { scale: 1, opacity: 1, offsetY: 0 }
  const previewSubtitleText = useMemo(() => {
    if (!activeSubtitle) return ''
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) return activeSubtitle.text
    context.font = getSubtitleFont(activeSubtitleStyle, 1080)
    return wrapSubtitleText(context, activeSubtitle.text, 1080 * 0.8).join('\n')
  }, [activeSubtitle?.id, activeSubtitle?.text, activeSubtitleStyle])
  const validation = useMemo(() => validateSubtitles(subtitles), [subtitles])

  function setMediaUrl(kind: MediaKind, file: File) {
    setError('')
    const accepts = kind === 'video'
      ? ['video/mp4', 'video/webm', 'video/quicktime']
      : ['audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/x-m4a', 'audio/webm']
    if (file.type && !accepts.some(type => file.type.includes(type.split('/')[1])) && !accepts.includes(file.type)) {
      setError(`${kind === 'video' ? 'วิดีโอ' : 'เสียง'}รูปแบบนี้เบราว์เซอร์อาจไม่รองรับ กรุณาตรวจสอบ codec`)
      return
    }
    if (mediaUrls[kind]) URL.revokeObjectURL(mediaUrls[kind])
    if (kind === 'narration') setNarrationDuration(0)
    setMissingMediaNames(prev => ({ ...prev, [kind]: '' }))
    const url = URL.createObjectURL(file)
    setMedia(prev => ({ ...prev, [kind]: file }))
    setMediaUrls(prev => ({ ...prev, [kind]: url }))
  }

  async function importMedia(kind: MediaKind, files: FileList | null) {
    if (!files?.length) return
    setMediaUrl(kind, files[0])
  }

  async function saveProjectWithRelinkFallback(project: SavedProject): Promise<{ project: SavedProject; mediaStored: boolean }> {
    try {
      await saveProject(project)
      return { project, mediaStored: true }
    } catch {
      const metadataOnly: SavedProject = {
        ...project,
        videoBlob: undefined,
        narrationBlob: undefined,
        musicBlob: undefined,
        overlays: project.overlays.map(overlay => ({ ...overlay, url: '', file: undefined })),
        imageBlobs: undefined,
      }
      await saveProject(metadataOnly)
      return { project: metadataOnly, mediaStored: false }
    }
  }

  function buildProjectSnapshot(): SavedProject {
    return {
      id: projectId,
      name: projectName,
      updatedAt: Date.now(),
      settings,
      subtitles,
      overlays: overlays.map(overlay => ({ ...overlay, url: '' })),
      script,
      transcript,
      timedWords,
      timedSegments,
      ...serializeAutoEditorMetadata({
        autoEditorMode,
        scriptAlignment,
        autoCaptionSettings,
        autoResolution,
      }),
      videoBlob: media.video ?? undefined,
      narrationBlob: media.narration ?? undefined,
      musicBlob: media.music ?? undefined,
      videoName: media.video?.name,
      narrationName: media.narration?.name,
      musicName: media.music?.name,
      imageBlobs: Object.fromEntries(overlays.flatMap(overlay => overlay.file ? [[overlay.id, overlay.file]] : [])),
    }
  }

  async function persistCurrentProject(): Promise<void> {
    const saved = buildProjectSnapshot()
    try {
      const result = await saveProjectWithRelinkFallback(saved)
      setProjects(current => [result.project, ...current.filter(item => item.id !== result.project.id)].sort((a, b) => b.updatedAt - a.updatedAt))
      if (!result.mediaStored) setError('พื้นที่จัดเก็บไม่พอสำหรับไฟล์สื่อ ระบบบันทึกข้อมูลโปรเจกต์แล้ว แต่ต้องเลือกไฟล์ต้นฉบับใหม่เมื่อเปิดโปรเจกต์ครั้งถัดไป')
    } catch {
      setError('บันทึกโปรเจกต์ไม่สำเร็จ พื้นที่จัดเก็บของเบราว์เซอร์อาจไม่เพียงพอ')
    }
  }

  function goHome(): void {
    if (exporting) {
      const keepWaiting = window.confirm('กำลังส่งออกวิดีโออยู่ กด “ตกลง” เพื่ออยู่หน้า Editor และรอจนเสร็จ หรือกด “ยกเลิก” เพื่อยกเลิกการส่งออกและกลับหน้า HOME')
      if (keepWaiting) return
      exportCancelRequestedRef.current = true
      if (exportRecorderRef.current && exportRecorderRef.current.state !== 'inactive') {
        exportRecorderRef.current.stop()
      } else {
        setExporting(false)
      }
    }
    videoRef.current?.pause()
    narrationRef.current?.pause()
    musicRef.current?.pause()
    setPlaying(false)
    void persistCurrentProject()
    setScreen('home')
  }

  function createProject() {
    if (exporting) {
      setError('กรุณารอหรือยกเลิกการส่งออกก่อนสร้างโปรเจกต์ใหม่')
      return
    }
    Object.values(mediaUrls).forEach(url => url && URL.revokeObjectURL(url))
    overlays.forEach(overlay => overlay.url && URL.revokeObjectURL(overlay.url))
    setUndoStack([])
    setRedoStack([])
    setSelectedSubtitle(null)
    setProjectId(uid())
    setProjectName('โปรเจกต์ใหม่')
    setSettings(defaultSettings)
    setSubtitles([])
    setScript('')
    setTranscript('')
    setTimedWords([])
    setTimedSegments([])
    setAutoEditorMode(null)
    setScriptAlignment(null)
    setAutoCaptionSettings(null)
    setAutoResolution(null)
    setOverlays([])
    setMedia({ video: null, narration: null, music: null })
    setMissingMediaNames({ video: '', narration: '', music: '' })
    setMediaUrls({ video: '', narration: '', music: '' })
    setDuration(0)
    setNarrationDuration(0)
    setAudioTimingStatus('พร้อมประมาณจังหวะจากเสียงพากย์')
    setCurrentTime(0)
    setActiveTab('media')
    setMobileSheetOpen(false)
    setPlaying(false)
    setScreen('editor')
  }

  async function restoreProject(project: SavedProject) {
    if (exporting) {
      setError('กรุณารอหรือยกเลิกการส่งออกก่อนเปิดโปรเจกต์อื่น')
      return
    }
    Object.values(mediaUrls).forEach(url => url && URL.revokeObjectURL(url))
    overlays.forEach(overlay => overlay.url && URL.revokeObjectURL(overlay.url))
    setUndoStack([])
    setRedoStack([])
    setSelectedSubtitle(null)
    setPlaying(false)
    setProjectId(project.id)
    setProjectName(project.name)
    setSettings(project.settings ?? defaultSettings)
    setSubtitles(Array.isArray(project.subtitles) ? project.subtitles : [])
    setScript(project.script ?? '')
    setTranscript(project.transcript ?? project.script ?? '')
    setTimedWords(Array.isArray(project.timedWords) ? project.timedWords : [])
    setTimedSegments(Array.isArray(project.timedSegments) ? project.timedSegments : [])
    const autoEditorMetadata = deserializeAutoEditorMetadata(project)
    setAutoEditorMode(autoEditorMetadata.autoEditorMode)
    setScriptAlignment(autoEditorMetadata.scriptAlignment)
    setAutoCaptionSettings(autoEditorMetadata.autoCaptionSettings)
    setAutoResolution(autoEditorMetadata.autoResolution)
    setOverlays((project.overlays ?? []).map(overlay => ({
      ...overlay,
      url: overlay.file ? URL.createObjectURL(overlay.file) : '',
    })))
    setMedia({
      video: project.videoBlob ? new File([project.videoBlob], project.videoName ?? 'วิดีโอที่บันทึกไว้', { type: project.videoBlob.type }) : null,
      narration: project.narrationBlob ? new File([project.narrationBlob], project.narrationName ?? 'เสียงบรรยายที่บันทึกไว้', { type: project.narrationBlob.type }) : null,
      music: project.musicBlob ? new File([project.musicBlob], project.musicName ?? 'เพลงที่บันทึกไว้', { type: project.musicBlob.type }) : null,
    })
    setMediaUrls({
      video: project.videoBlob ? URL.createObjectURL(project.videoBlob) : '',
      narration: project.narrationBlob ? URL.createObjectURL(project.narrationBlob) : '',
      music: project.musicBlob ? URL.createObjectURL(project.musicBlob) : '',
    })
    setNarrationDuration(0)
    setMissingMediaNames({
      video: !project.videoBlob ? project.videoName ?? '' : '',
      narration: !project.narrationBlob ? project.narrationName ?? '' : '',
      music: !project.musicBlob ? project.musicName ?? '' : '',
    })
    setAudioTimingStatus('โหลดโปรเจกต์แล้ว')
    setActiveTab('media')
    setMobileSheetOpen(false)
    setScreen('editor')
  }

  function updateSubtitles(next: Subtitle[], record = true) {
    if (record) setUndoStack(stack => [...stack.slice(-29), subtitles])
    setSubtitles(next)
    setRedoStack([])
  }

  function undo() {
    if (!undoStack.length) return
    const previous = undoStack[undoStack.length - 1]
    setRedoStack(stack => [...stack, subtitles])
    setUndoStack(stack => stack.slice(0, -1))
    setSubtitles(previous)
  }

  function redo() {
    if (!redoStack.length) return
    const next = redoStack[redoStack.length - 1]
    setUndoStack(stack => [...stack, subtitles])
    setRedoStack(stack => stack.slice(0, -1))
    setSubtitles(next)
  }

  async function generateFromScript() {
    if (!script.trim()) {
      setError('กรุณาวางบทพูดก่อนสร้างไทม์ไลน์')
      return
    }
    if (subtitles.length > 0 && !window.confirm('การสร้างคำบรรยายใหม่จะเขียนทับคำบรรยายใน Timeline ปัจจุบัน คุณยังสามารถกด Undo เพื่อย้อนกลับได้ ต้องการดำเนินการต่อหรือไม่?')) {
      return
    }

    let videoAudioError = ''
    const videoAudioAnalysisPromise = !media.narration && media.video && mediaUrls.video
      ? analyzeVideoAudioTrack(mediaUrls.video, (time, total) => {
          setAudioTimingStatus('กำลังประมาณจังหวะจากเสียงวิดีโอ ' + formatTime(time) + ' / ' + formatTime(total))
        }).catch(error => {
          videoAudioError = error instanceof Error ? error.message : 'อ่านแทร็กเสียงในวิดีโอไม่ได้'
          return null
        })
      : null

    await ensureSubtitleFont(settings.subtitleStyle)
    const measurementCanvas = document.createElement('canvas')
    const measurementContext = measurementCanvas.getContext('2d')
    if (!measurementContext) {
      setError('เบราว์เซอร์ไม่สามารถวัดขนาดข้อความได้')
      return
    }

    measurementContext.font = getSubtitleFont(settings.subtitleStyle, 1080)
    const lengthRatio = settings.subtitleLength === 'short'
      ? 0.58
      : settings.subtitleLength === 'long' ? 0.8 : 0.7
    const measured = (value: string) => {
      const width = measurementContext.measureText(value).width
      return Number.isFinite(width) ? width : 0
    }
    const segments = settings.autoSplitSubtitles === false
      ? [{
          text: script.replace(/^\uFEFF/, '').trim(),
          sourceStart: script.search(/\S|$/u),
          sourceEnd: script.replace(/^\uFEFF/, '').trimEnd().length,
          graphemeCount: Array.from(script.trim()).length,
          measuredWidth: measured(script.trim()),
        }]
      : segmentScriptText(script, {
          maxWidthPx: 1080 * lengthRatio,
          fontSizePx: settings.subtitleStyle.fontSize,
          measureText: measured,
          preserveEnglishTerms: settings.preserveEnglishTerms !== false,
          preserveNumbersAndUnits: settings.preserveNumbersAndUnits !== false,
        })

    if (!segments.length || !segments.some(segment => segment.text.trim())) {
      setError('ไม่พบข้อความที่สามารถสร้างคำบรรยายได้')
      return
    }

    let audioAnalysis: ReturnType<typeof analyzePcmSamples> | null = null
    let analysisFailure = ''

    if (media.narration) {
      try {
        const AudioContextConstructor = window.AudioContext
          ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        if (!AudioContextConstructor) throw new Error('เบราว์เซอร์ไม่มี Web Audio API')
        const audioContext = new AudioContextConstructor()
        try {
          const encoded = await media.narration.arrayBuffer()
          const decoded = await audioContext.decodeAudioData(encoded.slice(0))
          const channels = Array.from({ length: decoded.numberOfChannels }, (_, channel) =>
            decoded.getChannelData(channel).slice()
          )
          audioAnalysis = analyzePcmSamples(channels, decoded.sampleRate, {
            windowMs: 25,
            mergeGapMs: 150,
            minimumSpeechMs: 80,
            edgePaddingMs: 45,
          })
        } finally {
          await audioContext.close().catch(() => undefined)
        }
      } catch (error) {
        analysisFailure = error instanceof Error ? error.message : 'ไม่สามารถอ่านข้อมูลเสียงพากย์ได้'
      }
    } else if (videoAudioAnalysisPromise) {
      audioAnalysis = await videoAudioAnalysisPromise
      if (!audioAnalysis) analysisFailure = videoAudioError || 'ไม่สามารถอ่านแทร็กเสียงในวิดีโอได้'
    } else {
      analysisFailure = 'ยังไม่ได้เลือกไฟล์เสียงหรือวิดีโอ'
    }

    const audioTimed = audioAnalysis?.speechRanges.length
      ? alignSegmentsToSpeech(segments, audioAnalysis)
      : []
    let generated: Subtitle[]

    if (audioTimed.length === segments.length) {
      generated = audioTimed.map((caption, index) => ({
        id: uid(),
        text: caption.text,
        start: caption.start,
        end: caption.end,
        estimated: true,
        timingSource: 'audio-assisted',
        sourceStart: segments[index].sourceStart,
        sourceEnd: segments[index].sourceEnd,
      }))
      setAudioTimingStatus(
        'ประมาณจังหวะจากเสียง: พบช่วงเสียงที่มีพลังงาน ' + audioAnalysis!.speechRanges.length +
        ' ช่วง ใช้ RMS จากไฟล์ ' + (media.narration ? 'เสียงพากย์' : 'วิดีโอต้นฉบับ') +
        ' (ไม่ได้รู้จำคำพูด)'
      )
    } else {
      const sourceDuration = audioAnalysis?.duration && audioAnalysis.duration > 0
        ? audioAnalysis.duration
        : narrationDuration > 0 ? narrationDuration : duration > 0 ? duration : 10
      generated = estimateSubtitles(segments.map(segment => segment.text), sourceDuration)
        .map((caption, index) => ({
          ...caption,
          timingSource: 'text-estimate',
          sourceStart: segments[index].sourceStart,
          sourceEnd: segments[index].sourceEnd,
        }))
      const reason = audioAnalysis && audioAnalysis.speechRanges.length === 0
        ? 'ไม่พบช่วงเสียงที่ชัดเจน'
        : analysisFailure || 'ไม่สามารถจัดแนวช่วงเสียงได้'
      setAudioTimingStatus(reason + ' จึงประมาณเวลาจากความยาวข้อความแทน')
    }

    updateSubtitles(generated)
    setSelectedSubtitle(generated[0]?.id ?? null)
    setError('')
  }

  async function importScriptFile(file: File) {
    if (!file.name.toLowerCase().endsWith('.txt') && file.type !== 'text/plain') {
      setError('รองรับเฉพาะไฟล์ข้อความ .txt หรือ .srt')
      return
    }
    const text = await file.text()
    if (file.name.toLowerCase().endsWith('.srt') || text.includes('-->')) {
      const parsed = parseSrt(text)
      if (!parsed.length) {
        const transcript = parseTranscript(text)
        updateSubtitles(transcript)
      } else updateSubtitles(parsed)
      setSettings(prev => ({ ...prev, subtitleMode: 'srt' }))
    } else {
      setScript(text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'))
    }
  }

  async function importSrt(file: File) {
    const text = await file.text()
    const parsed = parseSrt(text)
    if (!parsed.length) setError('ไม่พบซับไตเติล SRT ที่ถูกต้อง')
    else {
      updateSubtitles(parsed)
      setSettings(prev => ({ ...prev, subtitleMode: 'srt' }))
    }
  }

  async function importImages(files: FileList | null) {
    if (!files) return
    const next = [...overlays]
    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) {
        setError('รองรับเฉพาะไฟล์รูปภาพ JPG, PNG และ WebP')
        continue
      }
      next.push({
        id: uid(), name: file.name, url: URL.createObjectURL(file), file,
        start: currentTime, end: Math.max(currentTime + 3, duration || currentTime + 3),
        x: 50, y: 50, scale: 0.32, opacity: 1, rotation: 0, order: next.length,
        entrance: 'fade', exit: 'fade',
      })
    }
    setOverlays(next)
  }

  function togglePlayback() {
    if (!playing) {
      Promise.all([videoRef.current?.play(), narrationRef.current?.play(), musicRef.current?.play()])
        .catch(() => setError('เบราว์เซอร์ขัดขวางการเล่นอัตโนมัติ กรุณากดปุ่มเล่นอีกครั้ง'))
      setPlaying(true)
    } else {
      videoRef.current?.pause()
      narrationRef.current?.pause()
      musicRef.current?.pause()
      setPlaying(false)
    }
  }

  function syncTime(time: number) {
    const bounded = Math.max(0, Math.min(duration || 0, time))
    setCurrentTime(bounded)
  }

  function handlePreviewTime() {
    const clock = narrationRef.current ?? videoRef.current
    if (clock) syncTime(clock.currentTime)
  }

  function handleNarrationEnded() {
    syncTime(narrationDuration || duration)
    videoRef.current?.pause()
    musicRef.current?.pause()
    setPlaying(false)
  }

  function frame(step: number) {
    const fps = settings.fps || 30
    syncTime(currentTime + step / fps)
  }

  function seekSubtitle(subtitle: Subtitle) {
    setSelectedSubtitle(subtitle.id)
    syncTime(subtitle.start)
  }

  function setSubtitleBeginning() {
    if (!selectedSubtitle) return
    updateSubtitles(subtitles.map(item => item.id === selectedSubtitle
      ? { ...item, start: currentTime, estimated: false } : item))
  }

  function setSubtitleEnding() {
    if (!selectedSubtitle) return
    updateSubtitles(subtitles.map(item => item.id === selectedSubtitle
      ? { ...item, end: Math.max(currentTime, item.start + 0.1), estimated: false } : item))
  }

  function splitSelectedSubtitle() {
    const item = subtitles.find(caption => caption.id === selectedSubtitle)
    if (!item) return
    const midpoint = Math.max(item.start + 0.1, Math.min(item.end - 0.1, currentTime))
    if (midpoint <= item.start || midpoint >= item.end) {
      setError('เลื่อนจุดเล่นไปตำแหน่งกลางซับไตเติลก่อนแบ่ง')
      return
    }
    const parts = splitTextAtWordBoundary(item.text)
    if (!parts) {
      setError('ไม่พบจุดแบ่งที่เหมาะสมระหว่างคำ')
      return
    }
    const first = { ...item, end: midpoint, text: parts[0], estimated: false }
    const second = { ...item, id: uid(), start: midpoint, text: parts[1], estimated: false }
    const index = subtitles.findIndex(caption => caption.id === item.id)
    const next = [...subtitles]
    next.splice(index, 1, first, second)
    updateSubtitles(next)
  }

  function mergeSelectedSubtitle() {
    const index = subtitles.findIndex(caption => caption.id === selectedSubtitle)
    if (index < 0 || index >= subtitles.length - 1) return
    const next = [...subtitles]
    next[index] = { ...next[index], text: `${next[index].text} ${next[index + 1].text}`, end: next[index + 1].end, estimated: false }
    next.splice(index + 1, 1)
    updateSubtitles(next)
  }

  function exportSrt() {
    const content = subtitles.map((caption, index) =>
      `${index + 1}\n${formatSrtTime(caption.start)} --> ${formatSrtTime(caption.end)}\n${caption.text}`
    ).join('\n\n')
    const blob = new Blob([`\uFEFF${content}`], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${projectName || 'pai-studio'}-ซับไตเติล.srt`
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  async function startExport() {
    if (!mediaUrls.video) {
      setError('กรุณาเลือกวิดีโอสินค้าก่อนส่งออก')
      setActiveTab('media')
      return
    }
    if (typeof MediaRecorder === 'undefined') {
      setError('เบราว์เซอร์นี้ไม่รองรับ MediaRecorder สำหรับส่งออก')
      return
    }
    exportCancelRequestedRef.current = false
    const exportRevision = exportRevisionRef.current
    setExporting(true)
    setExportProgress(0)
    setExportResult(null)
    setError('')

    const canvas = document.createElement('canvas')
    canvas.width = settings.width
    canvas.height = settings.height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      setError('ไม่สามารถสร้าง Canvas สำหรับส่งออกได้')
      setExporting(false)
      return
    }
    await ensureSubtitleFont(settings.subtitleStyle)
    const exportVideo = document.createElement('video')
    exportVideo.src = mediaUrls.video
    exportVideo.muted = settings.muteOriginal
    exportVideo.playsInline = true
    await exportVideo.play().catch(() => undefined)
    await new Promise<void>(resolve => {
      if (exportVideo.readyState >= 2) resolve()
      else exportVideo.onloadeddata = () => resolve()
    })
    exportVideo.pause()
    exportVideo.currentTime = 0

    const audioContext = new AudioContext()
    const destination = audioContext.createMediaStreamDestination()
    const connectElement = (element: HTMLMediaElement, volume: number) => {
      const source = audioContext.createMediaElementSource(element)
      const gain = audioContext.createGain()
      gain.gain.value = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0))
      source.connect(gain).connect(destination)
      return source
    }
    let exportNarration: HTMLAudioElement | null = null
    let exportMusic: HTMLAudioElement | null = null
    if (!settings.muteOriginal) connectElement(exportVideo, settings.originalVolume)
    if (mediaUrls.narration) {
      exportNarration = document.createElement('audio')
      exportNarration.src = mediaUrls.narration
      exportNarration.preload = 'auto'
      connectElement(exportNarration, settings.narrationVolume)
    }
    if (mediaUrls.music) {
      exportMusic = document.createElement('audio')
      exportMusic.src = mediaUrls.music
      exportMusic.preload = 'auto'
      connectElement(exportMusic, settings.musicVolume)
    }

    const canvasStream = canvas.captureStream(settings.fps)
    const stream = new MediaStream([...canvasStream.getVideoTracks(), ...destination.stream.getAudioTracks()])
    const mimeCandidates = [
      'video/mp4;codecs=h264,aac',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ]
    const mimeType = mimeCandidates.find(type => MediaRecorder.isTypeSupported(type))
    if (!mimeType) {
      setError('เบราว์เซอร์ไม่พบตัวลงรหัสวิดีโอที่รองรับ')
      setExporting(false)
      return
    }
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000 })
    const chunks: Blob[] = []
    recorder.ondataavailable = event => event.data.size && chunks.push(event.data)
    exportRecorderRef.current = recorder
    recorder.onstop = () => {
      exportRecorderRef.current = null
      if (exportCancelRequestedRef.current) {
        exportCancelRequestedRef.current = false
        setExportResult(null)
        setExportProgress(0)
        setExporting(false)
        setError('ยกเลิกการส่งออกแล้ว')
      } else if (exportRevision !== exportRevisionRef.current) {
        setExportResult(null)
        setExportProgress(0)
        setExporting(false)
        setError('โปรเจกต์ถูกแก้ไขระหว่างส่งออก กรุณาส่งออกใหม่เพื่อให้ได้ไฟล์เวอร์ชันล่าสุด')
      } else {
        const blob = new Blob(chunks, { type: mimeType })
        const url = URL.createObjectURL(blob)
        setExportResult({ url, name: projectName + (mimeType.includes('mp4') ? '.mp4' : '.webm') })
        setExportProgress(100)
        setExporting(false)
      }
      stream.getTracks().forEach(track => track.stop())
      exportVideo.pause()
      exportNarration?.pause()
      exportMusic?.pause()
      exportVideo.removeAttribute('src')
      exportNarration?.removeAttribute('src')
      exportMusic?.removeAttribute('src')
      void audioContext.close()
    }

    const effectiveDuration = Math.max(exportNarration ? (narrationDuration || duration) : duration, 0.1)
    exportVideo.currentTime = 0
    if (exportNarration) exportNarration.currentTime = 0
    if (exportMusic) exportMusic.currentTime = 0
    recorder.start(250)
    await audioContext.resume()
    await exportVideo.play()
    if (exportNarration) await exportNarration.play().catch(() => undefined)
    if (exportMusic) await exportMusic.play().catch(() => undefined)
    const start = performance.now()
    const imageElements = await Promise.all(overlays.map(async overlay => {
      const image = new Image()
      image.src = overlay.url
      await image.decode().catch(() => undefined)
      return { overlay, image }
    }))

    function drawFrame(now: number) {
      const elapsed = (now - start) / 1000
      const time = Math.min(elapsed, effectiveDuration)
      ctx!.fillStyle = '#090a10'
      ctx!.fillRect(0, 0, canvas.width, canvas.height)
      if (settings.fit === 'blur') {
        ctx!.save()
        ctx!.filter = `blur(${canvas.width * 0.025}px) brightness(.45)`
        ctx!.drawImage(exportVideo, 0, 0, canvas.width, canvas.height)
        ctx!.restore()
      }
      const vw = exportVideo.videoWidth || canvas.width
      const vh = exportVideo.videoHeight || canvas.height
      const scale = settings.fit === 'crop'
        ? Math.max(canvas.width / vw, canvas.height / vh)
        : settings.fit === 'fit' ? Math.min(canvas.width / vw, canvas.height / vh) : 1
      const finalScale = scale * settings.videoScale
      const dw = vw * finalScale
      const dh = vh * finalScale
      const dx = (canvas.width - dw) / 2 + settings.videoX * canvas.width / 100
      const dy = (canvas.height - dh) / 2 + settings.videoY * canvas.height / 100
      ctx!.drawImage(exportVideo, dx, dy, dw, dh)

      imageElements.forEach(({ overlay, image }) => {
        if (time < overlay.start || time > overlay.end) return
        const local = time - overlay.start
        let opacity = overlay.opacity
        if (overlay.entrance === 'fade') opacity *= Math.min(1, local / 0.35)
        if (overlay.exit === 'fade') opacity *= Math.min(1, (overlay.end - time) / 0.35)
        const targetWidth = canvas.width * overlay.scale
        const targetHeight = targetWidth * image.naturalHeight / Math.max(1, image.naturalWidth)
        ctx!.save()
        ctx!.globalAlpha = opacity
        ctx!.translate(canvas.width * overlay.x / 100, canvas.height * overlay.y / 100)
        ctx!.rotate(overlay.rotation * Math.PI / 180)
        ctx!.drawImage(image, -targetWidth / 2, -targetHeight / 2, targetWidth, targetHeight)
        ctx!.restore()
      })

      const caption = subtitles.find(item => time >= item.start && time < item.end)
      if (caption) drawSubtitle(ctx!, canvas, caption.text, settings, time - caption.start, caption.style)
      if (settings.cta.enabled && time >= settings.cta.start && time <= settings.cta.end) {
        ctx!.save()
        ctx!.font = `800 ${Math.round(canvas.width * 0.038)}px Kanit, sans-serif`
        ctx!.textAlign = 'center'
        ctx!.fillStyle = settings.cta.color
        ctx!.shadowColor = '#111'
        ctx!.shadowBlur = 8
        ctx!.fillText(settings.cta.text, canvas.width * settings.cta.x / 100, canvas.height * settings.cta.y / 100)
        ctx!.restore()
      }
      setExportProgress(Math.min(99, time / effectiveDuration * 100))
      if (time < effectiveDuration) requestAnimationFrame(drawFrame)
      else {
        recorder.stop()
        exportVideo.pause()
        exportNarration?.pause()
        exportMusic?.pause()
      }
    }
    requestAnimationFrame(drawFrame)
  }

  function downloadExport() {
    if (!exportResult) return
    const anchor = document.createElement('a')
    anchor.href = exportResult.url
    anchor.download = exportResult.name
    anchor.click()
  }

  function resetSubtitleStyle() {
    setSettings(prev => ({ ...prev, subtitleStyle: { ...defaultSettings.subtitleStyle } }))
    updateSubtitles(subtitles.map(caption => ({ ...caption, style: undefined })))
  }

  function applySubtitleStyleToAll() {
    if (!subtitles.length) {
      setError('ยังไม่มีคำบรรยายให้ใช้สไตล์')
      return
    }
    updateSubtitles(subtitles.map(caption => ({ ...caption, style: { ...settings.subtitleStyle } })))
    setError('')
  }

  function changeSetting<K extends keyof ProjectSettings>(key: K, value: ProjectSettings[K]) {
    setSettings(prev => ({ ...prev, [key]: value }))
  }

  function changeTab(tab: 'media' | 'text' | 'style' | 'effects' | 'export') {
    setActiveTab(tab)
    setMobileSheetOpen(tab === activeTab ? !mobileSheetOpen : true)
  }

  function dragOverlay(event: React.PointerEvent, overlayId: string) {
    const preview = event.currentTarget.closest('.preview-stage') as HTMLElement
    if (!preview) return
    const rect = preview.getBoundingClientRect()
    const update = (pointerEvent: PointerEvent) => {
      setOverlays(items => items.map(item => item.id === overlayId ? {
        ...item,
        x: Math.max(0, Math.min(100, (pointerEvent.clientX - rect.left) / rect.width * 100)),
        y: Math.max(0, Math.min(100, (pointerEvent.clientY - rect.top) / rect.height * 100)),
      } : item))
    }
    update(event.nativeEvent)
    window.addEventListener('pointermove', update)
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', update), { once: true })
  }

  function dragSubtitle(event: React.PointerEvent) {
    const preview = event.currentTarget.closest('.preview-stage') as HTMLElement
    if (!preview) return
    const rect = preview.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) return
    const update = (pointerEvent: PointerEvent) => {
      const x = Math.max(5, Math.min(95, (pointerEvent.clientX - rect.left) / rect.width * 100))
      const y = Math.max(5, Math.min(95, (pointerEvent.clientY - rect.top) / rect.height * 100))
      setSettings(prev => ({
        ...prev,
        subtitleStyle: { ...prev.subtitleStyle, x, y },
      }))
      if (activeSubtitle?.style) {
        setSubtitles(items => items.map(item => item.id === activeSubtitle.id
          ? { ...item, style: { ...item.style!, x, y } }
          : item))
      }
    }
    update(event.nativeEvent)
    window.addEventListener('pointermove', update)
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', update), { once: true })
  }

  function createAutoProject() {
    setError('')
    setScreen('auto')
  }

  function openProEditorFromAuto(project?: AutoEditorProject) {
    if (!project) {
      createProject()
      return
    }
    if (exporting) {
      setError('กรุณารอหรือยกเลิกการส่งออกก่อนเปิดโปรเจกต์ AI')
      return
    }
    Object.values(mediaUrls).forEach(url => url && URL.revokeObjectURL(url))
    overlays.forEach(overlay => overlay.url && URL.revokeObjectURL(overlay.url))
    const nextSubtitles: Subtitle[] = project.captions.map(caption => {
      const timingMode = caption.timingMode ?? project.timingMode ?? "word"
      return {
        id: caption.id,
        text: caption.text,
        start: caption.start,
        end: caption.end,
        estimated: caption.estimated ?? timingMode === "estimated",
        timingSource: caption.timingSource ?? (
          timingMode === "segment"
            ? "asr-segment"
            : timingMode === "estimated"
              ? "asr-estimated"
              : "asr-word"
        ),
        sourceStart: caption.start,
        sourceEnd: caption.end,
        needsReview: caption.needsReview ?? false,
        manuallyEdited: caption.manuallyEdited ?? false,
        scriptTokenIds: caption.scriptTokenIds,
        asrTokenIds: caption.asrTokenIds,
        source: project.captionSource,
      }
    })
    setUndoStack([])
    setRedoStack([])
    setSelectedSubtitle(nextSubtitles[0]?.id ?? null)
    setProjectId(uid())
    setProjectName('โปรเจกต์ AI ใหม่')
    setSettings({ ...defaultSettings, fps: project.fps, subtitleMode: 'manual' })
    setSubtitles(nextSubtitles)
    setScript(project.originalScript ?? project.transcript)
    setTranscript(project.transcript)
    setTimedWords(project.words.map(word => ({ ...word })))
    setTimedSegments((project.segments ?? []).map(segment => ({ ...segment })))
    setAutoEditorMode(project.mode ?? "auto-transcribe")
    setScriptAlignment(project.alignment ?? null)
    setAutoCaptionSettings(project.captionSettings ?? null)
    setAutoResolution(project.resolution ?? null)
    setOverlays([])
    setMedia({ video: project.video, narration: project.narration, music: null })
    setMediaUrls({ video: URL.createObjectURL(project.video), narration: URL.createObjectURL(project.narration), music: '' })
    setMissingMediaNames({ video: '', narration: '', music: '' })
    setDuration(0)
    setNarrationDuration(0)
    setAudioTimingStatus('โปรเจกต์นี้สร้างคำบรรยายจากเสียงพากย์ด้วย AI')
    setCurrentTime(0)
    setActiveTab('text')
    setMobileSheetOpen(true)
    setPlaying(false)
    setError('')
    setScreen('editor')
  }

  function createManualProject() {
    createProject()
    setActiveTab('media')
    setMobileSheetOpen(true)
  }

  if (screen === 'auto') {
    return <AutoEditor onOpenProEditor={openProEditorFromAuto} />
  }

  if (screen === 'home') {
    return (
      <HomeScreen
        projects={projects}
        createProject={createProject}
        createAutoProject={createAutoProject}
        createManualProject={createManualProject}
        restoreProject={restoreProject}
        renameProject={async project => {
          const name = window.prompt('ชื่อโปรเจกต์', project.name)
          if (!name?.trim()) return
          await saveProject({ ...project, name: name.trim(), updatedAt: Date.now() })
          setProjects(await listProjects())
        }}
        deleteProject={async project => {
          if (!window.confirm(`ลบ "${project.name}" หรือไม่?`)) return
          await deleteProject(project.id)
          setProjects(await listProjects())
        }}
      />
    )
  }

  function HomeScreen({
    projects, createProject, createAutoProject, createManualProject, restoreProject, renameProject, deleteProject,
  }: {
    projects: SavedProject[]
    createProject: () => void
    createAutoProject: () => void
    createManualProject: () => void
    restoreProject: (project: SavedProject) => void
    renameProject: (project: SavedProject) => void
    deleteProject: (project: SavedProject) => void
  }) {
    return (
      <main className="home-screen">
        <header className="home-header">
          <div className="brand-large"><div className="brand-mark">P</div><div><b>PAI STUDIO</b><small>AI VIDEO EDITOR</small></div></div>
          <button className="icon-button" title="ตั้งค่า"><Settings2 /></button>
        </header>
        <section className="home-content">
          <div className="greeting">
            <span>สวัสดี แบม</span>
            <h1>สร้างวิดีโอตัดต่อสินค้าวันนี้</h1>
          </div>
          <div className="new-project-grid">
            <button className="new-project-card" onClick={createProject}>
              <span className="new-icon"><FolderPlus /></span>
              <span><b>สร้างโปรเจกต์ใหม่</b><small>เริ่มจากวิดีโอและสคริปต์ของแบม</small></span>
              <ChevronRight />
            </button>
            <button className="mode-card" onClick={createAutoProject}><WandSparkles /><span><b>เริ่มจากบทพูด</b><small>แบ่งคำบรรยายและประมาณจังหวะเสียง</small></span></button>
            <button className="mode-card" onClick={createManualProject}><MousePointer2 /><span><b>เริ่มจากวิดีโอ</b><small>นำเข้าสื่อและตัดต่อด้วยตัวเอง</small></span></button>
          </div>
          <div className="recent-heading"><h2>โปรเจกต์ล่าสุด</h2><span>{projects.length} รายการ</span></div>
          {projects.length ? (
            <div className="project-list">
              {projects.map(project => (
                <article className="project-card" key={project.id}>
                  <button className="project-open" onClick={() => restoreProject(project)}>
                    <div className="project-thumb"><MonitorPlay /></div>
                    <div><b>{project.name}</b><small>แก้ไขล่าสุด {new Date(project.updatedAt).toLocaleDateString('th-TH')}</small></div>
                  </button>
                  <div className="project-actions">
                    <button className="icon-button" onClick={() => renameProject(project)} title="เปลี่ยนชื่อ"><Archive /></button>
                    <button className="icon-button danger" onClick={() => deleteProject(project)} title="ลบ"><Trash2 /></button>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="empty-projects"><Layers3 /><b>ยังไม่มีโปรเจกต์ที่บันทึกไว้</b><small>สร้างโปรเจกต์ใหม่เพื่อเริ่มตัดต่อ</small></div>
          )}
        </section>
      </main>
    )
  }

  function RailButton({ icon, label, active, onClick }: { icon: React.ReactNode; label: string; active: boolean; onClick: () => void }) {
    return <button className={`rail-button ${active ? 'active' : ''}`} onClick={onClick}>{icon}<span>{label}</span></button>
  }

  function PanelTitle({ title }: { title: string }) {
    return <div className="panel-title"><h2>{title}</h2><Settings2 /></div>
  }

  function MediaImport({
    label, icon, kind, file, url, onImport, onRemove, missingName,
  }: {
    label: string
    icon: React.ReactNode
    kind: 'video' | 'narration' | 'music'
    file: File | null
    url: string
    onImport: (kind: 'video' | 'narration' | 'music', files: FileList | null) => void
    onRemove: () => void
    missingName?: string
  }) {
    return file ? (
      <div className="media-item">
        {url && kind === 'video' ? <video src={url} muted /> : <span className="media-icon">{icon}</span>}
        <div><b>{file.name}</b><small>{file.size ? `${(file.size / 1024 / 1024).toFixed(1)} MB` : 'ไฟล์ท้องถิ่น'}</small></div>
        <button className="icon-button danger" onClick={onRemove} title="ลบ"><X /></button>
      </div>
    ) : (
      <label className="import-box">{icon}<span><b>{label}</b><small>{missingName ? 'ไฟล์ไม่ได้สำรองไว้: ' + missingName + ' — เลือกไฟล์ต้นฉบับใหม่' : 'เลือกไฟล์จากอุปกรณ์'}</small></span><input type="file" accept={kind === 'video' ? 'video/mp4,video/webm,video/quicktime' : 'audio/mpeg,audio/wav,audio/mp4,audio/x-m4a,audio/webm'} onChange={event => onImport(kind, event.target.files)} /></label>
    )
  }

  function Segmented({ options, value, onChange }: {
    options: [string, string][]
    value: string
    onChange: (value: string) => void
  }) {
    return <div className="segmented">{options.map(([key, label]) => <button key={key} className={value === key ? 'active' : ''} onClick={() => onChange(key)}>{label}</button>)}</div>
  }

  function RangeField({ label, value, min, max, step, onChange }: {
    label: string
    value: number
    min: number
    max: number
    step: number
    onChange: (value: number) => void
  }) {
    return <label className="range-field"><span>{label}<b>{Number(value.toFixed(2))}</b></span><input type="range" min={min} max={max} step={step} value={value} onChange={event => onChange(Number(event.target.value))} /></label>
  }

  function SearchReplace({ subtitles, updateSubtitles }: { subtitles: Subtitle[]; updateSubtitles: (next: Subtitle[]) => void }) {
    const [find, setFind] = useState('')
    const [replace, setReplace] = useState('')
    return (
      <div className="search-replace">
        <Search />
        <input placeholder="ค้นหาคำ" value={find} onChange={event => setFind(event.target.value)} />
        <input placeholder="แทนด้วย" value={replace} onChange={event => setReplace(event.target.value)} />
        <button onClick={() => find && updateSubtitles(subtitles.map(item => ({ ...item, text: item.text.split(find).join(replace) })))}>แทนทั้งหมด</button>
      </div>
    )
  }

  function SubtitleStyle({ settings, setSettings, onReset, onApplyAll }: { settings: ProjectSettings; setSettings: React.Dispatch<React.SetStateAction<ProjectSettings>>; onReset: () => void; onApplyAll: () => void }) {
    const style = settings.subtitleStyle
    const change = (key: keyof ProjectSettings['subtitleStyle'], value: string | number | boolean) =>
      setSettings(prev => ({ ...prev, subtitleStyle: { ...prev.subtitleStyle, [key]: value } }))
    return (
      <>
        <PanelTitle title="สไตล์คำบรรยาย" />
        <label className="field-label">แบบอักษร</label>
        <select value={style.fontFamily} onChange={event => change('fontFamily', event.target.value)}>
          <option>Kanit</option><option>Prompt</option><option>Noto Sans Thai</option><option>Mitr</option><option>Sarabun</option>
        </select>
        <RangeField label="ขนาดตัวอักษร" value={style.fontSize} min={24} max={96} step={1} onChange={value => change('fontSize', value)} />
        <RangeField label="ความหนา" value={style.fontWeight} min={300} max={900} step={100} onChange={value => change('fontWeight', value)} />
        <div className="color-grid">
          <label>สีตัวอักษร<input type="color" value={style.color} onChange={event => change('color', event.target.value)} /></label>
          <label>สีเส้นขอบ<input type="color" value={style.outlineColor} onChange={event => change('outlineColor', event.target.value)} /></label>
        </div>
        <RangeField label="เส้นขอบ" value={style.outline} min={0} max={20} step={1} onChange={value => change('outline', value)} />
        <RangeField label="เงา" value={style.shadow} min={0} max={20} step={1} onChange={value => change('shadow', value)} />
        <RangeField label="ตำแหน่งแนวนอน" value={style.x} min={5} max={95} step={1} onChange={value => change('x', value)} />
        <RangeField label="ตำแหน่งแนวตั้ง" value={style.y} min={5} max={95} step={1} onChange={value => change('y', value)} />
        <Segmented options={[['left', 'ซ้าย'], ['center', 'กลาง'], ['right', 'ขวา']]} value={style.alignment} onChange={value => change('alignment', value)} />
        <label className="toggle-row"><span>กล่องพื้นหลัง</span><input type="checkbox" checked={style.background} onChange={event => change('background', event.target.checked)} /></label>
        {style.background && <RangeField label="ความทึบพื้นหลัง" value={style.backgroundOpacity} min={0} max={1} step={0.05} onChange={value => change('backgroundOpacity', value)} />}
        <label className="field-label">แอนิเมชันซับไตเติล</label>
        <select value={settings.captionAnimation} onChange={event => setSettings(prev => ({ ...prev, captionAnimation: event.target.value as ProjectSettings['captionAnimation'] }))}>
          <option value="none">ไม่มี</option><option value="fade">ค่อยๆปรากฏ</option><option value="pop">เด้งขึ้น</option><option value="bounce">กระดอน</option><option value="slideUp">เลื่อนขึ้น</option><option value="slideDown">เลื่อนลง</option><option value="zoom">ซูมเข้า</option>
        </select>
        <button className="secondary full-button" onClick={onReset}>รีเซ็ตสไตล์ข้อความ</button>
        <button className="secondary full-button" onClick={onApplyAll}>ใช้กับทุกข้อความ</button>
      </>
    )
  }

  function ExportPanel({
    settings, setSettings, exporting, progress, result, error, startExport, downloadExport,
  }: {
    settings: ProjectSettings
    setSettings: React.Dispatch<React.SetStateAction<ProjectSettings>>
    exporting: boolean
    progress: number
    result: { url: string; name: string } | null
    error: string
    startExport: () => void
    downloadExport: () => void
  }) {
    const mobileWarning = typeof window !== 'undefined' && window.matchMedia('(max-width: 720px)').matches
    return (
      <>
        <PanelTitle title="ส่งออกวิดีโอ" />
        <label className="field-label">ความละเอียด</label>
        <Segmented options={[['720', '720p'], ['1080', '1080p']]} value={String(settings.height)} onChange={value => setSettings(prev => ({ ...prev, height: value === '720' ? 1280 : 1920, width: value === '720' ? 720 : 1080 }))} />
        <label className="field-label">เฟรมเรต</label>
        <Segmented options={[['30', '30 FPS'], ['60', '60 FPS']]} value={String(settings.fps)} onChange={value => setSettings(prev => ({ ...prev, fps: Number(value) }))} />
        {mobileWarning && settings.height === 1920 && settings.fps === 60 && <div className="warning">มือถืออาจทำงานช้าหรือใช้พลังงานมาก แนะนำ 720p 30 FPS เพื่อความเสถียร</div>}
        {exporting && <div className="export-progress"><span><b>กำลังส่งออก</b><b>{Math.round(progress)}%</b></span><progress max="100" value={progress} /></div>}
        {!exporting && result && <div className="export-success"><Check /><span><b>ส่งออกเสร็จแล้ว</b><small>{result.name}</small></span></div>}
        {error && <div className="warning">{error}</div>}
        {result ? <button className="primary full-button" onClick={downloadExport}><Download /> ดาวน์โหลด</button>
          : <button className="primary full-button" onClick={startExport} disabled={exporting}>{exporting ? 'กำลังส่งออก...' : 'เริ่มส่งออกวิดีโอ'}</button>}
      </>
    )
  }

  function Timeline({
    duration, currentTime, zoom, setZoom, subtitles, overlays, seek, media, selectedSubtitle, setSelectedSubtitle,
  }: {
    duration: number
    currentTime: number
    zoom: number
    setZoom: (value: number) => void
    subtitles: Subtitle[]
    overlays: ImageOverlay[]
    seek: (time: number) => void
    media: Record<'video' | 'narration' | 'music', File | null>
    selectedSubtitle: string | null
    setSelectedSubtitle: (id: string | null) => void
  }) {
    const rulerLength = Math.max(duration || 30, 30) * zoom
    const percent = duration ? currentTime / duration * 100 : 0
    const seekTimeline = (event: React.MouseEvent<HTMLDivElement>) => {
      const rect = event.currentTarget.getBoundingClientRect()
      seek(Math.max(0, Math.min(duration || 30, (event.clientX - rect.left) / rect.width * (duration || 30))))
    }
    return (
      <section className="timeline">
        <div className="timeline-toolbar">
          <span>ไทม์ไลน์</span>
          <button className="icon-button" onClick={() => setZoom(Math.max(0.5, zoom - 0.25))}><span>−</span></button>
          <input type="range" min="0.5" max="3" step="0.25" value={zoom} onChange={event => setZoom(Number(event.target.value))} />
          <button className="icon-button" onClick={() => setZoom(Math.min(3, zoom + 0.25))}><span>+</span></button>
        </div>
        <div className="timeline-scroll">
          <div className="timeline-tracks" style={{ width: `${Math.max(100, rulerLength * 12)}px` }}>
            <div className="ruler" onClick={seekTimeline}>
              {Array.from({ length: Math.ceil((duration || 30) / 5) + 1 }, (_, index) => <span key={index} style={{ left: `${index * 5 / (duration || 30) * 100}%` }}>{formatTime(index * 5)}</span>)}
              <div className="playhead" style={{ left: `${percent}%` }}><i /></div>
            </div>
            <Track label="วิดีโอ" icon={<MonitorPlay />} active={Boolean(media.video)} />
            <Track label="บรรยาย" icon={<FileAudio />} active={Boolean(media.narration)} />
            <Track label="เพลง" icon={<Music2 />} active={Boolean(media.music)} />
            <div className="track-row">
              <div className="track-label"><ImagePlus /><span>ภาพสินค้า</span></div>
              <div className="track-lane">
                {overlays.map(overlay => <button key={overlay.id} className="image-block" style={{ left: `${overlay.start / (duration || 30) * 100}%`, width: `${Math.max(2, (overlay.end - overlay.start) / (duration || 30) * 100)}%` }}><ImagePlus /> {overlay.name}</button>)}
              </div>
            </div>
            <div className="track-row">
              <div className="track-label"><Subtitles /><span>คำบรรยาย</span></div>
              <div className="track-lane">
                {subtitles.map(caption => (
                  <button key={caption.id} onClick={() => { setSelectedSubtitle(caption.id); seek(caption.start) }}
                    className={`subtitle-block ${selectedSubtitle === caption.id ? 'selected' : ''}`}
                    style={{ left: `${caption.start / (duration || 30) * 100}%`, width: `${Math.max(2, (caption.end - caption.start) / (duration || 30) * 100)}%` }}>{caption.text}</button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>
    )
  }

  function Track({ label, icon, active }: { label: string; icon: React.ReactNode; active: boolean }) {
    return <div className="track-row"><div className="track-label">{icon}<span>{label}</span></div><div className="track-lane">{active && <div className="media-block" />}</div></div>
  }

  return (
    <div className="editor-shell">
      <header className="topbar">
        <button className="icon-button back-button" onClick={goHome} title="กลับหน้าหลัก"><ChevronLeft /><span>หน้าหลัก</span></button>
        <div className="brand-mini"><div className="brand-mark">P</div><div><b>PAI STUDIO</b><small>AI VIDEO EDITOR</small></div></div>
        <input className="project-name" value={projectName} onChange={event => setProjectName(event.target.value)} aria-label="ชื่อโปรเจกต์" />
        <div className="history-controls">
          <button className="icon-button" onClick={undo} disabled={!undoStack.length} title="ย้อนกลับ"><Undo2 /></button>
          <button className="icon-button" onClick={redo} disabled={!redoStack.length} title="ทำซ้ำ"><Redo2 /></button>
        </div>
        <button className="primary export-button" onClick={() => changeTab('export')}><Download /> ส่งออก</button>
      </header>

      <main className="editor-main">
        <aside className="tool-rail">
          <RailButton icon={<Upload />} label="สื่อ" active={activeTab === 'media'} onClick={() => changeTab('media')} />
          <RailButton icon={<Subtitles />} label="คำบรรยาย" active={activeTab === 'text'} onClick={() => changeTab('text')} />
          <RailButton icon={<SlidersHorizontal />} label="สไตล์" active={activeTab === 'style'} onClick={() => changeTab('style')} />
          <RailButton icon={<WandSparkles />} label="เอฟเฟกต์" active={activeTab === 'effects'} onClick={() => changeTab('effects')} />
          <RailButton icon={<Download />} label="ส่งออก" active={activeTab === 'export'} onClick={() => changeTab('export')} />
        </aside>

        <aside className={`settings-panel ${mobileSheetOpen ? 'sheet-open' : ''}`}>
          {activeTab === 'media' && (
            <>
              <PanelTitle title="สื่อและโปรเจกต์" />
              <MediaImport label="วิดีโอสินค้า" icon={<MonitorPlay />} kind="video" file={media.video} url={mediaUrls.video} missingName={missingMediaNames.video} onImport={importMedia} onRemove={() => setMedia(prev => ({ ...prev, video: null }))} />
              <MediaImport label="เสียงบรรยาย" icon={<FileAudio />} kind="narration" file={media.narration} url={mediaUrls.narration} missingName={missingMediaNames.narration} onImport={importMedia} onRemove={() => { setMedia(prev => ({ ...prev, narration: null })); setNarrationDuration(0) }} />
              <MediaImport label="เพลงประกอบ" icon={<Music2 />} kind="music" file={media.music} url={mediaUrls.music} missingName={missingMediaNames.music} onImport={importMedia} onRemove={() => setMedia(prev => ({ ...prev, music: null }))} />
              <label className="import-box"><ImagePlus /><span><b>รูปสินค้า</b><small>เลือกหลายภาพได้</small></span><input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={event => void importImages(event.target.files)} /></label>
              <div className="option-block">
                <label className="toggle-row"><span>ปิดเสียงต้นฉบับวิดีโอ</span><input type="checkbox" checked={settings.muteOriginal} onChange={event => changeSetting('muteOriginal', event.target.checked)} /></label>
                <RangeField label="เสียงต้นฉบับ" value={settings.originalVolume} min={0} max={1} step={0.05} onChange={value => changeSetting('originalVolume', value)} />
                <RangeField label="เสียงบรรยาย" value={settings.narrationVolume} min={0} max={1} step={0.05} onChange={value => changeSetting('narrationVolume', value)} />
                <RangeField label="เพลงประกอบ" value={settings.musicVolume} min={0} max={1} step={0.05} onChange={value => changeSetting('musicVolume', value)} />
              </div>
            </>
          )}
          {activeTab === 'text' && (
            <>
              <PanelTitle title="คำบรรยาย" />
              <Segmented
                options={[['script', 'สคริปต์ต้นฉบับ'], ['srt', 'นำเข้า SRT'], ['manual', 'กำหนดเอง']]}
                value={settings.subtitleMode}
                onChange={value => changeSetting('subtitleMode', value as ProjectSettings['subtitleMode'])}
              />
              {settings.subtitleMode === 'script' && (
                <>
                  <label className="field-label">สคริปต์ภาษาไทย</label>
                  <textarea className="script-area" value={script} onChange={event => setScript(event.target.value)} placeholder="วางบทพูดทั้งหมดได้ในครั้งเดียว ไม่ต้องแบ่งบรรทัดเอง" />
                  <label className="field-label">ความยาวข้อความ</label>
                  <Segmented options={[[ "short", "สั้น" ], [ "medium", "ปานกลาง" ], [ "long", "ยาว" ]]} value={settings.subtitleLength ?? "medium"} onChange={value => changeSetting("subtitleLength", value as ProjectSettings["subtitleLength"])} />
                  <div className="option-block">
                    <label className="toggle-row"><span>แบ่งข้อความอัตโนมัติ</span><input type="checkbox" checked={settings.autoSplitSubtitles !== false} onChange={event => changeSetting('autoSplitSubtitles', event.target.checked)} /></label>
                    <label className="toggle-row"><span>รักษาคำศัพท์ภาษาอังกฤษ</span><input type="checkbox" checked={settings.preserveEnglishTerms !== false} onChange={event => changeSetting('preserveEnglishTerms', event.target.checked)} /></label>
                    <label className="toggle-row"><span>รักษาตัวเลขและหน่วย</span><input type="checkbox" checked={settings.preserveNumbersAndUnits !== false} onChange={event => changeSetting('preserveNumbersAndUnits', event.target.checked)} /></label>
                  </div>
                  <label className="field-label">การกำหนดเวลา</label>
                  <div className="warning">ประมาณจังหวะจากเสียง (Web Audio RMS) ใช้ไฟล์เสียงพากย์ก่อน หากไม่มีจะลองใช้เสียงในวิดีโอเมื่อเบราว์เซอร์อ่านได้</div>
                  <small className="notice">ระบบตรวจจับพลังงานเสียงและช่วงเงียบ ไม่ได้รู้จำคำพูด หากใช้เสียงวิดีโอจะเล่นวิดีโอแบบปิดเสียงระหว่างวิเคราะห์ จึงเป็นเวลาโดยประมาณและแก้ไขได้ภายหลัง</small>
                  <small className="notice">{audioTimingStatus}</small>
                  <label className="compact-button"><FileText /> นำเข้า .txt<input type="file" accept=".txt,text/plain" onChange={event => event.target.files?.[0] && void importScriptFile(event.target.files[0])} /></label>
                  <button className="primary full-button" onClick={() => void generateFromScript()}><WandSparkles /> สร้างคำบรรยายอัตโนมัติ</button>
                </>
              )}
              {settings.subtitleMode === 'srt' && (
                <label className="compact-button"><Subtitles /> เลือกไฟล์ SRT<input type="file" accept=".srt,text/plain" onChange={event => event.target.files?.[0] && void importSrt(event.target.files[0])} /></label>
              )}
              <div className="caption-actions">
                <button onClick={() => { const item = subtitles.find(c => c.id === selectedSubtitle) ?? subtitles[0]; if (item) seekSubtitle(item) }}><Clock3 /> ไปที่ซับไตเติล</button>
                <button onClick={setSubtitleBeginning}>เริ่ม = จุดเล่น</button>
                <button onClick={setSubtitleEnding}>จบ = จุดเล่น</button>
                <button onClick={() => { updateSubtitles([...subtitles, { id: uid(), text: 'ข้อความใหม่', start: currentTime, end: Math.min(duration || currentTime + 3, currentTime + 3), estimated: false }]) }}><Plus /> เพิ่ม</button>
                <button onClick={splitSelectedSubtitle}><Scissors /> แบ่ง</button>
                <button onClick={mergeSelectedSubtitle}><Copy /> รวมต่อไป</button>
              </div>
              <SearchReplace subtitles={subtitles} updateSubtitles={updateSubtitles} />
              <div className="caption-list">
                {subtitles.map((caption, index) => (
                  <div key={caption.id} className={`caption-row ${selectedSubtitle === caption.id ? 'selected' : ''} ${activeSubtitle?.id === caption.id ? 'active' : ''}`}>
                    <button className="caption-jump" onClick={() => seekSubtitle(caption)}>{String(index + 1).padStart(2, '0')}</button>
                    <textarea value={caption.text} onChange={event => updateSubtitles(subtitles.map(item => item.id === caption.id ? { ...item, text: event.target.value, estimated: false } : item))} />
                    <div className="time-row">
                      <input type="number" min="0" step="0.01" value={Number(caption.start.toFixed(2))} onChange={event => updateSubtitles(subtitles.map(item => item.id === caption.id ? { ...item, start: Number(event.target.value), estimated: false } : item))} />
                      <span>–</span>
                      <input type="number" min="0" step="0.01" value={Number(caption.end.toFixed(2))} onChange={event => updateSubtitles(subtitles.map(item => item.id === caption.id ? { ...item, end: Number(event.target.value), estimated: false } : item))} />
                      <button onClick={() => updateSubtitles(subtitles.filter(item => item.id !== caption.id))} title="ลบ"><Trash2 /></button>
                    </div>
                  </div>
                ))}
              </div>
              {(validation.overlaps.length > 0 || validation.invalid.length > 0) && (
                <div className="warning">พบซับไตเติลทับซ้อนหรือช่วงเวลาไม่ถูกต้อง {validation.overlaps.length + validation.invalid.length} รายการ</div>
              )}
              <button className="secondary full-button" onClick={exportSrt}>ส่งออกไฟล์ SRT</button>
            </>
          )}
          {activeTab === 'style' && (
            <SubtitleStyle settings={settings} setSettings={setSettings} onReset={resetSubtitleStyle} onApplyAll={applySubtitleStyleToAll} />
          )}
          {activeTab === 'effects' && (
            <>
              <PanelTitle title="ภาพและเอฟเฟกต์" />
              <label className="field-label">ภาพตำแหน่งและเวลา</label>
              <div className="overlay-list">
                {overlays.map(overlay => (
                  <div className="overlay-row" key={overlay.id}>
                    {overlay.url ? <img src={overlay.url} alt="" /> : <span className="overlay-placeholder"><ImagePlus /></span>}
                    <div>
                      <b>{overlay.name}</b>
                      {!overlay.url && <small>ไฟล์ภาพไม่ได้สำรองไว้ — เลือกภาพต้นฉบับใหม่จากแท็บสื่อ</small>}
                      <div className="mini-time">
                        <input type="number" step="0.1" value={overlay.start} onChange={event => setOverlays(items => items.map(item => item.id === overlay.id ? { ...item, start: Number(event.target.value) } : item))} />
                        <input type="number" step="0.1" value={overlay.end} onChange={event => setOverlays(items => items.map(item => item.id === overlay.id ? { ...item, end: Number(event.target.value) } : item))} />
                      </div>
                    </div>
                    <button className="icon-button" onClick={() => setOverlays(items => items.filter(item => item.id !== overlay.id))}><Trash2 /></button>
                  </div>
                ))}
              </div>
              <RangeField label="ขนาดวิดีโอ" value={settings.videoScale} min={0.5} max={2} step={0.01} onChange={value => setSettings(prev => ({ ...prev, videoScale: value }))} />
              <Segmented options={[['fit', 'พอดี'], ['crop', 'ครอบ'], ['blur', 'พื้นหลังเบลอ']]} value={settings.fit} onChange={value => changeSetting('fit', value as FitMode)} />
              <div className="option-block">
                <label className="toggle-row"><span>แสดง CTA</span><input type="checkbox" checked={settings.cta.enabled} onChange={event => setSettings(prev => ({ ...prev, cta: { ...prev.cta, enabled: event.target.checked } }))} /></label>
                <input type="text" value={settings.cta.text} onChange={event => setSettings(prev => ({ ...prev, cta: { ...prev.cta, text: event.target.value } }))} />
                <RangeField label="เริ่ม CTA" value={settings.cta.start} min={0} max={duration || 30} step={0.1} onChange={value => setSettings(prev => ({ ...prev, cta: { ...prev.cta, start: value } }))} />
                <RangeField label="จบ CTA" value={settings.cta.end} min={0} max={duration || 30} step={0.1} onChange={value => setSettings(prev => ({ ...prev, cta: { ...prev.cta, end: value } }))} />
              </div>
              <label className="field-label">ภาพเคลื่อนไหว</label>
              {overlays.map(overlay => (
                <select key={overlay.id} value={overlay.entrance} onChange={event => setOverlays(items => items.map(item => item.id === overlay.id ? { ...item, entrance: event.target.value as ImageOverlay['entrance'] } : item))}>
                  <option value="none">ไม่มีเข้า</option><option value="fade">ค่อยๆปรากฏ</option><option value="zoom">ซูมเข้า</option><option value="slide">เลื่อนเข้า</option>
                </select>
              ))}
            </>
          )}
          {activeTab === 'export' && (
            <ExportPanel settings={settings} setSettings={setSettings} exporting={exporting} progress={exportProgress} result={exportResult} error={error} startExport={startExport} downloadExport={downloadExport} />
          )}
        </aside>

        <section className="preview-column">
          <div className="preview-toolbar">
            <Segmented options={[['fit', 'พอดี'], ['crop', 'ครอบ']]} value={settings.fit} onChange={value => changeSetting('fit', value as FitMode)} />
            <label className="toggle-inline"><input type="checkbox" checked={settings.safeZone} onChange={event => changeSetting('safeZone', event.target.checked)} /> โซนปลอดภัย TikTok</label>
            <button className="icon-button" onClick={() => { if (!document.fullscreenElement) document.querySelector('.preview-stage')?.requestFullscreen(); else document.exitFullscreen() }} title="เต็มจอ"><Maximize2 /></button>
          </div>
          <div className={`preview-stage stage-${settings.fit}`} onDrop={event => { event.preventDefault(); if (event.dataTransfer.files) void importImages(event.dataTransfer.files) }} onDragOver={event => event.preventDefault()}>
            {mediaUrls.video ? (
              <video ref={videoRef} src={mediaUrls.video} muted={settings.muteOriginal} onTimeUpdate={handlePreviewTime} onLoadedMetadata={event => setDuration(media.narration ? (narrationDuration || event.currentTarget.duration) : event.currentTarget.duration)} playsInline />
            ) : (
              <div className="empty-preview"><MonitorPlay /><b>ยังไม่มีวิดีโอ</b><small>ลากวิดีโอหรือเลือกรูปแบบวิดีโอจากแท็บสื่อ</small></div>
            )}
            {mediaUrls.narration && <audio ref={narrationRef} src={mediaUrls.narration} preload="metadata" onTimeUpdate={handlePreviewTime} onLoadedMetadata={event => { setNarrationDuration(event.currentTarget.duration); setDuration(event.currentTarget.duration) }} onEnded={handleNarrationEnded} />}
            {mediaUrls.music && <audio ref={musicRef} src={mediaUrls.music} />}
            {settings.safeZone && <div className="safe-zone"><div /><div /></div>}
            {overlays.filter(overlay => currentTime >= overlay.start && currentTime <= overlay.end).map(overlay => (
              <img key={overlay.id} className="preview-overlay" src={overlay.url} alt="" onPointerDown={event => dragOverlay(event, overlay.id)}
                style={{ left: `${overlay.x}%`, top: `${overlay.y}%`, width: `${overlay.scale * 100}%`, opacity: overlay.opacity, transform: `translate(-50%, -50%) rotate(${overlay.rotation}deg)` }} />
            ))}
            {activeSubtitle && (
              <div className="preview-caption" onPointerDown={dragSubtitle}
                style={{
                  left: String(activeSubtitleStyle.x) + '%', top: String(activeSubtitleStyle.y) + '%',
                  color: activeSubtitleStyle.color,
                  fontSize: String(activeSubtitleStyle.fontSize / 1080 * 100) + 'cqw', fontWeight: activeSubtitleStyle.fontWeight,
                  WebkitTextStroke: String(activeSubtitleStyle.outline / 1080 * 100) + 'cqw ' + activeSubtitleStyle.outlineColor,
                  textAlign: activeSubtitleStyle.alignment, opacity: activeSubtitleStyle.opacity * previewAnimation.opacity,
                  lineHeight: activeSubtitleStyle.lineSpacing, whiteSpace: 'pre-line', wordBreak: 'keep-all', overflowWrap: 'normal',
                  textShadow: '0 ' + String(activeSubtitleStyle.shadow / 1080 * 100) + 'cqw ' + String(activeSubtitleStyle.shadow * 2 / 1080 * 100) + 'cqw rgba(0,0,0,.75)',
                  fontFamily: '"' + activeSubtitleStyle.fontFamily + '", "Noto Sans Thai", Tahoma, system-ui, sans-serif',
                  background: activeSubtitleStyle.background ? 'rgba(0,0,0,' + activeSubtitleStyle.backgroundOpacity + ')' : 'transparent',
                  transform: 'translate(-50%, -50%) translateY(' + String(previewAnimation.offsetY / 1080 * 100) + 'cqw) scale(' + previewAnimation.scale + ')',
                }}>{previewSubtitleText}</div>
            )}
            {settings.cta.enabled && currentTime >= settings.cta.start && currentTime <= settings.cta.end && (
              <div className="preview-cta" style={{ left: `${settings.cta.x}%`, top: `${settings.cta.y}%`, color: settings.cta.color }}>{settings.cta.text}</div>
            )}
          </div>
          <div className="transport">
            <button className="icon-button" onClick={() => syncTime(0)} title="เริ่มต้น"><RotateCcw /></button>
            <button className="icon-button" onClick={() => syncTime(currentTime - 5)} title="ย้อนหลัง 5 วินาที"><SkipBack /></button>
            <button className="icon-button" onClick={() => frame(-1)} title="เฟรมก่อนหน้า"><ChevronLeft /></button>
            <button className="play-button" onClick={togglePlayback} title={playing ? 'หยุด' : 'เล่น'}>{playing ? <Pause /> : <Play />}</button>
            <button className="icon-button" onClick={() => frame(1)} title="เฟรมถัดไป"><ChevronRight /></button>
            <button className="icon-button" onClick={() => syncTime(currentTime + 5)} title="เดินหน้า 5 วินาที"><SkipForward /></button>
            <div className="timecode"><b>{formatTime(currentTime)}</b><span>/ {formatTime(duration)}</span></div>
          </div>
        </section>
      </main>

      <Timeline
        duration={duration} currentTime={currentTime} zoom={zoom} setZoom={setZoom}
        subtitles={subtitles} overlays={overlays} seek={syncTime}
        media={media} selectedSubtitle={selectedSubtitle} setSelectedSubtitle={setSelectedSubtitle}
      />

      <nav className="mobile-nav">
        <RailButton icon={<Upload />} label="สื่อ" active={activeTab === 'media'} onClick={() => changeTab('media')} />
        <RailButton icon={<Subtitles />} label="คำบรรยาย" active={activeTab === 'text'} onClick={() => changeTab('text')} />
        <RailButton icon={<SlidersHorizontal />} label="สไตล์" active={activeTab === 'style'} onClick={() => changeTab('style')} />
        <RailButton icon={<WandSparkles />} label="เอฟเฟกต์" active={activeTab === 'effects'} onClick={() => changeTab('effects')} />
        <RailButton icon={<Download />} label="ส่งออก" active={activeTab === 'export'} onClick={() => changeTab('export')} />
      </nav>
      {error && <button className="toast-error" onClick={() => setError('')}><X /> {error}</button>}
      {playing && <span className="live-status" />}
    </div>
  )
}
