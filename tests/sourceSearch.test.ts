import { expect, it, vi } from 'vitest'
import { loadGcodeFile, sourcePageLines, type GcodeSourceIndex } from '../src/shared/gcodeFile'
import { highlightSourceText, locateSourceMatch, searchSource, type SearchPageCache } from '../src/shared/sourceSearch'

async function indexed(text: string) {
  const file = new Blob([text])
  const { sourceIndex: index } = await loadGcodeFile(file)
  return { file, index }
}

it('counts literal case-insensitive matching lines including comments and skipped commands', async () => {
  const { file, index } = await indexed('G90\r\nG1X1 ; G1\r#g1 comment\n:G101 device\nG101\n; a.*[x] A.*[X]\nM2\n; g1 after end')
  const result = await searchSource(file, index, 'g1')
  expect(result.count).toBe(5)
  expect(result.firstLine).toBe(2)
  const lines = []
  for (let i = 1; i <= result.count; i++) lines.push(await locateSourceMatch(file, index, 'g1', result, i))
  expect(lines).toEqual([2, 3, 4, 5, 8])
  expect((await searchSource(file, index, 'a.*[x]')).count).toBe(1)
  expect((await searchSource(file, index, 'absent')).firstLine).toBeNull()
  await expect(searchSource(file, index, '  ')).rejects.toThrow('单行文本')
  await expect(searchSource(file, index, 'G1\nG2')).rejects.toThrow('单行文本')
})

it('locates sparse matches across empty pages and reuses only the current result page', async () => {
  const rows = Array<string>(sourcePageLines * 4 + 1).fill('; filler')
  const expected = [1024, 1025, 1026, 4097]
  for (const line of expected) rows[line - 1] = '; 中文 target'
  const { file, index } = await indexed(rows.join('\r\n'))
  const result = await searchSource(file, index, 'TARGET')
  expect([...result.pageEnds]).toEqual([1, 3, 3, 3, 4])
  const cache: SearchPageCache = { page: -1, lines: [] }
  const read = vi.spyOn(file, 'slice')
  for (const ordinal of [1, 2, 3, 4, 3]) {
    expect(await locateSourceMatch(file, index, 'TARGET', result, ordinal, cache)).toBe(expected[ordinal - 1])
  }
  expect(read).toHaveBeenCalledTimes(4)
  expect(cache.lines).toEqual([1025, 1026])
  await expect(locateSourceMatch(file, index, 'TARGET', result, 0)).rejects.toThrow('序号')
  await expect(locateSourceMatch(file, index, 'TARGET', result, 5)).rejects.toThrow('序号')
})

it('preserves CRLF and UTF-8 characters split across a byte chunk boundary', async () => {
  const padding = (';' + 'a'.repeat(1022) + '\n').repeat(4095)
  for (const ending of ['\r\n; 测试\rG1X1\n', '测试\nG1X1']) {
    const { file, index } = await indexed(padding + ';' + 'a'.repeat(1022) + ending)
    const result = await searchSource(file, index, '测试')
    expect(result.count).toBe(1)
    expect(await locateSourceMatch(file, index, '测试', result, 1)).toBe(ending.startsWith('\r') ? 4097 : 4096)
    const motion = await searchSource(file, index, 'g1x1')
    expect(await locateSourceMatch(file, index, 'g1x1', motion, 1)).toBe(ending.startsWith('\r') ? 4098 : 4097)
  }
})

it('keeps dense two-million-line search metadata bounded by source pages', async () => {
  const count = 2_000_000
  const file = new Blob(['G1X1\n'.repeat(count)])
  const index: GcodeSourceIndex = {
    lineCount: count + 1, pointMode: false,
    offsets: Array.from({ length: Math.ceil((count + 1) / sourcePageLines) }, (_, i) => i * sourcePageLines * 5),
  }
  const updates: number[] = []
  const result = await searchSource(file, index, 'G1', progress => updates.push(progress.processedBytes))
  expect(result.count).toBe(count)
  expect(result.pageEnds.byteLength).toBeLessThan(8_000)
  expect(await locateSourceMatch(file, index, 'G1', result, count)).toBe(count)
  expect(updates[0]).toBe(0)
  expect(updates.at(-1)).toBe(file.size)
  const controller = new AbortController()
  await expect(searchSource(file, index, 'G1', progress => {
    if (progress.processedBytes) controller.abort()
  }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
}, 15_000)

it('reports read errors and changed source instead of returning misleading results', async () => {
  const { file, index } = await indexed('G1X1\nG1X2')
  const result = await searchSource(file, index, 'G1')
  await expect(searchSource(new Blob(['G1X1']), index, 'G1')).rejects.toThrow('源码已改变')
  await expect(locateSourceMatch(new Blob(['G0X1\nG1X2']), index, 'G1', result, 2)).rejects.toThrow('源码已改变')
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
  try {
    await expect(searchSource({ name: 'moved.gcode', url: 'viewer-file://missing/', size: 9 }, index, 'G1')).rejects.toThrow('无法读取原文件')
  } finally {
    vi.unstubAllGlobals()
  }
})

it('preserves source text while highlighting literal matches with a bounded number of parts', () => {
  const text = '; <script> G1 g1 .*[] 测试'
  const highlighted = highlightSourceText(text, 'g1')
  expect(highlighted.parts.filter(part => part.match).map(part => part.text)).toEqual(['G1', 'g1'])
  expect(highlighted.parts.map(part => part.text).join('')).toBe(text)
  expect(highlightSourceText(text, '.*[]').parts.filter(part => part.match)).toEqual([{ text: '.*[]', match: true }])
  const dense = highlightSourceText('x'.repeat(1_000_000), 'x')
  expect(dense.limited).toBe(true)
  expect(dense.parts.filter(part => part.match)).toHaveLength(200)
  expect(dense.parts.map(part => part.text).join('')).toHaveLength(1_000_000)
})
