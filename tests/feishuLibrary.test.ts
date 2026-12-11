import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { FeishuClient, feishuFolder } from '../src/main/feishuClient'
import { FeishuLibrary } from '../src/main/feishuLibrary'

const connection = { appId: 'cli_test', appSecret: 'fake-secret-for-tests', folderUrl: 'https://example.feishu.cn/drive/folder/root' }
const temporary: string[] = []
afterEach(async () => { for (const root of temporary.splice(0)) await rm(root, { recursive: true, force: true }) })
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })
async function fixture(options: { deniedChild?: boolean; download?: () => Response } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'tracefield-cloud-test-')); temporary.push(root)
  let modified = 1
  const request = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    expect(url.origin).toBe('https://open.feishu.cn')
    expect(init?.redirect).toBe('error')
    if (url.pathname.endsWith('/tenant_access_token/internal')) return json({ code: 0, tenant_access_token: 'test-token', expire: 7200 })
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer test-token')
    if (url.pathname.endsWith('/download')) return options.download?.() ?? new Response('solid test\nendsolid', { headers: { 'Content-Length': '19' } })
    const folder = url.searchParams.get('folder_token'), page = url.searchParams.get('page_token')
    if (folder === 'child' && options.deniedChild) return json({ code: 1061004, msg: 'private details not for UI' })
    return json({ code: 0, data: folder === 'root' ? page ? {
      files: [{ token: 'second', name: 'colored.obj', type: 'file', modified_time: modified }], has_more: false,
    } : {
      files: [{ token: 'child', name: '人物', type: 'folder' }, { token: 'material', name: 'red.mtl', type: 'file', modified_time: modified }],
      has_more: true, next_page_token: 'page2',
    } : { files: [{ token: 'first', name: 'test.stl', type: 'file', modified_time: modified }], has_more: false } })
  })
  return { root, request, library: new FeishuLibrary(root, request as typeof fetch), change: () => modified++ }
}
it('accepts only Feishu folder links and rejects credential-bearing or unrelated URLs', () => {
  expect(feishuFolder(connection.folderUrl + '?from=space')).toBe('root')
  for (const value of ['https://feishu.cn.evil.test/drive/folder/root', 'https://user:pass@example.feishu.cn/drive/folder/root', 'http://example.feishu.cn/drive/folder/root', 'https://example.feishu.cn/file/abc', 'not a url']) {
    expect(() => feishuFolder(value)).toThrow('文件夹链接')
  }
})
it('walks paginated cloud folders, downloads on demand, caches bytes and invalidates modified files', async () => {
  const { library, request, change } = await fixture()
  const state = await library.connect(connection)
  expect(state.entries.map(e => e.path).sort()).toEqual(['colored.obj', '人物/test.stl'])
  expect(request.mock.calls.filter(([url]) => String(url).endsWith('/download'))).toHaveLength(0)
  const obj = state.entries.find(e => e.extension === 'obj')!
  const selection = await library.select(obj.id)
  expect(selection.resources.map(r => r.path)).toEqual(['red.mtl'])
  expect(selection.resources[0].file.size).toBe(0)
  expect(await (await library.read(new Request(selection.file.url))).text()).toBe('solid test\nendsolid')
  await library.select(obj.id)
  expect(request.mock.calls.filter(([url]) => String(url).endsWith('/download'))).toHaveLength(1)
  change()
  expect((await library.refresh()).entries.find(e => e.id === obj.id)?.key).not.toBe(obj.key)
  await library.select(obj.id)
  expect(request.mock.calls.filter(([url]) => String(url).endsWith('/download'))).toHaveLength(2)
})
it('retains accessible entries and warns when a child folder is denied', async () => {
  const { library } = await fixture({ deniedChild: true })
  const state = await library.connect(connection)
  expect(state.entries.map(e => e.name)).toEqual(['colored.obj'])
  expect(state.warnings.join('')).toContain('1 个子文件夹读取失败')
})
it('stops oversized thumbnails before saving and leaves no partial cache files', async () => {
  const { library, root } = await fixture({ download: () => new Response('small', { headers: { 'Content-Length': String(65 * 1024 * 1024) } }) })
  const state = await library.connect(connection)
  await expect(library.select(state.entries[0].id, 'thumbnail')).rejects.toThrow('64 MiB')
  expect(await readdir(join(root, 'files'))).toEqual([])
})
it('rejects truncated downloads and unregistered file/range access', async () => {
  const { library, root } = await fixture({ download: () => new Response('short', { headers: { 'Content-Length': '100' } }) })
  const state = await library.connect(connection)
  await expect(library.select(state.entries[0].id)).rejects.toThrow('不完整')
  expect(await readdir(join(root, 'files'))).toEqual([])
  expect((await library.read(new Request('feishu-library://file/not-registered'))).status).toBe(404)
})
it('does not leak credentials or server messages in errors and refreshes an expired token once', async () => {
  let tokens = 0, lists = 0
  const request = vi.fn(async (input: unknown) => {
    if (String(input).endsWith('/internal')) { tokens++; return json({ code: 0, tenant_access_token: 'token-' + tokens, expire: 7200 }) }
    if (++lists === 1) return json({ code: 99991663 })
    return json({ code: 1061004, msg: connection.appSecret })
  })
  const client = new FeishuClient(connection, request as typeof fetch)
  await expect(client.list('root', '', new AbortController().signal)).rejects.toThrow('1061004')
  await expect(client.list('root', '', new AbortController().signal)).rejects.not.toThrow(connection.appSecret)
  expect(tokens).toBe(2)
})
it('aborts an in-flight directory refresh without discarding the previous usable catalog', async () => {
  const { library, request } = await fixture()
  const state = await library.connect(connection)
  let entered!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  request.mockImplementationOnce(async (_input, init) => {
    entered()
    return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }))
  })
  const refreshing = library.refresh()
  await started; library.cancel()
  await expect(refreshing).rejects.toThrow(/aborted/i)
  expect((await library.select(state.entries[0].id)).entry.id).toBe(state.entries[0].id)
})
