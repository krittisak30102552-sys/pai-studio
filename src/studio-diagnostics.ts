export type StudioTimingMode =
  | 'word'
  | 'segment'
  | 'estimated'
  | 'unavailable'
  | null

export interface StudioDiagnostics {
  workerBuild: string | null
  modelId: string | null
  modelRevision: string | null
  dtype: string | null
  device: string | null
  timingMode: StudioTimingMode
  processingSeconds: number | null
  modelLoadingSeconds: number | null
  audioDuration: number | null
  sampleRate: number | null
  editorMode: 'script-sync' | 'auto-transcribe' | null
  captionPreset: 'tiktok' | 'natural' | 'custom' | null
  analysisSeconds: number | null
  alignmentSeconds: number | null
  segmentationSeconds: number | null
  scriptTokenCount: number
  matchedTokenCount: number
  unmatchedTokenCount: number
  estimatedTimingCount: number
  textMatchCoverage: number | null
  timingCoverage: number | null
  exportStatus: 'idle' | 'rendering' | 'success' | 'error' | 'cancelled'
  wordCount: number
  segmentCount: number
  captionCount: number
  fallbackUsed: boolean
  fallbackReason: string | null
  status: string
  error: string | null
}

const initialDiagnostics: StudioDiagnostics = {
  workerBuild: null,
  modelId: null,
  modelRevision: null,
  dtype: null,
  device: null,
  timingMode: null,
  processingSeconds: null,
  modelLoadingSeconds: null,
  audioDuration: null,
  sampleRate: null,
  editorMode: null,
  captionPreset: null,
  analysisSeconds: null,
  alignmentSeconds: null,
  segmentationSeconds: null,
  scriptTokenCount: 0,
  matchedTokenCount: 0,
  unmatchedTokenCount: 0,
  estimatedTimingCount: 0,
  textMatchCoverage: null,
  timingCoverage: null,
  exportStatus: 'idle',
  wordCount: 0,
  segmentCount: 0,
  captionCount: 0,
  fallbackUsed: false,
  fallbackReason: null,
  status: 'รอเริ่มประมวลผล',
  error: null,
}

let snapshot: StudioDiagnostics = { ...initialDiagnostics }
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

export function getStudioDiagnostics(): StudioDiagnostics {
  return snapshot
}

export function subscribeStudioDiagnostics(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function updateStudioDiagnostics(patch: Partial<StudioDiagnostics>): void {
  snapshot = { ...snapshot, ...patch }
  notify()
}

export function resetStudioDiagnostics(): void {
  snapshot = { ...initialDiagnostics }
  notify()
}
