import type { ImageOverlay, ProjectSettings, Subtitle } from './types'
import type { AutoEditorMode, CaptionSettings, ScriptAlignmentResult } from './auto-editor/script-sync/types'

export interface SavedProject {
  id: string
  name: string
  updatedAt: number
  settings: ProjectSettings
  subtitles: Subtitle[]
  overlays: ImageOverlay[]
  script: string
  transcript?: string
  timedWords?: Array<{ text: string; start: number; end: number; estimated?: boolean }>
  timedSegments?: Array<{ text: string; start: number; end: number; estimated?: boolean }>
  autoEditorMode?: AutoEditorMode
  scriptAlignment?: ScriptAlignmentResult
  autoCaptionSettings?: CaptionSettings
  autoResolution?: 720 | 1080
  videoBlob?: Blob
  narrationBlob?: Blob
  musicBlob?: Blob
  videoName?: string
  narrationName?: string
  musicName?: string
  imageBlobs?: Record<string, Blob>
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('pai-studio-db', 1)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function saveProject(project: SavedProject) {
  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('projects', 'readwrite')
    tx.objectStore('projects').put(project)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  db.close()
}

export async function listProjects(): Promise<SavedProject[]> {
  const db = await openDb()
  const result = await new Promise<SavedProject[]>((resolve, reject) => {
    const tx = db.transaction('projects', 'readonly')
    const request = tx.objectStore('projects').getAll()
    request.onsuccess = () => resolve(request.result ?? [])
    request.onerror = () => reject(request.error)
  })
  db.close()
  return result.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function deleteProject(id: string) {
  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('projects', 'readwrite')
    tx.objectStore('projects').delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  db.close()
}
