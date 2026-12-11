import { readFileBytes, type DiskFile } from './files'
import { readSourcePage, sourcePageLines, type GcodeSourceIndex } from './gcodeFile'

const searchChunkBytes = 4 * 1024 * 1024
export interface SearchProgress { processedBytes: number; totalBytes: number; count: number }
export interface SourceSearchResult { count: number; firstLine: number | null; pageEnds: Uint32Array }
export interface SearchPageCache { page: number; lines: number[] }

function matcher(query: string, all = false) {
  if (!query.trim() || /[\r\n]/.test(query)) throw new Error('请输入要搜索的单行文本。')
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), all ? 'giu' : 'iu')
}

/** One count per source page, independent of how many lines match. */
export async function searchSource(file: Blob | DiskFile, index: GcodeSourceIndex, query: string,
  onProgress?: (progress: SearchProgress) => void, signal?: AbortSignal): Promise<SourceSearchResult> {
  const pattern = matcher(query)
  const pageEnds = new Uint32Array(Math.ceil(index.lineCount / sourcePageLines))
  const decoder = new TextDecoder()
  let tail = ''
  let row = 0
  let count = 0
  let firstLine: number | null = null
  let lastProgress = 0
  function visit(text: string) {
    if (row >= index.lineCount) throw new Error('源码已改变，请重新加载文件后再搜索。')
    if (pattern.test(text)) {
      pageEnds[Math.floor(row / sourcePageLines)]++
      count++
      firstLine ??= row + 1
    }
    row++
  }
  signal?.throwIfAborted()
  onProgress?.({ processedBytes: 0, totalBytes: file.size, count })
  for (let offset = 0; offset < file.size; offset += searchChunkBytes) {
    signal?.throwIfAborted()
    const end = Math.min(offset + searchChunkBytes, file.size)
    const last = end === file.size
    const bytes = await readFileBytes(file, offset, end, signal)
    signal?.throwIfAborted()
    let text = tail + decoder.decode(bytes, { stream: !last })
    const trailingCR = !last && text.endsWith('\r')
    if (trailingCR) text = text.slice(0, -1)
    let start = 0
    for (const separator of text.matchAll(/\r\n|\r|\n/g)) {
      visit(text.slice(start, separator.index))
      start = separator.index! + separator[0].length
    }
    tail = text.slice(start) + (trailingCR ? '\r' : '')
    if (last) visit(tail)
    if (last || performance.now() - lastProgress >= 100) {
      onProgress?.({ processedBytes: end, totalBytes: file.size, count })
      lastProgress = performance.now()
    }
    signal?.throwIfAborted()
  }
  if (row !== index.lineCount) throw new Error('源码已改变，请重新加载文件后再搜索。')
  for (let page = 1; page < pageEnds.length; page++) pageEnds[page] += pageEnds[page - 1]
  return { count, firstLine, pageEnds }
}

/** Find a one-based result using cumulative counts and a bounded source-page cache. */
export async function locateSourceMatch(file: Blob | DiskFile, index: GcodeSourceIndex, query: string,
  result: SourceSearchResult, ordinal: number, cache: SearchPageCache = { page: -1, lines: [] }) {
  if (!Number.isInteger(ordinal) || ordinal < 1 || ordinal > result.count) throw new Error('搜索结果序号无效。')
  let low = 0
  let high = result.pageEnds.length - 1
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (result.pageEnds[middle] < ordinal) low = middle + 1
    else high = middle
  }
  const before = result.pageEnds[low - 1] ?? 0
  if (cache.page !== low) {
    const page = await readSourcePage(file, index, low * sourcePageLines)
    const pattern = matcher(query)
    const lines: number[] = []
    for (let i = 0; i < Math.min(page.lines.length, sourcePageLines); i++) {
      if (pattern.test(page.lines[i])) lines.push(page.first + i + 1)
    }
    if (lines.length !== result.pageEnds[low] - before) throw new Error('源码已改变，请重新加载文件后再搜索。')
    cache.page = low
    cache.lines = lines
  }
  return cache.lines[ordinal - before - 1]
}

export function highlightSourceText(text: string, query: string) {
  const parts: { text: string; match: boolean }[] = []
  if (!query.trim()) return { parts: [{ text, match: false }], limited: false }
  let start = 0
  let hits = 0
  let limited = false
  for (const hit of text.matchAll(matcher(query, true))) {
    // Bound DOM nodes for pathological, megabyte-long lines with short queries.
    if (hits++ === 200) { limited = true; break }
    if (hit.index! > start) parts.push({ text: text.slice(start, hit.index), match: false })
    parts.push({ text: hit[0], match: true })
    start = hit.index! + hit[0].length
  }
  if (start < text.length || !parts.length) parts.push({ text: text.slice(start), match: false })
  return { parts, limited }
}

export type SearchRequest =
  | { type: 'search'; file: File | DiskFile; index: GcodeSourceIndex; query: string }
  | { type: 'locate'; ordinal: number }
export type SearchResponse =
  | { type: 'progress'; progress: SearchProgress }
  | { type: 'done'; count: number; firstLine: number | null }
  | { type: 'located'; ordinal: number; line: number }
  | { type: 'error'; message: string }
