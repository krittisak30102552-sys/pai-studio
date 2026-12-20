import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { Copy, X } from 'lucide-react'
import { APP_VERSION, BUILD_ID, BUILD_SHA } from './build-info'
import {
  getStudioDiagnostics,
  subscribeStudioDiagnostics,
} from './studio-diagnostics'
import './studio-version.css'

export default function StudioVersion() {
  const [open, setOpen] = useState(false)
  const [copyStatus, setCopyStatus] = useState('')
  const dialogRef = useRef<HTMLDialogElement>(null)

  const info = useSyncExternalStore(
    subscribeStudioDiagnostics,
    getStudioDiagnostics,
    getStudioDiagnostics,
  )

  const workerBuild = info.workerBuild
  const buildCanCompare =
    Boolean(workerBuild) &&
    workerBuild !== 'unknown' &&
    workerBuild !== 'local' &&
    BUILD_SHA !== 'unknown' &&
    BUILD_SHA !== 'local'

  const mismatch =
    buildCanCompare &&
    workerBuild!.toLowerCase() !== BUILD_SHA.toLowerCase()

  const buildStatus = mismatch
    ? 'เวอร์ชันหน้าเว็บและ AI Worker ไม่ตรงกัน'
    : buildCanCompare
      ? 'หน้าเว็บและ AI Worker ใช้ Build เดียวกัน'
      : 'ยังไม่ได้ตรวจสอบ AI Worker'

  const rows: Array<[string, string]> = [
    ['Version', `v${APP_VERSION}`],
    ['Web Build', BUILD_ID],
    ['Worker Build', workerBuild?.slice(0, 7) ?? 'รอเริ่มทำงาน'],
    ['AI Model', info.modelId ?? 'รอประมวลผล'],
    ['Model Revision', info.modelRevision ?? '—'],
    ['Precision', info.dtype ?? '—'],
    ['Runtime', info.device ?? '—'],
    ['Timing', info.timingMode ?? '—'],
    ['AI Duration', info.processingSeconds === null ? '—' : `${info.processingSeconds.toFixed(2)} วินาที`],
    ['Model Load', info.modelLoadingSeconds === null ? '—' : `${info.modelLoadingSeconds.toFixed(2)} วินาที`],
    ['Audio Duration', info.audioDuration === null ? '—' : `${info.audioDuration.toFixed(2)} วินาที`],
    ['Sample Rate', info.sampleRate === null ? '—' : `${info.sampleRate} Hz`],
    ['Editor Mode', info.editorMode ?? '—'],
    ['Caption Preset', info.captionPreset ?? '—'],
    ['Analysis Duration', info.analysisSeconds === null ? '—' : `${info.analysisSeconds.toFixed(2)} วินาที`],
    ['Alignment Duration', info.alignmentSeconds === null ? '—' : `${info.alignmentSeconds.toFixed(2)} วินาที`],
    ['Segmentation Duration', info.segmentationSeconds === null ? '—' : `${info.segmentationSeconds.toFixed(2)} วินาที`],
    ['Script Tokens', String(info.scriptTokenCount)],
    ['Matched Tokens', String(info.matchedTokenCount)],
    ['Unmatched Tokens', String(info.unmatchedTokenCount)],
    ['Estimated Timing', String(info.estimatedTimingCount)],
    ['Text Match Coverage', info.textMatchCoverage === null ? '—' : `${(info.textMatchCoverage * 100).toFixed(1)}%`],
    ['Timing Coverage', info.timingCoverage === null ? '—' : `${(info.timingCoverage * 100).toFixed(1)}%`],
    ['Export Status', info.exportStatus],
    ['Word items', String(info.wordCount)],
    ['Segments', String(info.segmentCount)],
    ['Captions', String(info.captionCount)],
    ['Fallback', info.fallbackUsed ? 'ใช้วิธีสำรอง' : 'ไม่ใช้'],
    ['Status', info.status],
    ['Error', info.error ?? '—'],
  ]

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  async function copyDiagnostics() {
    const report = [
      'PAI STUDIO — SYSTEM INFORMATION',
      ...rows.map(([key, value]) => `${key}: ${value}`),
      `Web Build SHA: ${BUILD_SHA}`,
      `Build check: ${buildStatus}`,
    ].join('\n')

    try {
      await navigator.clipboard.writeText(report)
      setCopyStatus('คัดลอกข้อมูลแล้ว')
    } catch {
      setCopyStatus('เบราว์เซอร์ไม่อนุญาตให้คัดลอก')
    }
  }

  return (
    <>
      <button
        type="button"
        className={`pai-version-badge ${mismatch ? 'pai-version-mismatch' : ''}`}
        aria-label="เปิดข้อมูลเวอร์ชัน PAI STUDIO"
        onClick={() => {
          setCopyStatus('')
          setOpen(true)
        }}
      >
        <span className="pai-version-main">
          <span className={`pai-version-dot ${mismatch ? 'is-error' : buildCanCompare ? 'is-ready' : ''}`} />
          PAI STUDIO v{APP_VERSION}
        </span>
        <small>Build {BUILD_ID}</small>
      </button>

      <dialog
        ref={dialogRef}
        className="pai-version-dialog"
        aria-labelledby="pai-version-title"
        onClose={() => setOpen(false)}
        onCancel={() => setOpen(false)}
      >
        <div className="pai-version-header">
          <strong id="pai-version-title">PAI STUDIO — ข้อมูลระบบ</strong>
          <button type="button" aria-label="ปิดข้อมูลระบบ" onClick={() => setOpen(false)}>
            <X size={20} />
          </button>
        </div>

        <div className="pai-version-rows">
          {rows.map(([label, value]) => (
            <div className="pai-version-row" key={label}>
              <span>{label}</span>
              <b>{value}</b>
            </div>
          ))}
        </div>

        <p className={mismatch ? 'pai-version-warning' : 'pai-version-note'}>
          {buildStatus}
        </p>

        <button type="button" className="pai-version-copy" onClick={copyDiagnostics}>
          <Copy size={16} />
          คัดลอกข้อมูลวินิจฉัย
        </button>
        {copyStatus && <small role="status">{copyStatus}</small>}
      </dialog>
    </>
  )
}
