import { expect, it } from 'vitest'
import { createLinearParser, distanceAtLine, locate, parseGcode, type PathData } from '../src/shared/gcode'
import { executionAt, pathLength } from '../src/shared/gcodeTimeline'

function motions(path: PathData) {
  return (path.runs ?? [{ first: 0, last: path.kinds.length, count: 1, offset: [0,0,0] }]).flatMap(run =>
    Array.from({ length: run.count }, (_, pass) => Array.from({ length: run.last - run.first }, (_, at) => {
      const index = run.first + at
      return { kind: path.kinds[index], motion: path.motions[index], feed: path.feeds[index], power: path.powers[index],
        positions: Array.from(path.positions.subarray(index * 6, index * 6 + 6), (value, axis) => value + run.offset[axis % 3] * pass) }
    })).flat())
}

function compare(prefix: string, body: string, count = 4) {
  const compact = parseGcode(`${prefix}\nM98L${count}\n${body}M99\nG1Y2`)
  const expanded = parseGcode(`${prefix}\n${body.repeat(count)}G1Y2`)
  expect(compact.issue).toBeNull()
  expect(compact.end).toEqual(expanded.end)
  expect(pathLength(compact)).toBeCloseTo(pathLength(expanded), 6)
  const a = motions(compact), b = motions(expanded)
  expect(a.length).toBe(b.length)
  for (let i = 0; i < a.length; i++) {
    expect({ ...a[i], positions: undefined }).toEqual({ ...b[i], positions: undefined })
    for (let axis = 0; axis < 6; axis++) expect(a[i].positions[axis]).toBeCloseTo(b[i].positions[axis], 4)
  }
  for (const ratio of [0, 0.1, 0.5, 0.9, 1]) {
    const at = executionAt(compact, pathLength(compact) * ratio)!
    const expected = locate(expanded, pathLength(expanded) * ratio)!
    at.position.forEach((value, axis) => expect(value).toBeCloseTo(expected.position[axis], 4))
  }
  return compact
}

it('reuses the first pass when each supported motion explicitly overrides the inherited mode', () => {
  for (const body of ['G0X1\n', 'G1X1\n', 'G2X2I1\n', 'G3X2I1\n', 'G25X1\n']) {
    const prefix = 'G91\nM3S100\n' + (body.startsWith('G0') ? 'G1F600' : 'G0F600')
    const path = compare(prefix, body)
    expect(path.runs!.filter(run => run.loop === 0).map(run => run.count)).toEqual([4])
  }
})

it('recognizes a successful modal setter before a later implicit coordinate and resets pass tracking', () => {
  const path = compare('G91\nM3S100\nF600', 'G1\nX1\n')
  expect(path.runs!.filter(run => run.loop === 0).map(run => run.count)).toEqual([4])
  const core = createLinearParser(false)
  core.beginPass(); core.push('G1', 1); core.push('X1', 2)
  expect(core.snapshot().motionIndependent).toBe(true)
  core.beginPass(); core.push('X1', 3); core.push('G0', 4)
  expect(core.snapshot().motionIndependent).toBe(false)
})

it('keeps an inherited first motion distinct even if a later block sets an explicit mode', () => {
  const path = compare('G91\nM3S100\nF600', 'X1\nG1Y1\n')
  expect(path.runs!.filter(run => run.loop === 0).map(run => run.count)).toEqual([1, 3])
  expect(path.kinds[0]).toBe(0)
  expect(path.kinds[2]).toBe(2)
})

it('does not treat ignored blocks as valid motion resets', () => {
  const core = createLinearParser(false)
  core.beginPass(); core.push('G1G101', 1); core.push('X1', 2); core.push('G1Y1', 3)
  expect(core.snapshot().motionIndependent).toBe(false)
  expect(core.finish().kinds[0]).toBe(0)
  const path = compare('G91\nM3S100\nF600', 'G1G101\nX1\nG1Y1\n', 3)
  expect(path.runs!.filter(run => run.loop === 0).map(run => run.count)).toEqual([1, 1, 1])
  expect(path.ignored?.count).toBe(1)
})

it('retains real power, feed and first-approach differences', () => {
  const settings = compare('G91\nM3S50\nF600', 'G1X1\nS100\nF1200\n', 3)
  expect(settings.runs!.filter(run => run.loop === 0).map(run => run.count)).toEqual([1, 2])
  expect([...settings.powers.subarray(0, 2)]).toEqual([50, 100])
  expect([...settings.feeds.subarray(0, 2)]).toEqual([600, 1200])
  const approach = compare('G90\nM3S100\nF600\nG0X-5', 'G0X0\nG1X10\nG1X0\n', 3)
  expect(approach.runs!.filter(run => run.loop === 0).map(run => run.count)).toEqual([1, 2])
})

it('retains one large relative body and locates actual repetitions without a second geometry copy', () => {
  const moves = 250_000, repeats = 100
  const path = parseGcode('G91\nM3S100\nF600\nM98L100\n' + 'G1X1\n'.repeat(moves) + 'M99')
  expect(path.issue).toBeNull()
  expect(path.kinds.length).toBe(moves)
  expect(path.runs).toHaveLength(1)
  expect(path.runs![0].count).toBe(repeats)
  expect(pathLength(path)).toBe(moves * repeats)
  expect(path.end).toEqual([moves * repeats, 0, 0])
  const at = executionAt(path, moves * 50 + 0.5)!
  expect(at.loop).toMatchObject({ iteration: 51, count: repeats })
  expect(at.position).toEqual([moves * 50 + 0.5, 0, 0])
  expect(distanceAtLine(path, 5, moves * 50 + 0.5)).toBe(moves * 50 + 1)
})
