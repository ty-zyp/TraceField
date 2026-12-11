import { expect, it } from 'vitest'
import { parseGcode } from '../src/shared/gcode'
import { calibrationFromMeasurement, defaultTimeParameters as defaults, estimateTime, validTimeParameters } from '../src/shared/timeEstimate'

it('uses physical distance, G0 rapid speed, program F and explicit fallback', async () => {
  const path = parseGcode('G21\nG90\nG0X100\nG1X200F600\nG1X300F0\nM2')
  const result = await estimateTime(path, { ...defaults, workSpeed: 20, rapidSpeed: 100 })
  expect(result.moving).toBeCloseTo(16)
  expect(result.missing).toBe(1)
  expect(result.instructions).toBe(3)
})
it('interprets F units explicitly and limits coordinated Z speed', async () => {
  const path = parseGcode('G1X30Z40F10')
  expect((await estimateTime(path, { ...defaults, feedUnit: 'second', zSpeed: 100 })).moving).toBeCloseTo(5)
  expect((await estimateTime(path, { ...defaults, feedMode: 'manual', workSpeed: 100, zSpeed: 2 })).moving).toBeCloseTo(20)
})
it('treats an arc as one accelerated source motion, not many tessellation stops', async () => {
  const path = parseGcode('G0X10\nG3X0Y10I-10J0F600')
  const result = await estimateTime(path, { ...defaults, acceleration: 1000 })
  expect(result.instructions).toBe(2)
  expect(result.moving).toBeLessThan(2)
  expect(result.moving).toBeGreaterThan(result.constant)
})
it('counts compressed repetitions without expanding them and applies copies separately', async () => {
  const path = parseGcode('G91\nM98L1000000\nG1X10F600\nM99\nM2')
  const result = await estimateTime(path, { ...defaults, copies: 2, instructionMs: 1, extraSeconds: 10 })
  expect(result.instructions).toBe(1000000)
  expect(result.moving).toBeCloseTo(1000000)
  expect(result.seconds).toBeCloseTo(2002020)
})
it('rejects invalid parameters and aborted calculations', async () => {
  const path = parseGcode('G1X1')
  await expect(estimateTime(path, { ...defaults, workSpeed: 0 })).rejects.toThrow()
  const controller = new AbortController(); controller.abort()
  await expect(estimateTime(path, defaults, controller.signal)).rejects.toThrow()
})
it('counts zero-distance pulses and adds their dwell even without physical travel', async () => {
  const path = parseGcode('G25X0Y0S500\nG25X0Y0\nM2')
  const result = await estimateTime(path, { ...defaults, pointMs: 200, instructionMs: 100, copies: 3 })
  expect(result.points).toBe(2)
  expect(result.moving).toBe(0)
  expect(result.point).toBeCloseTo(0.4)
  expect(result.seconds).toBeCloseTo(1.8)
})
it('uses rapid and Z limits for a G0 layer change even when its feed is slow', async () => {
  const path = parseGcode('G0Z10F1\nG25X0Y0')
  const result = await estimateTime(path, { ...defaults, zSpeed: 5 })
  expect(result.moving).toBeCloseTo(2)
})

it('keeps raw totals and applies one calibration factor after copies', async () => {
  const path = parseGcode('G1X60F60')
  const first = await estimateTime(path, { ...defaults, copies: 2, calibrationFactor: 1.5 })
  expect(first.rawSeconds).toBeCloseTo(120)
  expect(first.seconds).toBeCloseTo(180)
  expect(first.moving).toBeCloseTo(60)
  const nextFactor = calibrationFromMeasurement(first.rawSeconds, 240)
  expect(nextFactor).toBe(2)
  const calibratedAgain = await estimateTime(path, { ...defaults, copies: 2, calibrationFactor: nextFactor! })
  expect(calibratedAgain.rawSeconds).toBeCloseTo(120)
  expect(calibratedAgain.seconds).toBeCloseTo(240)
})

it('accepts old settings without a calibration factor as neutral and rejects nonphysical factors', async () => {
  const { calibrationFactor: _, ...legacy } = defaults
  expect(validTimeParameters(legacy)).toBe(true)
  const value = await estimateTime(parseGcode('G1X60F60'), legacy)
  expect(value.rawSeconds).toBe(value.seconds)
  for (const factor of [0, -1, 0.099, 10.001, Infinity, NaN]) {
    expect(validTimeParameters({ ...defaults, calibrationFactor: factor })).toBe(false)
  }
})

it('rejects empty measurements and scale errors when calculating a calibration', () => {
  expect(calibrationFromMeasurement(120, 60)).toBe(0.5)
  expect(calibrationFromMeasurement(0, 10)).toBeNull()
  expect(calibrationFromMeasurement(10, 0)).toBeNull()
  expect(calibrationFromMeasurement(Infinity, 10)).toBeNull()
  expect(calibrationFromMeasurement(10, 1000)).toBeNull()
})
