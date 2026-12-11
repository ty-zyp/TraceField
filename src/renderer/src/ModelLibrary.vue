<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { modelExtensions } from '../../shared/files'
import { filterLibrary, type LibraryEntry, type LibrarySelection, type LibraryState } from '../../shared/modelLibrary'
import { ModelThumbnail } from './modelThumbnail'

const props = defineProps<{ active: boolean; selected?: string }>()
const emit = defineEmits<{ close: []; open: [selection: LibrarySelection, entries: LibraryEntry[]] }>()
const api = window.viewer?.library
const state = shallowRef<LibraryState | null>(null)
const action = ref('')
const error = ref('')
const search = ref('')
const extension = ref('')
const folder = ref('')
const page = ref(1)
const pageSize = 24
const thumbnails = ref<Record<string, string>>({})
const failures = ref<Record<string, string>>({})
const generating = ref('')
const paused = ref(false)
const connecting = ref(false)
const appId = ref('')
const appSecret = ref('')
const folderUrl = ref('')
let initialized = false
let disposed = false
let generation: AbortController | undefined
let thumbnailRenderer: ModelThumbnail | undefined
let running = false
let opening = 0
const folders = computed(() => [...new Set((state.value?.entries ?? []).flatMap(entry => {
  const parts = entry.folder.split('/').filter(Boolean)
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
}))].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true })))
const filtered = computed(() => filterLibrary(state.value?.entries ?? [], search.value, extension.value, folder.value))
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))
const visible = computed(() => filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize))
const size = (bytes: number) => bytes <= 0 ? '按需下载' : bytes < 1024 ? bytes + ' B' : bytes < 1024 * 1024 ? (bytes / 1024).toFixed(0) + ' KiB' : (bytes / 1024 / 1024).toFixed(1) + ' MiB'

function cancelThumbnails() { generation?.abort(); void api?.cancelThumbnails() }
async function generate() {
  if (running || !props.active || paused.value || action.value || !api) return
  running = true
  const controller = new AbortController()
  generation = controller
  try {
    for (const entry of visible.value) {
      if (controller.signal.aborted || disposed) break
      if (thumbnails.value[entry.key] || failures.value[entry.key]) continue
      // Large source files are loaded only when explicitly opened, not by background browsing.
      if (entry.size > 64 * 1024 * 1024) continue
      generating.value = entry.id
      try {
        thumbnailRenderer ??= new ModelThumbnail()
        const selection = await api.select(entry.id, 'thumbnail')
        controller.signal.throwIfAborted()
        const png = await thumbnailRenderer.render(selection, controller.signal)
        controller.signal.throwIfAborted()
        const url = await api.thumbnail(entry.id, entry.key, png)
        if (!controller.signal.aborted) thumbnails.value[entry.key] = url
      } catch (failure) {
        if (!controller.signal.aborted) failures.value[entry.key] = (failure as Error).message
      }
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  } finally {
    generating.value = ''
    running = false
    if (!props.active || disposed) { thumbnailRenderer?.dispose(); thumbnailRenderer = undefined }
    if (controller.signal.aborted && !disposed) void generate()
  }
}
async function load(kind: 'initialize' | 'choose' | 'refresh' | 'feishu') {
  if (!api || action.value) return
  cancelThumbnails()
  action.value = kind
  error.value = ''
  try {
    const next = kind === 'feishu' ? await api.connectFeishu({ appId: appId.value.trim(), appSecret: appSecret.value.trim(), folderUrl: folderUrl.value.trim() })
      : kind === 'choose' ? await api.chooseFolder() : kind === 'refresh' ? await api.refresh() : await api.initialize()
    if (!next || disposed) return
    state.value = next
    thumbnails.value = Object.fromEntries(next.entries.filter(entry => entry.thumbnail).map(entry => [entry.key, entry.thumbnail!]))
    failures.value = {}
    folder.value = ''; page.value = 1
    paused.value = false
    if (kind === 'feishu') { appSecret.value = ''; connecting.value = false }
  } catch (failure) {
    if (!String(failure).includes('abort')) error.value = (failure as Error).message
  } finally { if (kind === 'feishu') appSecret.value = ''; action.value = ''; void generate() }
}
async function open(entry: LibraryEntry) {
  if (!api || action.value) return
  const request = ++opening
  cancelThumbnails()
  action.value = entry.id
  error.value = ''
  try {
    const selection = await api.select(entry.id)
    if (request === opening && !disposed && props.active) emit('open', selection, filtered.value)
  } catch (failure) { error.value = (failure as Error).message }
  finally { if (request === opening) action.value = ''; void generate() }
}
async function clearCache() {
  if (!api || action.value) return
  paused.value = true
  cancelThumbnails()
  action.value = 'clear'
  try {
    // Wait for any in-flight cache write before clearing it.
    while (running) await new Promise(resolve => setTimeout(resolve, 20))
    await api.clearThumbnails()
    thumbnails.value = {}; failures.value = {}
    if (state.value) state.value = { ...state.value, cacheBytes: 0 }
  } catch (failure) { error.value = (failure as Error).message }
  finally { action.value = '' }
}
function retry(entry: LibraryEntry) { delete failures.value[entry.key]; paused.value = false; void generate() }
function missingThumbnail(entry: LibraryEntry) { delete thumbnails.value[entry.key]; failures.value[entry.key] = '缩略图缓存已清理，可点击重试。' }
watch([search, extension, folder], () => { page.value = 1 })
watch([visible, () => props.active, paused], () => { cancelThumbnails(); void generate() })
watch(() => props.active, active => {
  if (!active) { cancelThumbnails(); if (!running) { thumbnailRenderer?.dispose(); thumbnailRenderer = undefined }; return }
  if (!initialized) { initialized = true; void load('initialize') }
}, { immediate: true })
onBeforeUnmount(() => { disposed = true; appSecret.value = ''; opening++; cancelThumbnails(); void api?.cancel(); if (!running) thumbnailRenderer?.dispose() })
</script>

<template>
  <section v-show="active" class="model-library" aria-label="模型库">
    <header class="library-heading">
      <div><strong>模型库</strong><small :title="state?.folder">{{ state?.folder || '集中浏览模型，点击卡片打开三维预览' }}</small></div>
      <button :disabled="!!action || !api" :aria-busy="action === 'choose'" @click="load('choose')"><span v-if="action === 'choose'" class="spinner"></span>选择文件夹</button>
      <button :disabled="!!action || !api" @click="connecting = !connecting">连接飞书</button>
      <button :disabled="!!action || !state" :aria-busy="action === 'refresh'" @click="load('refresh')"><span v-if="action === 'refresh'" class="spinner"></span>刷新</button>
      <button @click="emit('close')">返回视口</button>
    </header>
    <form v-if="connecting" class="feishu-connection" @submit.prevent="load('feishu')">
      <strong>连接企业飞书模型库</strong>
      <p>应用需已发布，开通目录清单与文件下载权限，并获得目标文件夹的访问权限。</p>
      <label>App ID<input v-model="appId" required autocomplete="off" placeholder="cli_…" :disabled="!!action" /></label>
      <label>App Secret<input v-model="appSecret" required type="password" autocomplete="off" :disabled="!!action" /></label>
      <label>模型文件夹链接<input v-model="folderUrl" required type="url" placeholder="https://企业.feishu.cn/drive/folder/…" :disabled="!!action" /></label>
      <small>凭证仅保留在本次运行的内存中，退出后清除；不要把应用密钥随软件发给其他人。</small>
      <div><button type="submit" :disabled="!!action" :aria-busy="action === 'feishu'"><span v-if="action === 'feishu'" class="spinner"></span>连接并读取模型</button><button type="button" :disabled="!!action" @click="connecting = false; appSecret = ''">取消</button></div>
    </form>
    <div v-if="error" class="alert" role="alert">{{ error }}</div>
    <div v-for="warning in state?.warnings" :key="warning" class="alert">{{ warning }}</div>
    <div class="library-filters">
      <input v-model="search" type="search" aria-label="搜索模型" placeholder="搜索文件名或路径" />
      <select v-model="extension" aria-label="模型格式"><option value="">全部格式</option><option v-for="ext in modelExtensions" :key="ext" :value="ext">{{ ext.toUpperCase() }}</option></select>
      <select v-model="folder" aria-label="模型文件夹"><option value="">全部文件夹</option><option v-for="path in folders" :key="path" :value="path">{{ path }}</option></select>
      <span>{{ filtered.length.toLocaleString() }} 个模型</span>
    </div>
    <div v-if="action && ['initialize', 'choose', 'refresh', 'feishu'].includes(action)" class="library-status" role="status"><span class="spinner"></span>正在读取模型目录… <button @click="api?.cancel()">取消</button></div>
    <div v-else-if="action && action !== 'clear'" class="library-status" role="status"><span class="spinner"></span>正在读取模型文件… <button @click="api?.cancel()">取消</button></div>
    <div class="library-grid">
      <article v-for="entry in visible" :key="entry.id" class="model-card" :class="{ chosen: selected === entry.id }">
        <button class="model-card-open" :disabled="!!action" :aria-busy="action === entry.id" :aria-label="'打开模型 ' + entry.name" @click="open(entry)">
          <div class="model-card-image">
            <img v-if="thumbnails[entry.key]" :src="thumbnails[entry.key]" alt="" @error="missingThumbnail(entry)" />
            <div v-else><span v-if="generating === entry.id || action === entry.id" class="spinner"></span><b v-else>{{ entry.extension.toUpperCase() }}</b>
              <small>{{ action === entry.id ? '正在打开' : generating === entry.id ? '正在生成预览' : entry.size > 64 * 1024 * 1024 ? '较大模型 · 点击查看' : failures[entry.key] ? '缩略图生成失败' : paused ? '预览已暂停' : '等待生成预览' }}</small></div>
          </div>
          <strong :title="entry.path">{{ entry.name }}</strong><small :title="entry.folder">{{ entry.folder || '根目录' }}</small>
          <span class="model-card-meta">{{ entry.extension.toUpperCase() }}<small>{{ size(entry.size) }}</small></span>
        </button>
        <button v-if="failures[entry.key]" class="thumbnail-retry" :title="failures[entry.key]" :disabled="!!action" @click="retry(entry)">重试缩略图</button>
      </article>
      <div v-if="!visible.length && !action" class="library-empty"><strong>{{ state ? '没有匹配的模型' : '选择一个模型文件夹' }}</strong><p>{{ state ? '调整名称、格式或目录筛选后重试。' : '支持子文件夹，以及 GLB、OBJ、3MF、STL、PLY、PCD。' }}</p><p v-if="!state">OBJ 材质和贴图请保留原有相对目录结构。</p></div>
    </div>
    <footer class="library-footer">
      <button :disabled="page <= 1 || !!action" title="上一页" @click="page--">上一页</button><span>{{ page }} / {{ pages }}</span><button :disabled="page >= pages || !!action" title="下一页" @click="page++">下一页</button>
      <span class="library-footer-spacer"></span>
      <small>{{ state?.source === 'feishu' ? '下载缓存 1 GiB · ' : '' }}缩略图缓存上限 128 MiB</small><button :disabled="!state || !!action" @click="paused = !paused">{{ paused ? '继续生成预览' : '暂停生成预览' }}</button><button :disabled="!state || !!action" @click="clearCache">清理缩略图</button>
    </footer>
  </section>
</template>

<style scoped>
.model-library { min-height: 0; flex: 1; display: flex; flex-direction: column; background: #111c25; }
.library-heading { display: flex; gap: 10px; align-items: center; padding: 16px 20px; border-bottom: 1px solid var(--line); }
.library-heading > div { display: grid; gap: 4px; flex: 1; min-width: 0; }
.library-heading strong { font-size: 20px; }
.library-heading small { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.library-filters { display: flex; gap: 10px; align-items: center; padding: 14px 20px; }
.library-filters input { min-width: 100px; flex: 1; padding: 8px 12px; color: inherit; background: #0e1821; border: 1px solid #344757; border-radius: 6px; }
.library-filters select { max-width: 250px; }
.library-status { padding: 0 20px 12px; color: var(--mint); }
.feishu-connection { padding: 16px 20px; background: #1a2b36; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 18px; }
.feishu-connection > strong, .feishu-connection > p, .feishu-connection > small, .feishu-connection > div, .feishu-connection > label:last-of-type { grid-column: 1 / -1; }
.feishu-connection p { margin: 0; color: var(--muted); }
.feishu-connection label { display: grid; gap: 6px; font-size: 13px; }
.feishu-connection input { padding: 8px 10px; border: 1px solid #344757; border-radius: 6px; background: #101b23; color: inherit; min-width: 0; }
.feishu-connection > div { display: flex; gap: 10px; }
.library-grid { padding: 4px 20px 20px; overflow: auto; min-height: 0; flex: 1; display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 16px; align-content: start; }
.model-card { min-width: 0; background: #182731; border: 1px solid #2c404f; border-radius: 10px; overflow: hidden; }
.model-card:hover, .model-card.chosen { border-color: var(--mint); }
.model-card-open { display: grid; width: 100%; padding: 0; border: 0; border-radius: 0; background: transparent; text-align: left; white-space: normal; }
.model-card-image { aspect-ratio: 320 / 224; background: #14212b; display: grid; place-items: center; }
.model-card-image img { width: 100%; height: 100%; object-fit: contain; }
.model-card-image > div { display: grid; justify-items: center; gap: 12px; }
.model-card-image b { color: #83b8bc; font-size: 22px; letter-spacing: .08em; }
.model-card-open > strong { margin: 12px 12px 2px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.model-card-open > small { margin: 0 12px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.model-card-meta { margin: 12px; display: flex; justify-content: space-between; color: var(--mint); font-size: 12px; }
.thumbnail-retry { margin: 0 12px 12px; font-size: 12px; }
.library-empty { grid-column: 1 / -1; text-align: center; color: var(--muted); padding: 80px 20px; }
.library-empty strong { color: #e1f5f0; font-size: 22px; }
.library-footer { padding: 12px 20px; display: flex; align-items: center; gap: 10px; border-top: 1px solid var(--line); }
.library-footer-spacer { flex: 1; }
@media(max-width: 1000px) { .library-footer > small { display: none; } .library-filters select { max-width: 170px; } }
</style>
