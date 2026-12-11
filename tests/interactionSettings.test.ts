import { expect, it } from 'vitest'
import { cleanInteractionSensitivity, defaultInteractionSensitivity, isInteractionSensitivity } from '../src/shared/interactionSettings'

it('keeps valid sensitivity settings and migrates missing or damaged values to defaults', () => {
  expect(cleanInteractionSensitivity({ rotationSensitivity: 0.1, zoomSensitivity: 3 })).toEqual({ rotationSensitivity: 0.1, zoomSensitivity: 3 })
  expect(cleanInteractionSensitivity({ rotationSensitivity: NaN, zoomSensitivity: '2' })).toEqual(defaultInteractionSensitivity)
  expect(cleanInteractionSensitivity(undefined)).toEqual(defaultInteractionSensitivity)
  expect(cleanInteractionSensitivity({ rotationSensitivity: 2 })).toEqual({ rotationSensitivity: 2, zoomSensitivity: 1 })
})

it.each([0, -1, 0.09, 3.01, Infinity, NaN, '1', null])('rejects invalid sensitivity %s', value => {
  expect(isInteractionSensitivity(value)).toBe(false)
})
