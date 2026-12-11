<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { PathData, XYZ } from '../../shared/gcode'
import { fileExtension, gcodeExtensions, isFileSizeAllowed, type DiskFile } from '../../shared/files'
import { maxDetailLines, type GcodeFileResult, type GcodeLineRange, type GcodeSourceIndex } from '../../shared/gcodeFile'
import type { InteractionSensitivity } from '../../shared/interactionSettings'
import { comparePaths, maxComparisonEntries, type ComparisonSummary, type PathComparison } from '../../shared/pathComparison'
import GcodeWorker from './gcode.worker?worker&inline'
import { CompareViewport, type CompareBounds, type CompareCameraState } from './CompareViewport'

const props = defineProps<{ primary: PathData; primaryName: string; primaryPartial: boolean; primaryRange?: GcodeLineRange; sensitivity: InteractionSensitivity }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>(), input = ref<HTMLInputElement>(), leftHost = ref<HTMLElement>(), rightHost = ref<HTMLElement>()
const secondary = shallowRef<PathData>(), secondaryName = ref('尚未选择文件 B')
const secondarySource = shallowRef<File | DiskFile>(), sourceIndex = shallowRef<GcodeSourceIndex>()
const secondaryRange = shallowRef<GcodeLineRange>(), secondaryOverview = ref(false), originalOverview = shallowRef<PathData>()
const first = ref<number | string>(1), last = ref<number | string>(maxDetailLines)
const result = shallowRef<PathComparison>(), quantization = ref<number | string>(0.001), comparePower = ref(false)
const onlyDifferences = ref(false), locked = ref(true), mode = ref<'top' | 'orbit'>('top')
const busy = ref(false), phase = ref(''), error = ref(''), status = ref(''), graphicsError = ref(''), exporting = ref(false)
const validPrecision = computed(() => quantization.value !== '' && Number.isFinite(Number(quantization.value)) && Number(quantization.value) >= 0.000001 && Number(quantization.value) <= 10)
const validRange = computed(() => Number.isInteger(first.value) && Number.isInteger(last.value)
  && Number(first.value) >= 1 && Number(last.value) >= Number(first.value)
  && Number(last.value) <= (sourceIndex.value?.lineCount ?? 0) && Number(last.value) - Number(first.value) + 1 <= maxDetailLines)
const stale = computed(() => !!result.value && (result.value.quantization !== Number(quantization.value) || result.value.comparePower !== comparePower.value))
const secondaryPartial = computed(() => !!secondaryRange.value || secondaryOverview.value || !!secondary.value?.issue || !!secondary.value?.limitReached)
let left: CompareViewport | undefined, right: CompareViewport | undefined
let controller: AbortController | undefined, worker: Worker | undefined, disposed = false, synchronizing = false, request = 0, preparing = false
let latestCamera: CompareCameraState | undefined
let sourceVersion = ''
const api = window.viewer
const unsubscribeProgress = api?.onFileProgress(progress => {
  if (preparing && progress.request === request) phase.value = `${progress.phase === 'extract' ? '正在解压 B 的 print.gcode' : '正在读取文件 B'} ${Math.round(progress.loaded / 1024 / 1024)} / ${Math.round(progress.total / 1024 / 1024)} MiB…`
})

function cameraChanged(side: 'a' | 'b', state: CompareCameraState) {
  latestCamera = state
  if (!locked.value || synchronizing) return
  synchronizing = true
  try { (side === 'a' ? right : left)?.restore(state) }
  finally { synchronizing = false }
}
function createViews() {
  if (!leftHost.value || !rightHost.value) return
  try {
    left = new CompareViewport(leftHost.value, state => cameraChanged('a', state), message => { graphicsError.value = message })
    right = new CompareViewport(rightHost.value, state => cameraChanged('b', state), message => { graphicsError.value = message })
    left.setSensitivity(props.sensitivity); right.setSensitivity(props.sensitivity)
  } catch (failure) { left?.dispose(); right?.dispose(); left = right = undefined; graphicsError.value = (failure as Error).message }
}
function bounds(): CompareBounds {
  const available = [result.value?.summaryA.bounds, result.value?.summaryB.bounds].filter(Boolean) as NonNullable<CompareBounds>[]
  if (!available.length) return null
  return { min: [0, 1, 2].map(i => Math.min(...available.map(b => b.min[i]))) as XYZ,
    max: [0, 1, 2].map(i => Math.max(...available.map(b => b.max[i]))) as XYZ }
}
function fit(nextMode = mode.value) {
  mode.value = nextMode
  left?.fit(bounds(), nextMode); right?.fit(bounds(), nextMode)
  latestCamera = left?.state()
}
watch(locked, value => { if (value && latestCamera) { left?.restore(latestCamera); right?.restore(latestCamera) } })
watch(() => props.sensitivity, value => { left?.setSensitivity(value); right?.setSensitivity(value) }, { deep: true })
watch(onlyDifferences, value => { left?.onlyDifferences(value); right?.onlyDifferences(value) })
watch(() => props.primary, () => emit('close'))

function cancel() {
  controller?.abort(); worker?.terminate(); worker = undefined
  if (preparing) void api?.clearComparison().catch(() => {})
}
function parse(file: File | DiskFile, task: AbortController, index?: GcodeSourceIndex, range?: GcodeLineRange) {
  return new Promise<GcodeFileResult & { extractedSource?: File | DiskFile }>((resolve, reject) => {
    const running = worker = new GcodeWorker()
    const finish = () => { running.terminate(); if (worker === running) worker = undefined; task.signal.removeEventListener('abort', aborted) }
    const aborted = () => { finish(); reject(new DOMException('已取消', 'AbortError')) }
    if (task.signal.aborted) return aborted()
    task.signal.addEventListener('abort', aborted, { once: true })
    running.onmessage = ({ data }) => {
      if (data.progress) { phase.value = '正在解析 B 的第 ' + Number(data.progress.processed).toLocaleString() + ' 行…'; return }
      finish()
      if (data.error) reject(new Error(data.error)); else resolve(data)
    }
    running.onerror = () => { finish(); reject(new Error('文件 B 解析失败，请重新选择文件。')) }
    running.postMessage({ file, index, range, sourceVersion })
  })
}
async function compare(task: AbortController) {
  if (!secondary.value || !validPrecision.value) return
  result.value = undefined; left?.clear(); right?.clear()
  phase.value = '正在对比保留的轨迹…'
  const next = await comparePaths(props.primary, secondary.value, { signal: task.signal,
    quantization: Number(quantization.value), comparePower: comparePower.value,
    onProgress: (done, total) => { phase.value = `正在对比轨迹 ${total ? Math.round(done / total * 100) : 100}%…` } })
  task.signal.throwIfAborted()
  if (disposed) return
  result.value = next
  left?.show(next.a, 'a', onlyDifferences.value); right?.show(next.b, 'b', onlyDifferences.value)
  fit()
  status.value = '对比完成。'
}
async function run(action: (task: AbortController) => Promise<void>) {
  if (busy.value) return
  cancel()
  const task = controller = new AbortController()
  busy.value = true; error.value = ''; status.value = ''
  try { await action(task) }
  catch (failure) { if (task.signal.aborted) status.value = '已取消对比。'; else error.value = (failure as Error).message }
  finally { if (controller === task) { busy.value = false; phase.value = '' } }
}
async function selected(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (input.value) input.value.value = ''
  if (!file || busy.value) return
  const extension = fileExtension(file.name)
  if (!gcodeExtensions.includes(extension) || !isFileSizeAllowed(extension, file.size)) { error.value = '请选择非空 G-code（最多 2 GiB）或 LF（最多 512 MiB）文件。'; return }
  await run(async task => {
    phase.value = '正在读取文件 B…'
    sourceVersion = crypto.randomUUID()
    result.value = undefined; secondary.value = undefined; secondarySource.value = undefined; sourceIndex.value = undefined
    secondaryRange.value = undefined; originalOverview.value = undefined; secondaryOverview.value = false
    left?.clear(); right?.clear()
    secondaryName.value = file.name
    await api?.clearComparison()
    task.signal.throwIfAborted()
    let source: File | DiskFile = file
    preparing = true
    try { source = await api?.prepareComparison(file, ++request) ?? file }
    finally { preparing = false }
    task.signal.throwIfAborted()
    const parsed = await parse(source, task)
    task.signal.throwIfAborted()
    secondary.value = parsed.path; secondarySource.value = parsed.extractedSource ?? source; sourceIndex.value = parsed.sourceIndex
    secondaryOverview.value = parsed.overview; secondaryRange.value = parsed.loadedRange
    if (parsed.overview) originalOverview.value = parsed.path
    first.value = 1; last.value = Math.min(parsed.sourceIndex.lineCount, maxDetailLines)
    await compare(task)
  })
}
async function loadRange() {
  if (!secondarySource.value || !sourceIndex.value || !validRange.value) return
  await run(async task => {
    phase.value = '正在读取 B 的指定行区间…'
    const parsed = await parse(secondarySource.value!, task, sourceIndex.value, { first: Number(first.value), last: Number(last.value) })
    task.signal.throwIfAborted()
    secondary.value = parsed.path; sourceIndex.value = parsed.sourceIndex; secondaryRange.value = parsed.loadedRange; secondaryOverview.value = parsed.overview
    if (parsed.loadedRange) { first.value = parsed.loadedRange.first; last.value = parsed.loadedRange.last }
    await compare(task)
  })
}
function overview() {
  if (!originalOverview.value) return
  secondary.value = originalOverview.value; secondaryOverview.value = true; secondaryRange.value = undefined
  void run(compare)
}
function formatPoint(value: XYZ | undefined) { return value ? value.map(n => Number(n.toFixed(3))).join(', ') : '—' }
function formatBounds(summary: ComparisonSummary) { return summary.bounds ? formatPoint(summary.bounds.min) + ' ～ ' + formatPoint(summary.bounds.max) : '无轨迹' }
function scope(range: GcodeLineRange | undefined, partial: boolean) { return range ? `第 ${range.first.toLocaleString()}～${range.last.toLocaleString()} 行` : partial ? '概览／已确认的部分路径' : '完整已解析路径' }
function reportText() {
  const data = result.value
  if (!data) return ''
  const rows = ['TraceField G-code 对比', `A：${props.primaryName}；${scope(props.primaryRange, props.primaryPartial)}`,
    `B：${secondaryName.value}；${scope(secondaryRange.value, secondaryPartial.value)}`,
    `按 ${data.quantization} mm 取整；${data.comparePower ? '比较解析后的 S 功率' : '忽略 S 功率'}；忽略行号、顺序和走向，不作曲线重新分段。`,
    `解析提示：A ${props.primary.diagnostics.reduce((n, group) => n + group.count, 0)} 行；B ${secondary.value?.diagnostics.reduce((n, group) => n + group.count, 0) ?? 0} 行。跳过指令可能影响预览。`,
    '只比较当前保留的几何，重复轨迹使用代表遍次；抽样不等于完整文件差异。',
    `共同 ${data.common}；A 独有 ${data.aOnly}；B 独有 ${data.bOnly}；A/B 抽样 ${data.a.sampled}/${data.b.sampled}`]
  for (const [name, summary] of [['A', data.summaryA], ['B', data.summaryB]] as const) rows.push(
    `${name} 范围：${formatBounds(summary)} mm；终点：${formatPoint(summary.end)}`,
    `${name} 执行数：${summary.counts.reduce((a, b) => a + b, 0)}；总长度 ${summary.length.toFixed(3)} mm；加工长度 ${summary.machiningLength.toFixed(3)} mm；其他移动长度 ${summary.movingLength.toFixed(3)} mm；S范围 ${summary.power?.join('～') ?? '无加工'}`)
  return rows.join('\n')
}
async function exportReport() {
  if (!result.value) return
  exporting.value = true
  try {
    const text = reportText(), name = 'TraceField-对比报告.txt'
    if (api) { if (await api.saveExport('report', 'TraceField-对比报告', text)) status.value = '已导出对比报告。' }
    else {
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' })), anchor = document.createElement('a')
      anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 0)
      status.value = '已导出对比报告。'
    }
  } catch (failure) { error.value = (failure as Error).message }
  finally { exporting.value = false }
}
onMounted(async () => { dialog.value?.showModal(); await nextTick(); if (!disposed) createViews() })
onBeforeUnmount(() => { disposed = true; cancel(); unsubscribeProgress?.(); left?.dispose(); right?.dispose(); void api?.clearComparison().catch(() => {}) })
</script>

<template>
  <dialog ref="dialog" class="desktop-dialog gcode-compare" aria-labelledby="compare-title" @cancel.prevent="emit('close')" @close="emit('close')">
    <header><h2 id="compare-title">两份 G-code 对比</h2><button type="button" @click="emit('close')">关闭对比</button></header>
    <input ref="input" type="file" :accept="gcodeExtensions.map(ext => '.' + ext).join(',')" hidden @change="selected" />
    <div class="compare-toolbar"><button type="button" :disabled="busy" @click="input?.click()">选择文件 B</button>
      <label>坐标取整（mm）<input v-model="quantization" :disabled="busy" type="number" min="0.000001" max="10" step="0.001" aria-label="对比坐标精度" /></label>
      <label><input v-model="comparePower" :disabled="busy" type="checkbox" />同时比较解析后的 S 功率</label>
      <button type="button" :disabled="busy || !secondary || !validPrecision" @click="run(compare)">重新对比</button>
      <button v-if="busy" type="button" @click="cancel">取消对比</button>
      <button type="button" :disabled="!result || busy || exporting" @click="exportReport">导出对比报告</button></div>
    <p class="compare-note">忽略行号、先后顺序和线段走向；按指定精度取整匹配相同种类的轨迹，不作圆弧／曲线重新分段。功率使用解析后的有效 S 值；共同几何不表示加工顺序、次数或时间相同。</p>
    <p v-if="primaryPartial || secondaryPartial || result?.a.sampled || result?.b.sampled" class="compare-warning">对比范围含部分路径、抽样或代表遍次，不能据此判定整份文件相同。每侧最多绘制 {{ maxComparisonEntries.toLocaleString() }} 条保留轨迹，不展开全部 M98 次数。</p>
    <p v-if="primary.diagnostics.length || secondary?.diagnostics.length" class="compare-warning">文件存在解析提示或跳过指令，对比仅覆盖已确认的路径。</p>
    <p v-if="secondary?.issue" class="compare-warning">B 第 {{ secondary.issue.line.toLocaleString() }} 行：{{ secondary.issue.message }}</p>
    <p v-if="stale" class="compare-warning">对比参数已更改，请点击「重新对比」更新结果。</p>
    <div v-if="sourceIndex" class="compare-toolbar"><span>B 共 {{ sourceIndex.lineCount.toLocaleString() }} 行</span>
      <label>起始行<input v-model="first" :disabled="busy" type="number" min="1" :max="sourceIndex.lineCount" aria-label="对比 B 起始行" /></label>
      <label>结束行<input v-model="last" :disabled="busy" type="number" min="1" :max="sourceIndex.lineCount" aria-label="对比 B 结束行" /></label>
      <button type="button" :disabled="busy || !validRange || !validPrecision" @click="loadRange">加载 B 行区间</button>
      <button v-if="originalOverview && secondaryRange" type="button" :disabled="busy" @click="overview">返回 B 概览</button>
      <small>单次最多 {{ maxDetailLines.toLocaleString() }} 行；触及轨迹上限时会自动缩小。</small></div>
    <div class="compare-toolbar"><label><input v-model="locked" type="checkbox" />同步视角</label>
      <button type="button" @click="fit('top')">对比 XY 顶视</button><button type="button" @click="fit('orbit')">对比三维</button><button type="button" @click="fit()">适配两侧</button>
      <label><input v-model="onlyDifferences" type="checkbox" />仅差异</label><span class="compare-legend">灰：共同　<span class="unique-a">红：A 独有</span>　<span class="unique-b">绿：B 独有</span></span></div>
    <div class="compare-pair"><section><h3>A · {{ primaryName }}</h3><small>{{ scope(primaryRange, primaryPartial) }}</small><div ref="leftHost" class="compare-canvas"></div></section>
      <section><h3>B · {{ secondaryName }}</h3><small>{{ secondary ? scope(secondaryRange, secondaryPartial) : '选择文件 B 开始对比' }}</small><div ref="rightHost" class="compare-canvas"></div></section></div>
    <p v-if="busy" role="status"><span class="spinner"></span>{{ phase }}</p><p v-if="error || graphicsError" role="alert">{{ error || graphicsError }}</p>
    <template v-if="result"><p>当前结果：{{ result.quantization }} mm 取整，{{ result.comparePower ? '比较 S' : '忽略 S' }}；共同 {{ result.common.toLocaleString() }}，A 独有 {{ result.aOnly.toLocaleString() }}，B 独有 {{ result.bOnly.toLocaleString() }}（保留的显示轨迹）。</p>
      <table class="comparison-table"><thead><tr><th>统计项</th><th>A</th><th>B</th></tr></thead><tbody>
        <tr><th>XYZ 范围（mm）</th><td>{{ formatBounds(result.summaryA) }}</td><td>{{ formatBounds(result.summaryB) }}</td></tr>
        <tr><th>终点 XYZ（mm）</th><td>{{ formatPoint(result.summaryA.end) }}</td><td>{{ formatPoint(result.summaryB.end) }}</td></tr>
        <tr><th>轨迹／点执行数量</th><td>{{ result.summaryA.counts.reduce((a,b) => a+b,0).toLocaleString() }}</td><td>{{ result.summaryB.counts.reduce((a,b) => a+b,0).toLocaleString() }}</td></tr>
        <tr><th>总长度（mm）</th><td>{{ result.summaryA.length.toFixed(3) }}</td><td>{{ result.summaryB.length.toFixed(3) }}</td></tr>
        <tr><th>加工／其他移动长度（mm）</th><td>{{ result.summaryA.machiningLength.toFixed(3) }} / {{ result.summaryA.movingLength.toFixed(3) }}</td><td>{{ result.summaryB.machiningLength.toFixed(3) }} / {{ result.summaryB.movingLength.toFixed(3) }}</td></tr>
        <tr><th>有效功率 S 范围</th><td>{{ result.summaryA.power?.join('～') ?? '无加工' }}</td><td>{{ result.summaryB.power?.join('～') ?? '无加工' }}</td></tr>
      </tbody></table></template>
    <p v-else-if="!busy" class="compare-note">选择文件 B 开始对比。两侧使用共同范围适配，缩放比例一致。</p>
    <small role="status">{{ status }}</small>
  </dialog>
</template>

<style scoped>
.gcode-compare{width:min(1400px,96vw);max-width:96vw;max-height:92vh;overflow:auto}.compare-toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:10px 0;font-size:12px}.compare-toolbar label{display:flex;align-items:center;gap:5px}.compare-toolbar input[type=number]{width:112px}
.compare-note,.compare-pair small{color:var(--muted);font-size:12px}.compare-warning{color:#ffc29a;font-size:12px}.compare-pair{display:grid;grid-template-columns:1fr 1fr;gap:10px}.compare-pair section{min-width:0}.compare-pair h3{font-size:13px;margin:8px 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.compare-canvas{height:clamp(220px,38vh,430px);margin-top:5px;background:#101922;border:1px solid var(--line);overflow:hidden;touch-action:none}.compare-canvas :deep(canvas){display:block;max-width:100%}
.compare-legend{color:#8197a8}.unique-a{color:#ff7169}.unique-b{color:#65e1aa}.comparison-table{border-collapse:collapse;width:100%;font-size:12px;margin-top:12px}.comparison-table th,.comparison-table td{padding:8px;text-align:left;border-bottom:1px solid var(--line);overflow-wrap:anywhere}.comparison-table th{font-weight:500}
@media(max-width:900px){.compare-pair{grid-template-columns:1fr}.compare-canvas{height:230px}}
</style>
