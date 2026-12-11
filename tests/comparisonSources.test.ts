import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { strToU8, zipSync } from 'three/addons/libs/fflate.module.js'
import { SourceFiles } from '../src/main/sourceFiles'

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'tracefield-comparison-sources-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const primary = new SourceFiles(root), comparison = new SourceFiles(root, 'viewer-compare')
  await Promise.all([primary.initialize(), comparison.initialize()])
  cleanup.push(() => primary.dispose(), () => comparison.dispose())
  const pathA = join(root, 'a.gcode'), pathB = join(root, 'b.gcode')
  await Promise.all([writeFile(pathA, 'G90\nG1X11\nM2\n'), writeFile(pathB, 'G90\nG1Y22\nM2\n')])
  const a = await primary.prepare(1, pathA, 1, () => {})
  const b = await comparison.prepare(1, pathB, 2, () => {})
  return { root, primary, comparison, pathA, pathB, a, b }
}
const read = async (sources: SourceFiles, url: string) => (await sources.read(new Request(url))).text()

it('keeps A and B in separate namespaces even when the same window owns both sources', async () => {
  const { primary, comparison, pathA, pathB, a, b } = await fixture()
  expect(a.url).toMatch(/^viewer-file:\/\//)
  expect(b.url).toMatch(/^viewer-compare:\/\//)
  expect(a.id).not.toBe(b.id)
  expect(await read(primary, a.url)).toBe('G90\nG1X11\nM2\n')
  expect(await read(comparison, b.url)).toBe('G90\nG1Y22\nM2\n')
  expect(await read(primary, a.url + '?start=4&end=9')).toBe('G1X11')
  expect((await primary.read(new Request(b.url))).status).toBe(404)
  expect((await comparison.read(new Request(a.url))).status).toBe(404)
  expect(primary.original(1, a.id!)).toBe(pathA)
  expect(comparison.original(1, b.id!)).toBe(pathB)
  expect(() => primary.original(1, b.id!)).toThrow()
  expect(() => comparison.original(1, a.id!)).toThrow()
})

it('replaces B and invalidates its old URL without changing A or its original record', async () => {
  const { primary, comparison, pathA, pathB, a, b } = await fixture()
  await writeFile(pathB, 'G91\nG1Z33\nM2\n')
  const next = await comparison.prepare(1, pathB, 3, () => {})
  expect((await comparison.read(new Request(b.url))).status).toBe(404)
  expect(await read(comparison, next.url)).toBe('G91\nG1Z33\nM2\n')
  expect(await read(primary, a.url)).toBe('G90\nG1X11\nM2\n')
  expect(primary.original(1, a.id!)).toBe(pathA)
  expect(comparison.original(1, next.id!)).toBe(pathB)
  expect(await primary.changes()).toEqual([])
})

it('cancels an in-flight replacement of B while retaining the last B and all of A', async () => {
  const { primary, comparison, pathA, pathB, a, b } = await fixture()
  await writeFile(pathB, Buffer.alloc(12 * 1024 * 1024, 35))
  let cancelled = false
  await expect(comparison.prepare(1, pathB, 3, value => {
    if (value.loaded) { cancelled = true; comparison.cancel(1) }
  })).rejects.toMatchObject({ name: 'AbortError' })
  expect(cancelled).toBe(true)
  expect(await read(primary, a.url)).toBe('G90\nG1X11\nM2\n')
  expect(await read(comparison, b.url)).toBe('G90\nG1Y22\nM2\n')
  expect(primary.original(1, a.id!)).toBe(pathA)
  await comparison.release(1)
  expect((await comparison.read(new Request(b.url))).status).toBe(404)
  expect(await read(primary, a.url)).toBe('G90\nG1X11\nM2\n')
})

it('releases B during copying without publishing a late snapshot or releasing A', async () => {
  const { root, primary, comparison, pathA, pathB, a, b } = await fixture()
  await writeFile(pathB, Buffer.alloc(8 * 1024 * 1024, 35))
  let release: Promise<void> | undefined
  const preparing = comparison.prepare(1, pathB, 3, value => {
    if (value.loaded && !release) release = comparison.release(1)
  })
  await expect(preparing).rejects.toMatchObject({ name: 'AbortError' })
  expect(release).toBeDefined()
  await release
  expect((await comparison.read(new Request(b.url))).status).toBe(404)
  expect(await read(primary, a.url)).toBe('G90\nG1X11\nM2\n')
  expect(primary.original(1, a.id!)).toBe(pathA)
  await Promise.all([primary.dispose(), comparison.dispose()])
  expect((await readdir(root)).filter(name => name.startsWith('tracefield-source-'))).toEqual([])
})

it('routes an LF comparison to its extracted source without touching the main G-code snapshot', async () => {
  const { root, primary, comparison, a } = await fixture()
  const lf = join(root, 'b.lf')
  await writeFile(lf, zipSync({ 'print.gcode': strToU8('G90\nG1Z44\nM2'), 'bounds.gcode': strToU8('G1X999') }))
  const file = await comparison.prepare(1, lf, 3, () => {})
  expect(file.extractedSource!.url).toBe(`viewer-compare://${file.id}/print.gcode`)
  expect(await read(comparison, file.extractedSource!.url)).toBe('G90\nG1Z44\nM2')
  expect((await comparison.read(new Request(file.url + 'bounds.gcode'))).status).toBe(404)
  expect(await read(primary, a.url)).toBe('G90\nG1X11\nM2\n')
  await comparison.dispose()
  expect(await read(primary, a.url)).toBe('G90\nG1X11\nM2\n')
})
