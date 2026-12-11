<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { validPointBounds, type PointBounds, type PointCloudInfo, type PointRegionStats } from '../../shared/pointRegions'
import type { XYZ } from '../../shared/gcode'

const props = defineProps<{ info: PointCloudInfo; stats?: PointRegionStats; busy: boolean;
  progress?: number; error?: string; boxMode?: 'inside' | 'outside' | null }>()
const emit = defineEmits<{ apply: [box: PointBounds]; reset: []; box: [mode: 'inside' | 'outside' | null];
  export: [format: 'ply' | 'xyz']; cancel: [] }>()
const minimum = ref<(number | string)[]>([]), maximum = ref<(number | string)[]>([])
function resetDraft() { minimum.value = [...props.info.bounds.min]; maximum.value = [...props.info.bounds.max] }
watch(() => props.info, resetDraft, { immediate: true })
const draft = computed(() => ({ min: minimum.value.map(Number) as XYZ, max: maximum.value.map(Number) as XYZ }))
const valid = computed(() => [...minimum.value, ...maximum.value].every(value => value !== '' && Number.isFinite(Number(value))) && validPointBounds(draft.value))
const bounds = computed(() => props.stats?.bounds)
function reset() { resetDraft(); emit('reset') }
function format(value: number) { return Number(value.toPrecision(7)).toLocaleString('zh-CN', { maximumFractionDigits: 6 }) }
</script>

<template>
  <section class="point-region-tools" aria-label="点云局部检查">
    <strong>点云局部检查</strong>
    <p class="muted">XYZ 使用当前模型的显示坐标，与查坐标和测距一致。框选会同时选中矩形内前后各层点；裁剪与框选只影响显示，可恢复全部点。</p>
    <fieldset :disabled="busy" class="region-fields">
      <label v-for="(axis, index) in ['X', 'Y', 'Z']" :key="axis">
        {{ axis }} 范围
        <input v-model="minimum[index]" type="number" step="any" :aria-label="'裁剪 ' + axis + ' 最小值'" />
        <span>～</span>
        <input v-model="maximum[index]" type="number" step="any" :aria-label="'裁剪 ' + axis + ' 最大值'" />
      </label>
      <button type="button" :disabled="!valid" @click="emit('apply', draft)">应用 XYZ 裁剪</button>
      <button type="button" @click="reset">恢复点云全部区域</button>
    </fieldset>
    <p v-if="!valid" role="alert">请输入有限数值，并保证每个轴的最小值不大于最大值。</p>
    <div class="region-actions">
      <button type="button" :disabled="busy" :aria-pressed="boxMode === 'inside'" @click="emit('box', boxMode === 'inside' ? null : 'inside')">框选保留内部</button>
      <button type="button" :disabled="busy" :aria-pressed="boxMode === 'outside'" @click="emit('box', boxMode === 'outside' ? null : 'outside')">框选保留外部</button>
      <button v-if="boxMode" type="button" :disabled="busy" @click="emit('box', null)">结束点云框选</button>
      <button type="button" :disabled="busy || !stats?.count" @click="emit('export', 'ply')">导出可见点 PLY</button>
      <button type="button" :disabled="busy || !stats?.count" @click="emit('export', 'xyz')">导出可见点 XYZ</button>
    </div>
    <p v-if="boxMode" role="status">在画布中拖出矩形，{{ boxMode === 'inside' ? '保留框内' : '保留框外' }}当前可见点；可连续框选。Esc 退出框选。</p>
    <p v-if="busy" role="status"><span class="spinner"></span>正在处理点云{{ progress === undefined ? '' : ' · ' + Math.round(progress * 100) + '%' }} <button type="button" @click="emit('cancel')">取消点云操作</button></p>
    <p v-if="error" role="alert">{{ error }}</p>
    <div v-if="stats" class="region-stats" role="status">
      <strong>当前可见 {{ stats.count.toLocaleString() }} / {{ stats.total.toLocaleString() }} 点</strong>
      <span v-if="stats.cropped">XYZ 裁剪已应用</span><span v-if="stats.isolated">框选隔离已应用</span>
      <span v-if="!stats.count">当前范围没有可见点，可恢复全部区域或调整 Z 切片。</span>
      <span v-for="(axis, index) in bounds ? ['X', 'Y', 'Z'] : []" :key="axis">{{ axis }} {{ format(bounds!.min[index]) }} ～ {{ format(bounds!.max[index]) }}</span>
    </div>
    <small>统计与导出包含 XYZ 裁剪、框选和 Z 切片的交集。PLY 保留可用的原始顶点颜色；XYZ 仅坐标。单次导出上限 128 MiB。</small>
  </section>
</template>

<style scoped>
.point-region-tools {padding:10px 14px;border-top:1px solid var(--line);font-size:12px;}
.muted,small{color:var(--muted)}p{margin:7px 0}.region-fields{border:0;padding:0;margin:8px 0;display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.region-fields label{display:flex;align-items:center;gap:5px}.region-fields input{width:92px;min-width:0;background:#0d1820;color:inherit;border:1px solid var(--line);padding:5px}
.region-actions,.region-stats{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.region-stats{margin:8px 0}.region-stats strong{color:var(--accent)}
button[aria-pressed=true]{color:var(--accent);border-color:var(--accent)}
</style>
