import { expect, it } from 'vitest'
import { defaultTimeParameters } from '../src/shared/timeEstimate'
import { cleanTimeProfiles, createTimeProfile, maxTimeProfiles, saveTimeProfile } from '../src/shared/timeProfiles'

it('restores legacy parameters with a neutral calibration and discards malformed profiles', () => {
  const { calibrationFactor: _, ...legacy } = defaultTimeParameters
  const raw = [
    { id: 'old', name: '  设备 A  ', parameters: legacy },
    { id: 'old', name: 'duplicate', parameters: legacy },
    { id: 'broken', name: 'broken', parameters: { ...legacy, workSpeed: 0 } },
    { id: 'factor', name: 'bad calibration', parameters: { ...legacy, calibrationFactor: Infinity } },
    null,
  ]
  expect(cleanTimeProfiles(raw)).toEqual([
    { id: 'old', name: '设备 A', parameters: { ...legacy, calibrationFactor: 1 }, updatedAt: 0 },
  ])
})

it('adds and replaces named parameter copies without mutating existing profiles', () => {
  const input = { ...defaultTimeParameters, copies: 3, calibrationFactor: 1.25 }
  const first = createTimeProfile(' A ', input, 'a', 100)
  input.workSpeed = 999
  expect(first.parameters.workSpeed).toBe(defaultTimeParameters.workSpeed)
  const profiles = saveTimeProfile([], first)
  const updated = saveTimeProfile(profiles, createTimeProfile('Renamed', { ...first.parameters, rapidSpeed: 300 }, 'a', 200))
  expect(updated).toHaveLength(1)
  expect(updated[0]).toMatchObject({ id: 'a', name: 'Renamed', updatedAt: 200, parameters: { rapidSpeed: 300, calibrationFactor: 1.25 } })
  expect(profiles[0].name).toBe('A')
  expect(profiles[0].parameters.rapidSpeed).toBe(defaultTimeParameters.rapidSpeed)
})

it('bounds configuration count, accepts updates at capacity and rejects additional profiles', () => {
  const list = Array.from({ length: maxTimeProfiles + 5 }, (_, i) => createTimeProfile('Profile ' + i, defaultTimeParameters, 'id-' + i, i))
  const cleaned = cleanTimeProfiles(list)
  expect(cleaned).toHaveLength(maxTimeProfiles)
  expect(() => saveTimeProfile(cleaned, createTimeProfile('New', defaultTimeParameters, 'new'))).toThrow('最多保存')
  expect(saveTimeProfile(cleaned, { ...cleaned[0], name: 'Updated' })[0].name).toBe('Updated')
})

it('rejects empty names and invalid parameters without generating a usable configuration', () => {
  expect(() => createTimeProfile(' ', defaultTimeParameters)).toThrow()
  expect(() => createTimeProfile('bad', { ...defaultTimeParameters, copies: 0 })).toThrow()
  expect(cleanTimeProfiles('not a list')).toEqual([])
})
