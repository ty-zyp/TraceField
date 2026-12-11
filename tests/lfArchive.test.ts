import { mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { strToU8, zipSync } from 'three/addons/libs/fflate.module.js'
import { extractLfToFile } from '../src/main/lfArchive'
import { maxGcodeBytes } from '../src/shared/files'

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })
const zip = (files: Record<string, Uint8Array>, level: 0 | 6 = 6) => Buffer.from(zipSync(files, { level }))
const text = 'G90 G21\nM98L3\nG1X10Y2\nM99\nM2'

async function fixture(bytes: Uint8Array) {
  const root = await mkdtemp(join(tmpdir(), 'tracefield-lf-archive-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const archive = join(root, 'source.lf')
  await writeFile(archive, bytes)
  const source = await open(archive, 'r')
  cleanup.push(() => source.close())
  return { source, target: join(root, 'print.gcode'), root }
}
function central(bytes: Buffer, name = 'print.gcode') {
  const end = bytes.length - 22
  let at = bytes.readUInt32LE(end + 16)
  for (let left = bytes.readUInt16LE(end + 10); left; left--) {
    const length = bytes.readUInt16LE(at + 28)
    if (bytes.toString('utf8', at + 46, at + 46 + length) === name) return at
    at += 46 + length + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32)
  }
  throw new Error('Fixture entry missing')
}

it.each([0, 6] as const)('extracts only print.gcode with compression level %s and leaves source open', async level => {
  const bytes = zip({ 'print.gcode': strToU8(text), 'bounds.gcode': strToU8('G1X999'), 'manifest.json': strToU8('{bad') }, level)
  const { source, target } = await fixture(bytes)
  const progress: [number, number][] = []
  expect(await extractLfToFile(source, target, new AbortController().signal, (loaded, total) => progress.push([loaded, total])))
    .toEqual({ size: Buffer.byteLength(text) })
  expect(await readFile(target, 'utf8')).toBe(text)
  expect((await source.stat()).size).toBe(bytes.length)
  expect(progress[0]).toEqual([0, Buffer.byteLength(text)])
  expect(progress.at(-1)).toEqual([Buffer.byteLength(text), Buffer.byteLength(text)])
})

it('accepts an uppercase root filename but rejects non-root and duplicate candidates', async () => {
  const upper = await fixture(zip({ 'PRINT.GCODE': strToU8(text) }))
  await extractLfToFile(upper.source, upper.target, new AbortController().signal, () => {})
  expect(await readFile(upper.target, 'utf8')).toBe(text)
  for (const [files, reason] of [
    [{ 'folder/print.gcode': strToU8(text) }, '未找到'],
    [{ 'print.gcode': strToU8(text), 'PRINT.GCODE': strToU8(text) }, '多个'],
    [{ 'print.gcode': new Uint8Array() }, '须非空'],
  ] as const) {
    const { source, target } = await fixture(zip(files))
    await expect(extractLfToFile(source, target, new AbortController().signal, () => {})).rejects.toThrow(reason)
    await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

it('reads a bounded directory and only streams the selected entry, skipping a large unused asset', async () => {
  const bytes = zip({ 'unneeded.bin': new Uint8Array(2 * 1024 * 1024), 'print.gcode': strToU8(text) }, 0)
  const { source, target } = await fixture(bytes)
  const reads = vi.spyOn(source, 'read')
  const streams = vi.spyOn(source, 'createReadStream')
  await extractLfToFile(source, target, new AbortController().signal, () => {})
  const rangeReads = reads.mock.calls as unknown as unknown[][] // FileHandle.read has both positional and options overloads.
  expect(rangeReads.every(call => typeof call[2] === 'number' && call[2] <= 65_557)).toBe(true)
  expect(streams).toHaveBeenCalledTimes(1)
  const options = streams.mock.calls[0][0]!
  expect(Number(options.end) - Number(options.start) + 1).toBe(Buffer.byteLength(text))
  expect(options.autoClose).toBe(false)
  expect(await readFile(target, 'utf8')).toBe(text)
})

it('rejects an oversized declared expansion before creating the destination', async () => {
  const bytes = zip({ 'print.gcode': strToU8(text) })
  bytes.writeUInt32LE(maxGcodeBytes + 1, central(bytes) + 24)
  const { source, target } = await fixture(bytes)
  await expect(extractLfToFile(source, target, new AbortController().signal, () => {})).rejects.toThrow('解压后不超过')
  await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('enforces the actual expansion when a deflate entry lies about its size', async () => {
  const bytes = zip({ 'print.gcode': new Uint8Array(256 * 1024).fill(65) })
  const at = central(bytes)
  const local = bytes.readUInt32LE(at + 42)
  bytes.writeUInt32LE(32, at + 24)
  bytes.writeUInt32LE(32, local + 22)
  const { source, target } = await fixture(bytes)
  await expect(extractLfToFile(source, target, new AbortController().signal, () => {})).rejects.toThrow('实际解压大小超出')
  expect((await stat(target)).size).toBeLessThanOrEqual(32)
  await rm(target)
  expect((await source.stat()).size).toBe(bytes.length)
})

it.each(['crc', 'payload', 'length'] as const)('rejects corrupted %s data and closes output resources', async corruption => {
  const bytes = zip({ 'print.gcode': strToU8(text) }, 0)
  const at = central(bytes)
  const local = bytes.readUInt32LE(at + 42)
  if (corruption === 'crc') {
    bytes.writeUInt32LE(123, at + 16)
    bytes.writeUInt32LE(123, local + 14)
  } else if (corruption === 'payload') bytes[local + 30 + bytes.readUInt16LE(local + 26)] ^= 1
  else {
    bytes.writeUInt16LE(8, at + 8) // A data descriptor permits sizes omitted in the local header.
    bytes.writeUInt16LE(8, local + 6)
    bytes.writeUInt32LE(Buffer.byteLength(text) + 1, at + 24)
  }
  const { source, target } = await fixture(bytes)
  await expect(extractLfToFile(source, target, new AbortController().signal, () => {})).rejects.toThrow(/校验失败|ZIP/)
  await rm(target, { force: true })
  expect((await source.stat()).size).toBe(bytes.length)
})

it.each(['encrypted', 'method', 'zip64', 'multidisk', 'offset', 'truncated'] as const)('rejects %s archives before creating output', async kind => {
  let bytes = zip({ 'print.gcode': strToU8(text) })
  const at = central(bytes)
  if (kind === 'encrypted') bytes.writeUInt16LE(1, at + 8)
  if (kind === 'method') bytes.writeUInt16LE(99, at + 10)
  if (kind === 'zip64') bytes.writeUInt32LE(0xffffffff, at + 24)
  if (kind === 'multidisk') bytes.writeUInt16LE(1, bytes.length - 22 + 4)
  if (kind === 'offset') bytes.writeUInt32LE(bytes.length, at + 42)
  if (kind === 'truncated') bytes = bytes.subarray(0, bytes.length - 5)
  const { source, target } = await fixture(bytes)
  await expect(extractLfToFile(source, target, new AbortController().signal, () => {})).rejects.toThrow(/加密|压缩方法|ZIP64|多卷|ZIP/)
  await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects incomplete deflate input even when the archive directory itself remains valid', async () => {
  const original = zip({ 'print.gcode': strToU8(text.repeat(1000)) })
  const at = central(original)
  const compressed = original.readUInt32LE(at + 20)
  const local = original.readUInt32LE(at + 42)
  original.writeUInt32LE(compressed - 1, at + 20)
  original.writeUInt32LE(compressed - 1, local + 18)
  const { source, target } = await fixture(original)
  await expect(extractLfToFile(source, target, new AbortController().signal, () => {})).rejects.toThrow('LF ')
  await rm(target, { force: true })
})

it('rejects trailing bytes inside a deflate entry instead of silently accepting them', async () => {
  const original = zip({ 'print.gcode': strToU8(text) })
  const at = central(original)
  const compressed = original.readUInt32LE(at + 20)
  const bytes = Buffer.concat([original.subarray(0, at), Buffer.from('extra'), original.subarray(at)])
  bytes.writeUInt32LE(compressed + 5, at + 5 + 20)
  bytes.writeUInt32LE(compressed + 5, 18)
  bytes.writeUInt32LE(at + 5, bytes.length - 22 + 16)
  const { source, target } = await fixture(bytes)
  await expect(extractLfToFile(source, target, new AbortController().signal, () => {})).rejects.toThrow('ZIP')
  await rm(target, { force: true })
})

it('accepts ZIP data descriptors while still checking final size and CRC from the directory', async () => {
  const original = zip({ 'print.gcode': strToU8(text) })
  const at = central(original)
  const descriptor = Buffer.alloc(16)
  descriptor.writeUInt32LE(0x08074b50)
  original.copy(descriptor, 4, at + 16, at + 28)
  const bytes = Buffer.concat([original.subarray(0, at), descriptor, original.subarray(at)])
  bytes.writeUInt16LE(8, 6)
  bytes.fill(0, 14, 26)
  bytes.writeUInt16LE(8, at + 16 + 8)
  bytes.writeUInt32LE(at + 16, bytes.length - 22 + 16)
  const { source, target } = await fixture(bytes)
  await extractLfToFile(source, target, new AbortController().signal, () => {})
  expect(await readFile(target, 'utf8')).toBe(text)
})

it('handles maximum-length ZIP comments without missing a ZIP64 locator before the tail buffer', async () => {
  const original = zip({ 'print.gcode': strToU8(text) })
  const end = original.length - 22
  const locator = Buffer.alloc(20)
  locator.writeUInt32LE(0x07064b50)
  const bytes = Buffer.concat([original.subarray(0, end), locator, original.subarray(end), Buffer.alloc(65_535, 65)])
  bytes.writeUInt16LE(65_535, end + 20 + 20)
  const { source, target } = await fixture(bytes)
  await expect(extractLfToFile(source, target, new AbortController().signal, () => {})).rejects.toThrow('ZIP64')
  await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('does not overwrite an existing destination', async () => {
  const { source, target } = await fixture(zip({ 'print.gcode': strToU8(text) }))
  await writeFile(target, 'keep')
  await expect(extractLfToFile(source, target, new AbortController().signal, () => {})).rejects.toThrow('未覆盖')
  expect(await readFile(target, 'utf8')).toBe('keep')
})

it('supports pre-cancel and cancellation during decompression without closing the caller source', async () => {
  const { source, target } = await fixture(zip({ 'print.gcode': new Uint8Array(3 * 1024 * 1024).fill(65) }))
  const before = new AbortController()
  before.abort()
  await expect(extractLfToFile(source, target, before.signal, () => {})).rejects.toMatchObject({ name: 'AbortError' })
  await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
  const during = new AbortController()
  await expect(extractLfToFile(source, target, during.signal, loaded => { if (loaded) during.abort() }))
    .rejects.toMatchObject({ name: 'AbortError' })
  await rm(target, { force: true })
  expect((await source.stat()).size).toBeGreaterThan(0)
})
