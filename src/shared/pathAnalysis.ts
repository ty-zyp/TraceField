import type { PathData } from './gcode'

export interface PathFilter { kinds: boolean[]; first: number; last: number; minZ: number; maxZ: number }
export const defaultPathFilter = (): PathFilter => ({ kinds: [true, true, true, true, false], first: 1, last: Infinity, minZ: -Infinity, maxZ: Infinity })
export function filterEntries(path: PathData, filter: PathFilter) {
  const p = path.display ?? path
  const visible = new Float32Array(p.kinds.length * 2)
  for (let i = 0; i < p.kinds.length; i++) {
    const b = p.positions[i * 6 + 5], a = p.kinds[i] === 3 ? b : p.positions[i * 6 + 2]
    const show = filter.kinds[p.kinds[i]] && p.lines[i] >= filter.first && p.lines[i] <= filter.last
      && Math.max(a, b) >= filter.minZ && Math.min(a, b) <= filter.maxZ
    visible[i * 2] = visible[i * 2 + 1] = Number(show)
  }
  return visible
}
export function iterationDistance(path: PathData, block: number, iteration: number) {
  const loop = path.loops?.[block]
  if (!loop || !Number.isInteger(iteration) || iteration < 1 || iteration > loop.count) return null
  const run = path.runs?.find(run => run.loop === block && iteration >= run.iteration && iteration < run.iteration + run.count)
  return run ? run.start + (run.end - run.start) / run.count * (iteration - run.iteration) : null
}

export interface Anomaly { reason: string; count: number; line: number; distance: number }
export function findAnomalies(path: PathData, jump: number, travel: number, minZ: number, maxZ: number) {
  const groups = new Map<string, Anomaly>()
  let runIndex = 0
  for (let i = 0; i < path.kinds.length; i++) {
    while (path.runs && runIndex < path.runs.length - 1 && i >= path.runs[runIndex].last) runIndex++
    const run = path.runs?.[runIndex], count = run?.count ?? 1
    const p = path.positions, at = i * 6
    const length = Math.hypot(p[at + 3] - p[at], p[at + 4] - p[at + 1], p[at + 5] - p[at + 2])
    const dz = (run?.offset[2] ?? 0) * (count - 1)
    const fromZ = path.kinds[i] === 3 ? p[at + 5] : p[at + 2]
    const zLow = Math.min(fromZ, p[at + 5], fromZ + dz, p[at + 5] + dz)
    const zHigh = Math.max(fromZ, p[at + 5], fromZ + dz, p[at + 5] + dz)
    const reasons = [length > jump && path.kinds[i] !== 3 ? '坐标长距离移动' : '',
      length > travel && [0, 1].includes(path.kinds[i]) ? '超长空移' : '', zLow < minZ || zHigh > maxZ ? 'Z 超出检查范围' : ''].filter(Boolean)
    for (const reason of reasons) {
      let firstPass = 0, matches = count
      if (reason === 'Z 超出检查范围' && run?.offset[2]) {
        const step = run.offset[2], low = Math.min(fromZ, p[at + 5]), high = Math.max(fromZ, p[at + 5])
        const validFirst = Math.max(0, Math.ceil(step > 0 ? (minZ - low) / step : (maxZ - high) / step))
        const validLast = Math.min(count - 1, Math.floor(step > 0 ? (maxZ - high) / step : (minZ - low) / step))
        const valid = Math.max(0, validLast - validFirst + 1)
        matches = count - valid
        firstPass = validFirst === 0 && valid ? validLast + 1 : 0
      }
      if (!matches) continue
      const existing = groups.get(reason)
      const distance = run ? run.start + (run.end - run.start) / run.count * firstPass + path.distances[i] - (path.distances[run.first - 1] ?? 0) : path.distances[i]
      if (existing) { existing.count += matches; if (distance < existing.distance) { existing.distance = distance; existing.line = path.lines[i] } }
      else groups.set(reason, { reason, count: matches, line: path.lines[i], distance })
    }
  }
  return [...groups.values()]
}

export function niceScale(unitsPerPixel: number) {
  if (!Number.isFinite(unitsPerPixel) || unitsPerPixel <= 0) return { length: 0, pixels: 0 }
  const target = unitsPerPixel * 100
  const magnitude = 10 ** Math.floor(Math.log10(target))
  const length = [5, 2, 1].map(value => value * magnitude).find(value => value <= target) ?? magnitude
  return { length, pixels: length / unitsPerPixel }
}
