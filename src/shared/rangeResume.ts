import type { GcodeLineRange } from './gcodeFile'
export interface RecentRange { file: string; first: number; last: number; size: number; updatedAt: number }
export function cleanRecentRanges(value: unknown): RecentRange[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is RecentRange => !!item && typeof item.file === 'string' && item.file.length <= 4096
    && [item.first, item.last, item.size].every(Number.isSafeInteger) && item.first >= 1 && item.last >= item.first
    && item.size >= 1 && item.size <= 2_000_000 && Number.isFinite(item.updatedAt)).slice(-10)
    .map(item => ({ file: item.file, first: item.first, last: item.last, size: item.size, updatedAt: item.updatedAt }))
}
export function rememberRange(ranges: RecentRange[], file: string, range: GcodeLineRange, size: number): RecentRange[] {
  return cleanRecentRanges([...ranges.filter(item => item.file !== file), { file, ...range, size, updatedAt: Date.now() }])
}
