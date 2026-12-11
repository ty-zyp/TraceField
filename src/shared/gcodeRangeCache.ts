import type { DiskFile } from './files'
import { gcodeSourceIdentity, type GcodeFileResult, type GcodeLineRange, type GcodeSourceIndex } from './gcodeFile'
import type { PathData } from './gcode'

interface Entry { identity: string; requested: GcodeLineRange; result: GcodeFileResult }
const sameRange = (a: GcodeLineRange, b: GcodeLineRange) => a.first === b.first && a.last === b.last

/** LRU references to completed paths; never clone geometry to cache a range. */
export class GcodeRangeCache {
  private entries: Entry[] = []
  constructor(private maxBytes = 192 * 1024 * 1024, private maxEntries = 3) {
    this.maxBytes = Number.isFinite(maxBytes) ? Math.max(0, Math.min(192 * 1024 * 1024, Math.floor(maxBytes))) : 0
    this.maxEntries = Number.isFinite(maxEntries) ? Math.max(0, Math.min(3, Math.floor(maxEntries))) : 0
  }

  get(file: Blob | DiskFile, range: GcodeLineRange): GcodeFileResult | undefined {
    const identity = gcodeSourceIdentity(file)
    const at = this.entries.findIndex(entry => entry.identity === identity && (sameRange(entry.requested, range)
      || !!entry.result.loadedRange && sameRange(entry.result.loadedRange, range)))
    if (at < 0) return
    const [entry] = this.entries.splice(at, 1)
    this.entries.push(entry)
    const result = entry.result
    return { ...result, rangeAdjustment: result.loadedRange && result.loadedRange.last < range.last
      ? { requested: { ...range }, attempts: result.rangeAdjustment?.attempts ?? 0 } : undefined,
    loadInfo: { fromLine: result.loadInfo?.fromLine ?? range.first, scannedLines: 0,
      checkpoint: result.loadInfo?.checkpoint ?? false, cacheHit: true } }
  }

  set(file: Blob | DiskFile, requested: GcodeLineRange, result: GcodeFileResult): boolean {
    if (result.overview || !result.loadedRange || this.maxBytes <= 0 || this.maxEntries <= 0) return false
    const identity = gcodeSourceIdentity(file)
    // All entries of this file reuse the newest checkpoint index. Old geometry remains immutable.
    for (const entry of this.entries) if (entry.identity === identity) entry.result = { ...entry.result, sourceIndex: result.sourceIndex }
    const entry: Entry = { identity, requested: { ...requested }, result: { ...result } }
    if (this.retainedBytes([entry]) > this.maxBytes) {
      while (this.retainedBytes() > this.maxBytes) this.entries.shift()
      return false
    }
    this.entries = this.entries.filter(existing => existing.identity !== identity || !sameRange(existing.requested, requested))
    this.entries.push(entry)
    while (this.entries.length > this.maxEntries || this.retainedBytes() > this.maxBytes) this.entries.shift()
    return this.entries.includes(entry)
  }

  clear() { this.entries = [] }
  stats() { return { entries: this.entries.length, bytes: this.retainedBytes() } }

  private retainedBytes(entries = this.entries) {
    const buffers = new Set<ArrayBufferLike>(), paths = new Set<PathData>(), indexes = new Set<GcodeSourceIndex>()
    let bytes = 0
    for (const { result } of entries) {
      const path = result.path
      if (!paths.has(path)) {
        paths.add(path)
        const arrays = [path.positions, path.kinds, path.powers, path.lines, path.distances, path.feeds, path.motions,
          ...(path.display ? [path.display.positions, path.display.kinds, path.display.powers, path.display.lines,
            path.display.distances, path.display.starts] : [])]
        for (const array of arrays) buffers.add(array.buffer)
        bytes += (path.runs?.length ?? 0) * 160 + (path.loops?.length ?? 0) * 80 + 4096
      }
      if (!indexes.has(result.sourceIndex)) {
        indexes.add(result.sourceIndex)
        bytes += result.sourceIndex.offsets.length * 8 + JSON.stringify(result.sourceIndex.checkpoints ?? []).length * 2
      }
    }
    for (const buffer of buffers) bytes += buffer.byteLength
    return bytes
  }
}
