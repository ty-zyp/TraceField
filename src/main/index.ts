import { app, BrowserWindow, dialog, ipcMain, protocol, screen, type IpcMainInvokeEvent } from 'electron'
import { mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { fileExtensions } from '../shared/files'
import { cleanPreferences } from '../shared/desktop'
import { SettingsStore } from './settings'
import { SourceFiles } from './sourceFiles'
import { ModelLibrary } from './modelLibrary'
import { FeishuLibrary } from './feishuLibrary'
import type { FeishuConnection } from '../shared/modelLibrary'

protocol.registerSchemesAsPrivileged([
  { scheme: 'viewer-file', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: 'viewer-compare', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: 'model-library', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: 'feishu-library', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
])
const devRendererUrl = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
if (devRendererUrl) {
  const devProfile = app.getPath('userData') + '-dev'
  mkdirSync(devProfile, { recursive: true })
  app.setPath('userData', devProfile)
}
const settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'))
const sources = new SourceFiles(app.getPath('temp'))
const comparisonSources = new SourceFiles(app.getPath('temp'), 'viewer-compare')
const library = new ModelLibrary(join(app.getPath('userData'), 'model-library'))
const cloudLibrary = new FeishuLibrary(join(app.getPath('userData'), 'feishu-library'))
let librarySource: 'local' | 'feishu' = 'local'
const currentLibrary = () => librarySource === 'feishu' ? cloudLibrary : library
const libraryFor = (id: string) => typeof id === 'string' && id.startsWith('feishu-') ? cloudLibrary : library
const info = () => ({ version: app.getVersion(), platform: process.platform, arch: process.arch,
  electron: process.versions.electron, chrome: process.versions.chrome })
const logs: { time: string; message: string }[] = []
function log(message: unknown) {
  logs.push({ time: new Date().toISOString(), message: String(message).slice(0, 2000) })
  if (logs.length > 100) logs.shift()
}
function authorized(event: IpcMainInvokeEvent) {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window || event.senderFrame !== event.sender.mainFrame) throw new Error('无效的窗口请求。')
  return window
}
async function prepare(event: IpcMainInvokeEvent, path: string, request = 0) {
  authorized(event)
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('无效的文件路径。')
  const file = await sources.prepare(event.sender.id, path, request, value => {
    if (!event.sender.isDestroyed()) event.sender.send('viewer:progress', value)
  })
  await settings.remember(path)
  if (!event.sender.isDestroyed()) event.sender.send('viewer:recent', settings.recent)
  return file
}
ipcMain.handle('viewer:initialize', event => {
  authorized(event)
  return { preferences: settings.preferences, recent: settings.recent, info: info() }
})
ipcMain.handle('viewer:preferences', async (event, preferences: unknown) => {
  authorized(event)
  settings.preferences = cleanPreferences(preferences)
  await settings.save()
  return settings.preferences
})
ipcMain.handle('viewer:clear-recent', async event => {
  authorized(event)
  settings.recent = []
  await settings.save()
  event.sender.send('viewer:recent', [])
})
ipcMain.handle('viewer:prepare', (event, path: string, request: number) => prepare(event, path, request))
ipcMain.handle('viewer:comparison-prepare', (event, path: string, request: number) => {
  authorized(event)
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('无效的对比文件路径。')
  return comparisonSources.prepare(event.sender.id, path, request, () => {})
})
ipcMain.handle('viewer:comparison-clear', event => { authorized(event); return comparisonSources.release(event.sender.id) })
ipcMain.handle('viewer:reload', (event, id: string, request: number) => {
  authorized(event)
  return prepare(event, sources.original(event.sender.id, id), request)
})
ipcMain.handle('viewer:recent-open', (event, id: string, request: number) => {
  authorized(event)
  const entry = settings.recent.find(r => r.id === id)
  if (!entry) throw new Error('最近文件记录已失效，请重新选择文件。')
  return prepare(event, entry.path, request)
})
ipcMain.handle('viewer:cancel', event => { authorized(event); sources.cancel(event.sender.id) })
ipcMain.handle('viewer:open', async (event, request = 0) => {
  const window = authorized(event)
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    properties: ['openFile'], filters: [{ name: 'G-code / 三维文件', extensions: fileExtensions }],
  })
  return canceled ? null : prepare(event, filePaths[0], request)
})
ipcMain.handle('viewer:export', async (event, kind: string, name: string, content: unknown) => {
  const window = authorized(event)
  if (!['screenshot', 'report', 'diagnostics', 'pointcloud-ply', 'pointcloud-xyz'].includes(kind)) throw new Error('不支持的导出类型。')
  const extension = kind === 'screenshot' ? 'png' : kind === 'report' ? 'txt' : kind === 'pointcloud-ply' ? 'ply' : kind === 'pointcloud-xyz' ? 'xyz' : 'json'
  let data: string | Buffer
  if (kind === 'diagnostics') data = JSON.stringify({ ...info(), exported: new Date().toISOString(), errors: logs }, null, 2)
  else if (kind === 'screenshot') {
    if (!(content instanceof ArrayBuffer) || content.byteLength > 64 * 1024 * 1024) throw new Error('截图数据无效。')
    data = Buffer.from(content)
    if (!data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('截图格式无效。')
  } else if (kind === 'pointcloud-ply' || kind === 'pointcloud-xyz') {
    if (!(content instanceof ArrayBuffer) || !content.byteLength || content.byteLength > 128 * 1024 * 1024) throw new Error('点云导出数据无效或超过 128 MiB，请缩小选区。')
    data = Buffer.from(content)
    if (kind === 'pointcloud-ply' && !data.subarray(0, 4).equals(Buffer.from('ply\n'))) throw new Error('点云 PLY 格式无效。')
  } else {
    if (typeof content !== 'string' || content.length > 4 * 1024 * 1024) throw new Error('报告数据无效。')
    data = content
  }
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    defaultPath: basename(typeof name === 'string' ? name : 'TraceField') + '.' + extension,
    filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
  })
  if (canceled || !filePath) return false
  await writeFile(filePath, data)
  return true
})
ipcMain.handle('viewer:log', (event, message: unknown) => { authorized(event); log(message) })
ipcMain.handle('library:initialize', event => { authorized(event); return library.initialize() })
ipcMain.handle('library:choose', async event => {
  const { canceled, filePaths } = await dialog.showOpenDialog(authorized(event), {
    title: '选择模型库文件夹', properties: ['openDirectory'],
  })
  if (canceled) return null
  const state = await library.load(filePaths[0])
  librarySource = 'local'; cloudLibrary.cancel()
  return state
})
ipcMain.handle('library:connect-feishu', async (event, connection: FeishuConnection) => {
  authorized(event)
  const state = await cloudLibrary.connect(connection)
  librarySource = 'feishu'; library.cancel()
  return state
})
ipcMain.handle('library:refresh', (event, id?: string) => { authorized(event); return (id ? libraryFor(id) : currentLibrary()).refresh() })
ipcMain.handle('library:cancel', event => { authorized(event); library.cancel(); cloudLibrary.cancel() })
ipcMain.handle('library:cancel-thumbnails', event => { authorized(event); cloudLibrary.cancelThumbnails() })
ipcMain.handle('library:select', (event, id: string, purpose: 'thumbnail' | 'preview') => {
  authorized(event)
  return libraryFor(id) === cloudLibrary ? cloudLibrary.select(id, purpose === 'thumbnail' ? 'thumbnail' : 'preview') : library.select(id)
})
ipcMain.handle('library:thumbnail', (event, id: string, key: string, bytes: ArrayBuffer) => {
  authorized(event); return libraryFor(id).saveThumbnail(id, key, bytes)
})
ipcMain.handle('library:clear-thumbnails', event => { authorized(event); return currentLibrary().clearThumbnails() })

function createWindow() {
  const saved = settings.window
  const display = saved ? screen.getDisplayMatching(saved).workArea : screen.getPrimaryDisplay().workArea
  const width = Math.min(saved?.width ?? 1360, display.width)
  const height = Math.min(saved?.height ?? 900, display.height)
  const window = new BrowserWindow({
    width, height, minWidth: 860, minHeight: 600,
    ...(saved ? { x: Math.max(display.x, Math.min(saved.x, display.x + display.width - width)),
      y: Math.max(display.y, Math.min(saved.y, display.y + display.height - height)) } : {}),
    icon: join(app.getAppPath(), 'tracefield-logo.png'), backgroundColor: '#101820',
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  // The desktop toolbar provides the viewer actions; keep macOS's native application menu.
  if (process.platform !== 'darwin') window.removeMenu()
  if (saved?.maximized) window.maximize()
  const owner = window.webContents.id
  window.on('close', () => {
    settings.window = { ...window.getNormalBounds(), maximized: window.isMaximized() }
    void settings.save().catch(log)
  })
  window.on('closed', () => { void Promise.all([sources.release(owner), comparisonSources.release(owner)]).catch(log) })
  window.webContents.on('render-process-gone', (_, details) => log('页面进程退出：' + details.reason))
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  void (devRendererUrl ? window.loadURL(devRendererUrl) : window.loadFile(join(__dirname, '../renderer/index.html')))
}
let watching: ReturnType<typeof setInterval> | undefined
let checking = false
void app.whenReady().then(async () => {
  if (process.platform === 'win32') app.setAppUserModelId('local.lds.pathviewer')
  await settings.load()
  await sources.initialize()
  await comparisonSources.initialize()
  protocol.handle('viewer-file', request => sources.read(request))
  protocol.handle('viewer-compare', request => comparisonSources.read(request))
  protocol.handle('model-library', request => library.read(request))
  protocol.handle('feishu-library', request => cloudLibrary.read(request))
  watching = setInterval(async () => {
    if (checking) return
    checking = true
    try {
      for (const change of await sources.changes()) {
        const window = BrowserWindow.getAllWindows().find(w => w.webContents.id === change.owner)
        window?.webContents.send('viewer:file-change', { id: change.id, state: change.state })
      }
    } catch (error) { log(error) } finally { checking = false }
  }, 2000)
  createWindow()
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow() })
}).catch(error => { log(error); dialog.showErrorBox('TraceField 启动失败', String(error)); app.quit() })
app.on('window-all-closed', () => { if (process.platform !== 'darwin' && !quitting) app.quit() })
let quitting = false
app.on('before-quit', event => {
  if (quitting) return
  event.preventDefault()
  quitting = true
  library.cancel()
  cloudLibrary.cancel()
  clearInterval(watching)
  for (const window of BrowserWindow.getAllWindows()) window.close()
  void Promise.allSettled([settings.flush(), sources.dispose(), comparisonSources.dispose()]).then(() => app.quit())
})
