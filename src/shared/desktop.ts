import type { DiskFile } from './files'
import type { LibraryApi } from './modelLibrary'
import { cleanSavedViews, type SavedView } from './viewBookmarks'
import { defaultTimeParameters, validTimeParameters, type TimeParameters } from './timeEstimate'
import { isPlaybackSpeed } from './playbackSpeed'
import { cleanInteractionSensitivity, defaultInteractionSensitivity, type InteractionSensitivity } from './interactionSettings'
import { cleanTimeProfiles, type TimeProfile } from './timeProfiles'
import { cleanRecentRanges, type RecentRange } from './rangeResume'

export { playbackSpeedPresets as playbackSpeeds } from './playbackSpeed'

export interface Preferences {
  interactionSensitivity: InteractionSensitivity
  timeProfiles: TimeProfile[]
  recentRanges: RecentRange[]
  savedViews: SavedView[]
  timeParameters: TimeParameters
  showGuides: boolean
  showInstruction: boolean
  analysisOpen: boolean
  pointSize: number
  pointAppearance: 'original' | 'white' | 'solid' | 'height'
  pointColor: string
  hideTravel: boolean
  grayscale: boolean
  speed: number
  defaultView: 'auto' | 'top' | 'orbit'
}
export const defaultPreferences: Preferences = {
  interactionSensitivity: { ...defaultInteractionSensitivity }, timeProfiles: [], recentRanges: [],
  savedViews: [], timeParameters: { ...defaultTimeParameters },
  showGuides: true, showInstruction: true, analysisOpen: false,
  pointSize: 2, pointAppearance: 'original', pointColor: '#e5b85c', hideTravel: false,
  grayscale: false, speed: 1, defaultView: 'auto',
}
export function cleanPreferences(input: unknown): Preferences {
  const p = input && typeof input === 'object' ? input as Partial<Preferences> : {}
  return {
    interactionSensitivity: cleanInteractionSensitivity(p.interactionSensitivity),
    timeProfiles: cleanTimeProfiles(p.timeProfiles), recentRanges: cleanRecentRanges(p.recentRanges),
    savedViews: cleanSavedViews(p.savedViews),
    timeParameters: p.timeParameters && validTimeParameters(p.timeParameters) ? { ...p.timeParameters } : { ...defaultTimeParameters },
    showGuides: p.showGuides !== false, showInstruction: p.showInstruction !== false, analysisOpen: p.analysisOpen === true,
    pointSize: Number.isInteger(p.pointSize) && p.pointSize! >= 1 && p.pointSize! <= 12 ? p.pointSize! : 2,
    pointAppearance: ['original', 'white', 'solid', 'height'].includes(p.pointAppearance!) ? p.pointAppearance! : 'original',
    pointColor: typeof p.pointColor === 'string' && /^#[0-9a-f]{6}$/i.test(p.pointColor) ? p.pointColor : '#e5b85c',
    hideTravel: p.hideTravel === true, grayscale: p.grayscale === true,
    speed: isPlaybackSpeed(p.speed) ? p.speed : 1,
    defaultView: ['auto', 'top', 'orbit'].includes(p.defaultView!) ? p.defaultView! : 'auto',
  }
}
export interface RecentFile { id: string; name: string; path: string }
export interface DesktopInfo { version: string; platform: string; arch: string; electron: string; chrome: string }
export interface DesktopState { preferences: Preferences; recent: RecentFile[]; info: DesktopInfo }
export interface FileChange { id: string; state: 'unchanged' | 'changed' | 'missing' }
export interface FileProgress { request: number; name: string; loaded: number; total: number; phase?: 'copy' | 'extract' }
export interface DesktopApi {
  library: LibraryApi
  initialize(): Promise<DesktopState>
  savePreferences(preferences: Preferences): Promise<Preferences>
  clearRecent(): Promise<void>
  openRecent(id: string, request: number): Promise<DiskFile>
  openFile(request?: number): Promise<DiskFile | null>
  prepareFile(file: File, request: number): Promise<DiskFile | null>
  prepareComparison(file: File, request: number): Promise<DiskFile | null>
  clearComparison(): Promise<void>
  reloadFile(file: File | DiskFile, request?: number): Promise<DiskFile | null>
  cancelLoad(): Promise<void>
  saveExport(kind: 'screenshot' | 'report' | 'diagnostics' | 'pointcloud-ply' | 'pointcloud-xyz', name: string, content: ArrayBuffer | string): Promise<boolean>
  logError(message: string): void
  onFileChange(callback: (change: FileChange) => void): () => void
  onFileProgress(callback: (progress: FileProgress) => void): () => void
  onRecent(callback: (recent: RecentFile[]) => void): () => void
}
