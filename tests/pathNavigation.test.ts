import { expect, it } from 'vitest'
import { parseGcode } from '../src/shared/gcode'
import { describePath, stepMotion } from '../src/shared/pathNavigation'

it('steps whole instructions over tessellated arcs and handles both endpoints and mid-instruction rewind', () => {
  const path = parseGcode('G90\nM4S500\nG1X10\nG3X0Y10I-10J0\n; comment\nG1X0Y20')
  expect(stepMotion(path, 0, -1)).toBeNull()
  expect(stepMotion(path, 0, 1)).toEqual({ line: 3, distance: 10 })
  const arcEnd = stepMotion(path, 10, 1)!
  expect(arcEnd.line).toBe(4)
  expect(arcEnd.distance).toBeGreaterThan(25)
  expect(stepMotion(path, 15, 1)).toEqual(arcEnd)
  expect(stepMotion(path, 15, -1)).toEqual({ line: 3, distance: 10 })
  expect(stepMotion(path, arcEnd.distance, -1)).toEqual({ line: 3, distance: 10 })
  expect(stepMotion(path, 10, -1)?.distance).toBe(0)
  const last = stepMotion(path, arcEnd.distance, 1)!
  expect(last.line).toBe(6)
  expect(stepMotion(path, last.distance, 1)).toBeNull()
})
it('groups discrete machining heights but excludes travel heights and continuous ramps', () => {
  const path = parseGcode('M4S500\nG1X1\nG0Z10\nG1X2\nG1X3Z20\nG0Z0\nG1X4S250')
  const stats = describePath(path)
  expect(stats.layers).toEqual([{ z: 0, line: 2, count: 2 }, { z: 10, line: 4, count: 1 }])
  expect(stats.power).toEqual([250, 500])
  expect(stats.length).toBeCloseTo(path.distances.at(-1)!)
  expect(stats.counts.reduce((a, b) => a + b)).toBe(path.kinds.length)
})
it('limits the layer list without dropping path statistics', () => {
  const path = parseGcode(Array.from({ length: 2100 }, (_, i) => `G25X${i}Z${i}S500`).join('\n'))
  const stats = describePath(path)
  expect(stats.layers).toHaveLength(2000)
  expect(stats.layersLimited).toBe(true)
  expect(stats.counts[3]).toBe(2100)
})
