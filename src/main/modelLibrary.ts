import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, opendir, readFile, realpath, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { fileExtension, isFileSizeAllowed, modelExtensions, type DiskFile } from '../shared/files'
import type { LibraryEntry, LibrarySelection, LibraryState, ModelResource } from '../shared/modelLibrary'

const resourceExtensions = ['mtl', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif']
const maxEntries = 30_000
const maxCacheBytes = 128 * 1024 * 1024
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
interface Asset { path: string; relative: string; size: number; modified: number; id: string }

export class ModelLibrary {
  private folder = ''
  private assets = new Map<string, Asset>()
  private entries = new Map<string, LibraryEntry>()
  private scan?: AbortController
  private readonly thumbnails: string
  constructor(private storage: string) { this.thumbnails = join(resolve(storage), 'thumbnails') }

  cancel() { this.scan?.abort() }
  async initialize(): Promise<LibraryState | null> {
    let folder: unknown
    try { folder = JSON.parse(await readFile(join(this.storage, 'library.json'), 'utf8')).folder } catch { return null }
    return typeof folder === 'string' && isAbsolute(folder) ? this.load(folder) : null
  }
  refresh() {
    if (!this.folder) throw new Error('请先选择模型文件夹。')
    return this.load(this.folder)
  }
  async load(folder: string): Promise<LibraryState> {
    this.cancel()
    const controller = new AbortController()
    this.scan = controller
    const signal = controller.signal
    if (!isAbsolute(folder)) throw new Error('模型库需要完整的文件夹路径。')
    const root = await realpath(folder)
    const assets = new Map<string, Asset>()
    const warnings: string[] = []
    let skipped = 0, unreadable = 0, visited = 0
    const pending = [root]
    while (pending.length) {
      signal.throwIfAborted()
      const directory = pending.pop()!
      if (++visited > maxEntries || assets.size >= maxEntries) {
        warnings.push('目录较大，本次最多索引 30,000 个模型及配套资源；请选择更具体的子文件夹。')
        break
      }
      try {
        for await (const item of await opendir(directory)) {
          signal.throwIfAborted()
          if (item.isSymbolicLink()) continue
          const path = join(directory, item.name)
          if (item.isDirectory()) { pending.push(path); continue }
          if (!item.isFile()) continue
          const extension = fileExtension(item.name)
          if (![...modelExtensions, ...resourceExtensions].includes(extension)) continue
          const info = await stat(path).catch(() => null)
          if (!info || !isFileSizeAllowed(extension, info.size)) { skipped++; continue }
          const id = digest(path)
          assets.set(id, { id, path, relative: relative(root, path).split(sep).join('/'), size: info.size, modified: info.mtimeMs })
          if (assets.size >= maxEntries) {
            warnings.push('目录较大，本次最多索引 30,000 个模型及配套资源；请选择更具体的子文件夹。')
            break
          }
        }
      } catch (error) {
        signal.throwIfAborted()
        if (directory === root) throw new Error('无法读取模型文件夹，请检查路径和访问权限。', { cause: error })
        unreadable++
      }
    }
    signal.throwIfAborted()
    if (skipped) warnings.push(`${skipped} 个空文件或超过 512 MiB 的文件未加入模型库。`)
    if (unreadable) warnings.push(`${unreadable} 个子文件夹无法读取。`)
    await mkdir(this.thumbnails, { recursive: true })
    const cached = new Set(await readdir(this.thumbnails))
    // An OBJ thumbnail also depends on its companion materials and textures.
    const resourceVersion = digest([...assets.values()].filter(a => resourceExtensions.includes(fileExtension(a.path)))
      .map(a => `${a.relative}:${a.size}:${a.modified}`).sort().join('\n'))
    const entries = [...assets.values()].filter(a => modelExtensions.includes(fileExtension(a.path))).map(asset => {
      const extension = fileExtension(asset.path)
      const key = digest(`v1:${asset.path}:${asset.size}:${asset.modified}:${extension === 'obj' ? resourceVersion : ''}`)
      const entry: LibraryEntry = { id: asset.id, name: basename(asset.path), path: asset.relative,
        folder: asset.relative.includes('/') ? asset.relative.slice(0, asset.relative.lastIndexOf('/')) : '',
        extension, size: asset.size, modified: asset.modified, key }
      if (cached.has(key + '.png')) entry.thumbnail = this.thumbnailUrl(key)
      return entry
    }).sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true }))
    signal.throwIfAborted()
    const cacheBytes = await this.cacheSize()
    signal.throwIfAborted()
    const config = join(this.storage, `library-${randomUUID()}.tmp`)
    try {
      await writeFile(config, JSON.stringify({ folder: root }))
      signal.throwIfAborted()
      await rename(config, join(this.storage, 'library.json'))
    } finally { await rm(config, { force: true }).catch(() => {}) }
    signal.throwIfAborted()
    this.folder = root
    this.assets = assets
    this.entries = new Map(entries.map(entry => [entry.id, entry]))
    return { source: 'local', folder: root, entries, warnings: [...new Set(warnings)], cacheBytes }
  }
  private file(asset: Asset): DiskFile {
    return { name: basename(asset.path), size: asset.size, modified: asset.modified, url: `model-library://file/${asset.id}` }
  }
  private async check(asset: Asset) {
    const path = await realpath(asset.path)
    const rel = relative(this.folder, path)
    if (rel.startsWith('..' + sep) || rel === '..' || isAbsolute(rel)) throw new Error('模型资源已移出所选文件夹，请刷新模型库。')
    const info = await stat(path)
    if (!info.isFile() || info.size !== asset.size || info.mtimeMs !== asset.modified) throw new Error('模型文件已更改，请刷新模型库。')
  }
  async select(id: string): Promise<LibrarySelection> {
    const entry = this.entries.get(id), asset = this.assets.get(id)
    if (!entry || !asset) throw new Error('模型已不在当前目录中，请刷新模型库。')
    await this.check(asset)
    const resources: ModelResource[] = entry.extension === 'obj' ? [...this.assets.values()]
      .filter(a => resourceExtensions.includes(fileExtension(a.path))).map(a => ({ path: a.relative, file: this.file(a) })) : []
    return { entry, file: this.file(asset), resources }
  }
  private thumbnailUrl(key: string) { return `model-library://thumbnail/${key}` }
  async saveThumbnail(id: string, key: string, bytes: ArrayBuffer) {
    const entry = this.entries.get(id)
    if (!entry || entry.key !== key) throw new Error('模型库已更新，缩略图已取消。')
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength > 512 * 1024 || !Buffer.from(bytes).subarray(0, 8).equals(pngSignature)) {
      throw new Error('缩略图格式或大小无效。')
    }
    await this.check(this.assets.get(id)!)
    const temp = join(this.thumbnails, `${randomUUID()}.tmp`)
    try {
      await writeFile(temp, Buffer.from(bytes))
      await rename(temp, join(this.thumbnails, key + '.png'))
    } finally { await rm(temp, { force: true }).catch(() => {}) }
    await this.trimCache()
    return this.thumbnailUrl(key)
  }
  private async cachedFiles() {
    const names = await readdir(this.thumbnails).catch(() => [] as string[])
    const result = []
    for (const name of names) {
      if (!/^[a-f0-9]{64}\.png$/.test(name)) continue
      const path = join(this.thumbnails, name)
      const info = await stat(path).catch(() => null)
      if (info?.isFile()) result.push({ path, size: info.size, modified: info.mtimeMs })
    }
    return result
  }
  private async cacheSize() { return (await this.cachedFiles()).reduce((sum, file) => sum + file.size, 0) }
  private async trimCache() {
    const files = (await this.cachedFiles()).sort((a, b) => a.modified - b.modified)
    let bytes = files.reduce((sum, file) => sum + file.size, 0)
    for (const file of files) {
      if (bytes <= maxCacheBytes) break
      await rm(file.path, { force: true })
      bytes -= file.size
    }
  }
  async clearThumbnails() {
    for (const file of await this.cachedFiles()) await rm(file.path, { force: true })
  }
  async read(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
    const id = url.pathname.slice(1)
    if (request.method !== 'GET' || !/^[a-f0-9]{64}$/.test(id)) return new Response(null, { status: 404, headers })
    if (url.hostname === 'thumbnail') {
      const bytes = await readFile(join(this.thumbnails, id + '.png')).catch(() => null)
      return bytes ? new Response(bytes, { headers: { ...headers, 'Content-Type': 'image/png' } }) : new Response(null, { status: 404, headers })
    }
    const asset = this.assets.get(id)
    if (url.hostname !== 'file' || !asset) return new Response(null, { status: 404, headers })
    try { await this.check(asset) } catch { return new Response(null, { status: 409, headers }) }
    const start = Number(url.searchParams.get('start') ?? 0), end = Number(url.searchParams.get('end') ?? asset.size)
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > asset.size) return new Response(null, { status: 416, headers })
    const handle = await open(asset.path, 'r').catch(() => null)
    if (!handle) return new Response(null, { status: 404, headers })
    const info = await handle.stat()
    if (!info.isFile() || info.size !== asset.size || info.mtimeMs !== asset.modified) {
      await handle.close(); return new Response(null, { status: 409, headers })
    }
    return new Response(Readable.toWeb(handle.createReadStream({ start, end: end - 1 })) as ReadableStream, { headers })
  }
}
