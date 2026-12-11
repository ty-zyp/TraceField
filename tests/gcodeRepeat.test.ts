import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { distanceAtLine, locate, parseGcode, parseGcodeLines, type PathData } from '../src/shared/gcode'
import { loadGcodeFile } from '../src/shared/gcodeFile'
import { buildRepeatDisplay, displayDistance, executionAt, pathLength } from '../src/shared/gcodeTimeline'
import { describePath, stepMotion } from '../src/shared/pathNavigation'
import { defaultTimeParameters, estimateTime } from '../src/shared/timeEstimate'

function displayedIterations(path: PathData, block = 0) {
  const iterations = new Set<number>()
  for (const distance of path.display?.distances ?? []) {
    const loop = executionAt(path, distance)?.loop
    if (loop?.block === block) iterations.add(loop.iteration)
  }
  return [...iterations].sort((a, b) => a - b)
}

function executed(path: PathData) {
  if (!path.runs) return Array.from(path.kinds, (kind, index) => ({
    kind, power: path.powers[index], points: Array.from(path.positions.subarray(index * 6, index * 6 + 6)),
  }))
  return path.runs.flatMap(run => Array.from({ length: run.count }, (_, pass) =>
    Array.from({ length: run.last - run.first }, (_, at) => {
      const index = run.first + at
      return { kind: path.kinds[index], power: path.powers[index],
        points: Array.from(path.positions.subarray(index * 6, index * 6 + 6), (value, axis) => value + run.offset[axis % 3] * pass) }
    })).flat())
}

function compareRepeated(prefix: string, body: string, suffix: string, count = 3) {
  const compact = parseGcode(`${prefix}\nM98 L${count}\n${body}M99\n${suffix}`)
  const expanded = parseGcode(`${prefix}\n${body.repeat(count)}${suffix}`)
  expect(compact.issue).toBeNull()
  expect(compact.ignored).toBeNull()
  expect(compact.end).toEqual(expanded.end)
  expect(compact.bounds).toEqual(expanded.bounds)
  const a = executed(compact), b = executed(expanded)
  expect(a.length).toBe(b.length)
  for (let index = 0; index < a.length; index++) {
    expect(a[index].kind).toBe(b[index].kind)
    expect(a[index].power).toBe(b[index].power)
    a[index].points.forEach((value, axis) => expect(value).toBeCloseTo(b[index].points[axis], 4))
  }
  expect(pathLength(compact)).toBeCloseTo(pathLength(expanded), 6)
  expect(describePath(compact).counts).toEqual(describePath(expanded).counts)
  return compact
}

it('executes headerless compact/numbered loops, relative Z and the following motion', () => {
  const path = compareRepeated('G91\nM3S300', 'G1X10Z-1\n', 'G1Y2')
  expect(path.end).toEqual([30, 2, -3])
  expect(path.loops).toEqual([{ line: 3, endLine: 5, count: 3 }])
  const numbered = parseGcode('G91\nN10 m098l003 (repeat)\nG1X1\nN20 M099 ; done')
  expect(numbered.end).toEqual([3, 0, 0])
  expect(numbered.ignored).toBeNull()
})

it('preserves the first approach, power, M8 accessory settings and subsequent modal state', () => {
  compareRepeated('G90\nG0X-5\nM4S100', 'G0X0\nG1X10\nM5\nG1X0\nM3S250\nM8S10\n', 'G1Y4')
  compareRepeated('G91\nM4S100', 'G1X2\nG90\nG1Y3\nG91\nG0Z-0.5\n', 'G1X4')
})

it('reuses relative helical arcs and preserves units across passes', () => {
  compareRepeated('G20\nG91\nM3S200', 'G1X1\nG3X-1Y1Z0.1I-1J0\n', 'G21\nG1Z2')
})

it('seeks and steps across passes in both directions, including a multi-segment arc', () => {
  const path = parseGcode('G91\nM3S80\nM98L3\nG1X10\nG1Y10\nM99\nG1Z5')
  expect(pathLength(path)).toBe(65)
  expect(executionAt(path, 25)).toMatchObject({ line: 4, position: [15, 10, 0], loop: { iteration: 2, count: 3 } })
  expect(distanceAtLine(path, 4, 25)).toBe(30)
  expect(distanceAtLine(path, 4)).toBe(10)
  expect(distanceAtLine(path, 6)).toBe(60)
  expect(distanceAtLine(path, 3, 25)).toBe(0)
  expect(stepMotion(path, 20, 1)).toEqual({ line: 4, distance: 30 })
  expect(stepMotion(path, 25, -1)).toEqual({ line: 5, distance: 20 })
  expect(stepMotion(path, 30, -1)).toEqual({ line: 5, distance: 20 })
  expect(stepMotion(path, 60, 1)).toEqual({ line: 7, distance: 65 })
  expect(stepMotion(path, 65, -1)).toEqual({ line: 5, distance: 60 })
  expect(stepMotion(path, 65, 1)).toBeNull()
  expect(stepMotion(path, 0, -1)).toBeNull()
  expect(locate(path, Infinity)?.position).toEqual([30, 30, 5])
  const arc = parseGcode('G91\nM98L3\nG3X2I1\nM99')
  const first = stepMotion(arc, 0, 1)!
  const second = stepMotion(arc, first.distance, 1)!
  expect(second.distance).toBeCloseTo(first.distance * 2)
  expect(stepMotion(arc, second.distance, -1)?.distance).toBeCloseTo(first.distance)
})

it('keeps million-pass playback complete while displaying at most ten representative passes', () => {
  const path = parseGcode('G91\nM98L1000000\nG1X1\nM99\nG1Y1')
  expect(path.kinds.length).toBeLessThanOrEqual(3)
  expect(pathLength(path)).toBe(1_000_001)
  expect(path.end).toEqual([1_000_000, 1, 0])
  expect(path.bounds?.max).toEqual([1_000_000, 1, 0])
  expect(executionAt(path, 999_999.5)).toMatchObject({ position: [999_999.5, 0, 0], loop: { iteration: 1_000_000 } })
  expect(path.display?.repeatLimited).toBe(true)
  expect(path.display?.sampled).toBe(false)
  expect(path.display?.kinds.length).toBeLessThanOrEqual(11)
  const iterations = displayedIterations(path)
  expect(iterations).toHaveLength(10)
  expect(iterations[0]).toBe(1)
  expect(iterations.at(-1)).toBe(1_000_000)
  expect(describePath(path).counts[1]).toBe(1_000_001)
  expect(stepMotion(path, 999_999, 1)?.distance).toBe(1_000_000)
})

it('limits eleven and twenty translated passes per block without changing navigation or time', async () => {
  for (const count of [11, 20]) {
    const path = parseGcode(`G91\nM3S200\nM98L${count}\nG1X1F60\nG1Y1\nM99\nG1Z1`)
    const iterations = displayedIterations(path)
    expect(iterations).toHaveLength(10)
    expect(iterations[0]).toBe(1)
    expect(iterations.at(-1)).toBe(count)
    expect(path.display?.repeatLimited).toBe(true)
    expect(path.display?.sampled).toBe(false)
    expect(path.display!.kinds.length).toBeLessThanOrEqual(21)
    expect(path.end).toEqual([count, count, 1])
    expect(pathLength(path)).toBe(count * 2 + 1)
    const middleDistance = count + 0.5
    expect(executionAt(path, middleDistance)?.loop?.iteration).toBe(Math.floor(middleDistance / 2) + 1)
    expect(distanceAtLine(path, 4, middleDistance)).toBe(Math.floor(middleDistance / 2) * 2 + 1)
    const estimate = await estimateTime(path, { ...defaultTimeParameters, zSpeed: 100 })
    expect(estimate.instructions).toBe(count * 2 + 1)
    expect(estimate.moving).toBeCloseTo(count * 2 + 1)
  }
})

it('shares the ten-pass allowance across the first and stable runs of each loop', () => {
  // The first move is unpowered only on pass 1, so its display data differs from later passes.
  const path = parseGcode('G91\nM3S0\nM98L20\nG1X1\nG1Y1S100\nM99')
  expect(path.runs!.filter(run => run.loop === 0).length).toBeGreaterThanOrEqual(2)
  expect(displayedIterations(path)).toHaveLength(10)
  expect(path.display!.kinds.length).toBe(20)
})

it('allows ten representative passes independently for multiple loop blocks', () => {
  const path = parseGcode('G91\nM98L20\nG1X1\nM99\nG1Z1\nM98L30\nG1Y1\nM99')
  for (const [block, count] of [[0, 20], [1, 30]]) {
    const iterations = displayedIterations(path, block)
    expect(iterations).toHaveLength(10)
    expect(iterations[0]).toBe(1)
    expect(iterations.at(-1)).toBe(count)
  }
  expect(path.display!.kinds.length).toBe(21)
  expect(path.end).toEqual([20, 30, 1])
  expect(pathLength(path)).toBe(51)
})

it('keeps all translated passes at or below ten and leaves non-loop moves intact', () => {
  for (const count of [1, 2, 10]) {
    const path = parseGcode(`G91\nM98L${count}\nG1X1\nM99\nG1Y1`)
    expect(displayedIterations(path)).toEqual(Array.from({ length: count }, (_, i) => i + 1))
    expect(path.display?.repeatLimited).not.toBe(true)
    expect(path.display?.sampled).toBe(false)
    expect(path.display!.lines.at(-1)).toBe(5)
    expect(path.display!.positions.at(-2)).toBe(1)
  }
  const plain = parseGcode('G91\nG1X1\nG1Y1')
  expect(plain.display).toBeUndefined()
  expect(plain.end).toEqual([1, 1, 0])
})

it('shares coincident drawing data and maps sampled display entries to execution distance', () => {
  const path = parseGcode('G90\nM3S200\nM98L1000000\nG1X10\nG1X0\nM99')
  expect(path.kinds.length).toBeLessThanOrEqual(4)
  expect(path.display!.kinds.length).toBe(path.kinds.length)
  expect(path.display!.sampled).toBe(false)
  expect(displayDistance(path, 0, 45)).toBe(50)
  const translated = parseGcode('G91\nM98L20\nG1X1\nG1Y1\nM99')
  buildRepeatDisplay(translated, 5)
  expect(translated.display!.repeatLimited).toBe(true)
  expect(translated.display!.sampled).toBe(true)
  for (let i = 0; i < translated.display!.kinds.length; i++) {
    const cursor = locate(translated, translated.display!.distances[i])!
    expect(cursor.position).toEqual(Array.from(translated.display!.positions.subarray(i * 6 + 3, i * 6 + 6)))
    expect(cursor.line).toBe(translated.display!.lines[i])
  }
})

it('retains source-line ranges and restores state through loops before or crossing a range', async () => {
  const file = new Blob(['G91\nM98L3\nG1X1\nG1X2\nM99\nG1Y4'])
  const partial = await loadGcodeFile(file, undefined, { first: 3, last: 3 })
  expect(partial.path.issue).toBeNull()
  expect(executed(partial.path).map(item => item.points)).toEqual([
    [0, 0, 0, 1, 0, 0], [3, 0, 0, 4, 0, 0], [6, 0, 0, 7, 0, 0],
  ])
  expect(pathLength(partial.path)).toBe(3)
  const after = await loadGcodeFile(file, partial.sourceIndex, { first: 6, last: 6 })
  expect([...after.path.positions]).toEqual([9, 0, 0, 9, 4, 0])
  expect(after.path.end).toEqual([9, 4, 0])
  expect(after.path.loops).toBeUndefined()
})

it('reports malformed, missing, nested and external-subprogram controls without stopping later moves', () => {
  for (const count of ['0', '-1', '1.5', '1000000001', '']) {
    const path = parseGcode(`G91\nM98L${count}\nG1X1\nM99\nG1Y2`)
    expect(path.issue).toBeNull()
    expect(path.ignored?.count).toBe(1)
    expect(path.end).toEqual([1, 2, 0])
  }
  const nested = parseGcode('G91\nM98L3\nG1X1\nM98L2\nG1X2\nM99\nM99\nG1Y4')
  expect(nested.end).toEqual([3, 4, 0])
  expect(nested.ignored?.count).toBe(1)
  expect(parseGcode('M98L3\nG1X1').diagnostics[0].reason).toContain('缺少 M99')
  expect(parseGcode('M99\nG1X1').end).toEqual([1, 0, 0])
  expect(parseGcode('M98P100L3\nG1X1').diagnostics[0].reason).toContain('编号子程序')
  expect(parseGcode('M98L3\nG1X1\nM2\nM99\nG1X99').end).toEqual([1, 0, 0])
  const unknown = parseGcode('G91\nM98L3\nG92X0\nG1X1\nM99')
  expect(unknown.end).toEqual([3, 0, 0])
  expect(unknown.ignored?.count).toBe(1)
  const extra = parseGcode('G91\nM98L3\nM99X1\nG1X1\nM99')
  expect([...new Set(extra.lines)]).toEqual([4])
  expect(extra.end).toEqual([3, 0, 0])
})

it('bounds the loop cache and continues after a skipped repeat instead of retaining the full file', () => {
  const parser = parseGcodeLines(false, { loopBufferBytes: 20 })
  let result = parser.next()
  for (const line of ['G91', 'M98L100', 'G1X1', 'G1Y1', 'M99', 'G1Z1']) result = parser.next(line)
  result = parser.next(null)
  expect(result.done).toBe(true)
  const path = result.value as PathData
  expect(path.issue).toBeNull()
  expect(path.end).toEqual([1, 1, 1])
  expect(path.diagnostics[0].reason).toContain('缓存保护上限')
})

it('repeats discrete pulses at unchanged coordinates and preserves crystal-relative heights', () => {
  const pulse = parseGcode('M98L3\nG25X2Y3Z4S100\nM99')
  expect(pathLength(pulse)).toBe(3)
  expect(executionAt(pulse, 2.5)).toMatchObject({ loop: { iteration: 3, count: 3 } })
  expect(stepMotion(pulse, 2, 1)).toEqual({ line: 2, distance: 3 })
  compareRepeated(';gc={"process":"crystal","offset":{"z":23},"refractiveRate":1.5}\nG91',
    'G0Z-0.1\nG90\nG25X1Y2S500\nG91\n', 'G0Z-0.1')
})

it('handles multiple loop groups separated by motion and does not treat comments as controls', () => {
  const path = parseGcode('G91\n# M98L100\nM98L2\nG1X1\nM99\nG1Y2\nM98L3\nG1Z1\nM99\nG1X1')
  expect(path.end).toEqual([3, 2, 3])
  expect(pathLength(path)).toBe(8)
  expect(distanceAtLine(path, 6)).toBe(4)
  expect(distanceAtLine(path, 8, 5.5)).toBe(6)
  expect(distanceAtLine(path, 9)).toBe(7)
  expect(stepMotion(path, 4, 1)).toEqual({ line: 8, distance: 5 })
})

it('preserves replay source lines across a file chunk boundary', async () => {
  const padding = '# ' + 'x'.repeat(600_000) + '\r\n'
  const file = new Blob(['G91\nM98L3\n', padding.repeat(7), 'G1X1\r\nG1Y2\rM99\nG1Z4'])
  const result = await loadGcodeFile(file)
  expect(result.path.end).toEqual([3, 6, 4])
  expect(result.path.ignored).toBeNull()
  expect(distanceAtLine(result.path, 10)).toBe(1)
  const range = await loadGcodeFile(file, result.sourceIndex, { first: 10, last: 11 })
  expect(pathLength(range.path)).toBe(9)
  expect([...new Set(range.path.lines)]).toEqual([10, 11])
})

it('keeps a million-line body repeated a hundred times within the geometry budget', async () => {
  const file = new Blob(['G91\nG1F100\nM98L100\n', 'G1X1\n'.repeat(1_000_000), 'M99'])
  const result = await loadGcodeFile(file)
  expect(result.overview).toBe(false)
  expect(result.path.issue).toBeNull()
  expect(result.path.kinds.length).toBe(1_000_000)
  expect(result.path.runs).toHaveLength(1)
  expect(result.path.runs![0].count).toBe(100)
  expect(pathLength(result.path)).toBe(100_000_000)
  expect(result.path.end).toEqual([100_000_000, 0, 0])
  expect(result.path.display?.kinds.length).toBe(500_000)
}, 30_000)

it('reparses a smaller range with complete loop passes and continues at the next source line', async () => {
  const file = new Blob(['G91\nM98L2\nG1X1F100\n', 'G1X1\n'.repeat(1_000_000), 'M99\nG1Y1'])
  const requested = { first: 1, last: 1_000_005 }
  const progress: { processed: number; first: number; last: number; attempt: number }[] = []
  const result = await loadGcodeFile(file, undefined, requested, value => progress.push(value))
  expect(result.path.issue).toBeNull()
  expect(result.path.loopLimited).toBe(false)
  expect(result.path.limitReached).toBe(false)
  expect(result.overview).toBe(false)
  expect(result.loadedRange!.first).toBe(requested.first)
  expect(result.loadedRange!.last).toBeLessThan(requested.last)
  expect(result.rangeAdjustment?.requested).toEqual(requested)
  expect(result.rangeAdjustment!.attempts).toBeGreaterThanOrEqual(1)
  expect(requested).toEqual({ first: 1, last: 1_000_005 })

  const selectedMoves = result.loadedRange!.last - 2
  expect(result.path.loops).toEqual([{ line: 2, endLine: 1_000_004, count: 2 }])
  expect(result.path.runs!.reduce((sum, run) => sum + (run.last - run.first) * run.count, 0)).toBe(selectedMoves * 2)
  expect(pathLength(result.path)).toBe(selectedMoves * 2)
  expect(executionAt(result.path, pathLength(result.path))).toMatchObject({
    line: result.loadedRange!.last, position: [1_000_001 + selectedMoves, 0, 0], loop: { iteration: 2, count: 2 },
  })
  expect(progress.some(value => value.attempt > 0 && value.first === 1 && value.last === result.loadedRange!.last)).toBe(true)

  const nextRange = { first: result.loadedRange!.last + 1, last: requested.last }
  const next = await loadGcodeFile(file, result.sourceIndex, nextRange)
  expect(next.path.issue).toBeNull()
  expect(next.loadedRange).toEqual(nextRange)
  expect(next.rangeAdjustment).toBeUndefined()
  expect(next.path.lines[0]).toBe(nextRange.first)
  expect([...next.path.positions.subarray(0, 6)]).toEqual([selectedMoves, 0, 0, selectedMoves + 1, 0, 0])
  expect(executionAt(next.path, pathLength(next.path))?.position).toEqual([2_000_002, 1, 0])
}, 30_000)

it.skipIf(!process.env.LDS_FIXTURE_ROOT)('matches real MD2 repeat-2 and repeat-3 files against explicitly expanded instructions', () => {
  for (const count of [2, 3]) {
    const source = readFileSync(join(process.env.LDS_FIXTURE_ROOT!, `md2-handoff/_repeat-compare/v-mt-01-line-repeat-${count}.gcode`), 'utf8')
    const match = /M98 L\d+\r?\n([\s\S]*?)M99/.exec(source)!
    compareRepeated(source.slice(0, match.index), match[1], source.slice(match.index + match[0].length), count)
  }
})
