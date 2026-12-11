import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { DesktopApi } from '../shared/desktop'

function listen<T>(channel: string, callback: (value: T) => void) {
  const listener = (_: unknown, value: T) => callback(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}
const api: DesktopApi = {
  library: {
    initialize: () => ipcRenderer.invoke('library:initialize'),
    chooseFolder: () => ipcRenderer.invoke('library:choose'),
    refresh: id => ipcRenderer.invoke('library:refresh', id),
    cancel: () => ipcRenderer.invoke('library:cancel'),
    connectFeishu: connection => ipcRenderer.invoke('library:connect-feishu', connection),
    cancelThumbnails: () => ipcRenderer.invoke('library:cancel-thumbnails'),
    select: (id, purpose) => ipcRenderer.invoke('library:select', id, purpose),
    thumbnail: (id, key, bytes) => ipcRenderer.invoke('library:thumbnail', id, key, bytes),
    clearThumbnails: () => ipcRenderer.invoke('library:clear-thumbnails'),
  },
  initialize: () => ipcRenderer.invoke('viewer:initialize'),
  savePreferences: preferences => ipcRenderer.invoke('viewer:preferences', preferences),
  clearRecent: () => ipcRenderer.invoke('viewer:clear-recent'),
  openRecent: (id, request) => ipcRenderer.invoke('viewer:recent-open', id, request),
  openFile: request => ipcRenderer.invoke('viewer:open', request),
  prepareFile: async (file, request) => {
    const path = webUtils.getPathForFile(file)
    return path ? ipcRenderer.invoke('viewer:prepare', path, request) : null
  },
  prepareComparison: async (file, request) => {
    const path = webUtils.getPathForFile(file)
    return path ? ipcRenderer.invoke('viewer:comparison-prepare', path, request) : null
  },
  clearComparison: () => ipcRenderer.invoke('viewer:comparison-clear'),
  reloadFile: async (file, request) => {
    if ('url' in file) return ipcRenderer.invoke('viewer:reload', file.id, request)
    const path = webUtils.getPathForFile(file)
    return path ? ipcRenderer.invoke('viewer:prepare', path, request) : null
  },
  cancelLoad: () => ipcRenderer.invoke('viewer:cancel'),
  saveExport: (kind, name, content) => ipcRenderer.invoke('viewer:export', kind, name, content),
  logError: message => { void ipcRenderer.invoke('viewer:log', message).catch(() => {}) },
  onFileChange: callback => listen('viewer:file-change', callback),
  onFileProgress: callback => listen('viewer:progress', callback),
  onRecent: callback => listen('viewer:recent', callback),
}
contextBridge.exposeInMainWorld('viewer', api)
