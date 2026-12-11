import { expect, it } from 'vitest'
import { sectionAtRange, sectionCount, sectionOptions, sectionRange } from '../src/shared/gcodeSections'

const total = 15_839_012
const size = 1_000_000

it('provides one-based section ranges and preserves a shorter final section', () => {
  expect(sectionCount(total, size)).toBe(16)
  expect(sectionRange(total, size, 1)).toEqual({ first: 1, last: 1_000_000 })
  expect(sectionRange(total, size, 3)).toEqual({ first: 2_000_001, last: 3_000_000 })
  expect(sectionRange(total, size, 16)).toEqual({ first: 15_000_001, last: total })
  expect(sectionCount(2_000_000, size)).toBe(2)
  expect(sectionRange(2_000_000, size, 2)).toEqual({ first: 1_000_001, last: 2_000_000 })
  expect(sectionRange(5, 100, 1)).toEqual({ first: 1, last: 5 })
})

it('recalculates sections after the load size changes', () => {
  expect(sectionCount(total, 2_000_000)).toBe(8)
  expect(sectionRange(total, 2_000_000, 3)).toEqual({ first: 4_000_001, last: 6_000_000 })
  expect(sectionAtRange(total, 2_000_000, { first: 2_000_001, last: 3_000_000 })).toBeNull()
  expect(sectionAtRange(total, size, { first: 2_000_001, last: 3_000_000 })).toBe(3)
})

const invalidNumbers = [0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, Number(''), Number(null), undefined, null] as number[]

it.each(invalidNumbers)('rejects invalid totals and sizes (%s)', (invalid) => {
  expect(sectionCount(invalid, size)).toBe(0)
  expect(sectionCount(total, invalid)).toBe(0)
  expect(sectionRange(invalid, size, 1)).toBeNull()
  expect(sectionRange(total, invalid, 1)).toBeNull()
  expect(sectionAtRange(invalid, size, { first: 1, last: 1 })).toBeNull()
  expect(sectionAtRange(total, invalid, { first: 1, last: 1 })).toBeNull()
  expect(sectionOptions(invalid, size, 1)).toEqual([])
  expect(sectionOptions(total, invalid, 1)).toEqual([])
})

it.each([...invalidNumbers, 17])('rejects an invalid section instead of loading another section (%s)', (section) => {
  expect(sectionRange(total, size, section)).toBeNull()
})

it('recognizes only complete aligned ranges, including the last section', () => {
  expect(sectionAtRange(total, size, { first: 1, last: size })).toBe(1)
  expect(sectionAtRange(total, size, { first: 15_000_001, last: total })).toBe(16)
  expect(sectionAtRange(total, size)).toBeNull()
  for (const range of [
    { first: 1, last: 500_000 }, // Automatically reduced to fit the geometry budget.
    { first: 2, last: size + 1 }, // Custom range with the right length.
    { first: 1, last: size + 1 },
    { first: 15_000_001, last: total - 1 },
    { first: 0, last: size },
    { first: 2, last: 1 },
    { first: NaN, last: size },
    { first: 1.5, last: size },
    { first: 1, last: Infinity },
    { first: 1, last: total + 1 },
  ]) expect(sectionAtRange(total, size, range)).toBeNull()
})

it('lists every section when the number of sections fits the selector', () => {
  expect(sectionOptions(total, size, 3)).toEqual(Array.from({ length: 16 }, (_, index) => index + 1))
  expect(sectionOptions(1, size, 1)).toEqual([1])
  expect(sectionOptions(101, 1, 101)).toEqual(Array.from({ length: 101 }, (_, index) => index + 1))
})

it('bounds large selectors around the target while keeping the first and last sections', () => {
  for (const target of [1, 50, 500_000, 999_999, 1_000_000]) {
    const options = sectionOptions(1_000_000, 1, target)
    expect(options).toHaveLength(101)
    expect(options[0]).toBe(1)
    expect(options.at(-1)).toBe(1_000_000)
    expect(options).toContain(target)
    expect(new Set(options).size).toBe(options.length)
    expect(options.every((value, index) => index === 0 || value > options[index - 1])).toBe(true)
  }
  expect(sectionOptions(102, 1, 51)).toHaveLength(101)
})

it('uses a safe selector neighborhood for missing or out-of-range targets', () => {
  for (const invalid of invalidNumbers) expect(sectionOptions(1_000, 1, invalid)).toEqual(sectionOptions(1_000, 1, 1))
  expect(sectionOptions(1_000, 1, 2_000)).toEqual(sectionOptions(1_000, 1, 1_000))
})

it('keeps safe-integer boundaries exact without allocating all sections', () => {
  const maximum = Number.MAX_SAFE_INTEGER
  expect(sectionCount(maximum, maximum - 1)).toBe(2)
  expect(sectionRange(maximum, maximum - 1, 2)).toEqual({ first: maximum, last: maximum })
  expect(sectionRange(maximum, 2, sectionCount(maximum, 2))).toEqual({ first: maximum, last: maximum })
  expect(sectionAtRange(maximum, 2, { first: maximum, last: maximum })).toBe(sectionCount(maximum, 2))
  const options = sectionOptions(maximum, 1, maximum - 1)
  expect(options).toHaveLength(101)
  expect(options[0]).toBe(1)
  expect(options.at(-1)).toBe(maximum)
  expect(options).toContain(maximum - 1)
})
