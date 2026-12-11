import { expect, it, vi } from 'vitest'
import { readFileBytes } from '../src/shared/files'
import { loadGcodeFile, readSourcePage } from '../src/shared/gcodeFile'
import { maxSourceSnapshotBytes, snapshotGcodeSource, SourcePageReader } from '../src/shared/sourceReader'

async function fixture(count = 7000) {
  const file = new File([Array.from({ length: count }, (_, row) => row === 1000 ? '' : `; line ${row + 1}`).join('\r\n')], 'source.gcode')
  return { file, index: (await loadGcodeFile(file)).sourceIndex }
}

it('freezes the bytes used by parsing, source viewing and searching before the original changes', async () => {
  let contents = 'G90\nG1X10'
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => new TextEncoder().encode(contents).buffer })))
  try {
    const source = await snapshotGcodeSource({ name: 'print.gcode', size: contents.length, url: 'viewer-file://test/' })
    const parsed = await loadGcodeFile(source)
    contents = 'G90\nG1X99'
    expect((await readSourcePage(source, parsed.sourceIndex, 1)).lines).toEqual(['G90', 'G1X10'])
    expect(parsed.path.end).toEqual([10, 0, 0])
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps large sources lazy and stops a cancelled snapshot before opening it', async () => {
  const file = { name: 'large.gcode', size: maxSourceSnapshotBytes + 1, url: 'viewer-file://large/' }
  vi.stubGlobal('fetch', vi.fn())
  try {
    expect(await snapshotGcodeSource(file)).toBe(file)
    expect(fetch).not.toHaveBeenCalled()
    const controller = new AbortController()
    controller.abort()
    await expect(snapshotGcodeSource(new File(['G1X1'], 'small.gcode'), controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  } finally {
    vi.unstubAllGlobals()
  }
})

it('shares pending reads and retains both sides of a source page boundary', async () => {
  const { file, index } = await fixture()
  const slice = vi.spyOn(file, 'slice')
  const reader = new SourcePageReader(file, index)
  const first = reader.read(990, 60)
  expect(reader.read(1010, 60)).toBe(first)
  await first
  await reader.read(2200, 60)
  expect(reader.text(1000)).toBe('') // A genuine empty line is different from missing source.
  expect(reader.text(1001)).toBe('; line 1002')
  expect(reader.text(1024)).toBe('; line 1025')
  await reader.read(990, 60)
  expect(slice).toHaveBeenCalledTimes(2)
  expect(reader.text(6000)).toBeUndefined()
})

it('retries a failed page and keeps cached source while a later read fails', async () => {
  const { file, index } = await fixture()
  const reader = new SourcePageReader(file, index)
  await reader.read(0)
  const slice = vi.spyOn(file, 'slice').mockImplementationOnce(() => {
    throw new DOMException('File changed', 'NotReadableError')
  })
  await expect(reader.read(2200)).rejects.toThrow('可能已被覆盖')
  expect(reader.text(1)).toBe('; line 2')
  expect(reader.text(2200)).toBeUndefined()
  await reader.read(2200)
  expect(reader.text(2200)).toBe('; line 2201')
  expect(slice).toHaveBeenCalledTimes(2)
})

it('bounds cache memory and page count instead of retaining an entire large source', async () => {
  const { file, index } = await fixture()
  const reader = new SourcePageReader(file, index, 200_000, 1)
  await reader.read(0)
  await reader.read(2200)
  expect(reader.text(0)).toBeUndefined()
  expect(reader.text(2200)).toBe('; line 2201')
  const tooSmall = new SourcePageReader(file, index, 10)
  expect((await tooSmall.read(0)).lines[0]).toBe('; line 1')
  expect(tooSmall.text(0)).toBeUndefined()
})

it('rejects truncated source and explains a changed disk file without hiding the reason', async () => {
  const { file, index } = await fixture()
  await expect(readSourcePage(file.slice(0, 12), index, 0)).rejects.toThrow('行号不一致')
  await expect(readSourcePage(file, index, index.lineCount)).rejects.toThrow('行号超出')
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 409 }))
  try {
    await expect(readFileBytes({ name: 'changed.gcode', size: 10, url: 'viewer-file://changed/' })).rejects.toThrow('原文件已被修改')
  } finally {
    vi.unstubAllGlobals()
  }
})
