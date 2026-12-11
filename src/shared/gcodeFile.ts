import { readFileBytes, type DiskFile } from './files'
import { maxSegments, parseGcodeLines, pointCommand, type GcodeParserCheckpoint, type PathData } from './gcode'

const chunkBytes = 4 * 1024 * 1024
const maxLineBytes = 1024 * 1024
export const maxGcodeOverviewBytes = 128 * 1024 * 1024
export const sourcePageLines = 1024

export interface GcodeSourceIndex {
  lineCount: number
  offsets: number[]
  pointMode: boolean
  /** Immutable desktop snapshot / File version that owns the state checkpoints. */
  identity?: string
  checkpoints?: GcodeParserCheckpoint[]
}

export interface GcodeLineRange {
  first: number
  last: number
}

export interface GcodeLoadProgress extends GcodeLineRange {
  processed: number
  attempt: number
}

export interface GcodeRangeAdjustment {
  requested: GcodeLineRange
  attempts: number
}

export interface GcodeFileResult {
  sourceIndex: GcodeSourceIndex
  path: PathData
  overview: boolean
  loadedRange?: GcodeLineRange
  rangeAdjustment?: GcodeRangeAdjustment
  loadInfo?: { fromLine: number; scannedLines: number; checkpoint: boolean; cacheHit?: boolean }
}

export const maxDetailLines = 2_000_000
export const checkpointLineInterval = 65_536
export const maxParserCheckpoints = 128
export const maxCheckpointBytes = 2 * 1024 * 1024
const blobIdentities = new WeakMap<Blob, string>()

export function gcodeSourceIdentity(file: Blob | DiskFile, sourceVersion?: string) {
  if (file instanceof Blob) {
    // Metadata alone cannot distinguish two different exports written in the
    // same millisecond. Only an explicit owner token may survive a worker clone.
    let id = sourceVersion ?? blobIdentities.get(file)
    if (id === undefined) { id = crypto.randomUUID(); blobIdentities.set(file, id) }
    return JSON.stringify([sourceVersion === undefined ? 'blob-object' : 'blob-version', id,
      'name' in file ? file.name : null, file.size, 'lastModified' in file ? file.lastModified : null])
  }
  return JSON.stringify(['disk', file.url, file.sourceKey, file.id, file.size, file.modified, sourceVersion])
}

function checkpointBytes(checkpoint: GcodeParserCheckpoint) { return JSON.stringify(checkpoint).length * 2 }

/** Keep coverage across the file instead of retaining only its final checkpoints. */
function retainCheckpoints(index: GcodeSourceIndex, checkpoint: GcodeParserCheckpoint) {
  const checkpoints = index.checkpoints ??= []
  const previous = checkpoints.findIndex(item => item.line === checkpoint.line)
  if (previous >= 0) checkpoints[previous] = checkpoint
  else { checkpoints.push(checkpoint); checkpoints.sort((a, b) => a.line - b.line) }
  let bytes = checkpoints.reduce((sum, item) => sum + checkpointBytes(item), 0)
  while (checkpoints.length > maxParserCheckpoints || bytes > maxCheckpointBytes) {
    let remove = 0, gap = Infinity
    for (let i = 1; i < checkpoints.length - 1; i++) {
      const span = checkpoints[i + 1].line - checkpoints[i - 1].line
      if (span < gap) { gap = span; remove = i }
    }
    bytes -= checkpointBytes(checkpoints[remove])
    checkpoints.splice(remove, 1)
  }
}

async function indexSource(file: Blob | DiskFile, identity = gcodeSourceIdentity(file)): Promise<GcodeSourceIndex> {
  const offsets = [0]
  let lineCount = 1
  let lineStart = 0
  let afterCR = false
  let pointMode = false
  const decoder = new TextDecoder()
  let commandTail = ''
  for (let start = 0; start < file.size; start += chunkBytes) {
    const bytes = new Uint8Array(await readFileBytes(file, start, Math.min(start + chunkBytes, file.size)))
    if (!pointMode) {
      const last = start + bytes.length === file.size
      const text = commandTail + decoder.decode(bytes, { stream: !last })
      const boundary = last ? text.length : Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1
      pointMode = pointCommand.test(text.slice(0, boundary))
      commandTail = text.slice(boundary)
    }
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i]
      const next = start + i + 1
      if (byte === 10 && afterCR) {
        lineStart = next
        if ((lineCount - 1) % sourcePageLines === 0) offsets[offsets.length - 1] = next
      } else if (byte === 10 || byte === 13) {
        lineStart = next
        lineCount++
        if ((lineCount - 1) % sourcePageLines === 0) offsets.push(next)
      } else if (next - lineStart > maxLineBytes) {
        throw new Error(`第 ${lineCount} 行超过 1 MiB，无法预览。`)
      }
      afterCR = byte === 13
    }
  }
  return { lineCount, offsets, pointMode, identity, checkpoints: [] }
}

async function readPath(file: Blob | DiskFile, index: GcodeSourceIndex, overview: boolean, range?: GcodeLineRange,
  onProgress?: (processedLines: number) => void): Promise<{ path: PathData; loadInfo: NonNullable<GcodeFileResult['loadInfo']> }> {
  const resume = !overview && range ? index.checkpoints?.filter(checkpoint => checkpoint.line < range.first
    && checkpoint.line % sourcePageLines === 0 && index.offsets[checkpoint.line / sourcePageLines] !== undefined)
    .at(-1) : undefined
  const firstByte = resume ? index.offsets[resume.line / sourcePageLines] : 0
  const loadInfo = { fromLine: (resume?.line ?? 0) + 1, scannedLines: 0, checkpoint: !!resume }
  const parser = parseGcodeLines(index.pointMode, { ...range, overview, resume,
    checkpointInterval: checkpointLineInterval, onCheckpoint: checkpoint => retainCheckpoints(index, checkpoint) })
  parser.next()
  const decoder = new TextDecoder()
  let tail = ''
  let processedLines = resume?.line ?? 0
  let lastProgress = performance.now()
  onProgress?.(processedLines)
  for (let offset = firstByte; offset < file.size; offset += chunkBytes) {
    const last = offset + chunkBytes >= file.size
    let text = tail + decoder.decode(await readFileBytes(file, offset, Math.min(offset + chunkBytes, file.size)), { stream: !last })
    const trailingCR = !last && text.endsWith('\r')
    if (trailingCR) text = text.slice(0, -1)
    let start = 0
    for (const separator of text.matchAll(/\r\n|\r|\n/g)) {
      const result = parser.next(text.slice(start, separator.index))
      loadInfo.scannedLines++
      processedLines++
      if (result.done) return { path: result.value, loadInfo }
      if (onProgress && processedLines % 8192 === 0 && performance.now() - lastProgress >= 100) {
        lastProgress = performance.now()
        onProgress(processedLines)
      }
      start = separator.index + separator[0].length
    }
    tail = text.slice(start) + (trailingCR ? '\r' : '')
  }
  if (tail) {
    const result = parser.next(tail)
    loadInfo.scannedLines++
    if (result.done) return { path: result.value, loadInfo }
  }
  const result = parser.next(null)
  if (!result.done) throw new Error('G-code 解析未完成。')
  return { path: result.value, loadInfo }
}

export async function loadGcodeFile(file: Blob | DiskFile, index?: GcodeSourceIndex, range?: GcodeLineRange,
  onProgress?: (progress: GcodeLoadProgress) => void, sourceVersion?: string): Promise<GcodeFileResult> {
  const identity = gcodeSourceIdentity(file, sourceVersion)
  const sourceIndex = index?.identity && index.identity !== identity ? await indexSource(file, identity) : index ?? await indexSource(file, identity)
  if (!sourceIndex.identity) { sourceIndex.identity = identity; sourceIndex.checkpoints = [] }
  if (range) {
    let loadedRange = { ...range }
    for (let attempt = 0; ; attempt++) {
      const progress = (processed: number) => onProgress?.({ ...loadedRange, processed, attempt })
      progress(0)
      const { path, loadInfo } = await readPath(file, sourceIndex, false, loadedRange, onProgress ? progress : undefined)
      if (path.limitReached && path.loopLimited && loadedRange.last > loadedRange.first) {
        // A half-stored repeat cannot be made complete by clearing its error. Start again
        // with fewer source lines, retaining every execution of the selected instructions.
        const count = Math.floor((loadedRange.last - loadedRange.first + 1) / 2)
        loadedRange = { first: loadedRange.first, last: loadedRange.first + count - 1 }
        continue
      }
      if (path.limitReached && !path.loopLimited && path.issue && path.issue.line > loadedRange.first) {
        loadedRange = { first: loadedRange.first, last: path.issue.line - 1 }
        path.issue = null
      }
      return { sourceIndex, path, overview: false, loadedRange, loadInfo,
        rangeAdjustment: loadedRange.last < range.last ? { requested: { ...range }, attempts: attempt } : undefined }
    }
  }
  let overview = file.size > maxGcodeOverviewBytes || sourceIndex.lineCount > maxSegments
  let parsed = await readPath(file, sourceIndex, overview)
  let path = parsed.path
  if (path.limitReached) {
    overview = true
    parsed = await readPath(file, sourceIndex, true)
    path = parsed.path
  }
  return { sourceIndex, path, overview, loadInfo: parsed.loadInfo }
}

export { GcodeRangeCache } from './gcodeRangeCache'

export async function readSourcePage(file: Blob | DiskFile, index: GcodeSourceIndex, row: number) {
  if (!Number.isInteger(row) || row < 0 || row >= index.lineCount) throw new Error('源码行号超出文件范围。')
  const page = Math.floor(row / sourcePageLines)
  const first = page * sourcePageLines
  const start = index.offsets[page]
  const end = index.offsets[page + 2] ?? file.size
  if (start === undefined || start > end) throw new Error('源码索引已失效，请重新加载文件。')
  const bytes = await readFileBytes(file, start, end)
  const count = Math.min(sourcePageLines * 2, index.lineCount - first)
  const lines = new TextDecoder().decode(bytes).split(/\r\n|\r|\n/).slice(0, count)
  if (bytes.byteLength !== end - start || lines.length !== count) {
    throw new Error('原文件内容与已加载的行号不一致，请重新加载文件。')
  }
  return { first, lines }
}
