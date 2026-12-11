import { expect, it } from 'vitest'
import { cleanSavedViews, viewFileKey, type SavedView } from '../src/shared/viewBookmarks'
import { defaultPathFilter } from '../src/shared/pathAnalysis'
import { cleanPreferences } from '../src/shared/desktop'

const view: SavedView = { id: 'one', file: 'file-key', label: '加工起点', distance: 10,
  camera: { position: [1,2,3], target: [0,0,0], up: [0,0,1], zoom: 2, span: 100, mode: 'orbit' },
  filter: defaultPathFilter(), hideTravel: true, slice: null }
it('restores unbounded filters through JSON settings serialization', () => {
  const prefs = cleanPreferences(JSON.parse(JSON.stringify({ savedViews: [view] })))
  expect(prefs.savedViews).toEqual([view])
})
it('discards damaged cameras and bounds the stored collection', () => {
  expect(cleanSavedViews([{ ...view, camera: { ...view.camera, zoom: 0 } }, null])).toEqual([])
  expect(cleanSavedViews(Array.from({ length: 100 }, (_, i) => ({ ...view, id: String(i) })))).toHaveLength(80)
})
it('matches stable source identity and metadata rather than temporary snapshot URL', () => {
  const file = { sourceKey: 'stable', name: 'print.gcode', size: 42, modified: 123, url: 'viewer-file://a/' }
  expect(viewFileKey(file)).toBe(viewFileKey({ ...file, url: 'viewer-file://b/' }))
  expect(viewFileKey(file)).not.toBe(viewFileKey({ ...file, modified: 456 }))
  expect(viewFileKey(file)).not.toBe(viewFileKey({ ...file, sourceKey: 'other' }))
})
