import type { PathData } from './gcode'

export interface OccurrenceRange { line: number; start: number; duration: number; first: number; count: number }
export interface InstructionFinding { reason: string; count: number; ranges: OccurrenceRange[]; limited: boolean }
const maxStoredRanges = 10_000

/** Each range describes repeated executions of a whole source instruction, including tessellated arcs. */
export function inspectInstructions(path: PathData, jump: number, travel: number, minZ: number, maxZ: number) {
  const findings = new Map<string, InstructionFinding>()
  const runs = path.runs ?? [{ first: 0, last: path.lines.length, start: 0, end: path.distances.at(-1) ?? 0, count: 1, offset: [0,0,0] }]
  for (const run of runs) {
    const duration = (run.end - run.start) / run.count
    const base = path.distances[run.first - 1] ?? 0
    for (let first = run.first; first < run.last;) {
      let last = first + 1
      while (last < run.last && path.lines[last] === path.lines[first]) last++
      let length = 0, low = Infinity, high = -Infinity
      for (let index = first; index < last; index++) {
        const p = path.positions, at = index * 6
        length += Math.hypot(p[at+3]-p[at],p[at+4]-p[at+1],p[at+5]-p[at+2])
        low = Math.min(low, p[at+5], path.kinds[index] === 3 ? p[at+5] : p[at+2])
        high = Math.max(high, p[at+5], path.kinds[index] === 3 ? p[at+5] : p[at+2])
      }
      const start = run.start + path.distances[last - 1] - base
      const add = (reason: string, firstPass: number, count: number) => {
        if (count <= 0) return
        let group = findings.get(reason)
        if (!group) { group = { reason, count: 0, ranges: [], limited: false }; findings.set(reason, group) }
        group.count += count
        if (group.ranges.length < maxStoredRanges) group.ranges.push({ line: path.lines[first], start, duration, first: firstPass, count })
        else group.limited = true
      }
      if (path.kinds[first] !== 3 && length > jump) add('坐标长距离移动', 0, run.count)
      if ([0,1].includes(path.kinds[first]) && length > travel) add('超长空移', 0, run.count)
      const dz = run.offset[2]
      if (!dz) { if (low < minZ || high > maxZ) add('Z 超出检查范围', 0, run.count) }
      else {
        const validFirst = Math.max(0, Math.ceil(dz > 0 ? (minZ-low)/dz : (maxZ-high)/dz))
        const validLast = Math.min(run.count-1, Math.floor(dz > 0 ? (maxZ-high)/dz : (minZ-low)/dz))
        if (validFirst > validLast) add('Z 超出检查范围', 0, run.count)
        else { add('Z 超出检查范围', 0, validFirst); add('Z 超出检查范围', validLast+1, run.count-validLast-1) }
      }
      first = last
    }
  }
  for (const group of findings.values()) group.ranges.sort((a,b) => a.start+a.duration*a.first - b.start-b.duration*b.first)
  return [...findings.values()]
}

/** Find the nth execution chronologically without expanding repeated ranges. */
export function findingAt(group: InstructionFinding, index: number) {
  const total = group.ranges.reduce((sum, range) => sum + range.count, 0)
  if (!Number.isInteger(index) || index < 0 || index >= total) return null
  let low = Infinity, high = -Infinity
  for (const range of group.ranges) {
    low = Math.min(low, range.start + range.duration * range.first)
    high = Math.max(high, range.start + range.duration * (range.first + range.count - 1))
  }
  const countThrough = (value: number) => group.ranges.reduce((sum, range) => sum + (range.duration
    ? Math.max(0, Math.min(range.count, Math.floor((value - range.start) / range.duration) - range.first + 1))
    : Number(value >= range.start) * range.count), 0)
  for (let step = 0; step < 80 && low < high; step++) {
    const mid = low + (high - low) / 2
    if (mid === low || mid === high) break
    if (countThrough(mid) > index) high = mid; else low = mid
  }
  let selected: { line: number; distance: number } | null = null
  let nearest = Infinity
  for (const range of group.ranges) {
    const pass = range.duration ? Math.max(range.first, Math.min(range.first+range.count-1, Math.round((high-range.start)/range.duration))) : range.first
    const distance = range.start + range.duration * pass
    const delta = Math.abs(distance - high)
    if (delta < nearest) { nearest = delta; selected = { line: range.line, distance } }
  }
  return selected
}
export function storedFindingCount(group: InstructionFinding) { return group.ranges.reduce((sum, range) => sum + range.count, 0) }
