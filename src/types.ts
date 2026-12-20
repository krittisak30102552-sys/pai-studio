export type SubtitleMode = 'script' | 'srt' | 'manual'
export type FitMode = 'fit' | 'crop' | 'blur'

export interface Subtitle {
  id: string
  text: string
  start: number
  end: number
  estimated?: boolean
  sourceStart?: number
  sourceEnd?: number
  timingSource?: 'audio-assisted' | 'text-estimate' | 'srt' | 'manual' | 'asr-word' | 'asr-segment' | 'asr-estimated' | 'anchor-interpolated' | 'segment-estimated' | 'unresolved'
  source?: 'ai' | 'manual'
  needsReview?: boolean
  manuallyEdited?: boolean
  scriptTokenIds?: string[]
  asrTokenIds?: string[]
  style?: ProjectSettings['subtitleStyle']
}

export interface ImageOverlay {
  id: string
  name: string
  url: string
  file?: Blob
  start: number
  end: number
  x: number
  y: number
  scale: number
  opacity: number
  rotation: number
  order: number
  entrance: 'none' | 'fade' | 'zoom' | 'slide'
  exit: 'none' | 'fade' | 'zoom'
}

export interface ProjectSettings {
  width: number
  height: number
  fps: number
  fit: FitMode
  videoScale: number
  videoX: number
  videoY: number
  muteOriginal: boolean
  originalVolume: number
  narrationVolume: number
  musicVolume: number
  lengthPolicy: 'freeze' | 'loop' | 'trim'
  longVideoPolicy: 'trim' | 'keep'
  safeZone: boolean
  subtitleMode: SubtitleMode
  subtitleLength?: 'short' | 'medium' | 'long'
  autoSplitSubtitles?: boolean
  preserveEnglishTerms?: boolean
  preserveNumbersAndUnits?: boolean
  subtitleStyle: {
    fontFamily: string
    fontSize: number
    fontWeight: number
    color: string
    outlineColor: string
    outline: number
    shadow: number
    background: boolean
    backgroundOpacity: number
    x: number
    y: number
    alignment: 'left' | 'center' | 'right'
    lineSpacing: number
    opacity: number
  }
  cta: {
    enabled: boolean
    text: string
    x: number
    y: number
    color: string
    start: number
    end: number
  }
  captionAnimation: 'none' | 'fade' | 'pop' | 'bounce' | 'slideUp' | 'slideDown' | 'zoom'
}
