import type { PathData } from './gcode'
import { pathLength, type PathRun } from './gcodeTimeline'

export interface PlaybackPoint { line: number; iteration: number }
export interface PlaybackEndpoint extends PlaybackPoint { distance: number }
export interface PlaybackInterval { start: PlaybackEndpoint; end: PlaybackEndpoint }

/** Find an instruction boundary without expanding repeated geometry. */
export function playbackEndpoint(path: PathData, point: PlaybackPoint, edge: 'start' | 'end'): PlaybackEndpoint | null {
  if (!Number.isSafeInteger(point.line) || point.line < 1 || !Number.isSafeInteger(point.iteration) || point.iteration < 1) return null
  const loop = path.loops?.findIndex(block => point.line > block.line && point.line < block.endLine) ?? -1
  if (loop >= 0 && point.iteration > path.loops![loop].count) return null
  const runs: PathRun[] = path.runs ?? [{ first: 0, last: path.lines.length, count: 1, offset: [0, 0, 0], start: 0, end: pathLength(path), iteration: 1 }]
  let answer: PlaybackEndpoint | null = null
  for (const run of runs) {
    if (run.first >= run.last || loop >= 0 && (run.loop !== loop || point.iteration < run.iteration || point.iteration >= run.iteration + run.count)) continue
    let low = run.first, high = run.last
    while (low < high) {
      const mid = (low + high) >>> 1
      if (path.lines[mid] < point.line || edge === 'end' && path.lines[mid] === point.line) low = mid + 1
      else high = mid
    }
    const index = edge === 'start' ? low : low - 1
    if (index < run.first || index >= run.last) continue
    const line = path.lines[index]
    const pass = loop >= 0 ? point.iteration - run.iteration : edge === 'start' ? 0 : run.count - 1
    const base = path.distances[run.first - 1] ?? 0
    const distance = run.start + (run.end - run.start) / run.count * pass
      + (edge === 'start' ? path.distances[index - 1] ?? 0 : path.distances[index]) - base
    const closer = !answer || (edge === 'start' ? line < answer.line || line === answer.line && distance < answer.distance
      : line > answer.line || line === answer.line && distance > answer.distance)
    if (closer) answer = { line, iteration: run.loop === undefined ? 1 : run.iteration + pass, distance }
  }
  return answer
}

export function playbackInterval(path: PathData, first: PlaybackPoint, last: PlaybackPoint): PlaybackInterval | null {
  const start = playbackEndpoint(path, first, 'start'), end = playbackEndpoint(path, last, 'end')
  return start && end && end.distance > start.distance ? { start, end } : null
}

/** One frame can cross a whole interval at high speed; stop at the first breakpoint. */
export function advancePlayback(current: number, amount: number, total: number, interval: PlaybackInterval | null,
  repeat: boolean, stop: PlaybackEndpoint | null) {
  const start = interval?.start.distance ?? 0, end = interval?.end.distance ?? total
  const length = end - start
  if (!(length > 0) || !(amount >= 0)) return { distance: end, stopped: true, breakpoint: false }
  if (!interval && current >= end) return { distance: end, stopped: true, breakpoint: false }
  const at = current < start || current >= end ? start : current
  const next = at + amount, epsilon = Math.max(1, total) * Number.EPSILON * 32
  const stopAt = stop?.distance
  if (stopAt !== undefined && stopAt > at + epsilon && stopAt <= end && next >= stopAt) {
    return { distance: stopAt, stopped: true, breakpoint: true }
  }
  if (next < end) return { distance: next, stopped: false, breakpoint: false }
  if (!interval || !repeat) return { distance: end, stopped: true, breakpoint: false }
  const wrapped = start + (next - start) % length
  if (stopAt !== undefined && stopAt >= start && stopAt <= end && (next - end >= length || wrapped >= stopAt)) {
    return { distance: stopAt, stopped: true, breakpoint: true }
  }
  return { distance: wrapped, stopped: false, breakpoint: false }
}
