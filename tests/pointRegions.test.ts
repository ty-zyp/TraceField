import { expect, it } from 'vitest'
import { computePointRegion, exportPointRegion, inspectPointRegion, maxPointExportBytes, validPointBounds, type PointRegionSource, type PointScreenBox } from '../src/shared/pointRegions'
import type { XYZ } from '../src/shared/gcode'

function source(points: XYZ[], colors?: XYZ[]): PointRegionSource {
  return {
    count: points.length,
    readPosition(index, target) { target.splice(0, 3, ...points[index]) },
    readColor: colors ? (index, target) => { target.splice(0, 3, ...colors[index]) } : undefined,
  }
}
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
function screen(keep: 'inside' | 'outside' = 'inside'): PointScreenBox {
  return { projection: identity, width: 100, height: 100, from: [0, 0], to: [25, 25], keep }
}

it('validates all three bounds and includes points on each crop boundary', async () => {
  const box = { min: [-2, 1, 3] as XYZ, max: [2, 4, 8] as XYZ }
  expect(validPointBounds(box)).toBe(true)
  expect(validPointBounds({ min: [0, 3, 0], max: [1, 2, 1] })).toBe(false)
  expect(validPointBounds({ min: [0, NaN, 0], max: [1, 2, 1] })).toBe(false)
  const result = await computePointRegion([source([[-2, 1, 3], [2, 4, 8], [0, 2, 7], [2.01, 2, 7], [0, 0, 6], [0, 2, 9]])], { box })
  expect([...result.masks[0]]).toEqual([1, 1, 1, 0, 0, 0])
  expect(result.stats).toEqual({ total: 6, count: 3, bounds: box, cropped: true, isolated: false })
})

it('keeps Z slicing independent of the crop mask so widening a slice can reveal points again', async () => {
  const points = [source([[0, 0, 0], [0, 0, 1], [0, 0, 2], [0, 0, 3]])]
  const result = await computePointRegion(points, { slice: [1, 2] })
  expect([...result.masks[0]]).toEqual([1, 1, 1, 1])
  expect(result.stats.count).toBe(2)
  expect((await inspectPointRegion(points, result.masks, [0, 3])).count).toBe(4)
})

it('intersects a new crop with an earlier selection without modifying the supplied masks', async () => {
  const selected = new Uint8Array([1, 0, 1, 1])
  const result = await computePointRegion([source([[0, 0, 0], [1, 1, 1], [2, 2, 2], [3, 3, 3]])], {
    selection: [selected], box: { min: [0, 0, 0], max: [2, 2, 2] },
  })
  expect([...result.masks[0]]).toEqual([1, 0, 1, 0])
  expect([...selected]).toEqual([1, 0, 1, 1])
  expect(result.stats.count).toBe(2)
  expect(result.stats.isolated).toBe(true)
})

it('selects a screen rectangle using projected world coordinates and ignores depth outside the view', async () => {
  const points = [source([[-0.8, 0.8, 0], [-0.5, 0.5, 0], [0, 0, 0], [-0.8, 0.8, 2]])]
  const result = await computePointRegion(points, { screen: screen() })
  expect([...result.masks[0]]).toEqual([1, 1, 0, 0])
  const reverse = await computePointRegion(points, { screen: { ...screen(), from: [25, 25], to: [0, 0] } })
  expect([...reverse.masks[0]]).toEqual([1, 1, 0, 0])
})

it('keeps the outside of a rectangle and applies it only to the current crop/selection/slice', async () => {
  const points = [source([[-0.8, 0.8, 0], [0, 0, 0], [0.3, 0.3, 0.9], [0.5, 0, 0]])]
  const result = await computePointRegion(points, {
    selection: [new Uint8Array([1, 1, 1, 0])], slice: [-0.1, 0.1], screen: screen('outside'),
  })
  expect([...result.masks[0]]).toEqual([0, 1, 0, 0])
  expect(result.stats.count).toBe(1)
})

it('handles a translated projection and leaves no NaN coordinates in statistics', async () => {
  const projection = [...identity]; projection[12] = -10
  const result = await computePointRegion([source([[9.2, 0.8, 0], [0, 0, 0], [NaN, 0, 0], [Infinity, 0, 0]])], {
    screen: { ...screen(), projection },
  })
  expect([...result.masks[0]]).toEqual([1, 0, 0, 0])
  expect(result.stats.bounds).toEqual({ min: [9.2, 0.8, 0], max: [9.2, 0.8, 0] })
})

it('reports an empty crop without inventing bounds and rejects stale masks', async () => {
  const points = [source([[1, 2, 3]])]
  const empty = await computePointRegion(points, { box: { min: [10, 10, 10], max: [20, 20, 20] } })
  expect(empty.stats.count).toBe(0)
  expect(empty.stats.bounds).toBeNull()
  await expect(computePointRegion(points, { selection: [new Uint8Array(2)] })).rejects.toThrow('选区已失效')
  await expect(inspectPointRegion(points, [])).rejects.toThrow('选区已失效')
})

it('yields for cancellation during a million-point crop without changing previous selection', async () => {
  const controller = new AbortController(), count = 1_000_000
  const selected = new Uint8Array(count).fill(1)
  let reads = 0
  const points: PointRegionSource = { count, readPosition(i, target) { reads++; target[0] = i; target[1] = target[2] = 0 } }
  await expect(computePointRegion([points], {
    signal: controller.signal, selection: [selected], progress: () => controller.abort(),
  })).rejects.toThrow()
  expect(reads).toBeLessThan(count)
  expect(selected[0]).toBe(1)
  expect(selected.at(-1)).toBe(1)
})

it('exports binary PLY with transformed coordinates and original RGB, counting only selected sliced points', async () => {
  const points = [source([[100.125, -2, 3], [200, 4, 5], [300, 6, 7]], [[0, 128, 255], [255, 0, 0], [0, 255, 0]])]
  const blob = await exportPointRegion(points, [new Uint8Array([1, 0, 1])], 'ply', [0, 5])
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const text = new TextDecoder().decode(bytes)
  const headerLength = text.indexOf('end_header\n') + 'end_header\n'.length
  expect(text.slice(0, headerLength)).toContain('element vertex 1\n')
  expect(text.slice(0, headerLength)).toContain('property uchar red\n')
  const view = new DataView(bytes.buffer, headerLength)
  expect(view.getFloat64(0, true)).toBe(100.125)
  expect(view.getFloat64(8, true)).toBe(-2)
  expect(view.getFloat64(16, true)).toBe(3)
  expect([view.getUint8(24), view.getUint8(25), view.getUint8(26)]).toEqual([0, 128, 255])
  expect(bytes.length - headerLength).toBe(27)
})

it('exports coordinate-only XYZ and supplies white for sources missing RGB in a colored PLY', async () => {
  const points = [source([[1, 2, 3]], [[7, 8, 9]]), source([[4, 5, 6]])]
  const masks = [new Uint8Array([1]), new Uint8Array([1])]
  expect(await (await exportPointRegion(points, masks, 'xyz')).text()).toBe('1 2 3\n4 5 6\n')
  const bytes = new Uint8Array(await (await exportPointRegion(points, masks, 'ply')).arrayBuffer())
  const header = new TextDecoder().decode(bytes).indexOf('end_header\n') + 'end_header\n'.length
  const view = new DataView(bytes.buffer, header + 27)
  expect([view.getUint8(24), view.getUint8(25), view.getUint8(26)]).toEqual([255, 255, 255])
})

it('rejects empty exports and cancellation without returning a partial file', async () => {
  await expect(exportPointRegion([source([[1, 2, 3]])], [new Uint8Array([0])], 'ply')).rejects.toThrow('没有可导出的点')
  const controller = new AbortController(); controller.abort()
  await expect(exportPointRegion([source([[1, 2, 3]])], [new Uint8Array([1])], 'xyz', null, controller.signal)).rejects.toThrow()
})

it('checks the binary export budget before allocating output buffers', async () => {
  const count = Math.floor(maxPointExportBytes / 24) + 1
  const points: PointRegionSource = { count, readPosition(_i, target) { target[0] = target[1] = target[2] = 0 } }
  await expect(exportPointRegion([points], [new Uint8Array(count).fill(1)], 'ply')).rejects.toThrow('128 MiB')
}, 30_000)
