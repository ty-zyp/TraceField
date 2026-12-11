import type { DiskFile } from './files'

export interface LibraryEntry {
  id: string
  name: string
  path: string
  folder: string
  extension: string
  size: number
  modified: number
  key: string
  thumbnail?: string
}
export interface LibraryState {
  source?: 'local' | 'feishu'
  folder: string
  entries: LibraryEntry[]
  warnings: string[]
  cacheBytes: number
}
export interface ModelResource { path: string; file: DiskFile }
export interface LibrarySelection { entry: LibraryEntry; file: DiskFile; resources: ModelResource[] }
export interface LibraryApi {
  initialize(): Promise<LibraryState | null>
  chooseFolder(): Promise<LibraryState | null>
  refresh(id?: string): Promise<LibraryState>
  cancel(): Promise<void>
  connectFeishu(connection: FeishuConnection): Promise<LibraryState>
  cancelThumbnails(): Promise<void>
  select(id: string, purpose?: 'thumbnail' | 'preview'): Promise<LibrarySelection>
  thumbnail(id: string, key: string, bytes: ArrayBuffer): Promise<string>
  clearThumbnails(): Promise<void>
}
export interface FeishuConnection { appId: string; appSecret: string; folderUrl: string }

/** Resolve only relative companion paths, keeping them inside the selected model directory tree. */
export function modelResourcePath(base: string, reference: string): string | null {
  let ref = reference.trim().replace(/^['"]|['"]$/g, '').replaceAll('\\', '/')
  try { ref = decodeURIComponent(ref) } catch { return null }
  if (!ref || ref.startsWith('/') || /[:\x00-\x1f]/.test(ref)) return null
  const parts = base.split('/').slice(0, -1)
  for (const part of ref.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { if (!parts.length) return null; parts.pop() }
    else parts.push(part)
  }
  return parts.join('/')
}

export function filterLibrary(entries: LibraryEntry[], search: string, extension: string, folder: string) {
  const query = search.trim().toLocaleLowerCase()
  return entries.filter(entry => (!query || entry.path.toLocaleLowerCase().includes(query))
    && (!extension || entry.extension === extension)
    && (!folder || entry.folder === folder || entry.folder.startsWith(folder + '/')))
}
