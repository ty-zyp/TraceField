import type { GcodeLineRange } from './gcodeFile'

const optionLimit = 101

function positiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

export function sectionCount(total: number, size: number): number {
  if (!positiveInteger(total) || !positiveInteger(size)) return 0
  // Keep exact boundaries even when the inputs approach MAX_SAFE_INTEGER.
  return Number((BigInt(total) - 1n) / BigInt(size) + 1n)
}

export function sectionRange(total: number, size: number, section: number): GcodeLineRange | null {
  const count = sectionCount(total, size)
  if (!positiveInteger(section) || section > count) return null
  const first = Number(BigInt(section - 1) * BigInt(size) + 1n)
  return { first, last: first + Math.min(size - 1, total - first) }
}

export function sectionAtRange(total: number, size: number, range?: GcodeLineRange): number | null {
  if (!sectionCount(total, size) || !range || !positiveInteger(range.first) || !positiveInteger(range.last)) return null
  if (range.first > range.last || range.last > total) return null
  const section = Number((BigInt(range.first) - 1n) / BigInt(size) + 1n)
  const expected = sectionRange(total, size, section)!
  return range.first === expected.first && range.last === expected.last ? section : null
}

export function sectionOptions(total: number, size: number, target: number): number[] {
  const count = sectionCount(total, size)
  if (!count) return []
  if (count <= optionLimit) return Array.from({ length: count }, (_, index) => index + 1)

  // Only allocate a small neighborhood, including the endpoints for navigation.
  const current = positiveInteger(target) ? Math.min(target, count) : 1
  const interiorCount = optionLimit - 2
  const first = Math.max(2, Math.min(count - interiorCount, current - Math.floor(interiorCount / 2)))
  return [1, ...Array.from({ length: interiorCount }, (_, index) => first + index), count]
}
