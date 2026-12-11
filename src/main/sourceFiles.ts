import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, open, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import type { FileChange, FileProgress } from '../shared/desktop'
import { fileExtension, fileExtensions, isFileSizeAllowed, unsupportedFileMessage, type DiskFile } from '../shared/files'
import { extractLfToFile } from './lfArchive'

interface SourceEntry {
  owner: number; id: string; path: string; snapshot: string; size: number; modified: number; created: number
  state: FileChange['state']
  extracted?: { path: string; size: number }
}
const same = (entry: { size: number; modified: number; created: number }, info: { size: number; mtimeMs: number; ctimeMs: number }) =>
  entry.size === info.size && entry.modified === info.mtimeMs && entry.created === info.ctimeMs

/** Private disk snapshots keep all readers on one file version, including expanded LF sources. */
export class SourceFiles {
  private root?: string
  private entries = new Map<number, SourceEntry>()
  private jobs = new Map<number, AbortController>()
  private running = new Map<Promise<DiskFile>, number>()
  constructor(private tempRoot: string, private scheme = 'viewer-file') {}

  async initialize() { this.root = await mkdtemp(join(this.tempRoot, 'tracefield-source-')) }
  cancel(owner: number) { this.jobs.get(owner)?.abort() }
  original(owner: number, id: string) {
    const entry = this.entries.get(owner)
    if (!entry || entry.id !== id) throw new Error('原文件记录已失效，请重新打开文件。')
    return entry.path
  }
  prepare(owner: number, path: string, request: number, progress: (value: FileProgress) => void) {
    this.cancel(owner)
    const controller = new AbortController()
    this.jobs.set(owner, controller)
    const job = this.copy(owner, path, request, progress, controller)
    this.running.set(job, owner)
    void job.finally(() => {
      this.running.delete(job)
      if (this.jobs.get(owner) === controller) this.jobs.delete(owner)
    }).catch(() => {})
    return job
  }
  private async copy(owner: number, path: string, request: number, progress: (value: FileProgress) => void,
    controller: AbortController): Promise<DiskFile> {
    if (!this.root) throw new Error('文件快照目录尚未就绪。')
    const id = randomUUID()
    const snapshot = join(this.root, id)
    const extractedPath = join(this.root, id + '.gcode')
    const source = await open(path, 'r').catch(() => { throw new Error('无法打开原文件，文件可能已移走或删除。') })
    let success = false
    try {
      const info = await source.stat()
      const extension = fileExtension(path)
      if (!fileExtensions.includes(extension) || !info.isFile() || !isFileSizeAllowed(extension, info.size)) {
        throw new Error(unsupportedFileMessage)
      }
      const entry: SourceEntry = { owner, id, path, snapshot, size: info.size, modified: info.mtimeMs, created: info.ctimeMs, state: 'unchanged' }
      const target = await open(snapshot, 'wx')
      let loaded = 0
      let lastProgress = 0
      progress({ request, name: basename(path), loaded, total: info.size })
      try {
        const buffer = Buffer.allocUnsafe(Math.min(4 * 1024 * 1024, info.size))
        while (loaded < info.size) {
          controller.signal.throwIfAborted()
          const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, info.size - loaded), loaded)
          if (!bytesRead) throw new Error('原文件在读取期间发生变化，请导出完成后重新加载。')
          await target.writeFile(buffer.subarray(0, bytesRead))
          loaded += bytesRead
          if (loaded === info.size || Date.now() - lastProgress >= 100) {
            progress({ request, name: basename(path), loaded, total: info.size })
            lastProgress = Date.now()
          }
        }
      } finally { await target.close() }
      controller.signal.throwIfAborted()
      if (extension === 'lf') {
        const archive = await open(snapshot, 'r')
        try {
          const extracted = await extractLfToFile(archive, extractedPath, controller.signal, (loaded, total) => {
            progress({ request, name: basename(path), loaded, total, phase: 'extract' })
          })
          entry.extracted = { path: extractedPath, size: extracted.size }
        } finally { await archive.close() }
      }
      controller.signal.throwIfAborted()
      const latest = await stat(path).catch(() => null)
      if (!latest || !same(entry, latest) || !same(entry, await source.stat())) {
        throw new Error('原文件在读取期间发生变化，请导出完成后重新加载。')
      }
      controller.signal.throwIfAborted()
      const previous = this.entries.get(owner)
      this.entries.set(owner, entry)
      success = true
      if (previous) void this.removeEntry(previous).catch(() => {})
      const sourceKey = createHash('sha256').update(process.platform === 'win32' ? path.toLowerCase() : path).digest('hex')
      return { id, sourceKey, snapshot: true, name: basename(path), size: entry.size, modified: entry.modified, url: `${this.scheme}://${id}/`,
        ...(entry.extracted ? { extractedSource: { id, sourceKey, snapshot: true, name: 'print.gcode',
          size: entry.extracted.size, modified: entry.modified, url: `${this.scheme}://${id}/print.gcode` } } : {}) }
    } finally {
      await source.close()
      if (!success) await Promise.all([snapshot, extractedPath].map(path => rm(path, { force: true }).catch(() => {})))
      if (this.jobs.get(owner) === controller) this.jobs.delete(owner)
    }
  }
  private async removeEntry(entry: SourceEntry) {
    await Promise.all([entry.snapshot, ...(entry.extracted ? [entry.extracted.path] : [])]
      .map(path => rm(path, { force: true, recursive: true, maxRetries: 5 })))
  }
  async changes(): Promise<(FileChange & { owner: number })[]> {
    const changes: (FileChange & { owner: number })[] = []
    await Promise.all([...this.entries.values()].map(async entry => {
      const info = await stat(entry.path).catch(() => null)
      if (this.entries.get(entry.owner) !== entry) return
      const state = !info ? 'missing' : same(entry, info) ? 'unchanged' : 'changed'
      if (state !== entry.state) {
        entry.state = state
        changes.push({ owner: entry.owner, id: entry.id, state })
      }
    }))
    return changes
  }
  async read(request: Request) {
    const url = new URL(request.url)
    const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
    const entry = [...this.entries.values()].find(e => e.id === url.hostname)
    if (!entry || request.method !== 'GET') return new Response(null, { status: 404, headers })
    const content = url.pathname === '/' ? { path: entry.snapshot, size: entry.size }
      : url.pathname === '/print.gcode' ? entry.extracted : undefined
    if (!content) return new Response(null, { status: 404, headers })
    const start = Number(url.searchParams.get('start') ?? 0), end = Number(url.searchParams.get('end') ?? content.size)
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > content.size) {
      return new Response(null, { status: 416, headers })
    }
    const handle = await open(content.path, 'r').catch(() => null)
    if (!handle) return new Response(null, { status: 404, headers })
    return new Response(Readable.toWeb(handle.createReadStream({ start, end: end - 1 })) as ReadableStream, { headers })
  }
  async release(owner: number) {
    const entry = this.entries.get(owner)
    this.cancel(owner)
    await Promise.allSettled([...this.running].filter(([, candidate]) => candidate === owner).map(([job]) => job))
    // Closing an old comparison must not release a new dialog's replacement
    // snapshot that finished while its cancelled copy was being cleaned up.
    if (this.entries.get(owner) === entry) this.entries.delete(owner)
    if (entry) await this.removeEntry(entry).catch(() => {})
  }
  async dispose() {
    for (const job of this.jobs.values()) job.abort()
    await Promise.allSettled(this.running.keys())
    this.entries.clear()
    // The directory is exclusively created by mkdtemp for this application session.
    if (this.root) await rm(this.root, { recursive: true, force: true, maxRetries: 3 })
  }
}
