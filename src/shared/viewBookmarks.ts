import type { XYZ } from './gcode'
import type { PathFilter } from './pathAnalysis'
import type { DiskFile } from './files'

export interface SavedView {
  id: string; file: string; label: string; distance: number
  camera: { position: XYZ; target: XYZ; up: XYZ; zoom: number; span: number; mode: 'top' | 'orbit' }
  filter?: PathFilter; hideTravel: boolean; slice: [number, number] | null
}
export function viewFileKey(file: File | DiskFile) {
  return JSON.stringify(['sourceKey' in file ? file.sourceKey : file.name, file.name, file.size,
    'lastModified' in file ? file.lastModified : file.modified ?? 0])
}
/** JSON turns unbounded filter values into null; restore those bounds explicitly. */
export function cleanSavedViews(value: unknown): SavedView[] {
  if (!Array.isArray(value)) return []
  const vector = (v: unknown): v is XYZ => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
  return value.slice(-80).flatMap((v): SavedView[] => {
    const c = v?.camera, f = v?.filter
    if (!v || typeof v.id !== 'string' || typeof v.file !== 'string' || v.file.length > 2048 ||
      typeof v.label !== 'string' || !Number.isFinite(v.distance) || v.distance < 0 ||
      !c || !vector(c.position) || !vector(c.target) || !vector(c.up) || Math.hypot(...c.up) < 0.001 ||
      !Number.isFinite(c.zoom) || c.zoom <= 0 || !Number.isFinite(c.span) || c.span <= 0 ||
      !['top', 'orbit'].includes(c.mode)) return []
    const filter = f && Array.isArray(f.kinds) && f.kinds.length === 5 && f.kinds.every((x: unknown) => typeof x === 'boolean') &&
      Number.isFinite(f.first) && f.first >= 1 ? {
        kinds: [...f.kinds], first: f.first, last: Number.isFinite(f.last) ? f.last : Infinity,
        minZ: Number.isFinite(f.minZ) ? f.minZ : -Infinity, maxZ: Number.isFinite(f.maxZ) ? f.maxZ : Infinity,
      } : undefined
    return [{ id: v.id.slice(0, 100), file: v.file, label: v.label.trim().slice(0, 40) || '未命名视角',
      distance: v.distance, camera: { ...c, position: [...c.position], target: [...c.target], up: [...c.up] }, filter,
      hideTravel: v.hideTravel === true,
      slice: Array.isArray(v.slice) && v.slice.length === 2 && v.slice.every(Number.isFinite) && v.slice[0] <= v.slice[1] ? [...v.slice] as [number, number] : null }]
  })
}
