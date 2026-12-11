import { createWriteStream } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createInflateRaw } from 'node:zlib'
import { maxGcodeBytes, maxLfBytes } from '../shared/files'

const chunkBytes = 64 * 1024
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})
const invalid = () => new Error('LF 文件损坏、数据截断或不是受支持的 ZIP 格式，请重新导出。')
const zip64 = () => new Error('LF 使用 ZIP64 格式，当前暂不支持，请重新导出为普通 ZIP 容器。')

interface Entry {
  name: Buffer; flags: number; method: number; crc: number; compressed: number; size: number; offset: number
}

/** Extracts only the root print.gcode into a new disk file; the caller owns source and cleanup. */
export async function extractLfToFile(source: FileHandle, targetPath: string, signal: AbortSignal,
  onProgress: (loaded: number, total: number) => void): Promise<{ size: number }> {
  try {
    signal.throwIfAborted()
    const archiveSize = (await source.stat()).size
    if (!archiveSize || archiveSize > maxLfBytes) throw new Error('LF 文件须非空且不超过 512 MiB。')
    async function read(offset: number, length: number) {
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0
        || offset + length > archiveSize) throw invalid()
      const bytes = Buffer.allocUnsafe(length)
      for (let loaded = 0; loaded < length;) {
        signal.throwIfAborted()
        const { bytesRead } = await source.read(bytes, loaded, length - loaded, offset + loaded)
        if (!bytesRead) throw invalid()
        loaded += bytesRead
      }
      return bytes
    }
    function checkExtra(extra: Buffer) {
      for (let at = 0; at < extra.length;) {
        if (at + 4 > extra.length) throw invalid()
        if (extra.readUInt16LE(at) === 1) throw zip64()
        at += 4 + extra.readUInt16LE(at + 2)
        if (at > extra.length) throw invalid()
      }
    }
    const tailStart = Math.max(0, archiveSize - 65_557)
    const tail = await read(tailStart, archiveSize - tailStart)
    let end = tail.length - 22
    for (; end >= 0; end--) {
      if (tail.readUInt32LE(end) === 0x06054b50 && end + 22 + tail.readUInt16LE(end + 20) === tail.length) break
    }
    if (end < 0) throw invalid()
    const count = tail.readUInt16LE(end + 10)
    const directorySize = tail.readUInt32LE(end + 12)
    const directoryStart = tail.readUInt32LE(end + 16)
    const endOffset = tailStart + end
    const locator = endOffset >= 20 ? await read(endOffset - 20, 4) : undefined
    if (count === 0xffff || directorySize === 0xffffffff || directoryStart === 0xffffffff
      || locator?.readUInt32LE(0) === 0x07064b50) throw zip64()
    if (tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6) || tail.readUInt16LE(end + 8) !== count) {
      throw new Error('LF 使用多卷 ZIP，当前暂不支持。')
    }
    const directoryEnd = directoryStart + directorySize
    if (directoryEnd > tailStart + end || directorySize < count * 46) throw invalid()
    let cursor = directoryStart
    let target: Entry | undefined
    for (let index = 0; index < count; index++) {
      if (cursor + 46 > directoryEnd) throw invalid()
      const header = await read(cursor, 46)
      if (header.readUInt32LE(0) !== 0x02014b50) throw invalid()
      const nameLength = header.readUInt16LE(28)
      const extraLength = header.readUInt16LE(30)
      const commentLength = header.readUInt16LE(32)
      const next = cursor + 46 + nameLength + extraLength + commentLength
      if (next > directoryEnd) throw invalid()
      const entry: Entry = {
        name: await read(cursor + 46, nameLength), flags: header.readUInt16LE(8), method: header.readUInt16LE(10),
        crc: header.readUInt32LE(16), compressed: header.readUInt32LE(20), size: header.readUInt32LE(24),
        offset: header.readUInt32LE(42),
      }
      if (entry.size === 0xffffffff || entry.compressed === 0xffffffff || entry.offset === 0xffffffff) throw zip64()
      if (header.readUInt16LE(34)) throw new Error('LF 使用多卷 ZIP，当前暂不支持。')
      if (entry.offset + 30 > directoryStart) throw invalid()
      if (entry.name.toString('utf8').toLowerCase() === 'print.gcode') {
        if (target) throw new Error('LF 内存在多个 print.gcode，无法确定预览内容。')
        checkExtra(await read(cursor + 46 + nameLength, extraLength))
        target = entry
      }
      cursor = next
    }
    if (cursor !== directoryEnd) throw invalid()
    if (!target) throw new Error('LF 内未找到根目录下的 print.gcode。')
    if (!target.size || target.size > maxGcodeBytes) throw new Error('LF 内的 print.gcode 须非空且解压后不超过 2 GiB。')
    if (target.flags & (1 | 0x40 | 0x2000)) throw new Error('LF 内的 print.gcode 已加密，当前无法预览。')
    if (target.method !== 0 && target.method !== 8) throw new Error('LF 内的 print.gcode 使用不支持的压缩方法，仅支持存储和 Deflate。')
    const local = await read(target.offset, 30)
    if (local.readUInt32LE(0) !== 0x04034b50 || local.readUInt16LE(6) !== target.flags
      || local.readUInt16LE(8) !== target.method) throw invalid()
    const nameLength = local.readUInt16LE(26)
    const extraLength = local.readUInt16LE(28)
    const localName = await read(target.offset + 30, nameLength)
    if (!localName.equals(target.name)) throw invalid()
    checkExtra(await read(target.offset + 30 + nameLength, extraLength))
    if (local.readUInt32LE(18) === 0xffffffff || local.readUInt32LE(22) === 0xffffffff) throw zip64()
    if (!(target.flags & 8) && (local.readUInt32LE(14) !== target.crc
      || local.readUInt32LE(18) !== target.compressed || local.readUInt32LE(22) !== target.size)) throw invalid()
    const dataStart = target.offset + 30 + nameLength + extraLength
    if (!target.compressed || dataStart + target.compressed > directoryStart
      || target.method === 0 && target.compressed !== target.size) throw invalid()

    signal.throwIfAborted()
    onProgress(0, target.size)
    signal.throwIfAborted()
    let loaded = 0
    let crc = 0xffffffff
    let lastProgress = Date.now()
    const expectedSize = target.size
    const check = new Transform({
      highWaterMark: chunkBytes,
      transform(chunk: Buffer, _encoding, callback) {
        try {
          signal.throwIfAborted()
          loaded += chunk.length
          if (loaded > expectedSize || loaded > maxGcodeBytes) throw new Error('LF 内的 print.gcode 实际解压大小超出声明或 2 GiB 上限。')
          for (let at = 0; at < chunk.length; at++) crc = crcTable[(crc ^ chunk[at]) & 255] ^ (crc >>> 8)
          if (loaded === expectedSize || Date.now() - lastProgress >= 100) {
            lastProgress = Date.now()
            onProgress(loaded, expectedSize)
          }
          signal.throwIfAborted()
          callback(null, chunk)
        } catch (error) { callback(error as Error) }
      },
    })
    const input = source.createReadStream({ start: dataStart, end: dataStart + target.compressed - 1,
      autoClose: false, highWaterMark: chunkBytes })
    const output = createWriteStream(targetPath, { flags: 'wx', mode: 0o600, highWaterMark: chunkBytes })
    if (target.method === 8) {
      const inflate = createInflateRaw({ chunkSize: chunkBytes })
      await pipeline(input, inflate, check, output, { signal })
      if (inflate.bytesWritten !== target.compressed) throw invalid()
    } else await pipeline(input, check, output, { signal })
    signal.throwIfAborted()
    if (loaded !== expectedSize) throw new Error('LF 内的 print.gcode 数据不完整，解压大小与声明不符。')
    if (((crc ^ 0xffffffff) >>> 0) !== target.crc) throw new Error('LF 内的 print.gcode 校验失败，文件可能已损坏，请重新导出。')
    return { size: loaded }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof Error && error.message.startsWith('LF ')) throw error
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOSPC' || code === 'EDQUOT') throw new Error('LF 解压失败：临时磁盘空间不足，请清理磁盘后重试。', { cause: error })
    if (code === 'EEXIST') throw new Error('LF 临时文件已存在，未覆盖原有文件，请重新加载。', { cause: error })
    throw new Error('LF 解压失败，文件可能损坏或临时目录无法读写，请重新导出或检查磁盘空间。', { cause: error })
  }
}
