import { expect, it } from 'vitest'
import { zipSync, strToU8 } from 'three/addons/libs/fflate.module.js'
import { extractLfGcode, maxLfGcodeBytes } from '../src/shared/lfFile'
import { loadGcodeFile, readSourcePage } from '../src/shared/gcodeFile'
import { pathLength } from '../src/shared/gcodeTimeline'
import { SourceFiles } from '../src/main/sourceFiles'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const archive = (entries: Record<string, Uint8Array>) => new Blob([zipSync(entries).slice().buffer])

it('extracts only root print.gcode and uses its lines for playback and detail loading', async () => {
  const text = 'G91\nM98L3\nG1X1\nM99\nG1Y2'
  const file = await extractLfGcode(archive({
    'print.gcode': strToU8(text), 'bounds.gcode': strToU8('G1X999'),
    'manifest.json': strToU8('{broken'), 'preview.jpeg': new Uint8Array(100),
  }))
  expect(file.name).toBe('print.gcode')
  expect(await file.text()).toBe(text)
  const full = await loadGcodeFile(file)
  expect(full.path.end).toEqual([3, 2, 0])
  expect(pathLength(full.path)).toBe(5)
  const page = await readSourcePage(file, full.sourceIndex, 0)
  expect(page.lines[1]).toBe('M98L3')
  const detail = await loadGcodeFile(file, full.sourceIndex, { first: 5, last: 5 })
  expect([...detail.path.positions]).toEqual([3, 0, 0, 3, 2, 0])
})

it('rejects missing, ambiguous, empty, oversized and invalid archives with readable errors', async () => {
  await expect(extractLfGcode(archive({ 'folder/print.gcode': strToU8('G1X1') }))).rejects.toThrow('未找到')
  await expect(extractLfGcode(archive({ 'print.gcode': strToU8('G1X1'), 'PRINT.GCODE': strToU8('G1X2') }))).rejects.toThrow('多个')
  await expect(extractLfGcode(archive({ 'print.gcode': new Uint8Array() }))).rejects.toThrow('须非空')
  await expect(extractLfGcode(new Blob(['not a ZIP']))).rejects.toThrow('ZIP')
  const bytes = zipSync({ 'print.gcode': strToU8('G1X1') })
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0; i <= bytes.length - 46; i++) if (view.getUint32(i, true) === 0x02014b50) {
    view.setUint32(i + 24, maxLfGcodeBytes + 1, true); break
  }
  await expect(extractLfGcode(new Blob([bytes.slice().buffer]))).rejects.toThrow('2 GiB')
})

it('keeps standalone browser extraction bounded and directs large sources to desktop disk caching', async () => {
  const bytes = zipSync({ 'print.gcode': strToU8('G1X1') })
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0; i <= bytes.length - 46; i++) if (view.getUint32(i, true) === 0x02014b50) {
    view.setUint32(i + 24, 300 * 1024 * 1024, true); break
  }
  await expect(extractLfGcode(new Blob([bytes.slice().buffer]))).rejects.toThrow('桌面版')
})

it('retains LF originals for reload and change detection while snapshots remain consistent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tracefield-lf-'))
  const sources = new SourceFiles(root)
  try {
    await sources.initialize()
    const path = join(root, 'job.lf')
    await writeFile(path, zipSync({ 'print.gcode': strToU8('G1X1') }))
    const first = await sources.prepare(1, path, 1, () => {})
    expect(sources.original(1, first.id!)).toBe(path)
    const original = await (await sources.read(new Request(first.url))).arrayBuffer()
    expect(await (await extractLfGcode(new Blob([original]))).text()).toBe('G1X1')
    await writeFile(path, zipSync({ 'print.gcode': strToU8('G1X22') }))
    expect((await sources.changes())[0].state).toBe('changed')
    const next = await sources.prepare(1, path, 2, () => {})
    const updated = await (await sources.read(new Request(next.url))).arrayBuffer()
    expect(await (await extractLfGcode(new Blob([updated]))).text()).toBe('G1X22')
  } finally { await sources.dispose(); await rm(root, { recursive: true, force: true }) }
})

it.skipIf(!process.env.LDS_LF_SAMPLE)('opens the supplied real LF through a disk-backed source and reads pages without a full memory copy', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tracefield-real-lf-'))
  const sources = new SourceFiles(root)
  try {
    await sources.initialize()
    const file = await sources.prepare(1, process.env.LDS_LF_SAMPLE!, 1, () => {})
    expect(file.extractedSource?.size).toBeGreaterThan(0)
    const content = file.extractedSource!
    const head = await sources.read(new Request(content.url + '?start=0&end=' + Math.min(content.size, 4096)))
    expect(head.status).toBe(200)
    expect((await head.text()).length).toBeGreaterThan(0)
    const tail = await sources.read(new Request(content.url + '?start=' + Math.max(0, content.size - 4096) + '&end=' + content.size))
    expect(tail.status).toBe(200)
    expect((await tail.arrayBuffer()).byteLength).toBe(Math.min(content.size, 4096))
  } finally { await sources.dispose(); await rm(root, { recursive: true, force: true }) }
})
