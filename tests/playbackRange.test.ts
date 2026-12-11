import { expect, it } from 'vitest'
import { parseGcode } from '../src/shared/gcode'
import { advancePlayback, playbackEndpoint, playbackInterval } from '../src/shared/playbackRange'

it('includes complete first and last instructions, including an arc and non-motion boundary lines', () => {
  const path = parseGcode('G90\nM3S100\nG1X10\nG3X0Y10I-10J0\nM5\nM2')
  const range = playbackInterval(path, { line: 1, iteration: 1 }, { line: 5, iteration: 1 })!
  expect(range.start).toEqual({ line: 3, iteration: 1, distance: 0 })
  expect(range.end.line).toBe(4)
  expect(range.end.distance).toBeCloseTo(path.distances.at(-1)!, 8)
  const arc = playbackInterval(path, { line: 4, iteration: 1 }, { line: 4, iteration: 1 })!
  expect(arc.start.distance).toBeCloseTo(10)
  expect(arc.end.distance).toBeGreaterThan(25)
})
it('selects an exact repeat occurrence without expanding a million executions', () => {
  const path = parseGcode('G91\nM3S100\nM98L1000000\nG1X1\nG1Y1\nM99')
  const range = playbackInterval(path, { line: 4, iteration: 800000 }, { line: 5, iteration: 800001 })!
  expect(range.start.distance).toBe(1599998)
  expect(range.end.distance).toBe(1600002)
  expect(playbackEndpoint(path, { line: 4, iteration: 1000001 }, 'end')).toBeNull()
})
it('rejects inverted intervals and invalid indices', () => {
  const path = parseGcode('G1X10\nG1Y10')
  expect(playbackInterval(path, { line: 2, iteration: 1 }, { line: 1, iteration: 1 })).toBeNull()
  expect(playbackEndpoint(path, { line: NaN, iteration: 1 }, 'start')).toBeNull()
  expect(playbackEndpoint(path, { line: 1, iteration: 0 }, 'end')).toBeNull()
})
it('wraps large frame advances while stopping at the first pause point even after a wrap', () => {
  const interval = { start: { line: 1, iteration: 1, distance: 10 }, end: { line: 2, iteration: 1, distance: 30 } }
  expect(advancePlayback(28, 9, 100, interval, true, null)).toEqual({ distance: 17, stopped: false, breakpoint: false })
  expect(advancePlayback(28, 1000, 100, interval, true, { line: 1, iteration: 1, distance: 15 })).toEqual({ distance: 15, stopped: true, breakpoint: true })
  expect(advancePlayback(12, 100, 100, interval, true, { line: 2, iteration: 1, distance: 25 }).distance).toBe(25)
  expect(advancePlayback(28, 9, 100, interval, false, null)).toEqual({ distance: 30, stopped: true, breakpoint: false })
  expect(advancePlayback(100, 9, 100, null, false, null)).toEqual({ distance: 100, stopped: true, breakpoint: false })
})
