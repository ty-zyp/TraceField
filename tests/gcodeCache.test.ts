import { expect, it, vi } from 'vitest'
import { GcodeRangeCache, checkpointLineInterval, loadGcodeFile, maxCheckpointBytes, maxParserCheckpoints } from '../src/shared/gcodeFile'
import { parseGcode, parseGcodeLines, type GcodeParserCheckpoint, type PathData } from '../src/shared/gcode'

function equalPaths(a: PathData, b: PathData) {
  for (const key of ['positions', 'feeds', 'motions', 'kinds', 'powers', 'lines', 'distances'] as const) {
    expect([...a[key]], key).toEqual([...b[key]])
  }
  for (const key of ['end', 'bounds', 'issue', 'ignored', 'skipped', 'diagnostics', 'runs', 'loops', 'totalDistance'] as const) {
    expect(a[key], key).toEqual(b[key])
  }
}

it('restores a later range from a real modal checkpoint and skips prefix file reads', async () => {
  const rows = ['G91', 'M4S80', 'G1X2F600', 'M8S999', 'G999', ...Array<string>(150_000).fill('; padding'), 'G1X3', 'G1Y4']
  const file = new Blob([rows.join('\r\n')])
  const initial = await loadGcodeFile(file)
  expect(initial.sourceIndex.checkpoints?.length).toBeGreaterThanOrEqual(2)
  const read = vi.spyOn(file, 'slice')
  const range = { first: rows.length - 1, last: rows.length }
  const fast = await loadGcodeFile(file, structuredClone(initial.sourceIndex), range)
  expect(fast.loadInfo?.checkpoint).toBe(true)
  expect(fast.loadInfo?.fromLine).toBe(2 * checkpointLineInterval + 1)
  expect(fast.loadInfo!.scannedLines).toBeLessThan(20_000)
  expect(read.mock.calls[0][0]).toBeGreaterThan(0)
  const reference = await loadGcodeFile(file, { ...initial.sourceIndex, checkpoints: [] }, range)
  equalPaths(fast.path, reference.path)
  expect([...fast.path.positions]).toEqual([2, 0, 0, 5, 0, 0, 5, 0, 0, 5, 4, 0])
  expect([...fast.path.powers]).toEqual([80, 80])
  expect(fast.path.ignored?.count).toBe(1)
})

it('preserves crystal pending-height conversion, point parameters, units and prefix reports', async () => {
  const prefix = [';gc={"process":"crystal","offset":{"z":30},"refractiveRate":1.5}',
    'G90G21', '; element 0 absolute-z-start h=30', 'G0Z100', 'G91', 'M4S80', 'M8S999',
    'G25X1Y2F600S250', 'G0Z-1', 'G20', 'G1X1', 'G102', 'G999', '; element 1 absolute-z-start h=29']
  const rows = [...prefix, ...Array<string>(checkpointLineInterval - prefix.length + 30).fill('; pad'),
    'G25X1Y1T0.27', 'G21', 'G90', 'G0Z101', 'G103', 'G999', 'G25X10Y5S100']
  const file = new Blob([rows.join('\n')])
  const initial = await loadGcodeFile(file)
  const range = { first: checkpointLineInterval + 20, last: rows.length }
  const fast = await loadGcodeFile(file, structuredClone(initial.sourceIndex), range)
  const reference = await loadGcodeFile(file, { ...initial.sourceIndex, checkpoints: [] }, range)
  expect(fast.loadInfo?.checkpoint).toBe(true)
  equalPaths(fast.path, reference.path)
  expect(fast.path.crystal).toBe(true)
  expect(fast.path.skipped?.count).toBe(2)
  expect(fast.path.ignored?.count).toBe(2)
})

it('never captures a partial M98 body and restores correctly before and after a large loop', async () => {
  const rows = ['G91', ...Array<string>(65_000).fill('; prefix'), 'M98L5',
    ...Array<string>(2_000).fill('G1X1F100'), 'M99',
    ...Array<string>(66_000).fill('; suffix'), 'G1Y2']
  const file = new Blob([rows.join('\n')])
  const initial = await loadGcodeFile(file)
  expect(initial.sourceIndex.checkpoints?.some(item => item.line === checkpointLineInterval)).toBe(false)
  const inside = { first: 65_520, last: 65_522 }
  const fastInside = await loadGcodeFile(file, structuredClone(initial.sourceIndex), inside)
  const referenceInside = await loadGcodeFile(file, { ...initial.sourceIndex, checkpoints: [] }, inside)
  expect(fastInside.loadInfo?.checkpoint).toBe(false)
  equalPaths(fastInside.path, referenceInside.path)
  expect(fastInside.path.loops?.[0].count).toBe(5)
  const after = { first: rows.length, last: rows.length }
  const fastAfter = await loadGcodeFile(file, structuredClone(initial.sourceIndex), after)
  const referenceAfter = await loadGcodeFile(file, { ...initial.sourceIndex, checkpoints: [] }, after)
  expect(fastAfter.loadInfo?.checkpoint).toBe(true)
  equalPaths(fastAfter.path, referenceAfter.path)
  expect(fastAfter.path.end).toEqual([10_000, 2, 0])
})

it('carries accepted checkpoint state through the generator without copying geometry', () => {
  const checkpoints: GcodeParserCheckpoint[] = []
  const source = ['G91', 'M3S200', 'G1X2', 'M98L3', 'G1Y4', 'M99', 'G1Z5', 'G1X1']
  const parser = parseGcodeLines(false, { first: 8, last: 8, checkpointInterval: 2,
    onCheckpoint: checkpoint => checkpoints.push(checkpoint) })
  parser.next()
  for (const row of source) parser.next(row)
  const full = parser.next(null)
  if (!full.done) throw Error('unfinished parser')
  expect(checkpoints.map(item => item.line)).toEqual([2, 6])
  const resume = structuredClone(checkpoints.at(-1)!)
  expect(JSON.stringify(resume)).not.toContain('positions')
  const resumed = parseGcodeLines(false, { first: 8, last: 8, resume })
  resumed.next()
  for (const row of source.slice(resume.line)) resumed.next(row)
  const result = resumed.next(null)
  if (!result.done) throw Error('unfinished parser')
  equalPaths(result.value, full.value)
  expect(result.value.end).toEqual([3, 12, 5])
})

it('invalidates both line offsets and parser state when the source version is replaced', async () => {
  const old = new Blob(['G91\nG1X2\n', '; pad\n'.repeat(checkpointLineInterval), 'G1X3'])
  const initial = await loadGcodeFile(old)
  const replacement = new Blob(['G90\nG1Y9\n', '; pad\n'.repeat(checkpointLineInterval), 'G1Y4'])
  expect(replacement.size).toBe(old.size)
  const range = { first: initial.sourceIndex.lineCount, last: initial.sourceIndex.lineCount }
  const loaded = await loadGcodeFile(replacement, initial.sourceIndex, range)
  expect(loaded.sourceIndex.identity).not.toBe(initial.sourceIndex.identity)
  expect(loaded.loadInfo?.checkpoint).toBe(false)
  expect([...loaded.path.positions]).toEqual([0, 9, 0, 0, 4, 0])
})

it('carries the global non-reusable loop execution budget through safe checkpoints', () => {
  const checkpoints: GcodeParserCheckpoint[] = []
  const parser = parseGcodeLines(false, { checkpointInterval: 1,
    onCheckpoint: checkpoint => checkpoints.push(checkpoint) })
  parser.next()
  for (const row of ['G91', 'M98L2', 'G92X0', 'G1X1', 'M99', '; after']) parser.next(row)
  parser.next(null)
  const resume = structuredClone(checkpoints.find(checkpoint => checkpoint.line === 5)!)
  expect(resume.replayedLines).toBe(2)
  resume.replayedLines = 20_000_000
  const resumed = parseGcodeLines(false, { first: 6, resume })
  resumed.next()
  for (const row of ['M98L2', 'G92X0', 'G1X1', 'M99']) resumed.next(row)
  const result = resumed.next(null)
  if (!result.done) throw Error('unfinished parser')
  expect(result.value.diagnostics.some(group => group.reason.includes('执行保护上限'))).toBe(true)
  expect(result.value.end).toEqual([3, 0, 0])
})

it('does not reuse checkpoints for a replacement File with identical name, size and modification time', async () => {
  const suffix = '; pad\n'.repeat(checkpointLineInterval) + 'G1X3'
  const first = new File(['G91\nG1X2\n', suffix], 'print.gcode', { lastModified: 12345 })
  const replacement = new File(['G90\nG1Y9\n', suffix], 'print.gcode', { lastModified: 12345 })
  expect(replacement.size).toBe(first.size)
  const initial = await loadGcodeFile(first)
  const range = { first: initial.sourceIndex.lineCount, last: initial.sourceIndex.lineCount }
  const loaded = await loadGcodeFile(replacement, structuredClone(initial.sourceIndex), range)
  expect(loaded.sourceIndex.identity).not.toBe(initial.sourceIndex.identity)
  expect(loaded.loadInfo?.checkpoint).toBe(false)
  expect([...loaded.path.positions]).toEqual([0, 9, 0, 3, 9, 0])
  const cache = new GcodeRangeCache()
  cache.set(first, range, await loadGcodeFile(first, initial.sourceIndex, range))
  expect(cache.get(replacement, range)).toBeUndefined()
})

it('reuses state across explicit same-version worker clones and invalidates a changed owner token', async () => {
  const bytes = ['G91\nG1X2\n', '; pad\n'.repeat(checkpointLineInterval), 'G1X3']
  const first = new File(bytes, 'print.gcode', { lastModified: 12345 })
  const clone = new File(bytes, first.name, { lastModified: first.lastModified })
  const initial = await loadGcodeFile(first, undefined, undefined, undefined, 'opened-source-v1')
  const range = { first: initial.sourceIndex.lineCount, last: initial.sourceIndex.lineCount }
  const cached = await loadGcodeFile(clone, structuredClone(initial.sourceIndex), range, undefined, 'opened-source-v1')
  expect(cached.loadInfo?.checkpoint).toBe(true)
  expect(cached.path.end).toEqual([5, 0, 0])
  const replacement = new File(['G90\nG1Y9\n', bytes[1], bytes[2]], first.name, { lastModified: first.lastModified })
  const replaced = await loadGcodeFile(replacement, structuredClone(initial.sourceIndex), range, undefined, 'opened-source-v2')
  expect(replaced.loadInfo?.checkpoint).toBe(false)
  expect(replaced.sourceIndex.identity).not.toBe(initial.sourceIndex.identity)
  expect(replaced.path.end).toEqual([3, 9, 0])
})

it('retains bounded completed ranges by reference, uses LRU order and respects source identity', async () => {
  const file = new Blob(['G91\nG1X1\nG1Y2\nG1Z3'])
  const ranges = [{ first: 2, last: 2 }, { first: 3, last: 3 }, { first: 4, last: 4 }]
  const results = await Promise.all(ranges.map(range => loadGcodeFile(file, undefined, range)))
  const cache = new GcodeRangeCache(1_000_000, 2)
  expect(cache.set(file, ranges[0], results[0])).toBe(true)
  cache.set(file, ranges[1], results[1])
  const cached = cache.get(file, ranges[0])!
  expect(cached.path).toBe(results[0].path)
  expect(cached.path.positions).toBe(results[0].path.positions)
  expect(cached.loadInfo).toMatchObject({ cacheHit: true, scannedLines: 0 })
  cache.set(file, ranges[2], results[2])
  expect(cache.get(file, ranges[1])).toBeUndefined()
  expect(cache.get(file, ranges[0])).toBeDefined()
  expect(cache.get(new Blob([await file.arrayBuffer()]), ranges[0])).toBeUndefined()
  expect(cache.stats()).toMatchObject({ entries: 2 })
  expect(cache.stats().bytes).toBeLessThanOrEqual(1_000_000)
  const huge = new Blob(['G91\n', 'G1X1\n'.repeat(18_000)])
  const hugeRange = { first: 2, last: 18_001 }
  const hugeResult = await loadGcodeFile(huge, undefined, hugeRange)
  expect(cache.set(huge, hugeRange, hugeResult)).toBe(false)
  expect(cache.get(file, ranges[0])).toBeDefined()
  const tiny = new GcodeRangeCache(100, 3)
  expect(tiny.set(file, ranges[0], results[0])).toBe(false)
  expect(tiny.stats()).toEqual({ entries: 0, bytes: 0 })
  cache.clear()
  expect(cache.stats()).toEqual({ entries: 0, bytes: 0 })
})

it('returns the actual loaded range and adjustment on cache hits, including its shorter alias', async () => {
  const file = new Blob(['G91\nG1X1\nG1Y2'])
  const actual = { first: 2, last: 2 }, requested = { first: 2, last: 100 }
  const result = await loadGcodeFile(file, undefined, actual)
  result.rangeAdjustment = { requested, attempts: 2 }
  const cache = new GcodeRangeCache()
  cache.set(file, requested, result)
  expect(cache.get(file, requested)).toMatchObject({ loadedRange: actual, rangeAdjustment: { requested, attempts: 2 } })
  expect(cache.get(file, actual)?.rangeAdjustment).toBeUndefined()
  expect(cache.get(file, { first: 3, last: 100 })).toBeUndefined()
  expect(cache.stats().entries).toBe(1)
})

it('bounds retained checkpoint metadata while keeping coverage near both file ends', async () => {
  const rows = (maxParserCheckpoints + 2) * checkpointLineInterval + 2
  const file = new Blob(['G91\n', ';\n'.repeat(rows), 'G1X1'])
  const result = await loadGcodeFile(file)
  const checkpoints = result.sourceIndex.checkpoints!
  expect(result.overview).toBe(true)
  expect(checkpoints.length).toBeLessThanOrEqual(maxParserCheckpoints)
  expect(JSON.stringify(checkpoints).length * 2).toBeLessThanOrEqual(maxCheckpointBytes)
  expect(checkpoints[0].line).toBe(checkpointLineInterval)
  expect(checkpoints.at(-1)!.line).toBeGreaterThan(rows - checkpointLineInterval)
  const range = { first: result.sourceIndex.lineCount, last: result.sourceIndex.lineCount }
  const last = await loadGcodeFile(file, result.sourceIndex, range)
  expect(last.loadInfo?.checkpoint).toBe(true)
  expect(last.loadInfo!.scannedLines).toBeLessThan(checkpointLineInterval)
  expect(last.path.end).toEqual([1, 0, 0])
}, 60_000)

it('executes repeated identical relative/absolute blocks and pulses instead of caching their motion result', () => {
  const moves = 'G1X2F600\n'.repeat(3)
  const relative = parseGcode('G91\nM4S80\n' + moves)
  expect(relative.end).toEqual([6, 0, 0])
  expect([...relative.positions]).toEqual([0, 0, 0, 2, 0, 0, 2, 0, 0, 4, 0, 0, 4, 0, 0, 6, 0, 0])
  expect([...relative.lines]).toEqual([3, 4, 5])
  expect([...relative.feeds]).toEqual([600, 600, 600])
  expect([...relative.powers]).toEqual([80, 80, 80])
  const absolute = parseGcode('G90\nM4S80\n' + moves)
  expect(absolute.end).toEqual([2, 0, 0])
  expect([...absolute.lines]).toEqual([3])
  const points = parseGcode('G25X2S100T0.27\n'.repeat(3))
  expect([...points.lines]).toEqual([1, 2, 3])
  expect([...points.distances]).toEqual([1, 2, 3])
  expect([...points.powers]).toEqual([100, 100, 100])
  const auxiliary = parseGcode('M4S80\nM8S999\nM8S999\nG1X2')
  expect([...auxiliary.powers]).toEqual([80])
})

it('keeps repeated invalid commands diagnostic and repeats complete arcs after lexical reuse', () => {
  const invalid = parseGcode('G91\nG999\nG999\nG999\nG1X2')
  expect(invalid.ignored?.count).toBe(3)
  expect(invalid.diagnostics[0].count).toBe(3)
  expect(invalid.end).toEqual([2, 0, 0])
  const arcs = parseGcode('G3I1\n'.repeat(3))
  const firstEnd = arcs.distances[arcs.lines.lastIndexOf(1)]
  expect(arcs.issue).toBeNull()
  expect([...new Set(arcs.lines)]).toEqual([1, 2, 3])
  expect(arcs.distances.at(-1)).toBeCloseTo(firstEnd * 3, 10)
  expect(arcs.end).toEqual([0, 0, 0])
})
