<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { GcodeLineRange } from '../../shared/gcodeFile'
import { sectionAtRange, sectionCount, sectionOptions, sectionRange } from '../../shared/gcodeSections'

const props = defineProps<{ total: number; size: number; active?: GcodeLineRange; disabled: boolean; loading: boolean }>()
const emit = defineEmits<{ load: [range: GcodeLineRange] }>()
const target = ref<number | string>(1)
const count = computed(() => sectionCount(props.total, props.size))
const current = computed(() => sectionAtRange(props.total, props.size, props.active))
const pending = computed(() => sectionRange(props.total, props.size, Number(target.value)))
const options = computed(() => sectionOptions(props.total, props.size, Number(target.value)))
const blocked = computed(() => props.disabled || !count.value)

watch(() => [props.total, props.size, props.active?.first, props.active?.last], () => {
  // Segment numbers follow the current size; an arbitrary loaded range stays labelled as custom.
  target.value = current.value ?? (count.value && props.active
    ? Math.min(count.value, Math.floor((props.active.first - 1) / props.size) + 1) : 1)
}, { immediate: true })

function load() { if (!blocked.value && pending.value) emit('load', { ...pending.value }) }
</script>

<template>
  <form class="segment-navigator" aria-label="按段选择加载" @submit.prevent="load">
    <div class="segment-controls">
      <span v-if="count" class="segment-position">{{ current ? '当前第 ' + current.toLocaleString() + ' 段' : active ? '当前为自定义区间' : '当前为概览' }} · 共 {{ count.toLocaleString() }} 段</span>
      <label>选择分段
        <select :value="pending ? Number(target) : ''" aria-label="选择加载分段" :disabled="blocked" @change="target = Number(($event.target as HTMLSelectElement).value)">
          <option disabled value="">请选择段号</option>
          <option v-for="section in options" :key="section" :value="section">第 {{ section.toLocaleString() }} 段（{{ sectionRange(total, size, section)!.first.toLocaleString() }}～{{ sectionRange(total, size, section)!.last.toLocaleString() }} 行）</option>
        </select>
      </label>
      <label>段号<input v-model.number="target" type="number" min="1" :max="count || 1" step="1" aria-label="加载段号" :disabled="blocked" /></label>
      <button type="submit" class="segment-load" :disabled="blocked || !pending" :aria-busy="loading"><span v-if="loading" class="spinner" aria-hidden="true"></span>{{ loading ? '正在加载所选段…' : '加载所选段' }}</button>
    </div>
    <small v-if="!count">请输入有效的单次加载行数，再选择分段。</small>
    <small v-else-if="!pending" role="status">请输入 1～{{ count.toLocaleString() }} 的整数段号。</small>
    <small v-else>待加载：第 {{ pending.first.toLocaleString() }}～{{ pending.last.toLocaleString() }} 行 · 按当前每段 {{ size.toLocaleString() }} 行划分<span v-if="options.length < count">；列表显示附近分段，可输入任意段号</span></small>
  </form>
</template>

<style scoped>
.segment-navigator { display: grid; gap: 6px; padding-bottom: 8px; border-bottom: 1px solid var(--line); }
.segment-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.segment-controls label { display: flex; align-items: center; gap: 4px; }
.segment-controls select { max-width: min(380px, 65vw); }
.segment-controls input { width: 72px; background: #0d1820; color: inherit; border: 1px solid var(--line); border-radius: 5px; padding: 7px; }
.segment-position { color: var(--mint); }
.segment-navigator small { color: var(--muted); }
.segment-load[aria-busy="true"] { opacity: 1; border-color: var(--mint); }
</style>
