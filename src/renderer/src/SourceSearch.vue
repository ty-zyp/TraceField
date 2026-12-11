<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { DiskFile } from '../../shared/files'
import type { GcodeSourceIndex } from '../../shared/gcodeFile'
import type { SearchProgress, SearchRequest, SearchResponse } from '../../shared/sourceSearch'
import SearchWorker from './source-search.worker?worker&inline'

const props = defineProps<{
  source?: { file: File | DiskFile; index: GcodeSourceIndex }
  disabled?: boolean
}>()
const emit = defineEmits<{ query: [text: string]; select: [line: number] }>()
const opened = ref(true)
const input = ref<HTMLInputElement>()
const query = ref('')
const state = ref<'idle' | 'searching' | 'done' | 'cancelled' | 'error'>('idle')
const count = ref(0)
const ordinal = ref(0)
const line = ref<number>()
const locating = ref(false)
const failure = ref('')
const progress = shallowRef<SearchProgress>()
const percent = computed(() => progress.value?.totalBytes
  ? Math.min(99, Math.floor(progress.value.processedBytes / progress.value.totalBytes * 100)) : 0)
const canPrevious = computed(() => state.value === 'done' && ordinal.value > 1 && !locating.value && !props.disabled)
const canNext = computed(() => state.value === 'done' && ordinal.value < count.value && !locating.value && !props.disabled)
let worker: Worker | undefined

function dispose() {
  worker?.terminate()
  worker = undefined
  locating.value = false
}

function reset() {
  dispose()
  state.value = 'idle'
  count.value = 0
  ordinal.value = 0
  line.value = undefined
  progress.value = undefined
  failure.value = ''
  emit('query', '')
}

watch(query, reset, { flush: 'sync' })
watch(() => props.source, () => { query.value = ''; reset() })
onBeforeUnmount(dispose)

async function focus() {
  opened.value = true
  await nextTick()
  input.value?.focus()
  input.value?.select()
}

function close() {
  if (!opened.value) return false
  opened.value = false
  reset()
  return true
}

function clear() {
  query.value = ''
  reset()
  input.value?.focus()
}

function cancel() {
  dispose()
  state.value = 'cancelled'
  emit('query', '')
}

function fail(message: string) {
  dispose()
  state.value = 'error'
  failure.value = message
  emit('query', '')
}

function search() {
  if (!props.source || props.disabled || !query.value.trim()) return
  reset()
  state.value = 'searching'
  emit('query', query.value)
  try {
    const client = new SearchWorker()
    worker = client
    client.onmessage = ({ data }: MessageEvent<SearchResponse>) => {
      if (worker !== client) return
      if (data.type === 'progress') progress.value = data.progress
      else if (data.type === 'done') {
        state.value = 'done'
        count.value = data.count
        if (data.firstLine !== null) {
          ordinal.value = 1
          line.value = data.firstLine
          emit('select', data.firstLine)
        }
      } else if (data.type === 'located') {
        locating.value = false
        ordinal.value = data.ordinal
        line.value = data.line
        emit('select', data.line)
      } else fail(data.message)
    }
    client.onerror = event => { if (worker === client) fail(event.message || '无法启动源码搜索。') }
    client.postMessage({ type: 'search', ...props.source, query: query.value } satisfies SearchRequest)
  } catch (error) {
    fail((error as Error).message)
  }
}

function move(direction: -1 | 1) {
  if (!(direction < 0 ? canPrevious.value : canNext.value) || !worker) return
  locating.value = true
  worker.postMessage({ type: 'locate', ordinal: ordinal.value + direction } satisfies SearchRequest)
}

function keydown(event: KeyboardEvent) {
  if (event.isComposing || event.key !== 'Enter' || event.target !== input.value) return
  event.preventDefault()
  if (event.shiftKey) move(-1)
  else if (state.value === 'done' && count.value) move(1)
  else search()
}

defineExpose({ focus, close })
</script>

<template>
  <div v-if="opened" class="source-search" @keydown="keydown">
    <form class="source-search-input" @submit.prevent="search">
      <input ref="input" v-model="query" type="search" maxlength="256" aria-label="搜索源码" placeholder="搜索整个文件" :disabled="disabled || !source" />
      <button type="submit" :disabled="!query.trim() || !source || disabled || state === 'searching'" :aria-busy="state === 'searching'" aria-label="搜索">
        <span v-if="state === 'searching'" class="spinner" aria-hidden="true"></span>搜索
      </button>
      <button type="button" aria-label="关闭源码搜索" title="关闭（Esc）" @click="close">×</button>
    </form>
    <div class="source-search-actions">
      <button type="button" :disabled="!canPrevious" :title="ordinal <= 1 ? '没有上一个结果' : '上一个（Shift+Enter）'" @click="move(-1)">上一个</button>
      <button type="button" :disabled="!canNext" :title="ordinal >= count ? '没有下一个结果' : '下一个（Enter）'" @click="move(1)">下一个</button>
      <button type="button" :disabled="!query && state === 'idle'" @click="clear">清除</button>
      <button v-if="state === 'searching'" type="button" @click="cancel">取消</button>
    </div>
    <small>文本包含 · 不区分大小写 · 按命中行计数</small>
    <div class="source-search-status" role="status" aria-live="polite">
      <template v-if="state === 'searching'">搜索中 {{ percent }}% · 已发现 {{ (progress?.count ?? 0).toLocaleString() }} 行</template>
      <template v-else-if="state === 'done' && count">第 {{ ordinal.toLocaleString() }} / {{ count.toLocaleString() }} 条 · 第 {{ line?.toLocaleString() }} 行<span v-if="locating"> · 定位中…</span></template>
      <template v-else-if="state === 'done'">未找到匹配行</template>
      <template v-else-if="state === 'cancelled'">已取消 · 已发现 {{ (progress?.count ?? 0).toLocaleString() }} 行（结果不完整）</template>
      <template v-else-if="state === 'error'">{{ failure }}</template>
    </div>
    <progress v-if="state === 'searching'" :value="progress?.processedBytes ?? 0" :max="progress?.totalBytes || 1" aria-label="源码搜索进度"></progress>
    <slot v-if="state === 'done' && count"></slot>
  </div>
</template>
