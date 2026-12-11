import { expect, it } from 'vitest'
import { parseGcode } from '../src/shared/gcode'
import { comparePaths } from '../src/shared/pathComparison'

it('matches equal undirected geometry independently of source line numbers and order', async () => {
  const a = parseGcode('M3S100\nG1X10\nG1X20\nG1X10')
  const b = parseGcode('; extra\nM3S100\nG1X10\nG1X20\nG1X10')
  const result = await comparePaths(a, b)
  expect(result.common).toBe(3)
  expect(result.aOnly).toBe(0)
  expect(result.bOnly).toBe(0)
  expect(result.summaryA.machiningLength).toBeCloseTo(30)
})

it('consumes duplicated segments only once per matching entry', async () => {
  const a = parseGcode('M3S100\nG1X10\nG1X0\nG1X10')
  const b = parseGcode('M3S100\nG1X10')
  const result = await comparePaths(a, b)
  expect(result.common).toBe(1)
  expect(result.aOnly).toBe(2)
  expect(result.bOnly).toBe(0)
})

it('can include power while retaining movement-kind differences', async () => {
  const a = parseGcode('M3S100\nG1X10')
  const b = parseGcode('M3S200\nG1X10')
  expect((await comparePaths(a, b)).common).toBe(1)
  expect((await comparePaths(a, b, { comparePower: true })).common).toBe(0)
  expect((await comparePaths(a, parseGcode('G0X10'))).common).toBe(0)
})

it('matches point locations without requiring the same approach position', async () => {
  const a = parseGcode('G0X2\nG25X10Y4S20')
  const b = parseGcode('G0X3\nG25X10Y4S20')
  const result = await comparePaths(a, b)
  expect(result.common).toBe(1)
  expect(result.aOnly).toBe(1)
  expect(result.bOnly).toBe(1)
})

it('uses rounded coordinate cells with explicit precision rather than a hidden distance threshold', async () => {
  const a = parseGcode('M3S1\nG1X10.0001')
  const b = parseGcode('M3S1\nG1X10.0002')
  expect((await comparePaths(a, b, { quantization: 0.001 })).common).toBe(1)
  expect((await comparePaths(a, b, { quantization: 0.00001 })).common).toBe(0)
  await expect(comparePaths(a, b, { quantization: 0 })).rejects.toThrow()
})

it('caps retained comparison geometry while keeping first and last sample and exact source statistics', async () => {
  const a = parseGcode('M3S1\nG1X1\nG1X2\nG1X3\nG1X4\nG1X5')
  const result = await comparePaths(a, a, { maxEntries: 3 })
  expect(result.a.sampled).toBe(true)
  expect(result.a.kinds).toHaveLength(3)
  expect(result.a.positions[3]).toBe(1)
  expect(result.a.positions.at(-3)).toBe(5)
  expect(result.summaryA.counts[2]).toBe(5)
  expect(result.summaryA.length).toBeCloseTo(5)
})

it('does not expand a million-pass repeated path for statistics or geometry matching', async () => {
  const a = parseGcode('G91\nM3S1\nM98L1000000\nG1X1\nM99')
  const result = await comparePaths(a, a)
  expect(result.summaryA.counts[2]).toBe(1000000)
  expect(result.summaryA.length).toBeCloseTo(1000000)
  expect(result.a.kinds.length).toBeLessThanOrEqual(10)
  expect(result.a.sampled).toBe(true)
  expect(result.aOnly).toBe(0)
})

it('honours cancellation before and during comparison without mutating either input', async () => {
  const a = parseGcode('M3S1\nG1X1')
  const original = a.positions.slice()
  const aborted = new AbortController(); aborted.abort()
  await expect(comparePaths(a, a, { signal: aborted.signal })).rejects.toThrow()
  const controller = new AbortController()
  await expect(comparePaths(a, a, { signal: controller.signal, onProgress: () => controller.abort() })).rejects.toThrow()
  expect(a.positions).toEqual(original)
})
