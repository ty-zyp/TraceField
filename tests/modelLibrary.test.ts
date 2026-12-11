import { mkdtemp, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ModelLibrary } from '../src/main/modelLibrary'
import { filterLibrary, modelResourcePath } from '../src/shared/modelLibrary'
import { fileExtensions, maxFileBytes } from '../src/shared/files'

const temporary: string[] = []
afterEach(async () => { for (const root of temporary.splice(0)) await rm(root, { recursive: true, force: true }) })
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'tracefield-library-test-'))
  temporary.push(root)
  const folder = join(root, 'models'), storage = join(root, 'cache')
  await mkdir(join(folder, '人物'), { recursive: true })
  await writeFile(join(folder, '人物', 'head.obj'), 'mtllib head.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3')
  await writeFile(join(folder, '人物', 'head.mtl'), 'newmtl red\nKd 1 0 0')
  await writeFile(join(folder, 'base.stl'), 'solid model\nendsolid')
  await writeFile(join(folder, 'empty.glb'), '')
  await writeFile(join(folder, 'ignore.txt'), 'not a model')
  return { root, folder, storage, library: new ModelLibrary(storage) }
}
it('indexes model subfolders, keeps resources out of cards, and restores the chosen directory', async () => {
  const { library, folder, storage } = await fixture()
  const state = await library.load(folder)
  expect(state.entries.map(e => e.path).sort()).toEqual(['base.stl', '人物/head.obj'])
  expect(state.warnings.join('')).toContain('1 个空文件')
  const obj = state.entries.find(e => e.extension === 'obj')!
  const selection = await library.select(obj.id)
  expect(selection.resources.map(r => r.path)).toEqual(['人物/head.mtl'])
  expect(await (await library.read(new Request(selection.file.url))).text()).toContain('mtllib')
  expect((await new ModelLibrary(storage).initialize())?.entries.map(e => e.id)).toEqual(state.entries.map(e => e.id))
  expect(fileExtensions).toEqual(expect.arrayContaining(['3mf', 'stl']))
})
it('rejects stale bytes after a file replacement and supports explicit refresh', async () => {
  const { library, folder } = await fixture()
  const first = await library.load(folder)
  const selected = await library.select(first.entries.find(e => e.extension === 'stl')!.id)
  await writeFile(join(folder, 'base.stl'), 'changed model')
  expect((await library.read(new Request(selected.file.url))).status).toBe(409)
  await expect(library.select(selected.entry.id)).rejects.toThrow('已更改')
  const fresh = await library.refresh()
  expect(fresh.entries.find(e => e.id === selected.entry.id)!.key).not.toBe(selected.entry.key)
  expect(await (await library.read(new Request((await library.select(selected.entry.id)).file.url))).text()).toBe('changed model')
})
it('persists thumbnails and invalidates OBJ thumbnails when companion materials change', async () => {
  const { library, folder } = await fixture()
  const first = await library.load(folder)
  const obj = first.entries.find(e => e.extension === 'obj')!
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
  const bytes = Uint8Array.from(png).buffer
  const url = await library.saveThumbnail(obj.id, obj.key, bytes)
  expect((await library.read(new Request(url))).headers.get('Content-Type')).toBe('image/png')
  expect((await library.refresh()).entries.find(e => e.id === obj.id)!.thumbnail).toBe(url)
  await writeFile(join(folder, '人物', 'head.mtl'), 'newmtl blue\nKd 0 0 1')
  const fresh = await library.refresh()
  expect(fresh.entries.find(e => e.id === obj.id)!.key).not.toBe(obj.key)
  expect(fresh.entries.find(e => e.id === obj.id)!.thumbnail).toBeUndefined()
  await expect(library.saveThumbnail(obj.id, obj.key, bytes)).rejects.toThrow('已更新')
  await library.clearThumbnails()
  expect((await library.read(new Request(url))).status).toBe(404)
  expect(await readFile(join(folder, '人物', 'head.obj'), 'utf8')).toContain('mtllib')
})
it('bounds read ranges, rejects unregistered assets and validates thumbnail writes', async () => {
  const { library, folder } = await fixture()
  const state = await library.load(folder)
  const entry = state.entries.find(e => e.extension === 'stl')!
  const selection = await library.select(entry.id)
  expect(await (await library.read(new Request(selection.file.url + '?start=0&end=5'))).text()).toBe('solid')
  expect((await library.read(new Request(selection.file.url + '?start=-1'))).status).toBe(416)
  expect((await library.read(new Request('model-library://file/' + 'a'.repeat(64)))).status).toBe(404)
  expect((await library.read(new Request('model-library://thumbnail/anything'))).status).toBe(404)
  await expect(library.saveThumbnail(entry.id, entry.key, new ArrayBuffer(12))).rejects.toThrow('格式')
})
it('excludes oversized files without reading them and cancels scans without replacing the current library', async () => {
  const { library, folder } = await fixture()
  const large = await open(join(folder, 'large.3mf'), 'w')
  await large.truncate(maxFileBytes + 1); await large.close()
  const state = await library.load(folder)
  expect(state.entries).toHaveLength(2)
  const refreshing = library.refresh()
  library.cancel()
  await expect(refreshing).rejects.toMatchObject({ name: 'AbortError' })
  expect((await library.select(state.entries[0].id)).entry.name).toBe(state.entries[0].name)
})
it('resolves model companions within the model library and rejects absolute or escaping references', () => {
  expect(modelResourcePath('人物/head.obj', 'textures/red.png')).toBe('人物/textures/red.png')
  expect(modelResourcePath('人物/head.obj', '../common/red.png')).toBe('common/red.png')
  expect(modelResourcePath('人物/head.obj', '"材质 1.mtl"')).toBe('人物/材质 1.mtl')
  for (const path of ['../../private.png', 'C:\\secret.png', 'https://example.com/a.png', '//server/a.png', '%2e%2e/%2e%2e/private.png']) {
    expect(modelResourcePath('人物/head.obj', path)).toBeNull()
  }
})
it('filters models by filename, format, and descendants without confusing same-prefix directories', async () => {
  const { library, folder } = await fixture()
  const entries = (await library.load(folder)).entries
  expect(filterLibrary(entries, 'HEAD', 'obj', '人物')).toHaveLength(1)
  expect(filterLibrary(entries, '', 'stl', '人物')).toHaveLength(0)
  expect(filterLibrary(entries, '', '', '人')).toHaveLength(0)
})
