import { describe, expect, it } from 'vitest'
import {
  formatPlaybackSpeed, isPlaybackSpeed, maxPlaybackSpeed, minPlaybackSpeed,
  playbackSpeedPresets, sliderFromSpeed, speedFromSlider,
} from '../src/shared/playbackSpeed'

describe('playback speed range and logarithmic controls', () => {
  it('provides exact range endpoints and clamps finite slider overflow', () => {
    expect(minPlaybackSpeed).toBe(0.0001)
    expect(maxPlaybackSpeed).toBe(40)
    expect(speedFromSlider(0)).toBe(minPlaybackSpeed)
    expect(speedFromSlider(1000)).toBe(maxPlaybackSpeed)
    expect(speedFromSlider(-100)).toBe(minPlaybackSpeed)
    expect(speedFromSlider(1500)).toBe(maxPlaybackSpeed)
    expect(sliderFromSpeed(minPlaybackSpeed)).toBe(0)
    expect(sliderFromSpeed(maxPlaybackSpeed)).toBe(1000)
  })

  it('moves monotonically through bounded four-decimal speeds', () => {
    let previous = minPlaybackSpeed
    for (let position = 0; position <= 1000; position++) {
      const speed = speedFromSlider(position)
      expect(isPlaybackSpeed(speed)).toBe(true)
      expect(speed).toBeGreaterThanOrEqual(previous)
      expect(speed).toBe(Number(speed.toFixed(4)))
      previous = speed
    }
    // The midpoint is the geometric mean, so very slow settings have useful travel.
    expect(speedFromSlider(500)).toBeCloseTo(Math.sqrt(minPlaybackSpeed * maxPlaybackSpeed), 4)
  })

  it('round-trips the new presets and every legacy preset', () => {
    const oldSpeeds = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8]
    for (const speed of [...playbackSpeedPresets, ...oldSpeeds]) {
      expect(isPlaybackSpeed(speed)).toBe(true)
      expect(speedFromSlider(sliderFromSpeed(speed))).toBe(speed)
    }
    expect(playbackSpeedPresets[0]).toBe(minPlaybackSpeed)
    expect(playbackSpeedPresets.at(-1)).toBe(maxPlaybackSpeed)
    expect(playbackSpeedPresets).toEqual([...new Set(playbackSpeedPresets)].sort((a, b) => a - b))
  })

  it.each([0.0002, 0.0003, 0.0009, 0.0011, 0.0123, 0.1234, 0.9876, 1.0001, 12.3456, 39.9999])(
    'preserves four-decimal custom value %s when slider positions are not rounded', speed => {
      expect(speedFromSlider(sliderFromSpeed(speed))).toBe(speed)
    },
  )

  it('accepts finite custom speeds but rejects malformed and out-of-range settings', () => {
    for (const speed of [minPlaybackSpeed, 0.1234567, 1.3333, maxPlaybackSpeed]) expect(isPlaybackSpeed(speed)).toBe(true)
    for (const value of [undefined, null, '', '1', '0.0001', true, false, {}, [], NaN, Infinity, -Infinity, 0, -1, 0.00001, 40.0001]) {
      expect(isPlaybackSpeed(value)).toBe(false)
      expect(sliderFromSpeed(value as number)).toBe(sliderFromSpeed(1))
      expect(formatPlaybackSpeed(value as number)).toBe('1×')
    }
  })

  it('maps invalid slider values back to normal playback instead of NaN', () => {
    for (const value of [NaN, Infinity, -Infinity, undefined, null, '500', {}]) {
      expect(speedFromSlider(value as number)).toBe(1)
    }
  })

  it.each([
    [0.0001, '0.0001×'], [0.001, '0.001×'], [0.01, '0.01×'], [0.25, '0.25×'],
    [1, '1×'], [8, '8×'], [40, '40×'], [0.1234567, '0.1235×'], [39.99999, '40×'],
  ] as const)('formats %s as %s without scientific notation or trailing zeroes', (speed, label) => {
    expect(formatPlaybackSpeed(speed)).toBe(label)
  })
})
