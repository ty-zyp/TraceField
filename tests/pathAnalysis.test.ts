import { expect, it } from 'vitest'
import { parseGcode, locate } from '../src/shared/gcode'
import { defaultPathFilter, filterEntries, findAnomalies, iterationDistance, niceScale } from '../src/shared/pathAnalysis'

it('retains modal feed and motion values through units, invalid blocks, arcs and repeated passes', () => {
  expect([...parseGcode('G1X1\nG1X2F0').feeds]).toEqual([-1, 0])
  const path = parseGcode('G20\nG91\nG1X1F2\nG92F999\nM98L3\nG1X1\nM99\nG21\nG0Y1F60')
  expect([...path.feeds]).toEqual([50.79999923706055, 50.79999923706055, 60])
  expect([...path.motions]).toEqual([1, 1, 0])
  const start = iterationDistance(path, 0, 3)!
  expect(locate(path, start + 1)?.position[0]).toBeCloseTo(77.2)
  expect(iterationDistance(path, 0, 4)).toBeNull()
})
it('filters display entries independently by type, original source line and intersecting Z range', () => {
  const path = parseGcode('M3S100\nG0X1\nG1X2\nM5\nG1X3\nG0Z10')
  const filter = defaultPathFilter()
  filter.kinds[0] = false
  expect([...filterEntries(path, filter)]).toEqual([0,0,1,1,1,1,0,0])
  filter.first = 5; filter.last = 5
  expect([...filterEntries(path, filter)]).toEqual([0,0,0,0,1,1,0,0])
  filter.minZ = 1
  expect([...filterEntries(path, filter)]).toEqual(new Array(8).fill(0))
})
it('counts only out-of-range repeated Z passes and locates their first actual occurrence', () => {
  const path = parseGcode('G91\nG1F10\nM98L1000000\nG1Z1\nM99')
  const findings = findAnomalies(path, 10, 10, 0, 10)
  expect(findings).toEqual([{ reason:'Z 超出检查范围', count:999990, line:4, distance:11 }])
  expect(locate(path, findings[0].distance)?.position[2]).toBe(11)
})
it('produces readable projected ruler steps at very small and very large zoom', () => {
  for (const units of [0.00001, 0.01, 1, 12345]) {
    const scale = niceScale(units)
    expect(scale.pixels).toBeGreaterThanOrEqual(20)
    expect(scale.pixels).toBeLessThanOrEqual(100)
    expect(scale.length / units).toBe(scale.pixels)
  }
})

it('filters and checks discrete pulses by their actual point height, not the preceding position', () => {
  const path = parseGcode('G25X1Z100\nG25X2Z5')
  const filter = defaultPathFilter(); filter.minZ = 0; filter.maxZ = 10
  expect([...filterEntries(path, filter)]).toEqual([0,0,1,1])
  expect(findAnomalies(path, 1000, 1000, 0, 10)).toEqual([
    { reason:'Z 超出检查范围', count:1, line:1, distance:1 },
  ])
})
