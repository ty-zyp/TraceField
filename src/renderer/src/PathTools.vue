<script setup lang="ts">
import { ref, watch } from 'vue'
import type { PathData } from '../../shared/gcode'
import { defaultPathFilter, filterEntries, iterationDistance } from '../../shared/pathAnalysis'
import { inspectInstructions, findingAt, storedFindingCount, type InstructionFinding } from '../../shared/pathDiagnostics'
const props = defineProps<{ path: PathData; overview: boolean; guides: boolean; instruction: boolean }>()
const emit = defineEmits<{ seek: [distance: number, line?: number]; finding: [distance: number, line: number]; filter: [visible: Float32Array]; guide: [visible: boolean]; instruction: [visible: boolean]; summary: [labels: string[]] }>()
const filter = ref(defaultPathFilter())
const first = ref<number | string>(''), last = ref<number | string>(''), minZ = ref<number | string>(''), maxZ = ref<number | string>('')
const status = ref('')
const loopBlock = ref(0), iteration = ref(1)
const jump = ref(100), travel = ref(100), checkMin = ref(-100), checkMax = ref(100)
const anomalies = ref<InstructionFinding[]>()
const findingIndexes = ref<Record<string, number>>({})
function navigateFinding(group: InstructionFinding, direction: number) {
  const next = (findingIndexes.value[group.reason] ?? 0) + direction
  const target = findingAt(group, next)
  if (!target) return
  findingIndexes.value[group.reason] = next
  emit('finding', target.distance, target.line)
}
function apply() {
  const a = first.value === '' ? 1 : Number(first.value), b = last.value === '' ? Infinity : Number(last.value)
  const z0 = minZ.value === '' ? -Infinity : Number(minZ.value), z1 = maxZ.value === '' ? Infinity : Number(maxZ.value)
  if (!Number.isInteger(a) || a < 1 || b !== Infinity && !Number.isInteger(b) || b < a || Number.isNaN(z0) || Number.isNaN(z1) || z0 > z1) { status.value = '请检查行号和 Z 范围。'; return }
  Object.assign(filter.value, { first: a, last: b, minZ: z0, maxZ: z1 })
  emit('summary', [...(a !== 1 || b !== Infinity ? [`源码 ${a}～${b === Infinity ? '末尾' : b} 行`] : []),
    ...(z0 !== -Infinity || z1 !== Infinity ? [`Z ${z0 === -Infinity ? '不限' : z0}～${z1 === Infinity ? '不限' : z1}`] : []),
    ...['快移','关光移动','加工','激光点','换层'].filter((_, i) => i < 4 && !filter.value.kinds[i]).map(name => `隐藏${name}`),
    ...(filter.value.kinds[4] ? ['显示换层'] : [])])
  emit('filter', filterEntries(props.path, filter.value)); status.value = '仅影响显示与选取，播放顺序保持不变。'
}
function reset() { filter.value = defaultPathFilter(); first.value = last.value = minZ.value = maxZ.value = ''; apply() }
function snapshot() { return { ...filter.value, kinds: [...filter.value.kinds] } }
function restore(value: ReturnType<typeof snapshot>) {
  filter.value = { ...value, kinds: [...value.kinds] }
  first.value = value.first === 1 ? '' : value.first
  last.value = value.last === Infinity ? '' : value.last
  minZ.value = value.minZ === -Infinity ? '' : value.minZ
  maxZ.value = value.maxZ === Infinity ? '' : value.maxZ
  apply()
}
defineExpose({ reset, snapshot, restore })
function go() {
  const distance = iterationDistance(props.path, loopBlock.value, iteration.value)
  if (distance === null) { status.value = '该遍没有所选区间内的运动，或遍数无效。'; return }
  // Move a tiny amount into the selected pass so the boundary is labelled with the new iteration.
  emit('seek', distance + Math.max(1e-9, Math.abs(distance) * Number.EPSILON * 32))
}
function inspect() {
  if (![jump.value, travel.value].every(value => Number.isFinite(value) && value > 0) || !Number.isFinite(checkMin.value) || !Number.isFinite(checkMax.value) || checkMin.value > checkMax.value) { status.value = '请输入有效的检查阈值。'; return }
  anomalies.value = inspectInstructions(props.path, jump.value, travel.value, checkMin.value, checkMax.value)
  findingIndexes.value = {}
}
watch(() => props.path, () => { reset(); anomalies.value = undefined; loopBlock.value = 0; iteration.value = 1 }, { immediate: true })
</script>
<template>
  <section id="path-analysis-panel" class="path-tools" aria-label="轨迹分析与显示">
    <div class="tool-row"><label><input :checked="guides" type="checkbox" @change="emit('guide', ($event.target as HTMLInputElement).checked)" />坐标方向与比例尺</label>
      <label><input :checked="instruction" type="checkbox" @change="emit('instruction', ($event.target as HTMLInputElement).checked)" />当前指令卡</label>
      <label v-for="(label, i) in ['快移','关光移动','加工','激光点','换层']" :key="i"><input v-model="filter.kinds[i]" type="checkbox" @change="apply" />{{ label }}</label>
    </div>
    <div class="tool-row"><span>隔离显示</span><label>起始行<input v-model="first" type="number" min="1" aria-label="隔离起始行" placeholder="不限" /></label><label>结束行<input v-model="last" type="number" min="1" aria-label="隔离结束行" placeholder="不限" /></label><label>Z 最小<input v-model="minZ" type="number" step="any" placeholder="不限" /></label><label>Z 最大<input v-model="maxZ" type="number" step="any" placeholder="不限" /></label><button @click="apply">应用隔离</button><button @click="reset">恢复全部</button></div>
    <div v-if="path.loops?.length && !overview" class="tool-row"><label>循环块<select v-model.number="loopBlock"><option v-for="(block, i) in path.loops" :key="i" :value="i">第 {{ block.line }}～{{ block.endLine }} 行（{{ block.count }} 遍）</option></select></label><label>跳到第<input v-model.number="iteration" type="number" min="1" :max="path.loops[loopBlock]?.count" aria-label="目标循环遍数" />遍</label><button @click="go">跳转循环</button></div>
    <div class="tool-row"><span>疑似异常检查（mm）</span><label>移动长度 &gt;<input v-model.number="jump" type="number" min="0" /></label><label>空移长度 &gt;<input v-model.number="travel" type="number" min="0" /></label><label>Z 下限<input v-model.number="checkMin" type="number" /></label><label>Z 上限<input v-model.number="checkMax" type="number" /></label><button @click="inspect">检查路径</button></div>
    <p v-if="anomalies">{{ overview ? '抽样概览仅检查已采样轨迹，统计不完整。' : '按完整运动指令检查（含圆弧）；仅为阈值提示，不代表加工错误。' }} <span v-if="!anomalies.length">未发现超过阈值的轨迹。</span></p>
    <div v-for="item in anomalies" :key="item.reason" class="tool-row"><span>{{ item.reason }} · {{ item.count.toLocaleString() }} 处（含重复）</span><button :disabled="!(findingIndexes[item.reason] ?? 0)" @click="navigateFinding(item, -1)">上一处</button><button @click="navigateFinding(item, 0)">定位第 {{ (findingIndexes[item.reason] ?? 0) + 1 }} 处</button><button :disabled="(findingIndexes[item.reason] ?? 0) + 1 >= storedFindingCount(item)" @click="navigateFinding(item, 1)">下一处</button><small v-if="item.limited">定位索引最多保存 10000 组指令；可缩小源码区间检查。</small></div>
    <small role="status">{{ status }}</small>
  </section>
</template>
<style scoped>
.path-tools {flex-shrink:0;padding:8px 14px;background:var(--panel);border-bottom:1px solid var(--line);font-size:12px;max-height:30vh;overflow:auto}.path-tools summary{cursor:pointer}.tool-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0}.tool-row label{display:flex;gap:4px;align-items:center}.tool-row input[type=number]{width:80px;background:#0d1820;color:inherit;border:1px solid var(--line);padding:4px}.path-tools p{margin:6px 0;color:var(--muted)}
</style>
