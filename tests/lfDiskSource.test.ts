import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { strToU8, zipSync } from 'three/addons/libs/fflate.module.js'
import { SourceFiles } from '../src/main/sourceFiles'
import { loadGcodeFile, readSourcePage } from '../src/shared/gcodeFile'
import type { FileProgress } from '../src/shared/desktop'

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'tracefield-lf-disk-test-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const sources = new SourceFiles(root)
  await sources.initialize()
  cleanup.push(() => sources.dispose())
  const directory = (await readdir(root)).find(name => name.startsWith('tracefield-source-'))!
  return { root, sources, directory: join(root, directory), path: join(root, 'job.lf') }
}

const archive = (text: string) => zipSync({ 'print.gcode': strToU8(text) })
const cacheNames = (id: string) => [id, id + '.gcode'].sort()

it('retains the LF identity and exposes only the selected root G-code through bounded ranges', async () => {
  const { sources, directory, path } = await fixture()
  const text = 'G90\r\nG1X12\r\nG1Y34\r\nM2\r\n'
  const bytes = zipSync({
    'assets/print.gcode': strToU8('G1X999'),
    'PRINT.GCODE': strToU8(text),
    'bounds.gcode': strToU8('G1X500'),
    'preview.jpeg': new Uint8Array(128),
  })
  await writeFile(path, bytes)
  const progress: FileProgress[] = []
  const file = await sources.prepare(1, path, 17, value => progress.push(value))
  const extracted = file.extractedSource!
  expect(file).toMatchObject({ name: 'job.lf', size: bytes.length, snapshot: true })
  expect(extracted).toMatchObject({ name: 'print.gcode', size: strToU8(text).length, snapshot: true })
  expect(extracted.url).toBe(`viewer-file://${file.id}/print.gcode`)
  expect(extracted.sourceKey).toBe(file.sourceKey)
  expect(sources.original(1, file.id!)).toBe(path)
  expect(() => sources.original(2, file.id!)).toThrow()
  expect(new Uint8Array(await (await sources.read(new Request(file.url))).arrayBuffer())).toEqual(bytes)
  expect(await (await sources.read(new Request(extracted.url + '?start=0&end=5'))).text()).toBe(text.slice(0, 5))
  expect(await (await sources.read(new Request(extracted.url + '?start=5&end=' + extracted.size))).text()).toBe(text.slice(5))
  expect((await sources.read(new Request(extracted.url + '?start=-1'))).status).toBe(416)
  expect((await sources.read(new Request(extracted.url + '?end=' + (extracted.size + 1)))).status).toBe(416)
  expect((await sources.read(new Request(file.url + 'bounds.gcode'))).status).toBe(404)
  const extraction = progress.filter(value => value.phase === 'extract')
  expect(extraction[0]).toMatchObject({ request: 17, name: 'job.lf', loaded: 0, total: extracted.size })
  expect(extraction.at(-1)).toMatchObject({ loaded: extracted.size, total: extracted.size })
  expect(extraction.every((value, index) => value.loaded <= value.total && (!index || value.loaded >= extraction[index - 1].loaded))).toBe(true)
  expect((await readdir(directory)).sort()).toEqual(cacheNames(file.id!))
})

it('uses the extracted disk source for paged code and detail parsing with restored coordinates', async () => {
  const { sources, path } = await fixture()
  await writeFile(path, archive('G91\nG1X1\nG1Y2\nG1Z3\nM2\n'))
  const file = await sources.prepare(1, path, 1, () => {})
  vi.stubGlobal('fetch', (input: string | URL | Request) => sources.read(input instanceof Request ? input : new Request(input)))
  const source = file.extractedSource!
  const full = await loadGcodeFile(source)
  expect(full.path.issue).toBeNull()
  expect(full.path.end).toEqual([1, 2, 3])
  const page = await readSourcePage(source, full.sourceIndex, 2)
  expect(page.lines.slice(0, 5)).toEqual(['G91', 'G1X1', 'G1Y2', 'G1Z3', 'M2'])
  const detail = await loadGcodeFile(source, full.sourceIndex, { first: 3, last: 4 })
  expect(detail.loadedRange).toEqual({ first: 3, last: 4 })
  expect(detail.path.issue).toBeNull()
  expect([...detail.path.positions]).toEqual([1, 0, 0, 1, 2, 0, 1, 2, 0, 1, 2, 3])
  expect(detail.path.end).toEqual([1, 2, 3])
})

it('keeps both snapshots stable after overwrite and replaces them together on explicit reload', async () => {
  const { sources, directory, path } = await fixture()
  const original = archive('G1X1')
  await writeFile(path, original)
  const first = await sources.prepare(1, path, 1, () => {})
  await writeFile(path, archive('G1X22\nG1Y3'))
  expect(await sources.changes()).toEqual([{ owner: 1, id: first.id, state: 'changed' }])
  expect(await (await sources.read(new Request(first.extractedSource!.url))).text()).toBe('G1X1')
  expect(new Uint8Array(await (await sources.read(new Request(first.url))).arrayBuffer())).toEqual(original)
  const next = await sources.prepare(1, sources.original(1, first.id!), 2, () => {})
  expect(next.id).not.toBe(first.id)
  expect(next.sourceKey).toBe(first.sourceKey)
  expect(await (await sources.read(new Request(next.extractedSource!.url))).text()).toBe('G1X22\nG1Y3')
  expect((await sources.read(new Request(first.url))).status).toBe(404)
  expect((await sources.read(new Request(first.extractedSource!.url))).status).toBe(404)
  await expect.poll(async () => (await readdir(directory)).sort()).toEqual(cacheNames(next.id!))
  await rm(path)
  expect(await sources.changes()).toEqual([{ owner: 1, id: next.id, state: 'missing' }])
  expect(await (await sources.read(new Request(next.extractedSource!.url))).text()).toBe('G1X22\nG1Y3')
  await sources.release(1)
  expect((await sources.read(new Request(next.extractedSource!.url))).status).toBe(404)
  expect(await readdir(directory)).toEqual([])
})

it('cleans a failed or cancelled LF replacement while keeping the last successful source readable', async () => {
  const { sources, directory, path } = await fixture()
  await writeFile(path, archive('G1X1'))
  const first = await sources.prepare(1, path, 1, () => {})
  await writeFile(path, 'not a ZIP')
  await expect(sources.prepare(1, path, 2, () => {})).rejects.toThrow(/LF/)
  expect((await readdir(directory)).sort()).toEqual(cacheNames(first.id!))
  expect(await (await sources.read(new Request(first.extractedSource!.url))).text()).toBe('G1X1')

  // A small compressed archive produces several stream chunks without a huge allocation.
  await writeFile(path, zipSync({ 'print.gcode': Buffer.alloc(8 * 1024 * 1024, 35) }))
  let cancelled = false
  await expect(sources.prepare(1, path, 3, value => {
    if (value.phase === 'extract' && value.loaded > 0) { cancelled = true; sources.cancel(1) }
  })).rejects.toMatchObject({ name: 'AbortError' })
  expect(cancelled).toBe(true)
  expect((await readdir(directory)).sort()).toEqual(cacheNames(first.id!))
  expect(await (await sources.read(new Request(first.extractedSource!.url))).text()).toBe('G1X1')
  await writeFile(path, archive('G1X3'))
  const retry = await sources.prepare(1, path, 4, () => {})
  expect(await (await sources.read(new Request(retry.extractedSource!.url))).text()).toBe('G1X3')
  await expect.poll(async () => (await readdir(directory)).sort()).toEqual(cacheNames(retry.id!))
})

it('does not publish a late snapshot when a window is released during extraction', async () => {
  const { sources, directory, path } = await fixture()
  await writeFile(path, archive('G1X1'))
  const first = await sources.prepare(1, path, 1, () => {})
  await writeFile(path, zipSync({ 'print.gcode': Buffer.alloc(8 * 1024 * 1024, 35) }))
  let release: Promise<void> | undefined
  const preparing = sources.prepare(1, path, 2, value => {
    if (value.phase === 'extract' && value.loaded > 0 && !release) release = sources.release(1)
  })
  await expect(preparing).rejects.toMatchObject({ name: 'AbortError' })
  expect(release).toBeDefined()
  await release
  expect((await sources.read(new Request(first.url))).status).toBe(404)
  expect((await sources.read(new Request(first.extractedSource!.url))).status).toBe(404)
  expect(() => sources.original(1, first.id!)).toThrow()
  expect(await readdir(directory)).toEqual([])
})

it('disposes successful LF sources and rejects their original and extracted URLs', async () => {
  const { sources, directory, path } = await fixture()
  await writeFile(path, archive('G1X1'))
  const first = await sources.prepare(1, path, 1, () => {})
  await sources.dispose()
  expect((await sources.read(new Request(first.url))).status).toBe(404)
  expect((await sources.read(new Request(first.extractedSource!.url))).status).toBe(404)
  await expect(readdir(directory)).rejects.toMatchObject({ code: 'ENOENT' })
})
