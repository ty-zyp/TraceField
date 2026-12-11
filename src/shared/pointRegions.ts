import type { XYZ } from './gcode'

export interface PointBounds { min: XYZ; max: XYZ }
export interface PointCloudInfo { count: number; bounds: PointBounds }
export interface PointRegionStats { total: number; count: number; bounds: PointBounds | null; cropped: boolean; isolated: boolean }
export interface PointRegionSource {
  count: number
  readPosition(index: number, target: XYZ): void
  readColor?: (index: number, target: XYZ) => void
}
export interface PointScreenBox {
  /** Combined projection/view matrix, column major, using world coordinates. */
  projection: readonly number[]
  width: number; height: number
  from: [number, number]; to: [number, number]
  keep: 'inside' | 'outside'
}
export interface PointRegionOptions {
  box?: PointBounds | null
  selection?: readonly Uint8Array[]
  slice?: [number, number] | null
  screen?: PointScreenBox
  signal?: AbortSignal
  progress?: (processed: number, total: number) => void
}

const blockSize = 16_384
export const maxPointExportBytes = 128 * 1024 * 1024

export function validPointBounds(box: PointBounds) {
  return box.min.length === 3 && box.max.length === 3 && [...box.min, ...box.max].every(Number.isFinite)
    && box.min.every((value, axis) => value <= box.max[axis])
}
function contains(box: PointBounds | null | undefined, point: XYZ) {
  return !box || point.every((value, axis) => value >= box.min[axis] && value <= box.max[axis])
}
function inSlice(slice: PointRegionOptions['slice'], point: XYZ) {
  return !slice || point[2] >= slice[0] && point[2] <= slice[1]
}
function inScreen(screen: PointScreenBox, point: XYZ) {
  const m = screen.projection, [x, y, z] = point
  const w = m[3] * x + m[7] * y + m[11] * z + m[15]
  if (!Number.isFinite(w) || w <= 0) return false
  const depth = (m[2] * x + m[6] * y + m[10] * z + m[14]) / w
  if (depth < -1 || depth > 1) return false
  const px = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) * screen.width / 2
  const py = (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * screen.height / 2
  return px >= Math.min(screen.from[0], screen.to[0]) && px <= Math.max(screen.from[0], screen.to[0])
    && py >= Math.min(screen.from[1], screen.to[1]) && py <= Math.max(screen.from[1], screen.to[1])
}
async function checkpoint(signal?: AbortSignal) {
  signal?.throwIfAborted()
  await new Promise<void>(resolve => setTimeout(resolve, 0))
  signal?.throwIfAborted()
}
function statsFor(total: number, box?: PointBounds | null, isolated = false): PointRegionStats {
  return { total, count: 0, bounds: null, cropped: !!box, isolated }
}
function addPoint(stats: PointRegionStats, point: XYZ) {
  stats.count++
  if (!stats.bounds) stats.bounds = { min: [...point], max: [...point] }
  else for (let axis = 0; axis < 3; axis++) {
    stats.bounds.min[axis] = Math.min(stats.bounds.min[axis], point[axis])
    stats.bounds.max[axis] = Math.max(stats.bounds.max[axis], point[axis])
  }
}

/** Masks cover the XYZ crop and isolation. The existing Z slice remains independent. */
export async function computePointRegion(sources: readonly PointRegionSource[], options: PointRegionOptions = {}) {
  if (options.box && !validPointBounds(options.box)) throw new Error('请填写有效的 XYZ 裁剪范围。')
  const total = sources.reduce((count, source) => count + source.count, 0)
  const stats = statsFor(total, options.box, !!options.selection || !!options.screen)
  const masks: Uint8Array[] = []
  const point: XYZ = [0, 0, 0]
  let processed = 0
  options.signal?.throwIfAborted()
  for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex++) {
    const source = sources[sourceIndex], mask = new Uint8Array(source.count)
    const selected = options.selection?.[sourceIndex]
    if (selected && selected.length !== source.count) throw new Error('点云选区已失效，请重新框选。')
    for (let first = 0; first < source.count; first += blockSize) {
      options.signal?.throwIfAborted()
      const end = Math.min(source.count, first + blockSize)
      for (let index = first; index < end; index++) {
        if (selected && !selected[index]) continue
        source.readPosition(index, point)
        if (!point.every(Number.isFinite) || !contains(options.box, point)) continue
        if (options.screen) {
          // Screen isolation only acts on points currently visible through the Z slice.
          if (!inSlice(options.slice, point)) continue
          const inside = inScreen(options.screen, point)
          if (inside !== (options.screen.keep === 'inside')) continue
        }
        mask[index] = 1
        if (inSlice(options.slice, point)) addPoint(stats, point)
      }
      processed += end - first
      options.progress?.(processed, total)
      await checkpoint(options.signal)
    }
    masks.push(mask)
  }
  return { masks, stats }
}

export async function inspectPointRegion(sources: readonly PointRegionSource[], masks: readonly Uint8Array[],
  slice?: [number, number] | null, signal?: AbortSignal): Promise<PointRegionStats> {
  const total = sources.reduce((count, source) => count + source.count, 0)
  const stats = statsFor(total)
  const point: XYZ = [0, 0, 0]
  signal?.throwIfAborted()
  for (let s = 0; s < sources.length; s++) {
    const source = sources[s], mask = masks[s]
    if (!mask || mask.length !== source.count) throw new Error('点云选区已失效，请重新框选。')
    for (let first = 0; first < source.count; first += blockSize) {
      const end = Math.min(source.count, first + blockSize)
      for (let index = first; index < end; index++) {
        if (!mask[index]) continue
        source.readPosition(index, point)
        if (point.every(Number.isFinite) && inSlice(slice, point)) addPoint(stats, point)
      }
      await checkpoint(signal)
    }
  }
  return stats
}

/** Export displayed world coordinates and available original RGB, not preview recoloring. */
export async function exportPointRegion(sources: readonly PointRegionSource[], masks: readonly Uint8Array[],
  format: 'ply' | 'xyz', slice?: [number, number] | null, signal?: AbortSignal): Promise<Blob> {
  const stats = await inspectPointRegion(sources, masks, slice, signal)
  if (!stats.count) throw new Error('当前选区没有可导出的点。')
  const colored = format === 'ply' && sources.some(source => source.readColor)
  const stride = 24 + (colored ? 3 : 0)
  if (format === 'ply' && stats.count * stride + 512 > maxPointExportBytes) {
    throw new Error('导出超过 128 MiB 上限，请缩小点云选区。')
  }
  const parts: BlobPart[] = []
  let bytes = 0
  const append = (part: BlobPart, size: number) => {
    bytes += size
    if (bytes > maxPointExportBytes) throw new Error('导出超过 128 MiB 上限，请缩小点云选区。')
    parts.push(part)
  }
  if (format === 'ply') {
    const header = `ply\nformat binary_little_endian 1.0\ncomment TraceField visible world coordinates\nelement vertex ${stats.count}\nproperty double x\nproperty double y\nproperty double z\n${colored ? 'property uchar red\nproperty uchar green\nproperty uchar blue\n' : ''}end_header\n`
    append(header, new TextEncoder().encode(header).length)
  }
  const point: XYZ = [0, 0, 0], color: XYZ = [255, 255, 255]
  for (let s = 0; s < sources.length; s++) {
    const source = sources[s], mask = masks[s]
    for (let first = 0; first < source.count; first += blockSize) {
      signal?.throwIfAborted()
      const end = Math.min(source.count, first + blockSize)
      const buffer = format === 'ply' ? new ArrayBuffer((end - first) * stride) : undefined
      const view = buffer ? new DataView(buffer) : undefined
      const lines: string[] = []
      let output = 0
      for (let index = first; index < end; index++) {
        if (!mask[index]) continue
        source.readPosition(index, point)
        if (!point.every(Number.isFinite) || !inSlice(slice, point)) continue
        if (view) {
          for (let axis = 0; axis < 3; axis++) view.setFloat64(output + axis * 8, point[axis], true)
          if (colored) {
            color.fill(255); source.readColor?.(index, color)
            for (let axis = 0; axis < 3; axis++) view.setUint8(output + 24 + axis, Math.max(0, Math.min(255, Math.round(color[axis]))))
          }
          output += stride
        } else lines.push(point.map(value => Number(value.toPrecision(15))).join(' ') + '\n')
      }
      if (buffer && output) append(buffer.slice(0, output), output)
      if (lines.length) { const text = lines.join(''); append(text, new TextEncoder().encode(text).length) }
      await checkpoint(signal)
    }
  }
  signal?.throwIfAborted()
  return new Blob(parts, { type: format === 'ply' ? 'application/octet-stream' : 'text/plain;charset=utf-8' })
}
