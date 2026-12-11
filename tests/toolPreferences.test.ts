import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { SettingsStore } from '../src/main/settings'
import { cleanPreferences } from '../src/shared/desktop'
import { defaultTimeParameters } from '../src/shared/timeEstimate'
import { createTimeProfile } from '../src/shared/timeProfiles'
import { cleanRecentRanges, rememberRange } from '../src/shared/rangeResume'

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })

it('migrates old settings without losing the current preview and estimate preferences', () => {
  const legacy = { ...defaultTimeParameters, workSpeed: 17, pointMs: 0.27 }
  delete legacy.calibrationFactor
  const p = cleanPreferences({ pointSize: 7, speed: 0.125, defaultView: 'orbit', timeParameters: legacy })
  expect(p).toMatchObject({ pointSize: 7, speed: 0.125, defaultView: 'orbit', timeParameters: legacy,
    interactionSensitivity: { rotationSensitivity: 1, zoomSensitivity: 1 }, timeProfiles: [], recentRanges: [] })
  const empty = cleanPreferences(null)
  expect(empty.interactionSensitivity).toEqual({ rotationSensitivity: 1, zoomSensitivity: 1 })
  expect(empty.timeProfiles).toEqual([])
  expect(empty.recentRanges).toEqual([])
})

it('sanitizes new tool fields independently and preserves valid entries', () => {
  const profile = createTimeProfile('MD2 内雕', { ...defaultTimeParameters, calibrationFactor: 1.35 }, 'profile-md2', 100)
  const range = { file: 'version-key', first: 2_000_001, last: 3_000_000, size: 1_000_000, updatedAt: 123 }
  const p = cleanPreferences({ interactionSensitivity: { rotationSensitivity: 0.5, zoomSensitivity: Infinity },
    timeProfiles: [null, { ...profile, id: 'invalid', parameters: { ...profile.parameters, workSpeed: 0 } }, profile],
    recentRanges: [null, range, { ...range, file: 'invalid', first: 0 }] })
  expect(p.interactionSensitivity).toEqual({ rotationSensitivity: 0.5, zoomSensitivity: 1 })
  expect(p.timeProfiles).toEqual([profile])
  expect(p.recentRanges).toEqual([range])
})

it('remembers the newest range per file and keeps only ten recent file versions', () => {
  let ranges = cleanRecentRanges([])
  for (let i = 0; i < 12; i++) ranges = rememberRange(ranges, 'file-' + i, { first: 101, last: 200 }, 100)
  expect(ranges).toHaveLength(10)
  expect(ranges[0].file).toBe('file-2')
  ranges = rememberRange(ranges, 'file-5', { first: 401, last: 500 }, 100)
  expect(ranges).toHaveLength(10)
  expect(ranges.at(-1)).toMatchObject({ file: 'file-5', first: 401, last: 500, size: 100 })
  expect(ranges.filter(item => item.file === 'file-5')).toHaveLength(1)
  // A different file version uses a different key; it must not resume the old bytes.
  expect(ranges.find(item => item.file === 'file-5-new-version')).toBeUndefined()
})

it('rejects corrupt or oversized range entries while retaining bounded safe integer ranges', () => {
  const good = { file: 'file', first: 1, last: 10, size: 10, updatedAt: 1 }
  const bad = [
    { ...good, first: 0 }, { ...good, last: 0 }, { ...good, first: 1.5 },
    { ...good, last: Number.MAX_SAFE_INTEGER + 1 }, { ...good, size: 2_000_001 },
    { ...good, size: 0 }, { ...good, updatedAt: NaN }, { ...good, file: 'x'.repeat(4097) },
  ]
  expect(cleanRecentRanges([...bad, good])).toEqual([good])
  expect(cleanRecentRanges({ recentRanges: [good] })).toEqual([])
})

it('persists sensitivity, multiple calibrated profiles and range restoration across a settings reload', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tracefield-tool-preferences-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'settings.json')
  await writeFile(file, JSON.stringify({ preferences: { pointSize: 5, timeParameters: { ...defaultTimeParameters, workSpeed: 12 } } }))
  const store = new SettingsStore(file)
  await store.load()
  store.preferences.interactionSensitivity = { rotationSensitivity: 0.4, zoomSensitivity: 2.5 }
  store.preferences.timeProfiles = [
    createTimeProfile('机型 A', { ...defaultTimeParameters, workSpeed: 23, calibrationFactor: 1.4 }, 'machine-a', 100),
    createTimeProfile('机型 B', { ...defaultTimeParameters, pointMs: 0.27, calibrationFactor: 0.8 }, 'machine-b', 200),
  ]
  store.preferences.recentRanges = rememberRange([], 'lf-source-version', { first: 4_000_001, last: 5_000_000 }, 1_000_000)
  await store.save(); await store.flush()
  const restored = new SettingsStore(file)
  await restored.load()
  expect(restored.preferences).toEqual(store.preferences)
  expect(restored.preferences.pointSize).toBe(5)
  expect(restored.preferences.timeParameters.workSpeed).toBe(12)
  expect(restored.preferences.timeProfiles[1].parameters.calibrationFactor).toBe(0.8)
  restored.preferences.timeProfiles[0].parameters.workSpeed = 99
  expect(store.preferences.timeProfiles[0].parameters.workSpeed).toBe(23)
})
