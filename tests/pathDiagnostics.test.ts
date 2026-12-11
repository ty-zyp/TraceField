import { expect, it } from 'vitest'
import { parseGcode, locate } from '../src/shared/gcode'
import { inspectInstructions, findingAt } from '../src/shared/pathDiagnostics'
import { cleanPreferences } from '../src/shared/desktop'

it('treats a tessellated arc as a complete motion for length thresholds', () => {
  const path = parseGcode('G1X10\nG3X-10I-10')
  const result = inspectInstructions(path, 20, 100, -1, 1)
  expect(result).toHaveLength(1)
  expect(result[0].count).toBe(1)
  const target = findingAt(result[0], 0)!
  expect(target.line).toBe(2)
  expect(locate(path, target.distance)?.position).toEqual([-10,0,0])
})
it('navigates interleaved repeated instructions in execution order without expanding loops', () => {
  const path = parseGcode('G91\nG1F100\nM98L1000000\nG1X2\nG1Y3\nM99')
  const group = inspectInstructions(path, 1, 1, -1, 1).find(group => group.reason === '坐标长距离移动')!
  expect(group.count).toBe(2000000)
  expect(group.ranges).toHaveLength(2)
  for (const [index, distance, line] of [[0,2,4], [1,5,5], [2,7,4], [1999999,5000000,5]]) {
    expect(findingAt(group, index)).toEqual({ distance, line })
  }
  expect(findingAt(group, -1)).toBeNull()
  expect(findingAt(group, group.count)).toBeNull()
})
it('navigates only Z-violating passes, including descending repeats', () => {
  const path = parseGcode('G91\nG1F100\nM98L20\nG1Z-1\nM99')
  const group = inspectInstructions(path,100,100,-10,0)[0]
  expect(group.count).toBe(10)
  expect(locate(path, findingAt(group,0)!.distance)?.position[2]).toBe(-11)
  expect(locate(path, findingAt(group,9)!.distance)?.position[2]).toBe(-20)
})
it('sanitizes and preserves saved display switches while accepting older settings', () => {
  expect(cleanPreferences({})).toMatchObject({ showGuides:true,showInstruction:true,analysisOpen:false })
  expect(cleanPreferences({showGuides:false,showInstruction:false,analysisOpen:true})).toMatchObject({showGuides:false,showInstruction:false,analysisOpen:true})
  expect(cleanPreferences({showGuides:'no',analysisOpen:'yes'})).toMatchObject({showGuides:true,analysisOpen:false})
})

it('bounds stored diagnostic ranges without dropping the total number of findings', () => {
  const path = parseGcode('G91\n' + 'G0X2\n'.repeat(10005))
  const group = inspectInstructions(path,100,1,-1,1)[0]
  expect(group.count).toBe(10005)
  expect(group.ranges).toHaveLength(10000)
  expect(group.limited).toBe(true)
  expect(findingAt(group,9999)).toEqual({ line:10001,distance:20000 })
  expect(findingAt(group,10000)).toBeNull()
})
