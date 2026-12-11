import type { PathData, XYZ } from './gcode'

export interface RepeatBlock { line: number; endLine: number; count: number }
/** A geometry range executed repeatedly; later passes are translated, never copied here. */
export interface PathRun {
  first: number; last: number; count: number; offset: XYZ
  start: number; end: number; loop?: number; iteration: number
}
export interface DisplayPath {
  positions: Float32Array; kinds: Uint8Array; powers: Float32Array; lines: Uint32Array
  distances: Float64Array; starts: Float64Array; sampled: boolean
  repeatLimited?: boolean
}

export const maxDisplayedRepeatPasses = 10

export function pathLength(path: PathData) { return path.totalDistance ?? path.distances.at(-1) ?? 0 }

export function runAt(path: PathData, distance: number) {
  const runs = path.runs!
  if (!runs.length || !pathLength(path)) return null
  const target = Math.max(0, Math.min(pathLength(path), distance))
  let low = 0, high = runs.length - 1
  while (low < high) {
    const mid = (low + high) >>> 1
    if (runs[mid].end < target - Number.EPSILON * 16 * Math.max(1, target)) low = mid + 1
    else high = mid
  }
  const run = runs[low]
  const duration = (run.end - run.start) / run.count
  const quotient = (target - run.start) / duration
  const tolerance = Number.EPSILON * 16 * Math.max(1, Math.abs(quotient))
  const pass = Math.min(run.count - 1, Math.max(0, Math.ceil(quotient - tolerance) - 1))
  const base = path.distances[run.first - 1] ?? 0
  const local = Math.max(base, Math.min(path.distances[run.last - 1], base + target - run.start - pass * duration))
  let first = run.first, last = run.last - 1
  while (first < last) {
    const mid = (first + last) >>> 1
    if (path.distances[mid] < local - Number.EPSILON * 16 * Math.max(1, Math.abs(local))) first = mid + 1
    else last = mid
  }
  return { run, runIndex: low, pass, duration, base, local, index: first }
}

export function executionAt(path: PathData, distance: number) {
  const at = runAt(path, distance)
  if (!at) return null
  const { run, pass, index, local, duration, base } = at
  const start = path.distances[index - 1] ?? 0
  const fraction = path.kinds[index] === 3 ? Number(local >= path.distances[index])
    : Math.min(1, Math.max(0, (local - start) / (path.distances[index] - start)))
  const position = [0, 1, 2].map(axis => {
    const from = path.positions[index * 6 + axis]
    return from + (path.positions[index * 6 + axis + 3] - from) * fraction + run.offset[axis] * pass
  }) as XYZ
  return { index, line: path.lines[index], position,
    segmentEnd: run.start + duration * pass + path.distances[index] - base,
    loop: run.loop === undefined ? undefined : {
      block: run.loop, iteration: run.iteration + pass, count: path.loops![run.loop].count,
    },
  }
}

function endAtLine(path: PathData, run: PathRun, line: number, pass: number) {
  let low = run.first, high = run.last
  while (low < high) {
    const mid = (low + high) >>> 1
    if (path.lines[mid] <= line) low = mid + 1
    else high = mid
  }
  const base = path.distances[run.first - 1] ?? 0
  return run.start + (run.end - run.start) / run.count * pass + (low > run.first ? path.distances[low - 1] - base : 0)
}

export function sourceDistance(path: PathData, line: number, currentDistance: number) {
  const block = path.loops!.findIndex(loop => line > loop.line && line < loop.endLine)
  if (block >= 0) {
    const current = executionAt(path, currentDistance)?.loop
    const iteration = current?.block === block ? current.iteration : 1
    const run = path.runs!.find(run => run.loop === block && iteration >= run.iteration && iteration < run.iteration + run.count)
    if (run) return endAtLine(path, run, line, iteration - run.iteration)
  }
  let distance = 0
  for (const run of path.runs!) {
    if (run.loop !== undefined) {
      const loop = path.loops![run.loop]
      if (line >= loop.endLine) distance = run.end
      else if (line === loop.line) return run.start
    } else if (path.lines[run.first] <= line) distance = endAtLine(path, run, line, 0)
  }
  return distance
}

export function displayDistance(path: PathData, index: number, currentDistance: number) {
  const display = path.display!
  const current = sourceDistance(path, display.lines[index], currentDistance)
  const cursor = executionAt(path, current)
  // Overlapping passes should stay in the current pass when clicking the same drawn segment.
  if (cursor?.line === display.lines[index] && cursor.position.every((value, axis) =>
    Math.abs(value - display.positions[index * 6 + 3 + axis]) < 0.0001)) return current
  return display.distances[index]
}

export function stepExecution(path: PathData, distance: number, direction: -1 | 1) {
  const at = runAt(path, distance)
  if (!at || direction < 0 && distance <= 0 || direction > 0 && distance >= pathLength(path)) return null
  let { run, pass, index, runIndex } = at
  const endDistance = () => index === run.last - 1 && pass === run.count - 1 ? run.end
    : run.start + (run.end - run.start) / run.count * pass
      + path.distances[index] - (path.distances[run.first - 1] ?? 0)
  if (direction > 0) {
    if (endDistance() <= distance + Number.EPSILON * 16 * Math.max(1, distance)) index++
    if (index >= run.last) {
      pass++
      if (pass >= run.count) { run = path.runs![++runIndex]; pass = 0 }
      if (!run) return null
      index = run.first
    }
    const line = path.lines[index]
    let low = index, high = run.last
    while (low < high) {
      const mid = (low + high) >>> 1
      if (path.lines[mid] <= line) low = mid + 1
      else high = mid
    }
    index = low - 1
  } else {
    const line = path.lines[index]
    let low = run.first, high = index + 1
    while (low < high) {
      const mid = (low + high) >>> 1
      if (path.lines[mid] < line) low = mid + 1
      else high = mid
    }
    index = low - 1
    if (index < run.first) {
      pass--
      if (pass < 0) { run = path.runs![--runIndex]; pass = (run?.count ?? 0) - 1 }
      if (!run) return { line: path.lines[0], distance: 0 }
      index = run.last - 1
    }
  }
  return { line: path.lines[index], distance: endDistance() }
}

/** Keep at most ten representative passes per loop, including the first and last.
 * Execution runs retain every pass; only this disposable display geometry is limited. */
export function buildRepeatDisplay(path: PathData, limit = 500_000) {
  if (!path.runs?.length) return
  const selected = path.loops?.map(loop => loop.count > maxDisplayedRepeatPasses
    ? Array.from({ length: maxDisplayedRepeatPasses }, (_, i) => 1 + Math.round(i * (loop.count - 1) / (maxDisplayedRepeatPasses - 1)))
    : undefined)
  const repeatLimited = selected?.some(passes => !!passes) ?? false
  const batches = path.runs.map(run => {
    let passes = run.loop === undefined ? undefined : selected?.[run.loop]?.filter(iteration =>
      iteration >= run.iteration && iteration < run.iteration + run.count).map(iteration => iteration - run.iteration)
    const translated = run.offset.some(value => value !== 0)
    // Coincident copies in the same run need only their earliest visible occurrence.
    if (!translated && passes?.length) passes = [passes[0]]
    return { run, passes, count: (run.last - run.first) * (passes ? passes.length : translated ? run.count : 1) }
  }).filter(batch => batch.count > 0)
  const counts = batches.map(batch => batch.count)
  const total = counts.reduce((a, b) => a + b, 0)
  const count = Math.min(total, limit)
  if (!count) return
  const display: DisplayPath = {
    positions: new Float32Array(count * 6), kinds: new Uint8Array(count), powers: new Float32Array(count),
    lines: new Uint32Array(count), distances: new Float64Array(count), starts: new Float64Array(count), sampled: total > limit, repeatLimited,
  }
  let runIndex = 0, preceding = 0
  for (let write = 0; write < count; write++) {
    const entry = count <= 1 ? 0 : Math.round(write * (total - 1) / (count - 1))
    while (entry >= preceding + counts[runIndex]) preceding += counts[runIndex++]
    const { run, passes } = batches[runIndex]
    const size = run.last - run.first
    const slot = Math.floor((entry - preceding) / size)
    const pass = passes?.[slot] ?? slot
    const index = run.first + (entry - preceding) % size
    const base = path.distances[run.first - 1] ?? 0
    const start = run.start + (run.end - run.start) / run.count * pass - base
    for (let vertex = 0; vertex < 6; vertex++) display.positions[write * 6 + vertex] = path.positions[index * 6 + vertex] + run.offset[vertex % 3] * pass
    display.kinds[write] = path.kinds[index]
    display.powers[write] = path.powers[index]
    display.lines[write] = path.lines[index]
    display.starts[write] = start + (path.distances[index - 1] ?? 0)
    display.distances[write] = start + path.distances[index]
  }
  path.display = display
}
