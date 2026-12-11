<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import traceFieldLogo from '../../../tracefield-logo.png'
import {
  fileExtension,
  fileExtensions,
  gcodeExtensions,
  isFileSizeAllowed,
  unsupportedFileMessage,
  readFileBytes,
  type DiskFile,
} from '../../shared/files'
import { GcodeRangeCache, maxDetailLines, type GcodeLineRange, type GcodeSourceIndex, type GcodeFileResult, type GcodeLoadProgress, type GcodeRangeAdjustment } from '../../shared/gcodeFile'
import { snapshotGcodeSource, SourcePageReader } from '../../shared/sourceReader'
import { highlightSourceText } from '../../shared/sourceSearch'
import { distanceAtLine, engraving, locate, pulse, type PathData, type XYZ } from '../../shared/gcode'
import GcodeWorker from './gcode.worker?worker&inline'
import { disposeObject, Viewport, type ViewMode, type ViewOrientation } from './viewport'
import ViewCube from './ViewCube.vue'
import ViewGuide from './ViewGuide.vue'
import PathTools from './PathTools.vue'
import TimeEstimate from './TimeEstimate.vue'
import { cleanSavedViews, viewFileKey } from '../../shared/viewBookmarks'
import SourceSearch from './SourceSearch.vue'
import SegmentNavigator from './SegmentNavigator.vue'
import PlaybackSpeed from './PlaybackSpeed.vue'
import PlaybackTools from './PlaybackTools.vue'
import InteractionSettings from './InteractionSettings.vue'
import PointCloudTools from './PointCloudTools.vue'
import GcodeCompare from './GcodeCompare.vue'
import { advancePlayback, type PlaybackEndpoint, type PlaybackInterval } from '../../shared/playbackRange'
import { cleanInteractionSensitivity } from '../../shared/interactionSettings'
import { rememberRange } from '../../shared/rangeResume'
import type { PointBounds, PointCloudInfo, PointRegionStats } from '../../shared/pointRegions'
import DesktopTools from './DesktopTools.vue'
import ModelLibrary from './ModelLibrary.vue'
import type { LibraryEntry, LibrarySelection } from '../../shared/modelLibrary'
import { useDesktop } from './useDesktop'
import { defaultPreferences, type FileChange, type FileProgress } from '../../shared/desktop'
import { describePath, stepMotion } from '../../shared/pathNavigation'
import { displayDistance, executionAt, maxDisplayedRepeatPasses, pathLength } from '../../shared/gcodeTimeline'
import { loadModel, setPointSize } from './models'
import { defaultPointSize, type PointHeight } from './pointAppearance'

const host = ref<HTMLElement>()
const desktop = useDesktop()
const libraryOpen = ref(false)
const librarySelection = shallowRef<LibrarySelection>()
const libraryEntries = shallowRef<LibraryEntry[]>([])
const libraryIndex = computed(() => libraryEntries.value.findIndex(entry => entry.id === librarySelection.value?.entry.id))
const libraryNavigating = ref(false)
async function openLibrary(selection: LibrarySelection, entries = libraryEntries.value) {
  libraryOpen.value = false
  libraryEntries.value = entries
  await nextTick()
  await open(selection.file, false, true, selection)
}
async function stepLibrary(direction: -1 | 1) {
  const entry = libraryEntries.value[libraryIndex.value + direction]
  if (!entry || !window.viewer || busy.value || libraryNavigating.value) return
  libraryNavigating.value = true
  try { await openLibrary(await window.viewer.library.select(entry.id)) }
  catch (failure) { error.value = (failure as Error).message }
  finally { libraryNavigating.value = false }
}
const { preferences, recent, info: desktopInfo, preferenceError } = desktop
const viewSensitivity = shallowRef(cleanInteractionSensitivity(preferences.interactionSensitivity))
watch(() => preferences.interactionSensitivity, value => { viewSensitivity.value = cleanInteractionSensitivity(value) }, { deep: true })
watch(viewSensitivity, value => viewport?.setSensitivity(value))
const fileChange = ref<FileChange['state']>('unchanged')
const copyProgress = shallowRef<FileProgress>()
const exporting = ref(false)
const exportStatus = ref('')
const jumpLine = ref<number | string>('')
const jumpInput = ref<HTMLInputElement>()
const jumpError = ref('')
let loadRequest = 0
let copyingRequest: number | undefined
const sourcePane = ref<HTMLElement>()
const searchPanel = ref<InstanceType<typeof SourceSearch>>()
const searchTerm = ref('')
const searchTargetLine = ref<number>()
const searchFocusLine = ref<number>()
const loadingSearchRange = ref(false)
const fileInput = ref<HTMLInputElement>()
const referenceInput = ref<HTMLInputElement>()
const referenceExtensions = ['ply', 'pcd', 'glb']
const reference = shallowRef<{ name: string; bounds: { min: XYZ; max: XYZ } }>()
const referenceLoading = ref(false)
const referenceError = ref('')
const referenceTransparency = ref(55)
const referenceVisible = ref(true)
const pathVisible = ref(true)
const showGuides = desktop.setting('showGuides')
const showInstruction = desktop.setting('showInstruction')
const reportVisible = ref(true)
const reportExpanded = ref(false)
const analysisTools = ref<InstanceType<typeof PathTools>>()
const filterSummary = ref<string[]>([])
const boxMode = ref(false)
const pointRegionBoxMode = ref<'inside' | 'outside' | null>(null)
const pointRegionInfo = shallowRef<PointCloudInfo>()
const pointRegionStats = shallowRef<PointRegionStats>()
const pointRegionBusy = ref(false), pointRegionError = ref(''), pointRegionProgress = ref<number>()
const pointRegionStatus = ref('')
let pointRegionJob: AbortController | undefined
let pointStatsJob: AbortController | undefined
const compareOpen = ref(false)
const playbackSelection = shallowRef<PlaybackInterval | null>(null)
const repeatSelection = ref(true)
const playbackStop = shallowRef<PlaybackEndpoint | null>(null)
const playbackNotice = ref('')
const boxDrag = ref<{ from: [number, number]; to: [number, number] }>()
const boxResult = ref<{ first: number; last: number; count: number } | null>()
const boxAttempted = ref(false)
const bookmarks = computed(() => currentFile.value ? cleanSavedViews(preferences.savedViews).filter(saved => saved.file === viewFileKey(currentFile.value!)) : [])
const timeEstimateOpen = ref(false)
const bookmarkDrafts = ref<Record<string, string>>({})
function renameBookmark(id: string, label: string) {
  preferences.savedViews = preferences.savedViews.map(saved => saved.id === id ? { ...saved, label: label.trim().slice(0, 40) || '未命名视角' } : saved)
  delete bookmarkDrafts.value[id]
}
function deleteBookmark(id: string) { preferences.savedViews = preferences.savedViews.filter(saved => saved.id !== id) }

watch(boxMode, value => { pause(); if (value) { pointRegionBoxMode.value = null; inspectionMode.value = undefined; setInspectedPoints([]) }; viewport?.setBoxSelection(value || !!pointRegionBoxMode.value) })
watch(pointRegionBoxMode, value => { pause(); if (value) { boxMode.value = false; inspectionMode.value = undefined; setInspectedPoints([]) }; boxDrag.value = undefined; viewport?.setBoxSelection(!!value || boxMode.value) })
function beginCanvasPointer(event: PointerEvent) {
  pressPosition = event.button === 0 ? [event.clientX, event.clientY] : undefined
  if ((boxMode.value || pointRegionBoxMode.value) && pressPosition && !pointRegionBusy.value) {
    boxAttempted.value = false
    boxDrag.value = { from: pressPosition, to: pressPosition }
    host.value?.setPointerCapture(event.pointerId)
  }
}
function updateCanvasPointer(event: PointerEvent) {
  if (boxDrag.value) { boxDrag.value.to = [event.clientX, event.clientY]; return }
  hoverPath(event)
}
const boxStyle = computed(() => {
  const box = boxDrag.value, rect = host.value?.getBoundingClientRect()
  if (!box || !rect) return {}
  return { left: Math.min(...[box.from[0], box.to[0]]) - rect.left + 'px', top: Math.min(box.from[1], box.to[1]) - rect.top + 'px', width: Math.abs(box.to[0] - box.from[0]) + 'px', height: Math.abs(box.to[1] - box.from[1]) + 'px' }
})
function saveBookmark() {
  if (!viewport || !currentFile.value || bookmarks.value.length >= 8) return
  preferences.savedViews = [...cleanSavedViews(preferences.savedViews), { id: crypto.randomUUID(), file: viewFileKey(currentFile.value), label: '视角 ' + (bookmarks.value.length + 1), camera: viewport.bookmark(), distance: distance.value,
    filter: analysisTools.value?.snapshot(), hideTravel: hideTravel.value, slice: pointSlice.value ? [...pointSlice.value] as PointHeight : null }]
    .slice(-80)
}
function restoreBookmark(index: number) {
  const saved = bookmarks.value[index]
  if (!saved || !viewport) return
  pause(); boxMode.value = false; pointRegionBoxMode.value = null; inspectionMode.value = undefined; setInspectedPoints([])
  if (saved.filter) analysisTools.value?.restore(saved.filter)
  hideTravel.value = saved.hideTravel; pointSlice.value = saved.slice ? [...saved.slice] : null; viewport.setPointSlice(pointSlice.value)
  viewport.restoreBookmark(saved.camera); mode.value = saved.camera.mode
  seek(saved.distance)
}
async function restoreDefaultView() {
  pointRegionBoxMode.value = null
  boxMode.value = false; boxResult.value = null; inspectionMode.value = undefined; setInspectedPoints([])
  pause()
  analysisTools.value?.reset()
  hideTravel.value = false
  pointSlice.value = null
  viewport?.setPointSlice(null)
  resetView()
  viewport?.fit()
  // Let the slice watcher finish scheduling its read-only statistics first.
  await nextTick()
  if (pointRegionInfo.value) await resetPointRegion()
}
const referencePosition = ref<XYZ>([0, 0, 0])
const referenceRotation = ref<XYZ>([0, 0, 0])
function updateReferenceTransform() {
  if (![...referencePosition.value, ...referenceRotation.value].every(Number.isFinite)) return
  viewport?.setReferenceTransform(referencePosition.value, referenceRotation.value)
}
function resetReferenceTransform() {
  referencePosition.value = [0, 0, 0]; referenceRotation.value = [0, 0, 0]
  updateReferenceTransform()
}
const path = shallowRef<PathData>()
watch(path, () => { timeEstimateOpen.value = false; compareOpen.value = false; playbackSelection.value = null; playbackStop.value = null; playbackNotice.value = ''; boxResult.value = null; boxAttempted.value = false; boxMode.value = false; viewport?.setBoxSelection(false) })
const analysisOpen = desktop.setting('analysisOpen')
const model = shallowRef<Awaited<ReturnType<typeof loadModel>>>()
const indexedSource = shallowRef<{ file: File | DiskFile; index: GcodeSourceIndex }>()
const currentFile = shallowRef<File | DiskFile>()
const reloading = ref(false)
const sourcePage = shallowRef<{ first: number; lines: string[] }>()
const sourceReader = computed(() => indexedSource.value && new SourcePageReader(indexedSource.value.file, indexedSource.value.index))
const sourceLoading = ref(false)
const sourceError = ref('')
const sourceRetry = ref(0)
const overviewPath = shallowRef<PathData>()
const overview = ref(false)
const detailFirst = ref<number | string>(1)
const detailSize = ref<number | string>(maxDetailLines)
type DetailDirection = -1 | 0 | 1
const loadingDirection = ref<DetailDirection | null>(null)
const detailLoading = computed(() => loadingDirection.value !== null)
const loadingEstimateRange = ref(false)
const loadingSelectedSection = ref(false)
const timeEstimateDisabledReason = computed(() => busy.value ? '文件正在加载，请稍候。'
  : detailLoading.value ? '行区间正在加载，请稍候。'
  : overview.value ? '当前为抽样概览，不能准确统计用时。请先加载行区间，再估算该区间的时间。' : '')
const detailProgress = shallowRef<GcodeLoadProgress>()
const activeDetail = shallowRef<GcodeLineRange>()
const detailAdjustment = shallowRef<GcodeRangeAdjustment>()
const detailLoadInfo = shallowRef<GcodeFileResult['loadInfo']>()
const rangeCache = new GcodeRangeCache()
const recentRange = computed(() => currentFile.value && preferences.recentRanges.find(item => item.file === viewFileKey(currentFile.value!)))
const loadedStarts = new Map<number, number>()
const name = ref('')
const busy = ref(false)
const error = ref('')
const viewportError = ref('')
const dragging = ref(0)
const mode = ref<ViewMode>('top')
const orientation = shallowRef<ViewOrientation>()
const distance = ref(0)
const selectedLine = ref<number>()
const reportLine = ref<number>()
const reportText = ref('')
const speed = ref(preferences.speed)
watch(() => preferences.speed, value => { speed.value = value })
const playing = ref(false)
const hideTravel = desktop.setting('hideTravel')
const grayscale = desktop.setting('grayscale')
const pointSize = desktop.setting('pointSize')
const pointAppearance = desktop.setting('pointAppearance')
const pointColor = desktop.setting('pointColor')
const pathPointHeight = shallowRef<PointHeight | null>(null)
const pointHeight = computed(() => model.value?.height ?? pathPointHeight.value)
const pointSlice = shallowRef<PointHeight | null>(null)
const vertexView = ref(false)
type InspectedPoint = { position: XYZ; world: XYZ }
const inspectionMode = ref<'point' | 'distance'>()
const inspectedPoints = shallowRef<InspectedPoint[]>([])
const copyStatus = ref('')
const measurement = computed(() => {
  const [a, b] = inspectedPoints.value
  if (!a || !b) return null
  const delta = b.position.map((value, axis) => value - a.position[axis]) as XYZ
  return { delta, distance: Math.hypot(...delta) }
})
const hoveredPath = shallowRef<{ index: number; x: number; y: number }>()
const displayPath = computed(() => path.value?.display ?? path.value)
const hoveredLine = computed(() => hoveredPath.value && displayPath.value?.lines[hoveredPath.value.index])
const hoveredKind = computed(() => hoveredPath.value && displayPath.value?.kinds[hoveredPath.value.index])
const scrollTop = ref(0)
const sourceHeight = ref(600)
const rowHeight = 23
const sliderSteps = 10_000
const total = computed(() => path.value ? pathLength(path.value) : 0)
const sliderValue = computed(() => total.value ? Math.round(distance.value / total.value * sliderSteps) : 0)
const cursor = computed(() => path.value && locate(path.value, distance.value))
const currentLoop = computed(() => path.value?.runs && !overview.value ? executionAt(path.value, distance.value)?.loop : undefined)
const activeLine = computed(() => searchFocusLine.value ?? reportLine.value ?? selectedLine.value ?? path.value?.issue?.line ?? cursor.value?.line)
const searchNeedsDetail = computed(() => searchTargetLine.value !== undefined && !!overviewPath.value
  && (overview.value || !!activeDetail.value && (searchTargetLine.value < activeDetail.value.first || searchTargetLine.value > activeDetail.value.last)))
const searchUnparsed = computed(() => searchTargetLine.value !== undefined && !!path.value?.issue
  && searchTargetLine.value >= path.value.issue.line)
const reportCount = computed(() => (path.value?.skipped?.count ?? 0) + (path.value?.ignored?.count ?? 0))
const position = computed(() => {
  if (overview.value) return null
  if (path.value?.issue && selectedLine.value === undefined) return null
  return cursor.value?.position ?? (selectedLine.value === undefined ? null : path.value?.end)
})
const sourceCount = computed(() => indexedSource.value?.index.lineCount ?? 0)
const pathDescription = computed(() => path.value && describePath(path.value))
const canNavigate = computed(() => !!path.value && !overview.value && !busy.value && !detailLoading.value && !path.value.issue)
const previousMotion = computed(() => canNavigate.value ? stepMotion(path.value!, distance.value, -1) : null)
const nextMotion = computed(() => canNavigate.value ? stepMotion(path.value!, distance.value, 1) : null)
const fileRows = computed(() => {
  const file = currentFile.value
  const rows = [{ label: '文件', value: name.value },
    { label: '大小', value: file ? (file.size / 1024 / 1024).toFixed(2) + ' MiB' : '—' }]
  if (fileExtension(name.value) === 'lf' && indexedSource.value) rows.push({ label: '预览内容', value: 'LF 内的 print.gcode（' + (indexedSource.value.file.size / 1024 / 1024).toFixed(2) + ' MiB）' })
  if (path.value) {
    const p = path.value, stats = pathDescription.value!
    rows.push({ label: '源码行数', value: sourceCount.value.toLocaleString() },
      { label: '统计范围', value: overview.value ? '全文件抽样概览（非精确统计）' : activeDetail.value ? `第 ${activeDetail.value.first.toLocaleString()}～${activeDetail.value.last.toLocaleString()} 行` : '完整预览路径' },
      { label: '轨迹段 / 点', value: stats.counts.reduce((sum, value) => sum + value, 0).toLocaleString() + (p.runs ? '（含重复次数）' : '') },
      { label: '快移 / 关光 / 加工', value: stats.counts.slice(0, 3).map(n => n.toLocaleString()).join(' / ') },
      { label: '激光点 / 换层', value: stats.counts.slice(3).map(n => n.toLocaleString()).join(' / ') },
      { label: '预览路径长度', value: stats.length.toFixed(3) + ' mm（含空移及重复加工）' },
      { label: '加工功率 S 范围', value: stats.power?.join(' ～ ') ?? '无加工轨迹' },
      { label: '跳过的指令行', value: reportCount.value.toLocaleString() })
    if (p.bounds) rows.push({ label: '坐标范围', value: formatBounds(p.bounds) + ' mm' })
  } else if (model.value) {
    const m = model.value
    rows.push({ label: '网格 / 点', value: `${m.meshes.toLocaleString()} / ${m.points.toLocaleString()}` },
      { label: '坐标范围', value: formatBounds({ min: m.bounds.min.toArray(), max: m.bounds.max.toArray() }) + '（模型单位）' })
  }
  return rows
})
const validDetailSize = computed(() => Number.isInteger(detailSize.value)
  && Number(detailSize.value) >= 1 && Number(detailSize.value) <= maxDetailLines)
const detailLast = computed(() => {
  const first = Number(detailFirst.value)
  return validDetailSize.value && Number.isInteger(first) && first >= 1 && first <= sourceCount.value
    ? Math.min(sourceCount.value, first + Number(detailSize.value) - 1)
    : null
})
const detailActions = computed(() => {
  const range = activeDetail.value
  const sizeHint = validDetailSize.value ? '' : '请输入有效的单次加载行数'
  return [
    { direction: 0 as const, label: '加载行区间', unavailable: detailLast.value === null ? '请输入有效的起始行和加载行数' : '' },
    { direction: -1 as const, label: '加载上一段', unavailable: !range ? '请先加载一个行区间' : range.first <= 1 ? '已到文件开头' : sizeHint },
    { direction: 1 as const, label: '加载下一段', unavailable: !range ? '请先加载一个行区间' : range.last >= sourceCount.value ? '已到文件末尾' : sizeHint },
  ]
})
const sourcePixels = computed(() => sourceCount.value * rowHeight)
const scrollPixels = computed(() => Math.min(8_000_000, sourcePixels.value))
const scrollScale = computed(() => {
  const viewport = sourceHeight.value
  return Math.max(1, (sourcePixels.value - viewport) / Math.max(1, scrollPixels.value - viewport))
})
const firstRow = computed(() => Math.max(0, Math.floor(scrollTop.value * scrollScale.value / rowHeight) - 10))
const rowsOffset = computed(() => scrollTop.value + firstRow.value * rowHeight - scrollTop.value * scrollScale.value)
const visibleCount = computed(() => Math.max(0, Math.min(sourceCount.value - firstRow.value, Math.ceil(sourceHeight.value / rowHeight) + 20)))
const visibleRows = computed(() => Array.from({ length: visibleCount.value }, (_, i) => sourceText(firstRow.value + i)))
const highlightedRows = computed(() => visibleRows.value.map((text, i) => ({
  ...highlightSourceText(text, searchTerm.value), missing: cachedSourceText(firstRow.value + i) === undefined,
})))
let viewport: Viewport | undefined
let pendingFile: File | DiskFile | undefined
let referenceJob: AbortController | undefined
let modelFile: File | undefined
let paneObserver: ResizeObserver | undefined
let job: AbortController | undefined
let detailJob: AbortController | undefined
let frame = 0
let lastTime = 0
let hoverTimer: ReturnType<typeof setTimeout> | undefined
let pressPosition: [number, number] | undefined
const sourceVersions = new WeakMap<File | DiskFile, string>()

function sourceText(row: number) {
  return cachedSourceText(row) ?? ''
}

function step(direction: -1 | 1) {
  const target = direction === 1 ? nextMotion.value : previousMotion.value
  if (!target) return
  pause()
  seek(target.distance, target.line)
}
function goToLine() {
  const line = Number(jumpLine.value)
  if (!Number.isInteger(line) || line < 1 || line > sourceCount.value) {
    jumpError.value = `请输入 1～${sourceCount.value.toLocaleString()} 的行号。`
    return
  }
  jumpError.value = ''
  navigateSearchLine(line)
}
function goToLayer(event: Event) {
  const line = Number((event.target as HTMLSelectElement).value)
  if (line) navigateSearchLine(line)
  ;(event.target as HTMLSelectElement).value = ''
}
async function exportFile(kind: 'screenshot' | 'report' | 'diagnostics') {
  if (exporting.value || !window.viewer) return
  exporting.value = true
  exportStatus.value = ''
  pause()
  try {
    let content: string | ArrayBuffer = ''
    if (kind === 'screenshot') {
      if (!viewport) throw new Error('视口尚未就绪。')
      content = await (await viewport.capture()).arrayBuffer()
    } else if (kind === 'report') {
      const p = path.value
      if (!p) throw new Error('没有可导出的解析报告。')
      content = [`TraceField ${desktopInfo.value?.version ?? ''} 解析报告`, new Date().toLocaleString(), '',
        ...fileRows.value.map(r => `${r.label}：${r.value}`), '',
        ...(p.issue ? [`解析中断：第 ${p.issue.line} 行，${p.issue.message}`] : []),
        ...(activeDetail.value ? ['以下跳过统计包含恢复状态时解析的区间前源码。'] : []),
        ...p.diagnostics.map(d => `${d.reason}  ${d.count} 行，首次在第 ${d.firstLine} 行`),
        ...(p.loops?.map(loop => `第 ${loop.line}～${loop.endLine} 行：重复加工 ${loop.count} 遍。`) ?? []),
        ...(p.display?.sampled ? ['重复轨迹过多，画面抽样显示；播放、定位和进度仍按完整执行顺序计算。'] : []),
        ...(p.display?.repeatLimited ? [`每个 M98 循环最多显示 ${maxDisplayedRepeatPasses} 个代表遍次，保留首尾，重合轨迹合并；播放、定位和时间估算仍按实际次数计算。`] : []),
        ...(p.curved ? ['曲面 Z 按程序坐标显示，未换算材料表面高度。'] : []),
        '', '本报告用于轨迹预览；跳过指令可能导致预览与实际加工不同。播放用时不是设备加工时间。'].join('\n')
    }
    const saved = await window.viewer.saveExport(kind, kind === 'diagnostics' ? 'TraceField-诊断' : name.value.replace(/\.[^.]+$/, '') + (kind === 'report' ? '-解析报告' : '-视图'), content)
    exportStatus.value = saved ? '已保存。' : '已取消导出。'
  } catch (failure) { exportStatus.value = (failure as Error).message; window.viewer.logError(exportStatus.value) }
  finally { exporting.value = false }
}
async function clearRecent() {
  try { await window.viewer?.clearRecent() } catch { error.value = '无法清空最近文件记录，请重试。' }
}
async function openRecent(id: string) {
  if (!window.viewer || busy.value || reloading.value) return
  reloading.value = true
  const request = ++loadRequest
  copyingRequest = request
  error.value = ''
  try {
    const file = await window.viewer.openRecent(id, request)
    if (copyingRequest === request) copyingRequest = undefined
    if (request === loadRequest) await open(file, false, true)
  } catch (failure) { if (request === loadRequest) error.value = (failure as Error).message }
  finally {
    if (copyingRequest === request) copyingRequest = undefined
    reloading.value = false
    if (request === loadRequest) copyProgress.value = undefined
  }
}
const stopChange = window.viewer?.onFileChange(change => {
  if (currentFile.value && 'id' in currentFile.value && currentFile.value.id === change.id) fileChange.value = change.state
})
const stopProgress = window.viewer?.onFileProgress(progress => {
  if (progress.request === copyingRequest) copyProgress.value = progress
})
watch([error, sourceError, viewportError], values => { for (const value of values) if (value) window.viewer?.logError(value) })
watch([hideTravel, grayscale], () => { viewport?.setHideTravel(hideTravel.value); viewport?.setGrayscale(grayscale.value) })
watch(pointSize, () => updatePointSize())
watch([pointAppearance, pointColor], () => updatePointAppearance())

function cachedSourceText(row: number) {
  return sourcePage.value?.lines[row - sourcePage.value.first] ?? sourceReader.value?.text(row)
}

watch([reportLine, sourcePage], ([line, page], [previousLine]) => {
  if (line !== previousLine) reportText.value = ''
  if (line === undefined || !page) return
  const text = page.lines[line - 1 - page.first]
  if (text !== undefined) reportText.value = text
})

watch([sourceReader, firstRow, visibleCount, sourceRetry], async ([reader, row, count], _, onCleanup) => {
  if (!reader || !count) {
    sourceLoading.value = false
    sourceError.value = ''
    return
  }
  const page = sourcePage.value
  const cached = page && row >= page.first && row + count <= page.first + page.lines.length ? page : reader.cached(row, count)
  if (cached) {
    sourcePage.value = cached
    sourceLoading.value = false
    sourceError.value = ''
    return
  }
  let cancelled = false
  onCleanup(() => { cancelled = true })
  sourceLoading.value = true
  try {
    const loaded = await reader.read(row, count)
    if (!cancelled) {
      sourcePage.value = loaded
      sourceError.value = ''
    }
  } catch (failure) {
    if (!cancelled) sourceError.value = '无法读取这段源码。' + (failure instanceof Error ? failure.message : '请重试读取或重新加载文件。')
  } finally {
    if (!cancelled) sourceLoading.value = false
  }
})

watch([sourcePage, searchTargetLine, activeLine, searchTerm], () => {
  if (!searchTerm.value || activeLine.value !== searchTargetLine.value) return
  const pane = sourcePane.value
  const mark = pane?.querySelector('.search-current mark')
  if (!pane || !mark) return
  const bounds = pane.getBoundingClientRect()
  const hit = mark.getBoundingClientRect()
  if (hit.left < bounds.left || hit.right > bounds.right) pane.scrollLeft += hit.left - bounds.left - 76
}, { flush: 'post' })

function setSearchQuery(text: string) {
  searchTerm.value = text
  searchTargetLine.value = undefined
  searchFocusLine.value = undefined
  if (text) pause()
}

function navigateSearchLine(line: number) {
  pause()
  searchTargetLine.value = line
  if (!searchNeedsDetail.value && !searchUnparsed.value && !detailLoading.value) {
    seekToLine(line)
  } else {
    reportLine.value = undefined
    searchFocusLine.value = line
    followSource()
  }
}

async function loadSearchRange() {
  const line = searchTargetLine.value
  const source = indexedSource.value
  if (line === undefined || !source || detailLoading.value) return
  detailFirst.value = line
  if (!validDetailSize.value) detailSize.value = maxDetailLines
  loadingSearchRange.value = true
  try {
    await loadDetail()
    if (indexedSource.value?.file === source.file && searchTargetLine.value === line) navigateSearchLine(line)
  } finally {
    loadingSearchRange.value = false
  }
}

function searchShortcut(event: KeyboardEvent) {
  if (document.querySelector('dialog[open]')) return
  if (event.key === 'Escape' && (pointRegionBoxMode.value || boxMode.value || boxDrag.value)) {
    event.preventDefault(); pointRegionBoxMode.value = null; boxMode.value = false; boxDrag.value = undefined; pressPosition = undefined
    return
  }
  if (libraryOpen.value) return
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'g' && path.value) {
    event.preventDefault()
    jumpInput.value?.focus()
    jumpInput.value?.select()
    return
  }
  if (!path.value || busy.value || event.isComposing) return
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    void searchPanel.value?.focus()
  } else if (event.key === 'Escape' && searchPanel.value?.close()) {
    event.preventDefault()
    sourcePane.value?.focus()
  }
}

function parseFile(file: File | DiskFile, signal: AbortSignal, index?: GcodeSourceIndex, range?: GcodeLineRange,
  onProgress?: (progress: GcodeLoadProgress) => void):
  Promise<GcodeFileResult & { extractedSource?: File | DiskFile }> {
  return new Promise((resolve, reject) => {
    let sourceVersion = sourceVersions.get(file)
    if (!sourceVersion) { sourceVersion = crypto.randomUUID(); sourceVersions.set(file, sourceVersion) }
    const worker = new GcodeWorker()
    function finish() {
      worker.terminate()
      signal.removeEventListener('abort', abort)
    }
    function abort() {
      finish()
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', abort, { once: true })
    worker.onmessage = ({ data }) => {
      if (data.progress && typeof data.progress.processed === 'number') {
        onProgress?.(data.progress)
        return
      }
      finish()
      if (data.error) reject(new Error(data.error))
      else {
        if (data.extractedSource) sourceVersions.set(data.extractedSource, sourceVersion!)
        resolve(data)
      }
    }
    worker.onerror = (event) => {
      finish()
      reject(new Error(event.message || '无法启动 G-code 解析。'))
    }
    worker.postMessage({ file, index, range, sourceVersion })
  })
}

function followSource() {
  // Wait for navigation hints to settle before calculating the compressed scroll position.
  void nextTick(() => {
    const pane = sourcePane.value
    const line = activeLine.value
    if (!pane || !line) return
    sourceHeight.value = pane.clientHeight
    const top = (line - 1) * rowHeight
    const logicalTop = pane.scrollTop * scrollScale.value
    if (top < logicalTop || top + rowHeight > logicalTop + pane.clientHeight) {
      pane.scrollTop = Math.max(0, (top - pane.clientHeight / 3) / scrollScale.value)
      scrollTop.value = pane.scrollTop
    }
  })
}

function seek(value: number, line?: number) {
  clearPathHover()
  searchFocusLine.value = undefined
  reportLine.value = undefined
  selectedLine.value = line
  distance.value = Math.min(total.value, Math.max(0, value))
  const index = cursor.value?.index
  const progress = path.value && total.value && position.value && index !== undefined
    ? {
        ratio: distance.value / total.value,
        segments: path.value.display ? path.value.display.kinds.length : distance.value > 0 ? index + 1 : 0,
        completed: path.value.display ? path.value.display.kinds.length : index + Number(distance.value >= path.value.distances[index]),
      }
    : null
  viewport?.setCursor(position.value ?? null, progress, line !== undefined)
  followSource()
}

function showReportLine(line: number) {
  pause()
  searchFocusLine.value = undefined
  reportLine.value = line
  followSource()
}

function clearPathHover() {
  clearTimeout(hoverTimer)
  hoveredPath.value = undefined
}

function hoverPath(event: PointerEvent) {
  clearPathHover()
  if (pressPosition && Math.hypot(event.clientX - pressPosition[0], event.clientY - pressPosition[1]) > 4) {
    pressPosition = undefined
  }
  if (!path.value || inspectionMode.value || playing.value || event.buttons || event.pointerType === 'touch') return
  const { clientX, clientY } = event
  const rect = host.value!.getBoundingClientRect()
  hoverTimer = setTimeout(() => {
    const index = viewport?.pickPath(clientX, clientY)
    if (index == null) return
    hoveredPath.value = {
      index,
      x: Math.max(0, Math.min(clientX - rect.left + 14, rect.width - 235)),
      y: Math.max(0, Math.min(clientY - rect.top + 14, rect.height - 78)),
    }
  }, 120)
}

function pickPath(event: PointerEvent) {
  if (boxDrag.value && pointRegionBoxMode.value && model.value) {
    const from = boxDrag.value.from, to: [number, number] = [event.clientX, event.clientY]
    boxDrag.value = undefined; pressPosition = undefined
    if (Math.abs(to[0] - from[0]) >= 4 && Math.abs(to[1] - from[1]) >= 4) {
      const keep = pointRegionBoxMode.value
      void runPointRegion((signal, progress) => viewport!.selectPointCloudRegion(from, to, keep, signal, progress))
    }
    return
  }
  if (boxDrag.value && path.value) {
    boxAttempted.value = true
    boxResult.value = viewport?.selectPathRegion(path.value, boxDrag.value.from, [event.clientX, event.clientY]) ?? null
    boxDrag.value = undefined; pressPosition = undefined
    return
  }
  const start = pressPosition
  pressPosition = undefined
  if (!start || event.button !== 0) return
  if (Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 4) return
  if (inspectionMode.value) {
    inspectPoint(event.clientX, event.clientY)
    return
  }
  if (!path.value) return
  const index = viewport?.pickPath(event.clientX, event.clientY)
  if (index != null && displayPath.value) {
    if (path.value.display && !overview.value) {
      pause()
      seek(displayDistance(path.value, index, distance.value), displayPath.value.lines[index])
    } else seekToLine(path.value.lines[index])
  }
}

function setInspectedPoints(points: InspectedPoint[]) {
  inspectedPoints.value = points
  copyStatus.value = ''
  viewport?.showInspection(points.map(point => point.world))
}

function cancelPointRegion() {
  pointRegionJob?.abort(); pointRegionJob = undefined; pointRegionBusy.value = false
  pointRegionStatus.value = '已取消点云处理，保留此前显示。'
}
async function runPointRegion(action: (signal: AbortSignal, progress: (processed: number, total: number) => void) => Promise<PointRegionStats>) {
  if (!viewport || !pointRegionInfo.value) return
  pointRegionJob?.abort()
  pointStatsJob?.abort()
  const task = pointRegionJob = new AbortController(), owner = model.value
  pointRegionBusy.value = true; pointRegionError.value = ''; pointRegionStatus.value = ''; pointRegionProgress.value = undefined
  try {
    const result = await action(task.signal, (processed, total) => { if (pointRegionJob === task) pointRegionProgress.value = total ? processed / total : 1 })
    if (!task.signal.aborted && model.value === owner) { pointRegionStats.value = result; setInspectedPoints([]); return result }
  } catch (failure) { if (!task.signal.aborted) pointRegionError.value = (failure as Error).message }
  finally { if (pointRegionJob === task) { pointRegionJob = undefined; pointRegionBusy.value = false; pointRegionProgress.value = undefined } }
}
function applyPointRegion(box: PointBounds) { return runPointRegion((signal, progress) => viewport!.filterPointCloud(box, signal, progress)) }
async function resetPointRegion() {
  const result = await runPointRegion(signal => viewport!.resetPointCloudRegion(signal))
  if (result) pointRegionInfo.value = viewport?.pointCloudInfo() ?? undefined
}
async function exportPointRegion(format: 'ply' | 'xyz') {
  if (!viewport || !pointRegionInfo.value || pointRegionBusy.value) return
  const task = pointRegionJob = new AbortController()
  pointRegionBusy.value = true; pointRegionError.value = ''; pointRegionStatus.value = ''; pointRegionProgress.value = undefined
  try {
    const blob = await viewport.exportPointCloud(format, task.signal)
    task.signal.throwIfAborted()
    const base = name.value.replace(/\.[^.]+$/, '') + '-可见点'
    if (window.viewer) {
      const bytes = await blob.arrayBuffer(); task.signal.throwIfAborted()
      const saved = await window.viewer.saveExport(format === 'ply' ? 'pointcloud-ply' : 'pointcloud-xyz', base, bytes)
      if (!task.signal.aborted) pointRegionStatus.value = saved ? '已保存可见点。' : '已取消保存。'
    } else {
      const url = URL.createObjectURL(blob), link = document.createElement('a')
      link.href = url; link.download = base + '.' + format; link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      pointRegionStatus.value = '已导出可见点。'
    }
  } catch (failure) { if (!task.signal.aborted) pointRegionError.value = (failure as Error).message }
  finally { if (pointRegionJob === task) { pointRegionJob = undefined; pointRegionBusy.value = false } }
}
watch(pointSlice, () => {
  pointStatsJob?.abort()
  if (!model.value || !pointRegionInfo.value || pointRegionBusy.value) return
  const task = pointStatsJob = new AbortController(), owner = model.value
  void (async () => {
    try {
      await new Promise(resolve => setTimeout(resolve, 100))
      task.signal.throwIfAborted()
      const result = await viewport!.pointCloudStats(task.signal)
      if (!task.signal.aborted && owner === model.value && !pointRegionBusy.value) pointRegionStats.value = result
    } catch (failure) { if (!task.signal.aborted) pointRegionError.value = (failure as Error).message }
    finally { if (pointStatsJob === task) pointStatsJob = undefined }
  })()
})

function togglePointSlice() {
  if (!pointHeight.value) return
  pointSlice.value = pointSlice.value ? null : [...pointHeight.value]
  viewport?.setPointSlice(pointSlice.value)
}

function changeSliceBound(axis: 0 | 1, event: Event) {
  const input = event.target as HTMLInputElement
  if (!pointHeight.value || !pointSlice.value) return
  const [min, max] = pointSlice.value
  const [fullMin, fullMax] = pointHeight.value
  const value = input.valueAsNumber
  if (!Number.isFinite(value)) {
    input.value = String(pointSlice.value[axis])
    return
  }
  const range: PointHeight = axis === 0
    ? [Math.max(fullMin, Math.min(max, value)), max]
    : [min, Math.min(fullMax, Math.max(min, value))]
  input.value = String(range[axis])
  pointSlice.value = range
  clearPathHover()
  viewport?.setPointSlice(range)
  if (inspectedPoints.value.some(({ world }) => world[2] < range[0] || world[2] > range[1])) {
    setInspectedPoints([])
  }
}

function toggleInspection(value: 'point' | 'distance') {
  pointRegionBoxMode.value = null
  boxMode.value = false
  inspectionMode.value = inspectionMode.value === value ? undefined : value
  if (inspectionMode.value) pause()
  clearPathHover()
  setInspectedPoints([])
}

function inspectPoint(x: number, y: number) {
  let point: InspectedPoint | undefined
  if (path.value) {
    const index = viewport?.pickPath(x, y)
    if (index == null || !displayPath.value) return
    const offset = index * 6 + (viewport?.pathEndpoint(path.value, index, x, y) ?? 3)
    const position = Array.from(displayPath.value.positions.subarray(offset, offset + 3)) as XYZ
    point = { position, world: [position[0], -position[1], position[2]] }
  } else {
    const position = viewport?.pickModelPoint(x, y)
    if (position) point = { position, world: position }
  }
  if (!point) return
  const previous = inspectedPoints.value
  setInspectedPoints(inspectionMode.value === 'distance' && previous.length === 1 ? [previous[0], point] : [point])
}

function useRotationCenter(point: InspectedPoint) {
  viewport?.setRotationCenter(point.world)
  mode.value = 'orbit'
}

async function copyPoint(point: InspectedPoint) {
  try {
    await navigator.clipboard.writeText(point.position.map(value => Number(value.toFixed(6))).join(', '))
    if (inspectedPoints.value.includes(point)) copyStatus.value = '坐标已复制'
  } catch {
    if (inspectedPoints.value.includes(point)) copyStatus.value = '复制失败，可选择坐标文字复制'
  }
}

function formatCoordinates(position: XYZ, prefix = '') {
  return ['X', 'Y', 'Z'].map((axis, index) => prefix + axis + ' ' + position[index].toFixed(3)).join('  ')
}

function seekToLine(line: number) {
  const currentPath = path.value
  if (!currentPath || (currentPath.issue && line >= currentPath.issue.line)) return
  if (activeDetail.value && (line < activeDetail.value.first || line > activeDetail.value.last)) return
  pause()
  searchFocusLine.value = undefined
  if (overview.value) {
    selectedLine.value = line
    detailFirst.value = line
    followSource()
    return
  }
  seek(distanceAtLine(currentPath, line, distance.value), line)
}

function pause() {
  playing.value = false
  cancelAnimationFrame(frame)
  lastTime = 0
}

function applyPlaybackRange(value: PlaybackInterval | null, repeat: boolean) {
  pause(); playbackSelection.value = value; repeatSelection.value = repeat; playbackNotice.value = ''
  if (value) seek(value.start.distance, value.start.line)
}
function setPlaybackStop(value: PlaybackEndpoint | null) { pause(); playbackStop.value = value; playbackNotice.value = '' }

function tick(time: number) {
  if (!playing.value) return
  if (lastTime) {
    const next = advancePlayback(distance.value, Math.min(100, time - lastTime) * total.value * speed.value / 15_000,
      total.value, playbackSelection.value, repeatSelection.value, playbackStop.value)
    seek(next.distance, next.breakpoint ? playbackStop.value?.line : undefined)
    if (next.breakpoint) {
      playbackNotice.value = `已在第 ${playbackStop.value!.line} 行第 ${playbackStop.value!.iteration} 遍后暂停。`
      playbackStop.value = null
    }
    if (next.stopped) { pause(); return }
  }
  lastTime = time
  if (distance.value >= total.value) pause()
  else frame = requestAnimationFrame(tick)
}

function togglePlayback() {
  if (playing.value) return pause()
  if (!total.value || path.value?.issue || overview.value) return
  const range = playbackSelection.value
  seek(range && (distance.value < range.start.distance || distance.value >= range.end.distance)
    ? range.start.distance : distance.value >= total.value ? 0 : distance.value)
  playing.value = true
  frame = requestAnimationFrame(tick)
}

function setMode(value: ViewMode) {
  clearPathHover()
  mode.value = value
  viewport?.setMode(value)
}

function lookFrom(direction: XYZ) {
  if (viewport) mode.value = viewport.lookFrom(direction)
}

function resetView() {
  setMode(model.value || path.value?.pointMode ? 'orbit' : 'top')
}

async function open(file: File | DiskFile, asPoints = false, remember = false, selection?: LibrarySelection) {
  const extension = fileExtension(file.name)
  const isGcode = gcodeExtensions.includes(extension)
  if (!fileExtensions.includes(extension) || !isFileSizeAllowed(extension, file.size)) {
    error.value = unsupportedFileMessage
    return
  }
  timeEstimateOpen.value = false; boxDrag.value = undefined; boxAttempted.value = false; boxResult.value = null
  compareOpen.value = false
  pointRegionJob?.abort(); pointStatsJob?.abort(); pointRegionJob = undefined; pointRegionBusy.value = false
  pointRegionBoxMode.value = null; pointRegionInfo.value = undefined; pointRegionStats.value = undefined; pointRegionError.value = ''; pointRegionStatus.value = ''
  rangeCache.clear(); detailLoadInfo.value = undefined
  if (remember) { currentFile.value = file; librarySelection.value = selection }
  libraryOpen.value = false
  if (!initializeViewport()) {
    pendingFile = file
    name.value = file.name
    return
  }
  pendingFile = undefined
  removeReference()
  modelFile = undefined
  vertexView.value = false
  pointSlice.value = null
  clearPathHover()
  inspectionMode.value = undefined
  setInspectedPoints([])
  job?.abort()
  void window.viewer?.cancelLoad()
  detailJob?.abort()
  detailJob = undefined
  loadingDirection.value = null
  detailProgress.value = undefined
  const controller = new AbortController()
  job = controller
  pause()
  viewport?.clear()
  paneObserver?.disconnect()
  path.value = undefined
  reportLine.value = undefined
  pathPointHeight.value = null
  model.value = undefined
  indexedSource.value = undefined
  setSearchQuery('')
  sourcePage.value = undefined
  sourceError.value = ''
  sourceLoading.value = false
  overviewPath.value = undefined
  overview.value = false
  activeDetail.value = undefined
  detailAdjustment.value = undefined
  loadedStarts.clear()
  scrollTop.value = 0
  distance.value = 0
  selectedLine.value = undefined
  name.value = file.name
  error.value = ''
  busy.value = true
  if (remember) fileChange.value = 'unchanged'
  jumpLine.value = ''
  jumpError.value = ''
  copyProgress.value = undefined
  const request = ++loadRequest
  copyingRequest = undefined
  try {
    await desktop.initialized
    if (remember && file instanceof File && window.viewer) {
      copyingRequest = request
      const prepared = await window.viewer.prepareFile(file, request)
      if (copyingRequest === request) copyingRequest = undefined
      if (controller.signal.aborted) return
      if (prepared) { file = prepared; currentFile.value = prepared }
    }
    if (controller.signal.aborted) return
    copyProgress.value = undefined
    if (isGcode) {
      const source = extension === 'lf' ? file : await snapshotGcodeSource(file, controller.signal)
      if (controller.signal.aborted) return
      const parsed = await parseFile(source, controller.signal)
      if (controller.signal.aborted) return
      indexedSource.value = { file: parsed.extractedSource ?? source, index: parsed.sourceIndex }
      overview.value = parsed.overview
      overviewPath.value = parsed.overview ? parsed.path : undefined
      detailFirst.value = 1
      detailSize.value = maxDetailLines
      showParsedPath(parsed.path)
      await nextTick()
      if (controller.signal.aborted) return
      const pane = sourcePane.value
      if (pane) {
        paneObserver = new ResizeObserver(() => { sourceHeight.value = pane.clientHeight })
        paneObserver.observe(pane)
        followSource()
      }
    } else {
      const modelSource = file instanceof File ? file : new File([await readFileBytes(file, 0, file.size, controller.signal)], file.name)
      const loaded = await loadModel(modelSource, extension, asPoints,
        selection ? { path: selection.entry.path, resources: selection.resources } : undefined, controller.signal)
      if (controller.signal.aborted || !viewport) {
        disposeObject(loaded.root)
        return
      }
      model.value = loaded
      modelFile = loaded.meshes && !loaded.points || asPoints ? modelSource : undefined
      vertexView.value = asPoints
      mode.value = 'orbit'
      viewport.showModel(loaded.root, loaded.slice)
      pointRegionInfo.value = viewport.pointCloudInfo() ?? undefined
      if (pointRegionInfo.value) pointRegionStats.value = { total: pointRegionInfo.value.count, count: pointRegionInfo.value.count,
        bounds: pointRegionInfo.value.bounds, cropped: false, isolated: false }
      if (preferences.defaultView !== 'auto') setMode(preferences.defaultView)
      updatePointSize()
      updatePointAppearance()
    }
  } catch (failure) {
    if (!controller.signal.aborted) error.value = (failure as Error).message
  } finally {
    if (copyingRequest === request) copyingRequest = undefined
    if (!controller.signal.aborted) { busy.value = false; copyProgress.value = undefined }
  }
}

function showParsedPath(data: PathData, keepReference = false) {
  reportVisible.value = true
  reportExpanded.value = false
  path.value = data
  searchFocusLine.value = undefined
  reportLine.value = undefined
  selectedLine.value = undefined
  distance.value = 0
  pointSlice.value = null
  inspectionMode.value = undefined
  setInspectedPoints([])
  mode.value = data.pointMode ? 'orbit' : 'top'
  pathPointHeight.value = viewport?.showPath(data, keepReference) ?? null
  if (preferences.defaultView !== 'auto') setMode(preferences.defaultView)
  viewport?.setPathVisible(pathVisible.value)
  viewport?.setHideTravel(hideTravel.value)
  viewport?.setGrayscale(grayscale.value)
  updatePointSize()
  updatePointAppearance()
  viewport?.setCursor(position.value ?? null, null)
}

async function loadDetail(direction: DetailDirection = 0) {
  const source = indexedSource.value
  if (!source || detailLoading.value) return
  const current = activeDetail.value
  const size = Number(detailSize.value)
  let first = Number(detailFirst.value)
  let last = detailLast.value
  if (validDetailSize.value && current && direction === 1) {
    first = current.last + 1
    last = Math.min(source.index.lineCount, first + size - 1)
  } else if (validDetailSize.value && current && direction === -1) {
    last = current.first - 1
    first = Math.max(1, last - size + 1, loadedStarts.get(last) ?? 1)
  }
  if (!validDetailSize.value || last === null || first < 1 || last < first) {
    error.value = `请输入有效的起始行，单次加载行数须为 1 至 ${maxDetailLines.toLocaleString()}。`
    return
  }
  const controller = new AbortController()
  detailJob = controller
  loadingDirection.value = direction
  detailProgress.value = { first, last, processed: 0, attempt: 0 }
  error.value = ''
  pause()
  clearPathHover()
  try {
    const requestedRange = { first, last }
    const cached = rangeCache.get(source.file, requestedRange)
    const parsed = cached ?? await parseFile(source.file, controller.signal, source.index, requestedRange, progress => {
      if (detailJob === controller && !controller.signal.aborted) detailProgress.value = progress
    })
    if (controller.signal.aborted) return
    if (parsed.path.issue || !parsed.loadedRange) {
      error.value = parsed.path.issue
        ? `第 ${parsed.path.issue.line} 行 · ${parsed.path.issue.message}`
          + (parsed.path.limitReached && parsed.loadedRange?.first === parsed.loadedRange?.last
            ? ' 当前已缩小至单行，仍超出预览容量；已保留原视图。' : '')
        : '无法加载所选区间。'
      return
    }
    overview.value = false
    if (!cached) rangeCache.set(source.file, requestedRange, parsed)
    indexedSource.value = { file: source.file, index: parsed.sourceIndex }
    detailLoadInfo.value = parsed.loadInfo
    activeDetail.value = parsed.loadedRange
    detailAdjustment.value = parsed.rangeAdjustment
    loadedStarts.set(parsed.loadedRange.last, parsed.loadedRange.first)
    detailFirst.value = parsed.loadedRange.first
    if (parsed.rangeAdjustment) detailSize.value = parsed.loadedRange.last - parsed.loadedRange.first + 1
    if (currentFile.value) preferences.recentRanges = rememberRange(preferences.recentRanges, viewFileKey(currentFile.value), parsed.loadedRange, Number(detailSize.value))
    showParsedPath(parsed.path, true)
    selectedLine.value = parsed.loadedRange.first
    followSource()
    return true
  } catch (failure) {
    if (!controller.signal.aborted) error.value = (failure as Error).message
  } finally {
    if (detailJob === controller) {
      detailJob = undefined
      loadingDirection.value = null
      detailProgress.value = undefined
    }
  }
}

async function loadRangeForEstimate() {
  if (busy.value || detailLoading.value || loadingEstimateRange.value) return
  const source = indexedSource.value
  loadingEstimateRange.value = true
  try {
    const loaded = await loadDetail()
    await nextTick()
    if (loaded && indexedSource.value?.file === source?.file && !overview.value && !busy.value) timeEstimateOpen.value = true
  } finally { loadingEstimateRange.value = false }
}

async function loadSelectedSection(range: GcodeLineRange) {
  if (busy.value || detailLoading.value || loadingSelectedSection.value) return
  detailFirst.value = range.first
  loadingSelectedSection.value = true
  try { await loadDetail() }
  finally { loadingSelectedSection.value = false }
}

function cancelDetailLoad() {
  detailJob?.abort()
}

async function restoreRecentRange() {
  const saved = recentRange.value
  if (!saved || busy.value || detailLoading.value || !sourceCount.value) return
  detailFirst.value = saved.first
  detailSize.value = Math.min(maxDetailLines, saved.last - saved.first + 1)
  await loadDetail()
}

function returnToOverview() {
  if (!overviewPath.value) return
  pause()
  clearPathHover()
  overview.value = true
  activeDetail.value = undefined
  detailAdjustment.value = undefined
  showParsedPath(overviewPath.value, true)
  followSource()
}

function removeReference() {
  referenceJob?.abort()
  referenceJob = undefined
  reference.value = undefined
  referenceLoading.value = false
  referenceError.value = ''
  pathVisible.value = true
  viewport?.clearReference()
  viewport?.setPathVisible(true)
}

async function openReference(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !path.value || !viewport) return
  const extension = fileExtension(file.name)
  if (!referenceExtensions.includes(extension) || !isFileSizeAllowed(extension, file.size)) {
    referenceError.value = '请选择 512 MiB 以内的 PLY、PCD 或 GLB 文件。'
    return
  }
  referenceJob?.abort()
  const controller = new AbortController()
  referenceJob = controller
  referenceLoading.value = true
  referenceError.value = ''
  try {
    const loaded = await loadModel(file, extension)
    if (controller.signal.aborted) {
      disposeObject(loaded.root)
      return
    }
    setPointSize(loaded.root, pointSize.value)
    viewport.showReference(loaded.root, referenceVisible.value, 1 - referenceTransparency.value / 100)
    resetReferenceTransform()
    reference.value = { name: file.name, bounds: { min: loaded.bounds.min.toArray(), max: loaded.bounds.max.toArray() } }
  } catch (failure) {
    if (!controller.signal.aborted) referenceError.value = (failure as Error).message
  } finally {
    if (!controller.signal.aborted) referenceLoading.value = false
  }
}

function updateReferenceDisplay() {
  viewport?.setReferenceDisplay(referenceVisible.value, 1 - referenceTransparency.value / 100)
}

function formatBounds(bounds: { min: XYZ; max: XYZ }) {
  return ['X', 'Y', 'Z'].map((axis, index) =>
    axis + ' ' + bounds.min[index].toFixed(3) + ' ～ ' + bounds.max[index].toFixed(3)).join('   ')
}

function toggleVertexView() {
  if (modelFile) void open(modelFile, !vertexView.value, false, librarySelection.value)
}

function choose() {
  fileInput.value?.click()
}

function cancelFileLoad() {
  ++loadRequest
  copyingRequest = undefined
  job?.abort()
  job = undefined
  void window.viewer?.cancelLoad()
  copyProgress.value = undefined
  busy.value = false
  error.value = '已取消文件加载。'
}

async function reloadCurrentFile() {
  const file = currentFile.value
  if (!file || busy.value || reloading.value) return
  reloading.value = true
  const request = ++loadRequest
  copyingRequest = request
  error.value = ''
  try {
    if (librarySelection.value && window.viewer) {
      const state = await window.viewer.library.refresh(librarySelection.value.entry.id)
      libraryEntries.value = state.entries
      const fresh = await window.viewer.library.select(librarySelection.value.entry.id)
      if (request === loadRequest && file === currentFile.value) await openLibrary(fresh)
      return
    }
    const fresh = await window.viewer?.reloadFile(file, request)
    if (copyingRequest === request) copyingRequest = undefined
    if (request !== loadRequest || file !== currentFile.value) return
    if (!fresh) throw new Error('无法定位原文件，请使用「打开文件」重新选择。')
    await open(fresh, vertexView.value, true)
  } catch (failure) {
    if (request === loadRequest && file === currentFile.value) error.value = (failure as Error).message
  } finally {
    if (copyingRequest === request) copyingRequest = undefined
    reloading.value = false
    if (request === loadRequest) copyProgress.value = undefined
  }
}

function drop(event: DragEvent) {
  dragging.value = 0
  const file = event.dataTransfer?.files[0]
  if (file) void open(file, false, true)
}

function updatePointSize(size = pointSize.value) {
  pointSize.value = size
  if (model.value) setPointSize(model.value.root, pointSize.value)
  viewport?.setPointSize(pointSize.value)
}

function updatePointAppearance() {
  if (model.value) {
    model.value.setAppearance(pointAppearance.value, pointColor.value)
    viewport?.refresh()
  } else {
    viewport?.setPointAppearance(pointAppearance.value, pointColor.value)
  }
}

function initializeViewport() {
  if (viewport) return true
  try {
    viewport = new Viewport(host.value!, value => { orientation.value = value }, (lost) => {
      if (lost) pause()
      viewportError.value = lost ? 'WebGL 连接已中断，正在等待恢复。' : ''
    })
    viewport.setSensitivity(viewSensitivity.value)
    viewportError.value = ''
    return true
  } catch (failure) {
    console.error('Failed to initialize the preview viewport.', failure)
    viewportError.value = '无法创建 WebGL 2 视口。'
    return false
  }
}

function retryViewport() {
  if (initializeViewport() && pendingFile) void open(pendingFile)
}

onMounted(() => {
  initializeViewport()
  window.addEventListener('keydown', searchShortcut)
})
onBeforeUnmount(() => {
  pointRegionJob?.abort()
  pointStatsJob?.abort()
  rangeCache.clear()
  stopChange?.()
  stopProgress?.()
  void window.viewer?.cancelLoad()
  window.removeEventListener('keydown', searchShortcut)
  clearPathHover()
  referenceJob?.abort()
  job?.abort()
  detailJob?.abort()
  pause()
  paneObserver?.disconnect()
  viewport?.dispose()
})
</script>

<template>
  <div class="app" @dragenter.prevent="dragging++" @dragleave.prevent="dragging = Math.max(0, dragging - 1)" @dragover.prevent @drop.prevent="drop">
    <header class="toolbar">
      <img class="brand-mark" :src="traceFieldLogo" alt="" />
      <div class="brand"><strong>迹域 · TraceField</strong><span>激光路径与三维文件查看器</span></div>
      <span class="toolbar-divider"></span>
      <button class="open-button" :disabled="reloading" @click="choose">打开文件</button>
      <button v-if="desktopInfo" type="button" :disabled="busy || reloading || libraryNavigating" :aria-pressed="libraryOpen" @click="pause(); libraryOpen = !libraryOpen">模型库</button>
      <input ref="fileInput" hidden type="file" :accept="fileExtensions.map(ext => '.' + ext).join(',')" @change="event => { const input = event.target as HTMLInputElement; const file = input.files?.[0]; if (file) open(file, false, true); input.value = '' }" />
      <span v-if="name" class="filename" :title="name">{{ name }}</span>
      <button v-if="currentFile" class="reload-button" type="button" :disabled="busy || reloading" :aria-busy="reloading" @click="reloadCurrentFile"><span v-if="reloading" class="spinner" aria-hidden="true"></span>重新加载</button>
      <DesktopTools :recent="recent" :preferences="preferences" :info="desktopInfo" :busy="busy || reloading || detailLoading"
        :has-file="!!path || !!model" :has-path="!!path" :rows="fileRows" :exporting="exporting" :status="exportStatus"
        @recent="openRecent" @clear-recent="clearRecent" @preference="(key, value) => preferences[key] = value"
        @reset-preferences="Object.assign(preferences, { ...defaultPreferences, savedViews: preferences.savedViews, timeParameters: preferences.timeParameters, timeProfiles: preferences.timeProfiles, recentRanges: preferences.recentRanges })" @export="exportFile" />
      <span class="offline"><i></i> 本地预览</span>
    </header>

    <div v-if="copyProgress" class="file-progress" role="status"><span class="spinner" aria-hidden="true"></span>
      {{ copyProgress.phase === 'extract' ? '正在解压' : '正在读取' }} {{ copyProgress.name }} · {{ Math.round(copyProgress.loaded / copyProgress.total * 100) }}%
      <button type="button" @click="cancelFileLoad">取消加载</button>
    </div>
    <div v-if="fileChange !== 'unchanged'" class="alert file-changed" role="status">
      {{ fileChange === 'missing' ? '原文件已移走或删除。' : '原文件已更新。' }}当前源码和轨迹仍对应打开时的版本。
      <button type="button" :disabled="fileChange === 'missing' || busy || reloading" @click="reloadCurrentFile">加载最新文件</button>
    </div>
    <div v-if="preferenceError" class="alert" role="status">{{ preferenceError }}</div>

    <div v-if="error || viewportError || path?.issue" class="alert" role="alert">
      {{ viewportError || error || ('第 ' + path?.issue?.line + ' 行 · ' + path?.issue?.message + (path?.kinds.length ? ' 已保留此前的路径。' : ' 解析在首段运动前停止。')) }}
      <button v-if="viewportError && !viewport" type="button" @click="retryViewport">重试初始化</button>
    </div>
    <div v-if="sourceError" class="alert source-error" role="alert">
      <span>{{ sourceError }} 已加载的轨迹仍可播放。</span>
      <button type="button" :disabled="sourceLoading" :aria-busy="sourceLoading" @click="sourceRetry++">{{ sourceLoading ? '正在读取…' : '重试读取源码' }}</button>
    </div>
    <details v-if="path?.diagnostics.length && reportVisible" class="alert parse-report" :open="reportExpanded" @toggle="reportExpanded = ($event.target as HTMLDetailsElement).open">
      <summary>解析报告 · 已跳过 {{ reportCount.toLocaleString() }} 行<span v-if="path.ignored">，后续轨迹可能与实际加工不同</span><button class="report-close" type="button" aria-label="关闭解析报告" @click.stop.prevent="reportVisible = false">关闭</button></summary>
      <div class="parse-report-body">
        <p v-if="activeDetail">报告含恢复坐标模式时解析的区间前源码。</p>
        <div v-for="group in path.diagnostics" :key="group.reason" class="parse-report-group">
          <strong>{{ group.reason }}</strong>
          <span>{{ group.count.toLocaleString() }} 行</span>
          <button type="button" :aria-pressed="reportLine === group.firstLine"
            @click="showReportLine(group.firstLine)">第 {{ group.firstLine.toLocaleString() }} 行</button>
        </div>
      </div>
      <div v-if="reportLine" class="parse-report-source">
        <span>第 {{ reportLine.toLocaleString() }} 行</span><code>{{ reportText }}</code>
      </div>
    </details>
    <div v-if="path?.loops?.length" class="loop-summary" role="status">
      {{ path.loops.length }} 组重复加工。{{ overview ? '当前为抽样概览，加载行区间后可按遍数播放。' : '播放进度包含重复次数；点击循环内源码会定位到当前遍。' }}
      <span v-if="path.display?.sampled">轨迹过多，画面抽样显示；播放位置与进度仍完整计算。</span>
      <span v-if="path.display?.repeatLimited">每个 M98 循环最多显示 {{ maxDisplayedRepeatPasses }} 个代表遍次，保留首尾，重合轨迹合并；播放、定位与时间估算仍按实际次数计算。</span>
    </div>
    <div v-if="path?.curved" class="alert" role="status">
      曲面文件按程序坐标预览，Z 值未换算为材料表面高度。
    </div>

    <ModelLibrary :active="libraryOpen" :selected="librarySelection?.entry.id" @close="libraryOpen = false" @open="openLibrary" />
    <main v-show="!libraryOpen" class="workspace">
      <aside v-if="path" class="source">
        <div class="panel-heading source-heading"><span>程序源码</span><small>{{ sourceCount.toLocaleString() }} 行</small><button type="button" title="搜索源码（Ctrl+F / ⌘F）" @click="searchPanel?.focus()">查找</button></div>
        <form class="source-navigation" @submit.prevent="goToLine">
          <input ref="jumpInput" v-model="jumpLine" type="number" min="1" :max="sourceCount" placeholder="输入行号" aria-label="跳转行号" title="跳转源码（Ctrl+G / ⌘G）" />
          <button type="submit" :disabled="busy || detailLoading">跳转</button>
          <select v-if="pathDescription && pathDescription.layers.length > 1" aria-label="按 Z 层定位" :disabled="!canNavigate" title="按首次加工顺序列出恒 Z 层；相同 Z 合并到 0.001 mm" @change="goToLayer">
            <option value="">Z 层定位</option>
            <option v-for="layer in pathDescription.layers" :key="layer.z" :value="layer.line">Z {{ layer.z.toFixed(3) }} · 第 {{ layer.line }} 行</option>
          </select>
          <small v-if="pathDescription?.layersLimited">仅列出前 2,000 个 Z 层。</small>
          <small v-if="jumpError" role="status">{{ jumpError }}</small>
        </form>
        <div v-if="searchNeedsDetail" class="search-range-hint navigation-hint"><span>第 {{ searchTargetLine?.toLocaleString() }} 行尚未加载完整轨迹，当前仅定位源码。</span><button type="button" :disabled="detailLoading" :aria-busy="loadingSearchRange" @click="loadSearchRange"><span v-if="loadingSearchRange" class="spinner" aria-hidden="true"></span>加载所在区间</button></div>
        <SourceSearch ref="searchPanel" :source="indexedSource" :disabled="busy || detailLoading" @query="setSearchQuery" @select="navigateSearchLine">
          <small v-if="searchUnparsed">此行未完成解析，当前仅定位源码。</small>
        </SourceSearch>
        <div ref="sourcePane" class="source-scroll" aria-label="程序源码" :aria-busy="sourceLoading" tabindex="0" @scroll="scrollTop = ($event.target as HTMLElement).scrollTop">
          <div class="source-track" :style="{ height: scrollPixels + 'px' }">
            <div class="source-window" :style="{ top: rowsOffset + 'px' }">
              <button v-for="(row, index) in highlightedRows" :key="firstRow + index" type="button" class="source-row"
                :class="{ active: firstRow + index + 1 === activeLine, invalid: firstRow + index + 1 === path.issue?.line, 'search-current': firstRow + index + 1 === searchTargetLine && !!searchTerm }"
                :aria-current="firstRow + index + 1 === activeLine ? 'true' : undefined"
                :disabled="(!!path.issue && firstRow + index + 1 >= path.issue.line) || (!!activeDetail && (firstRow + index + 1 < activeDetail.first || firstRow + index + 1 > activeDetail.last))"
                @click="seekToLine(firstRow + index + 1)">
                <span>{{ firstRow + index + 1 }}</span><code v-if="row.missing" class="source-unavailable">{{ sourceLoading ? '正在读取…' : '此行暂未读取' }}</code><code v-else :title="row.limited ? '超长行仅高亮前 200 处匹配，搜索计数不受影响' : undefined"><template v-for="(part, partIndex) in row.parts" :key="partIndex"><mark v-if="part.match">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></code>
              </button>
            </div>
          </div>
        </div>
      </aside>
      <section class="preview">
        <div class="panel-heading viewport-heading">
          <span>{{ path ? '路径视图' : model ? '三维视图' : '预览视口' }}</span>
          <div class="view-tools">
            <button v-if="path || model" type="button" :class="{ selected: analysisOpen }" :aria-expanded="analysisOpen" aria-controls="analysis-toolbox" @click="analysisOpen = !analysisOpen">分析工具</button>
            <span v-if="path" class="estimate-action" :class="{ unavailable: !!timeEstimateDisabledReason }" :title="timeEstimateDisabledReason || '根据当前已加载路径与设备参数估算'">
              <button type="button" :disabled="!!timeEstimateDisabledReason" :aria-describedby="overview ? 'time-estimate-overview-hint' : undefined" @click="pause(); timeEstimateOpen = true">时间估算</button>
            </span>
            <button :class="{ selected: mode === 'top' }" :aria-pressed="mode === 'top'" @click="setMode('top')">XY 顶视</button>
            <button :class="{ selected: mode === 'orbit' }" :aria-pressed="mode === 'orbit'" title="左键左右绕 Z 轴旋转、上下连续翻转；右键平移，滚轮以鼠标位置缩放" @click="setMode('orbit')">三维</button>
            <button @click="viewport?.fit(true)">适配窗口</button>
            <button v-if="path" type="button" :disabled="referenceLoading" @click="referenceInput?.click()">{{ reference ? '更换参考模型' : '添加参考模型' }}</button>
            <input ref="referenceInput" hidden type="file" accept=".ply,.pcd,.glb" @change="openReference" />
            <button v-if="path" :class="{ selected: grayscale }" :aria-pressed="grayscale" title="用灰度显示 G-code 的相对 S 功率，当前轨迹的最高功率显示为白色。适合查看变功率雕刻。" @click="grayscale = !grayscale; viewport?.setGrayscale(grayscale)">功率灰度</button>
          </div>
        </div>
        <div v-if="path || model" v-show="analysisOpen" id="analysis-toolbox" class="analysis-toolbox">
          <div class="toolbox-actions">
            <button v-if="path" type="button" :disabled="busy || detailLoading" @click="pause(); compareOpen = true">对比 G-code</button>
            <button v-if="path" type="button" :aria-pressed="boxMode" @click="boxMode = !boxMode">框选源码</button>
            <button type="button" :disabled="(!pointHeight && !path) || overview" :aria-pressed="inspectionMode === 'point'" @click="toggleInspection('point')">查坐标</button>
            <button type="button" :disabled="(!pointHeight && !path) || overview" :aria-pressed="inspectionMode === 'distance'" @click="toggleInspection('distance')">测距</button>
            <button type="button" :disabled="bookmarks.length >= 8 || busy || detailLoading || !!overviewPath" title="同一文件最多 8 个；本机共保留最近 80 个。文件内容修改后使用新的书签组。大文件分段暂不保存。" @click="saveBookmark">保存视角</button>
            <button v-if="path?.diagnostics.length" type="button" @click="reportVisible = true; reportExpanded = true">解析报告（{{ reportCount.toLocaleString() }}）</button>
            <button type="button" title="清除显示筛选、框选和测量，恢复默认方向并适配窗口；不删除书签" @click="restoreDefaultView">恢复默认视图</button>
            <details class="tool-help"><summary>使用说明</summary><p>框选：暂停后拖框选择可见路径，再定位源码或按行范围隔离；选出的行区间也可能包含框外指令。</p><p>测距：依次点击 A、B 两点，读取预览坐标与直线距离。重叠位置优先命中可见前层。</p><p>异常检查：先填写长距离与 Z 范围阈值，再运行检查；结果表示超过自定义范围，不等同于加工错误。</p><p>恢复默认视图：清除筛选、测量和切片并适配窗口。书签保存方向、进度与筛选，文件未变化时重启也可恢复。</p></details>
          </div>
          <InteractionSettings v-model="viewSensitivity" @commit="preferences.interactionSensitivity = $event" />
          <PlaybackTools v-if="path" :path="path" :first="activeDetail?.first ?? 1" :last="activeDetail?.last ?? sourceCount" :current-line="cursor?.line" :iteration="currentLoop?.iteration" :disabled="!canNavigate" :interval="playbackSelection" :stop="playbackStop" @interval="applyPlaybackRange" @stop="setPlaybackStop" />
          <PointCloudTools v-if="model && pointRegionInfo" :info="pointRegionInfo" :stats="pointRegionStats" :busy="pointRegionBusy" :progress="pointRegionProgress" :error="pointRegionError" :box-mode="pointRegionBoxMode" @apply="applyPointRegion" @reset="resetPointRegion" @box="pointRegionBoxMode = $event" @export="exportPointRegion" @cancel="cancelPointRegion" />
          <small v-if="model && pointRegionStatus" role="status">{{ pointRegionStatus }}</small>
          <div v-if="bookmarks.length" class="bookmark-list" aria-label="已保存视角">
            <div v-for="(saved, i) in bookmarks" :key="saved.id" class="bookmark-item"><input :value="bookmarkDrafts[saved.id] ?? saved.label" :aria-label="'书签名称 ' + (i + 1)" maxlength="40" @input="bookmarkDrafts[saved.id] = ($event.target as HTMLInputElement).value" @blur="renameBookmark(saved.id, ($event.target as HTMLInputElement).value)" @keydown.enter="($event.target as HTMLInputElement).blur()" /><button @click="restoreBookmark(i)">恢复 {{ saved.label }}</button><button :aria-label="'删除书签 ' + saved.label" @click="deleteBookmark(saved.id)">删除</button></div>
          </div>
        <PathTools v-if="path" ref="analysisTools" :path="path" :overview="overview" :guides="showGuides" :instruction="showInstruction" @finding="(value, line) => { pause(); analysisTools?.reset(); hideTravel = false; pointSlice = null; viewport?.setPointSlice(null); if (overview) seekToLine(line); else seek(value, line) }" @summary="filterSummary = $event" @instruction="showInstruction = $event" @seek="(value, line) => { pause(); if (overview && line) seekToLine(line); else seek(value, line) }" @filter="value => { clearPathHover(); viewport?.setPathFilter(value) }" @guide="showGuides = $event" />
        </div>
        <TimeEstimate v-if="timeEstimateOpen && path" :path="path" :parameters="preferences.timeParameters" :profiles="preferences.timeProfiles" :partial="!!overviewPath || !!path.issue || path.limitReached" :range="activeDetail" @profiles="preferences.timeProfiles = $event" @close="timeEstimateOpen = false" @save="preferences.timeParameters = $event" />
        <GcodeCompare v-if="compareOpen && path" :primary="path" :primary-name="name" :primary-partial="overview || !!activeDetail || !!path.issue || path.limitReached" :primary-range="activeDetail" :sensitivity="viewSensitivity" @close="compareOpen = false" />
        <div v-if="model?.warnings.length" class="alert" role="status">{{ model.warnings.join(' ') }}</div>
        <div v-if="overviewPath" class="reference-panel">
          <div>{{ overview ? '大文件概览 · 抽样显示' : '已加载第 ' + activeDetail?.first.toLocaleString() + ' 至 ' + activeDetail?.last.toLocaleString() + ' 行' }}
            <span v-if="activeDetail && (detailAdjustment || path?.limitReached)"> · 已按轨迹段上限缩小区间，下一段从紧接的一行继续</span>
          </div>
          <div v-if="recentRange && overview" class="reference-controls"><span>上次查看：第 {{ recentRange.first.toLocaleString() }}～{{ recentRange.last.toLocaleString() }} 行</span><button type="button" :disabled="busy || detailLoading" @click="restoreRecentRange">继续上次区间</button></div>
          <small v-if="detailLoadInfo && !overview" role="status">{{ detailLoadInfo.cacheHit ? '已从区间缓存恢复，无需重新解析。' : `从第 ${detailLoadInfo.fromLine.toLocaleString()} 行${detailLoadInfo.checkpoint ? '安全状态' : ''}开始恢复，本次扫描 ${detailLoadInfo.scannedLines.toLocaleString()} 行。` }}</small>
          <div v-if="activeDetail && detailAdjustment" class="reference-controls" role="status">原请求第 {{ detailAdjustment.requested.first.toLocaleString() }}～{{ detailAdjustment.requested.last.toLocaleString() }} 行，实际加载 {{ (activeDetail.last - activeDetail.first + 1).toLocaleString() }} 行。已同步调整单次加载行数{{ detailAdjustment.attempts ? '，缩小后的区间已重新解析' : '' }}。</div>
          <div v-if="overview" class="reference-controls time-estimate-hint">
            <span id="time-estimate-overview-hint">时间估算暂不可用：当前只保留抽样轨迹。请先加载行区间，随后仅估算该区间的时间，非全文件用时。</span>
            <button type="button" :disabled="busy || detailLoading || detailLast === null" :aria-busy="loadingEstimateRange" @click="loadRangeForEstimate"><span v-if="loadingEstimateRange" class="spinner" aria-hidden="true"></span>{{ loadingEstimateRange ? '正在加载区间…' : '加载当前区间并估算' }}</button>
          </div>
          <SegmentNavigator :total="sourceCount" :size="validDetailSize ? Number(detailSize) : 0" :active="activeDetail" :disabled="busy || detailLoading" :loading="loadingSelectedSection" @load="loadSelectedSection" />
          <div class="reference-controls">
            <label>起始行 <input v-model.number="detailFirst" type="number" min="1" :max="sourceCount" :disabled="detailLoading" /></label>
            <label>单次加载行数 <input v-model.number="detailSize" type="number" min="1" :max="maxDetailLines" :disabled="detailLoading" /></label>
            <span>结束行 {{ detailLast?.toLocaleString() ?? '—' }}</span>
            <span v-for="action in detailActions" :key="action.direction" class="detail-action"
              :class="{ unavailable: action.unavailable, waiting: detailLoading && !action.unavailable }"
              :title="action.unavailable || (detailLoading ? '正在加载行区间' : undefined)">
              <button type="button" :disabled="detailLoading || !!action.unavailable"
                :aria-busy="loadingDirection === action.direction && !loadingSelectedSection ? 'true' : undefined" @click="loadDetail(action.direction)">
                <span v-if="loadingDirection === action.direction && !loadingSelectedSection" class="spinner" aria-hidden="true"></span>{{ action.label }}
              </button>
            </span>
            <button v-if="!overview" type="button" :disabled="detailLoading" @click="returnToOverview">返回概览</button>
          </div>
          <div v-if="detailProgress" class="reference-controls detail-progress">
            <span v-if="detailProgress.attempt">轨迹超过上限，第 {{ detailProgress.attempt }} 次自动缩小至第 {{ detailProgress.first.toLocaleString() }}～{{ detailProgress.last.toLocaleString() }} 行，正在重新解析</span>
            <span v-else>{{ detailProgress.processed + 1 < detailProgress.first ? '正在读取区间前的指令' : '正在解析所选区间' }}</span>
            <progress :value="detailProgress.processed" :max="detailProgress.last" aria-label="区间加载进度"></progress>
            <span>{{ Math.min(99, Math.floor(detailProgress.processed / detailProgress.last * 100)) }}%</span>
            <button type="button" @click="cancelDetailLoad">取消加载</button>
          </div>
        </div>
        <div v-if="reference || referenceLoading || referenceError" class="reference-panel">
          <div v-if="reference" class="reference-controls">
            <strong :title="reference.name">{{ reference.name }}</strong>
            <label><input v-model="pathVisible" type="checkbox" @change="clearPathHover(); viewport?.setPathVisible(pathVisible)" /> 显示路径</label>
            <label><input v-model="referenceVisible" type="checkbox" @change="updateReferenceDisplay" /> 显示模型</label>
            <label>模型透明度 <input v-model.number="referenceTransparency" type="range" min="0" max="100" aria-label="参考模型透明度" @input="updateReferenceDisplay" /> {{ referenceTransparency }}%</label>
            <button type="button" @click="removeReference">移除模型</button>
          </div>
          <div v-if="reference" class="reference-bounds">
            <div class="alignment-controls"><label v-for="(axis, i) in ['X','Y','Z']" :key="axis">{{ axis }} 位移<input v-model.number="referencePosition[i]" type="number" step="any" @change="updateReferenceTransform" /></label>
              <label v-for="(axis, i) in ['X','Y','Z']" :key="axis + 'angle'">{{ axis }} 旋转 °<input v-model.number="referenceRotation[i]" type="number" step="1" @change="updateReferenceTransform" /></label><button @click="resetReferenceTransform">重置对齐</button></div>
            <div v-if="path?.bounds"><span>路径（mm）</span><code>{{ formatBounds(path.bounds) }}</code></div>
            <div><span>模型（文件单位）</span><code>{{ formatBounds(reference.bounds) }}</code></div>
          </div>
          <span v-if="referenceLoading" role="status">正在加载参考模型</span>
          <span v-if="referenceError" role="alert">{{ referenceError }}</span>
        </div>
        <div v-if="path && (filterSummary.length || hideTravel || pointSlice)" class="filter-status" role="status">当前筛选：{{ [...filterSummary, ...(hideTravel ? ['隐藏移动路径'] : []), ...(pointSlice ? ['点云 Z 切片'] : [])].join(' · ') }}<button type="button" @click="analysisTools?.reset(); hideTravel = false; pointSlice = null; viewport?.setPointSlice(null)">清除筛选</button></div>

        <div v-if="playbackSelection || playbackStop || playbackNotice" class="filter-status" role="status"><span v-if="playbackSelection">局部播放：第 {{ playbackSelection.start.line }} 行第 {{ playbackSelection.start.iteration }} 遍 → 第 {{ playbackSelection.end.line }} 行第 {{ playbackSelection.end.iteration }} 遍{{ repeatSelection ? '（重复）' : '' }}</span><span v-if="playbackStop"> · 到第 {{ playbackStop.line }} 行第 {{ playbackStop.iteration }} 遍后暂停</span><span>{{ playbackNotice }}</span><button v-if="playbackSelection || playbackStop" type="button" @click="applyPlaybackRange(null, false); playbackStop = null">清除播放限制</button></div>
        <div class="canvas-wrap">
          <div v-if="boxDrag" class="selection-box" :style="boxStyle"></div>
          <div v-if="boxMode" class="selection-hint">拖框选择当前可见轨迹{{ overview || path?.display?.sampled ? '（仅已采样部分）' : path?.display?.repeatLimited ? '（仅已显示遍次）' : '' }}<template v-if="boxResult"> · {{ boxResult.count.toLocaleString() }} 段/点 · 第 {{ boxResult.first }}～{{ boxResult.last }} 行<button @click="seekToLine(boxResult.first)">定位首行</button><button @click="analysisTools?.restore({ ...analysisTools.snapshot(), first: boxResult.first, last: boxResult.last })">按行范围隔离</button></template><span v-else-if="boxAttempted"> · 未命中当前可见轨迹</span><button @click="boxMode = false">退出框选</button></div>
          <div v-if="pointRegionBoxMode" class="selection-hint">拖框{{ pointRegionBoxMode === 'inside' ? '保留内部' : '保留外部' }}可见点<button type="button" @click="pointRegionBoxMode = null">结束点云框选</button></div>
          <div v-if="showInstruction && path && cursor && !overview" class="instruction-card" aria-label="当前指令信息">
            <strong>第 {{ cursor.line }} 行 · G{{ path.motions[cursor.index] }}</strong>
            <span>有效 S {{ path.powers[cursor.index] }} · F {{ path.feeds[cursor.index] >= 0 ? path.feeds[cursor.index] : '未设置' }} <small>mm/min（指令值）</small></span>
            <code>{{ formatCoordinates(cursor.position) }}</code>
            <span v-if="currentLoop">循环第 {{ currentLoop.iteration.toLocaleString() }} / {{ currentLoop.count.toLocaleString() }} 遍</span>
          </div>

          <ViewGuide v-if="showGuides && !boxMode && !pointRegionBoxMode && (path || model)" :orientation="orientation" :unit="path ? 'mm' : '模型单位'" />
          <div ref="host" class="canvas" :class="{ 'point-inspection-active': inspectionMode || boxMode || pointRegionBoxMode }" @pointerdown="beginCanvasPointer"
            @pointerup="pickPath" @pointermove="updateCanvasPointer" @pointerleave="clearPathHover" @pointercancel="pressPosition = undefined; boxDrag = undefined" @wheel="clearPathHover"></div>
          <div v-if="hoveredPath && hoveredLine && path" class="path-hover" :style="{ left: hoveredPath.x + 'px', top: hoveredPath.y + 'px' }">
            <div>第 {{ hoveredLine }} 行<span v-if="hoveredKind === engraving || hoveredKind === pulse"> · S {{ displayPath!.powers[hoveredPath.index] }}</span></div>
            <code>{{ sourceText(hoveredLine - 1) }}</code>
            <div>{{ hoveredKind === pulse ? '点位' : '终点' }} {{ ['X', 'Y', 'Z'].map((axis, index) => axis + ' ' + displayPath!.positions[hoveredPath!.index * 6 + 3 + index].toFixed(3)).join('  ') }}</div>
          </div>
          <div v-if="(path && inspectionMode) || pointHeight || model?.meshes" class="point-appearance">
            <div v-if="pointHeight" class="point-size-controls">
              <label title="按屏幕像素调整圆点直径，不改变点坐标">
                点大小
                <input v-model.number="pointSize" aria-label="点大小" type="range" min="1" max="12" step="1" :aria-valuetext="pointSize + ' 像素'" @input="updatePointSize()" />
                <output>{{ pointSize }} px</output>
              </label>
              <button type="button" :disabled="pointSize === defaultPointSize" aria-label="恢复默认点大小" :title="'恢复为 ' + defaultPointSize + ' px'" @click="updatePointSize(defaultPointSize)">恢复默认</button>
            </div>
            <label v-if="pointHeight">
              点云着色
              <select v-model="pointAppearance" :disabled="!pointHeight" @change="updatePointAppearance">
                <option value="original">{{ path ? '原有着色' : '原始颜色' }}</option>
                <option value="white">纯白</option>
                <option value="solid">自定义单色</option>
                <option value="height">按 Z 高度</option>
              </select>
            </label>
            <input v-if="pointHeight && pointAppearance === 'solid'" v-model="pointColor" type="color" aria-label="点云颜色" @input="updatePointAppearance" />
            <button v-if="pointHeight" type="button" :disabled="pointRegionBusy" :aria-pressed="!!pointSlice" @click="togglePointSlice">Z 切片</button>
            <button v-if="vertexView || (model?.meshes && !model.points)" type="button" @click="toggleVertexView">{{ vertexView ? '返回网格' : '查看顶点' }}</button>
            <small v-if="!pointHeight && (!path || inspectionMode)" class="point-tools-note">{{ path ? '点击路径吸附到线段端点，测量结果使用程序坐标。' : '切换到顶点视图后可使用点云工具' }}</small>
            <div v-if="pointSlice && pointHeight" class="point-slice">
              <div v-for="(label, index) in ['Z 下限', 'Z 上限']" :key="label" class="slice-bound">
                <span>{{ label }}</span>
                <input type="number" step="any" :min="pointHeight[0]" :max="pointHeight[1]" :value="pointSlice[index]" :disabled="pointRegionBusy"
                  :aria-label="label" @change="changeSliceBound(index === 0 ? 0 : 1, $event)" />
                <input type="range" step="any" :min="pointHeight[0]" :max="pointHeight[1]" :value="pointSlice[index]"
                  :disabled="pointRegionBusy || pointHeight[0] === pointHeight[1]" :aria-label="label + '滑块'" @input="changeSliceBound(index === 0 ? 0 : 1, $event)" />
              </div>
            </div>
            <div v-if="pointHeight && pointAppearance === 'height'" class="point-height-scale" aria-label="Z 高度色标">
              <div></div>
              <span>{{ pointHeight[0].toFixed(3) }}</span><span>{{ pointHeight[1].toFixed(3) }}</span>
            </div>
            <div v-if="inspectionMode" class="point-inspection">
              <div v-if="!inspectedPoints.length">{{ inspectionMode === 'distance' ? '在画布中点击起点 A' : '在画布中点击一个点' }}</div>
              <div v-for="(point, index) in inspectedPoints" :key="index" class="inspection-row">
                <code>{{ index ? 'B' : 'A' }} · {{ formatCoordinates(point.position) }}</code>
                <button type="button" @click="copyPoint(point)">复制坐标</button>
                <button type="button" @click="useRotationCenter(point)">设为旋转中心</button>
              </div>
              <div v-if="inspectionMode === 'distance' && inspectedPoints.length === 1">在画布中点击终点 B</div>
              <div v-if="measurement" class="measurement-result">
                <strong>距离 {{ measurement.distance.toFixed(3) }} {{ path ? 'mm' : '模型单位' }}</strong>
                <code>{{ formatCoordinates(measurement.delta, 'Δ') }}</code>
              </div>
              <div v-if="inspectedPoints.length" class="inspection-row">
                <button type="button" @click="setInspectedPoints([])">清除</button>
                <span role="status">{{ copyStatus }}</span>
              </div>
            </div>
          </div>
          <ViewCube v-if="orientation && (path || model)" :orientation="orientation" @select="lookFrom" @reset="resetView" />
          <div v-if="busy" class="placeholder" role="status"><span class="spinner"></span><strong>正在加载文件</strong></div>
          <div v-else-if="!path && !model" class="placeholder">
            <div class="empty-icon"><svg viewBox="0 0 48 48"><path d="M24 6 40 15v18l-16 9-16-9V15l16-9Zm0 18 16-9M24 24 8 15m16 9v18"/></svg></div>
            <h1>打开一个文件开始预览</h1>
            <p>将文件拖到这里，或从磁盘选择</p>
            <button class="open-button" @click="choose">选择本地文件</button>
            <small>G-CODE · LF · NC · GLB · OBJ · 3MF · STL · PLY · PCD</small>
          </div>
          <div v-else-if="path && !path.kinds.length" class="placeholder"><strong>{{ path.issue ? '解析中断，请查看上方提示' : '没有可显示的运动轨迹' }}</strong></div>
          <div v-if="path && path.kinds.length" class="legend">
            <span><i class="rapid"></i>快移</span><span><i class="travel"></i>关光移动</span><span><i class="work" :class="{ gray: grayscale }"></i>{{ path.pointMode ? '内雕点' : '加工' }}</span>
          </div>
          <div v-if="currentLoop" class="loop-status" aria-label="当前重复加工遍数">
            循环第 {{ currentLoop.iteration.toLocaleString() }} / {{ currentLoop.count.toLocaleString() }} 遍
          </div>
          <div v-if="position" class="coordinates" :aria-label="path?.crystal ? '水晶预览坐标' : '程序坐标'" :title="path?.crystal ? 'Z 显示折射率校正后的水晶层高' : undefined">
            <span v-for="(axis, index) in ['X', 'Y', 'Z']" :key="axis"><b>{{ axis }}</b> {{ position[index].toFixed(3) }}</span><small>mm</small>
          </div>
        </div>
        <footer v-if="path" class="playback">
          <button class="play-button" :disabled="!total || !!path.issue || overview" @click="togglePlayback">{{ playing ? '暂停' : total && distance >= total ? '重播' : '播放' }}</button>
          <button type="button" aria-label="上一条运动指令" title="退到上一条运动指令的终点" :disabled="!previousMotion" @click="step(-1)">上一步</button>
          <button type="button" aria-label="下一条运动指令" title="执行下一条完整运动指令" :disabled="!nextMotion" @click="step(1)">下一步</button>
          <input aria-label="播放进度" type="range" min="0" :max="sliderSteps" step="1" :value="sliderValue" :disabled="!total || !!path.issue || overview" @input="seek(Number(($event.target as HTMLInputElement).value) / sliderSteps * total)" />
          <output>{{ total ? Math.round(distance / total * 100) : 0 }}%</output>
          <PlaybackSpeed v-model="speed" @commit="preferences.speed = $event" />
          <label><input v-model="hideTravel" type="checkbox" @change="viewport?.setHideTravel(hideTravel)" /> 隐藏移动路径</label>
        </footer>
        <footer v-if="model" class="model-footer">
          <template v-if="librarySelection">
            <button type="button" :disabled="libraryIndex <= 0 || busy || libraryNavigating" @click="stepLibrary(-1)">上一个模型</button>
            <span>{{ libraryIndex + 1 }} / {{ libraryEntries.length }}</span>
            <button type="button" :disabled="libraryIndex >= libraryEntries.length - 1 || busy || libraryNavigating" @click="stepLibrary(1)">下一个模型</button>
            <button type="button" @click="libraryOpen = true">返回模型库</button>
          </template>
          <span v-if="model.meshes">{{ model.meshes.toLocaleString() }} 个网格</span>
          <span v-if="model.points">{{ model.points.toLocaleString() }} 个点</span>
        </footer>
      </section>
    </main>
    <div v-if="dragging > 0" class="drop-overlay">释放以打开文件</div>
  </div>
</template>
