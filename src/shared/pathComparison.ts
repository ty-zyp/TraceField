import type { PathData, XYZ } from './gcode'

export const maxComparisonEntries = 200_000
export interface ComparisonGeometry {
  positions: Float32Array
  kinds: Uint8Array
  powers: Float32Array
  lines: Uint32Array
  common: Uint8Array
  sourceCount: number
  sampled: boolean
}
export interface ComparisonSummary {
  counts: number[]
  length: number
  machiningLength: number
  movingLength: number
  power: [number, number] | null
  bounds: PathData['bounds']
  end: XYZ
}
export interface PathComparison {
  a: ComparisonGeometry; b: ComparisonGeometry
  common: number; aOnly: number; bOnly: number
  summaryA: ComparisonSummary; summaryB: ComparisonSummary
  quantization: number; comparePower: boolean
}
export interface ComparisonOptions {
  quantization?: number; comparePower?: boolean; maxEntries?: number
  signal?: AbortSignal; onProgress?: (done: number, total: number) => void
}
const pause = () => new Promise<void>(resolve => setTimeout(resolve, 0))

async function summarize(path: PathData, signal?: AbortSignal): Promise<ComparisonSummary> {
  const counts = [0, 0, 0, 0, 0]
  let length = 0, machiningLength = 0, movingLength = 0, minPower = Infinity, maxPower = -Infinity, runIndex = 0
  for (let i = 0; i < path.kinds.length; i++) {
    if (i && i % 8192 === 0) { await pause(); signal?.throwIfAborted() }
    while (path.runs && runIndex < path.runs.length - 1 && i >= path.runs[runIndex].last) runIndex++
    const run = path.runs?.[runIndex], repeats = run?.count ?? 1
    const at = i * 6, p = path.positions, kind = path.kinds[i]
    counts[kind] += repeats
    const distance = Math.hypot(p[at + 3] - p[at], p[at + 4] - p[at + 1], p[at + 5] - p[at + 2]) * repeats
    length += distance
    if (kind === 2) machiningLength += distance
    else movingLength += distance
    if (kind === 2 || kind === 3) { minPower = Math.min(minPower, path.powers[i]); maxPower = Math.max(maxPower, path.powers[i]) }
  }
  return { counts, length, machiningLength, movingLength, power: minPower === Infinity ? null : [minPower, maxPower],
    bounds: path.bounds ? { min: [...path.bounds.min], max: [...path.bounds.max] } : null, end: [...path.end] }
}

async function geometry(path: PathData, limit: number, signal?: AbortSignal): Promise<ComparisonGeometry> {
  const source = path.display ?? path, count = Math.min(limit, source.kinds.length)
  const positions = new Float32Array(count * 6), kinds = new Uint8Array(count), powers = new Float32Array(count), lines = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    if (i && i % 8192 === 0) { await pause(); signal?.throwIfAborted() }
    const index = count === 1 ? 0 : Math.round(i * (source.kinds.length - 1) / (count - 1))
    positions.set(source.positions.subarray(index * 6, index * 6 + 6), i * 6)
    kinds[i] = source.kinds[index]; powers[i] = source.powers[index]; lines[i] = source.lines[index]
  }
  return { positions, kinds, powers, lines, common: new Uint8Array(count), sourceCount: source.kinds.length,
    sampled: source.kinds.length > limit || !!path.display?.sampled || !!path.display?.repeatLimited }
}

function key(data: ComparisonGeometry, index: number, precision: number, comparePower: boolean) {
  const p = data.positions, at = index * 6
  const a = [0, 1, 2].map(axis => Math.round(p[at + axis] / precision)).join(',')
  const b = [3, 4, 5].map(axis => Math.round(p[at + axis] / precision)).join(',')
  const coordinates = data.kinds[index] === 3 ? b : a < b ? a + '|' + b : b + '|' + a
  return data.kinds[index] + ':' + coordinates + (comparePower ? ':S' + data.powers[index] : '')
}

/** Compare retained geometry as an unordered multiset, with one-to-one duplicate matching.
 * Rounded cells are deliberate: this is not a nearest-neighbour distance tolerance or
 * an equivalence check for differently tessellated curves / machine execution order.
 */
export async function comparePaths(primary: PathData, secondary: PathData, options: ComparisonOptions = {}): Promise<PathComparison> {
  const precision = options.quantization ?? 0.001
  if (!Number.isFinite(precision) || precision < 0.000001 || precision > 10) throw new Error('坐标取整精度需为 0.000001～10 mm。')
  const limit = options.maxEntries ?? maxComparisonEntries
  if (!Number.isInteger(limit) || limit < 1 || limit > maxComparisonEntries) throw new Error('对比显示上限无效。')
  const signal = options.signal
  signal?.throwIfAborted()
  const a = await geometry(primary, limit, signal), b = await geometry(secondary, limit, signal)
  const total = a.kinds.length + b.kinds.length
  const report = (done: number) => options.onProgress?.(done, total)
  report(0)
  const heads = new Map<string, number>(), next = new Int32Array(b.kinds.length).fill(-1)
  for (let i = 0; i < b.kinds.length; i++) {
    if (i % 4096 === 0) { report(i); await pause(); signal?.throwIfAborted() }
    const hash = key(b, i, precision, !!options.comparePower)
    next[i] = heads.get(hash) ?? -1
    heads.set(hash, i)
  }
  let common = 0
  for (let i = 0; i < a.kinds.length; i++) {
    if (i % 4096 === 0) { report(b.kinds.length + i); await pause(); signal?.throwIfAborted() }
    const hash = key(a, i, precision, !!options.comparePower), match = heads.get(hash)
    if (match === undefined) continue
    a.common[i] = b.common[match] = 1
    common++
    if (next[match] === -1) heads.delete(hash)
    else heads.set(hash, next[match])
  }
  const summaryA = await summarize(primary, signal), summaryB = await summarize(secondary, signal)
  signal?.throwIfAborted(); report(total)
  return { a, b, common, aOnly: a.kinds.length - common, bOnly: b.kinds.length - common,
    summaryA, summaryB, quantization: precision, comparePower: !!options.comparePower }
}
