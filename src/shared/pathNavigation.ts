import { engraving, pulse, type PathData } from './gcode'
import { stepExecution } from './gcodeTimeline'

/** Step over a complete source instruction, including all tessellated arc segments. */
export function stepMotion(path: PathData, distance: number, direction: -1 | 1) {
  if (path.runs) return stepExecution(path, distance, direction)
  const count = path.lines.length
  if (!count) return null
  let low = 0, high = count
  while (low < high) {
    const mid = (low + high) >>> 1
    if (path.distances[mid] <= distance) low = mid + 1
    else high = mid
  }
  if (direction === 1) {
    if (low === count) return null
    const line = path.lines[low]
    high = count
    while (low < high) {
      const mid = (low + high) >>> 1
      if (path.lines[mid] <= line) low = mid + 1
      else high = mid
    }
    return { line, distance: path.distances[low - 1] }
  }
  if (distance <= 0) return null
  let index = low - 1
  if (index >= 0 && path.distances[index] === distance) {
    const line = path.lines[index]
    low = 0; high = index + 1
    while (low < high) {
      const mid = (low + high) >>> 1
      if (path.lines[mid] < line) low = mid + 1
      else high = mid
    }
    index = low - 1
  } else if (low < count) {
    const line = path.lines[low]
    while (index >= 0 && path.lines[index] === line) index--
  }
  return index < 0 ? { line: path.lines[0], distance: 0 } : { line: path.lines[index], distance: path.distances[index] }
}

export function describePath(path: PathData) {
  const layers = new Map<number, { z: number; line: number; count: number }>()
  const counts = [0, 0, 0, 0, 0]
  let length = 0, minPower = Infinity, maxPower = -Infinity, layersLimited = false
  let runIndex = 0, layerBudget = 20_000
  for (let i = 0; i < path.kinds.length; i++) {
    while (path.runs && runIndex < path.runs.length - 1 && i >= path.runs[runIndex].last) runIndex++
    const run = path.runs?.[runIndex]
    const repeats = run?.count ?? 1
    const kind = path.kinds[i], offset = i * 6
    counts[kind] += repeats
    const p = path.positions
    length += Math.hypot(p[offset + 3] - p[offset], p[offset + 4] - p[offset + 1], p[offset + 5] - p[offset + 2]) * repeats
    if (kind !== engraving && kind !== pulse) continue
    minPower = Math.min(minPower, path.powers[i]); maxPower = Math.max(maxPower, path.powers[i])
    const z = p[offset + 5]
    // Continuous Z ramps are not discrete layers. Quantize floating-point noise to 0.001 mm.
    if (kind !== pulse && Math.abs(z - p[offset + 2]) > 0.0001) continue
    const dz = run?.offset[2] ?? 0
    const passes = dz ? repeats : 1
    for (let pass = 0; pass < passes; pass++) {
      if (dz && layerBudget-- <= 0) { layersLimited = true; break }
      const key = Math.round((z + dz * pass) * 1000)
      const count = dz ? 1 : repeats
      const layer = layers.get(key)
      if (layer) layer.count += count
      else if (layers.size < 2000) layers.set(key, { z: key / 1000, line: path.lines[i], count })
      else { layersLimited = true; break }
    }
  }
  return { counts, length, power: Number.isFinite(minPower) ? [minPower, maxPower] : null,
    layers: [...layers.values()], layersLimited }
}
