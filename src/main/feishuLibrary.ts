import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { fileExtension, maxFileBytes, modelExtensions, type DiskFile } from '../shared/files'
import type { FeishuConnection, LibraryEntry, LibrarySelection, LibraryState } from '../shared/modelLibrary'
import { FeishuClient } from './feishuClient'

const resources = ['mtl', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif']
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const MiB = 1024 * 1024
interface Asset { token: string; entry: LibraryEntry; cache: string }

/** Credentials live in memory for this process only; cache names never contain cloud file names or secrets. */
export class FeishuLibrary {
  private client?: FeishuClient
  private assets = new Map<string, Asset>()
  private scan?: AbortController
  private preview?: AbortController
  private thumbnail?: AbortController
  private protectedFile = ''
  private files: string
  private images: string
  constructor(storage: string, private request: typeof fetch = fetch) {
    this.files = join(resolve(storage), 'files'); this.images = join(resolve(storage), 'thumbnails')
  }
  cancel() { this.scan?.abort(); this.preview?.abort(); this.cancelThumbnails() }
  cancelThumbnails() { this.thumbnail?.abort() }
  refresh() {
    if (!this.client) throw new Error('请先连接飞书模型库。')
    return this.connect(this.client.connection)
  }
  async connect(connection: FeishuConnection): Promise<LibraryState> {
    this.cancel()
    const controller = this.scan = new AbortController(), signal = controller.signal
    const client = new FeishuClient(connection, this.request)
    const assets = new Map<string, Asset>(), warnings: string[] = []
    const pending = [{ token: client.folder, path: '' }], visited = new Set<string>()
    let count = 0, failures = 0, capped = false
    await Promise.all([mkdir(this.files, { recursive: true }), mkdir(this.images, { recursive: true })])
    const cachedImages = new Set(await readdir(this.images))
    while (pending.length && !capped) {
      signal.throwIfAborted()
      const folder = pending.pop()!
      if (visited.has(folder.token)) continue
      visited.add(folder.token)
      let page = ''
      const pages = new Set<string>()
      try {
        do {
          const result = await client.list(folder.token, page, signal)
          for (const file of result.files) {
            if (++count > 30_000) { capped = true; break }
            if (!/^[A-Za-z0-9_-]+$/.test(file.token) || !file.name || /[\\/\x00-\x1f]/.test(file.name) || ['.', '..'].includes(file.name)) continue
            const path = folder.path ? folder.path + '/' + file.name : file.name
            if (file.type === 'folder') { pending.push({ token: file.token, path }); continue }
            const extension = fileExtension(file.name)
            if (file.type !== 'file' || ![...modelExtensions, ...resources].includes(extension)) continue
            const id = 'feishu-' + digest(`${connection.appId}:${client.folder}:${file.token}`)
            const modified = Number(file.modified_time) * 1000 || 0
            const key = digest(`v1:${id}:${modified}:${file.name}`)
            assets.set(id, { token: file.token, cache: key, entry: { id, name: file.name, path, folder: folder.path, extension, size: 0, modified, key } })
          }
          if (capped || !result.has_more) break
          if (!result.next_page_token || pages.has(result.next_page_token)) throw new Error('飞书目录分页返回了重复的标记。')
          page = result.next_page_token; pages.add(page)
        } while (true)
      } catch (error) {
        signal.throwIfAborted()
        if (!folder.path) throw error
        failures++
      }
    }
    const resourceVersion = digest([...assets.values()].filter(a => resources.includes(a.entry.extension)).map(a => a.cache).sort().join(','))
    const entries: LibraryEntry[] = []
    for (const asset of assets.values()) {
      if (!modelExtensions.includes(asset.entry.extension)) continue
      if (asset.entry.extension === 'obj') asset.entry.key = digest(asset.cache + resourceVersion)
      if (cachedImages.has(asset.entry.key + '.png')) asset.entry.thumbnail = this.imageUrl(asset.entry.key)
      const info = await stat(this.filePath(asset)).catch(() => null)
      asset.entry.size = info?.size ?? 0
      entries.push(asset.entry)
    }
    if (capped) warnings.push('本次最多索引 30,000 项；请连接更具体的子文件夹以查看其余内容。')
    if (failures) warnings.push(`${failures} 个子文件夹读取失败，可能尚未给应用授权；当前清单可能不完整。`)
    warnings.push('飞书模型按需下载；未知大小的文件会在下载时检查上限。连接凭证仅用于本次运行。')
    entries.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true }))
    signal.throwIfAborted()
    this.client = client; this.assets = assets
    return { source: 'feishu', folder: connection.folderUrl, entries, warnings, cacheBytes: 0 }
  }
  private filePath(asset: Asset) { return join(this.files, asset.cache + '.bin') }
  private imageUrl(key: string) { return 'feishu-library://thumbnail/' + key }
  private file(asset: Asset): DiskFile {
    return { name: asset.entry.name, size: asset.entry.size, modified: asset.entry.modified, url: 'feishu-library://file/' + asset.entry.id }
  }
  private async download(asset: Asset, limit: number, signal: AbortSignal) {
    if (!this.client) throw new Error('请重新连接飞书模型库。')
    const path = this.filePath(asset)
    const cached = await stat(path).catch(() => null)
    if (cached?.isFile() && cached.size > 0) {
      if (cached.size > limit) throw new Error(`模型超过本次加载的 ${limit / MiB} MiB 上限，请直接打开查看。`)
      asset.entry.size = cached.size
      await utimes(path, new Date(), new Date()).catch(() => {})
      return path
    }
    const response = await this.client.download(asset.token, signal)
    const declared = Number(response.headers.get('content-length'))
    if (declared > limit) { await response.body!.cancel(); throw new Error(`文件超过 ${limit / MiB} MiB 上限，已停止下载。`) }
    const temp = join(this.files, randomUUID() + '.tmp')
    const handle = await open(temp, 'wx')
    const reader = response.body!.getReader()
    let size = 0
    try {
      for (;;) {
        signal.throwIfAborted()
        const result = await reader.read()
        if (result.done) break
        size += result.value.byteLength
        if (size > limit) throw new Error(`文件超过 ${limit / MiB} MiB 上限，已停止下载。`)
        await handle.writeFile(result.value)
      }
      signal.throwIfAborted()
      if (!size || (declared > 0 && size !== declared)) throw new Error('模型下载不完整，请重试。')
      await handle.close()
      await rename(temp, path)
      asset.entry.size = size
    } finally {
      await reader.cancel().catch(() => {}); reader.releaseLock()
      await handle.close().catch(() => {}); await rm(temp, { force: true }).catch(() => {})
    }
    await this.trim(this.files, '.bin', 1024 * MiB, new Set([asset.cache, this.protectedFile]))
    return path
  }
  async select(id: string, purpose: 'preview' | 'thumbnail' = 'preview'): Promise<LibrarySelection> {
    const asset = this.assets.get(id)
    if (!asset || !modelExtensions.includes(asset.entry.extension)) throw new Error('模型已不在当前云目录，请刷新。')
    const controller = new AbortController()
    if (purpose === 'thumbnail') { this.thumbnail?.abort(); this.thumbnail = controller }
    else { this.preview?.abort(); this.preview = controller; this.protectedFile = asset.cache }
    await this.download(asset, purpose === 'thumbnail' ? 64 * MiB : maxFileBytes, controller.signal)
    controller.signal.throwIfAborted()
    return { entry: asset.entry, file: this.file(asset), resources: asset.entry.extension === 'obj' ? [...this.assets.values()]
      .filter(a => resources.includes(a.entry.extension)).map(a => ({ path: a.entry.path, file: this.file(a) })) : [] }
  }
  async saveThumbnail(id: string, key: string, bytes: ArrayBuffer) {
    const asset = this.assets.get(id)
    if (!asset || key !== asset.entry.key || !(bytes instanceof ArrayBuffer) || bytes.byteLength > 512 * 1024 || !Buffer.from(bytes).subarray(0, 8).equals(png)) throw new Error('缩略图已失效或格式不正确。')
    const temp = join(this.images, randomUUID() + '.tmp')
    try { await writeFile(temp, Buffer.from(bytes)); await rename(temp, join(this.images, key + '.png')) }
    finally { await rm(temp, { force: true }).catch(() => {}) }
    await this.trim(this.images, '.png', 128 * MiB, new Set([key]))
    return this.imageUrl(key)
  }
  private async trim(directory: string, extension: string, limit: number, protectedKeys = new Set<string>()) {
    const files = []
    for (const name of await readdir(directory).catch(() => [] as string[])) {
      if (!new RegExp('^[a-f0-9]{64}\\' + extension + '$').test(name)) continue
      const path = join(directory, name), info = await stat(path).catch(() => null)
      if (info?.isFile()) files.push({ path, name, size: info.size, time: info.mtimeMs })
    }
    let total = files.reduce((sum, f) => sum + f.size, 0)
    for (const file of files.sort((a, b) => a.time - b.time)) {
      if (total <= limit) break
      if (protectedKeys.has(file.name.slice(0, 64))) continue
      await rm(file.path, { force: true }); total -= file.size
    }
  }
  clearThumbnails() { return this.trim(this.images, '.png', 0) }
  async read(request: Request): Promise<Response> {
    const url = new URL(request.url), id = url.pathname.slice(1)
    const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
    if (request.method !== 'GET') return new Response(null, { status: 404, headers })
    if (url.hostname === 'thumbnail' && /^[a-f0-9]{64}$/.test(id)) {
      const bytes = await readFile(join(this.images, id + '.png')).catch(() => null)
      return bytes ? new Response(bytes, { headers: { ...headers, 'Content-Type': 'image/png' } }) : new Response(null, { status: 404, headers })
    }
    const asset = this.assets.get(id)
    if (url.hostname !== 'file' || !asset) return new Response(null, { status: 404, headers })
    try {
      // Companion files are fetched only when referenced by the selected OBJ.
      const resource = resources.includes(asset.entry.extension)
      const path = resource ? await this.download(asset, (asset.entry.extension === 'mtl' ? 8 : 32) * MiB, request.signal) : this.filePath(asset)
      const handle = await open(path, 'r')
      const info = await handle.stat()
      const start = Number(url.searchParams.get('start') ?? 0), end = Number(url.searchParams.get('end') ?? info.size)
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > info.size) {
        await handle.close(); return new Response(null, { status: 416, headers })
      }
      return new Response(Readable.toWeb(handle.createReadStream({ start, end: end - 1 })) as ReadableStream, { headers })
    } catch { return new Response(null, { status: 503, headers }) }
  }
}
