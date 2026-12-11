import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { SettingsStore } from '../src/main/settings'
import { SourceFiles } from '../src/main/sourceFiles'

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'tracefield-services-test-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const sources = new SourceFiles(root)
  await sources.initialize()
  cleanup.push(() => sources.dispose())
  return { root, sources }
}
it('keeps large on-disk snapshots consistent after overwrite, reports changes and reloads explicitly', async () => {
  const { root, sources } = await fixture()
  const path = join(root, 'source.gcode')
  const bytes = Buffer.alloc(34 * 1024 * 1024, 32)
  bytes.write('G90\nG1X10\n')
  await writeFile(path, bytes)
  const progress: number[] = []
  const first = await sources.prepare(1, path, 7, p => progress.push(p.loaded))
  expect(progress.at(-1)).toBe(bytes.length)
  expect(sources.original(1, first.id!)).toBe(path)
  expect(() => sources.original(2, first.id!)).toThrow()
  await writeFile(path, 'G90\nG1X99\n')
  expect(await sources.changes()).toEqual([{ owner: 1, id: first.id, state: 'changed' }])
  expect(await sources.changes()).toEqual([])
  expect(await (await sources.read(new Request(first.url + '?start=0&end=10'))).text()).toBe('G90\nG1X10\n')
  const next = await sources.prepare(1, path, 8, () => {})
  expect(next.sourceKey).toBe(first.sourceKey)
  expect(next.sourceKey).toHaveLength(64)
  expect(await (await sources.read(new Request(next.url))).text()).toBe('G90\nG1X99\n')
  expect((await sources.read(new Request(first.url))).status).toBe(404)
  await rm(path)
  expect(await sources.changes()).toEqual([{ owner: 1, id: next.id, state: 'missing' }])
  expect(await (await sources.read(new Request(next.url))).text()).toContain('X99')
  expect((await sources.read(new Request(next.url + '?start=-1'))).status).toBe(416)
})
it('cancels a replacement snapshot without losing the last successful one or leaking partial copies', async () => {
  const { root, sources } = await fixture()
  const path = join(root, 'source.gcode')
  await writeFile(path, 'G1X1')
  const first = await sources.prepare(1, path, 0, () => {})
  await writeFile(path, Buffer.alloc(12 * 1024 * 1024, 32))
  await expect(sources.prepare(1, path, 1, p => { if (p.loaded) sources.cancel(1) })).rejects.toMatchObject({ name: 'AbortError' })
  expect(await (await sources.read(new Request(first.url))).text()).toBe('G1X1')
  const snapshotDir = (await readdir(root)).find(name => name.startsWith('tracefield-source-'))!
  expect(await readdir(join(root, snapshotDir))).toEqual([first.id])
  await sources.release(1)
  expect(await readdir(join(root, snapshotDir))).toEqual([])
})
it('rejects a source changed during copying and allows a subsequent retry', async () => {
  const { root, sources } = await fixture()
  const path = join(root, 'changing.gcode')
  await writeFile(path, Buffer.alloc(9 * 1024 * 1024, 32))
  let changed: Promise<void> | undefined
  const copying = sources.prepare(1, path, 1, p => { if (!p.loaded) changed = writeFile(path, 'G1X99') })
  await expect(copying).rejects.toThrow(/变化/)
  await changed
  const next = await sources.prepare(1, path, 2, () => {})
  expect(await (await sources.read(new Request(next.url))).text()).toBe('G1X99')
})
it('persists sanitized preferences, latest window bounds and ten deduplicated recent files', async () => {
  const { root } = await fixture()
  const file = join(root, 'settings.json')
  const store = new SettingsStore(file)
  await store.load()
  store.preferences.pointSize = 8
  store.preferences.defaultView = 'orbit'
  store.preferences.showGuides = false
  store.preferences.showInstruction = false
  store.preferences.analysisOpen = true
  store.preferences.timeParameters = { ...store.preferences.timeParameters, pointMs: 0.27, copies: 3 }
  store.preferences.savedViews = [{ id: 'saved', file: 'stable-file', label: '第一层', distance: 20,
    camera: { position: [1,2,3], target: [0,0,0], up: [0,0,1], zoom: 2, span: 100, mode: 'orbit' },
    filter: { kinds: [true,true,true,true,false], first: 1, last: Infinity, minZ: -Infinity, maxZ: Infinity }, hideTravel: true, slice: null }]
  store.window = { x: 20, y: 50, width: 1000, height: 720, maximized: true }
  await Promise.all(Array.from({ length: 12 }, (_, i) => store.remember(join(root, `${i}.gcode`))))
  await store.remember(join(root, '5.gcode'))
  const next = new SettingsStore(file)
  await next.load()
  expect(next.preferences.pointSize).toBe(8)
  expect(next.preferences.defaultView).toBe('orbit')
  expect(next.preferences).toMatchObject({ showGuides: false, showInstruction: false, analysisOpen: true })
  expect(next.preferences.savedViews).toEqual(store.preferences.savedViews)
  expect(next.preferences.timeParameters).toEqual(store.preferences.timeParameters)
  expect(next.window).toEqual(store.window)
  expect(next.recent).toHaveLength(10)
  expect(next.recent[0].name).toBe('5.gcode')
  expect(new Set(next.recent.map(r => r.id)).size).toBe(10)
  await writeFile(file, JSON.stringify({ preferences: { pointSize: 999, speed: '2', pointColor: 'javascript:evil' } }))
  await next.load()
  expect(next.preferences).toMatchObject({ pointSize: 2, speed: 1, pointColor: '#e5b85c' })
  await writeFile(file, '{broken')
  const fallback = new SettingsStore(file)
  await expect(fallback.load()).resolves.toBeUndefined()
  expect(fallback.recent).toEqual([])
  expect(await readFile(file, 'utf8')).toBe('{broken')
})

it.each([0.0001, 0.0002, 0.05, 0.1234, 1.3333, 40])('preserves playback speed %s across settings saves and reloads', async speed => {
  const { root } = await fixture()
  const file = join(root, 'speed-settings.json')
  const first = new SettingsStore(file)
  first.preferences.speed = speed
  await first.save()
  const reloaded = new SettingsStore(file)
  await reloaded.load()
  expect(reloaded.preferences.speed).toBe(speed)
})
