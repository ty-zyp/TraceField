import type { PathData } from './gcode'

export interface TimeParameters {
  feedMode: 'program' | 'manual'; feedUnit: 'minute' | 'second'
  workSpeed: number; rapidSpeed: number; zSpeed: number
  acceleration: number; pointMs: number; instructionMs: number; extraSeconds: number; copies: number
  calibrationFactor?: number
}
// Editable calculation examples, not machine presets. F is preferred over workSpeed.
export const defaultTimeParameters: TimeParameters = {
  feedMode: 'program', feedUnit: 'minute', workSpeed: 50, rapidSpeed: 100, zSpeed: 5,
  acceleration: 0, pointMs: 0, instructionMs: 0, extraSeconds: 0, copies: 1, calibrationFactor: 1,
}
export const minTimeCalibration = 0.1
export const maxTimeCalibration = 10
export function validTimeCalibration(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= minTimeCalibration && value <= maxTimeCalibration
}
export function calibrationFromMeasurement(rawSeconds: number, actualSeconds: number): number | null {
  if (!Number.isFinite(rawSeconds) || rawSeconds <= 0 || !Number.isFinite(actualSeconds) || actualSeconds <= 0) return null
  const factor = actualSeconds / rawSeconds
  return validTimeCalibration(factor) ? factor : null
}
export interface TimeEstimate { moving: number; point: number; overhead: number; rawSeconds: number; seconds: number; constant: number; instructions: number; points: number; missing: number }
export function validTimeParameters(p: TimeParameters) {
  return ['program', 'manual'].includes(p.feedMode) && ['minute', 'second'].includes(p.feedUnit) &&
    [p.workSpeed, p.rapidSpeed, p.zSpeed].every(v => Number.isFinite(v) && v > 0 && v <= 1e6) &&
    [p.acceleration, p.pointMs, p.instructionMs, p.extraSeconds].every(v => Number.isFinite(v) && v >= 0 && v <= 1e9) &&
    Number.isInteger(p.copies) && p.copies >= 1 && p.copies <= 1e6
    && (p.calibrationFactor === undefined || validTimeCalibration(p.calibrationFactor))
}
export async function estimateTime(path: PathData, p: TimeParameters, signal?: AbortSignal): Promise<TimeEstimate> {
  if (!validTimeParameters(p)) throw new Error('请填写有效的正速度、非负等待时间和整数份数。')
  const result: TimeEstimate = { moving: 0, point: 0, overhead: 0, rawSeconds: 0, seconds: 0, constant: 0, instructions: 0, points: 0, missing: 0 }
  const runs = path.runs ?? [{ first: 0, last: path.lines.length, count: 1 }]
  let processed = 0
  for (const run of runs) {
    for (let first = run.first; first < run.last;) {
      if (++processed % 10000 === 0) { await new Promise(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted() }
      let last = first + 1, length = 0, zLength = 0
      while (last < run.last && path.lines[last] === path.lines[first]) last++
      for (let i = first; i < last; i++) {
        const at = i * 6, a = path.positions
        length += Math.hypot(a[at+3]-a[at], a[at+4]-a[at+1], a[at+5]-a[at+2])
        zLength += Math.abs(a[at+5]-a[at+2])
      }
      const kind = path.kinds[first], isPoint = kind === 3
      const rapid = path.motions[first] === 0 || isPoint
      const feed = path.feeds[first]
      if (!rapid && p.feedMode === 'program' && !(feed > 0)) result.missing += run.count
      const speed = rapid ? p.rapidSpeed : p.feedMode === 'program' && feed > 0
        ? feed / (p.feedUnit === 'minute' ? 60 : 1) : p.workSpeed
      const duration = Math.max(length / speed, zLength / p.zSpeed)
      const effectiveSpeed = duration > 0 ? length / duration : speed
      const acceleration = p.acceleration
      // Optional stop-at-each-source-instruction model; arc tessellation is one instruction.
      const moving = !acceleration || !length ? duration : length < effectiveSpeed ** 2 / acceleration
        ? 2 * Math.sqrt(length / acceleration) : duration + effectiveSpeed / acceleration
      result.moving += moving * run.count
      result.constant += duration * run.count
      result.instructions += run.count
      if (isPoint) result.points += run.count
      first = last
    }
  }
  signal?.throwIfAborted()
  result.point = result.points * p.pointMs / 1000
  result.overhead = result.instructions * p.instructionMs / 1000 + p.extraSeconds
  result.rawSeconds = (result.moving + result.point + result.overhead) * p.copies
  result.seconds = result.rawSeconds * (p.calibrationFactor ?? 1)
  return result
}
export function formatDuration(seconds: number) {
  if (!Number.isFinite(seconds)) return '超出可估算范围'
  const s = Math.ceil(seconds)
  return `${Math.floor(s / 3600)} 小时 ${Math.floor(s % 3600 / 60)} 分 ${s % 60} 秒`
}
