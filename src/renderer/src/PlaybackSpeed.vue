<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  formatPlaybackSpeed, isPlaybackSpeed, maxPlaybackSpeed, minPlaybackSpeed,
  playbackSpeedPresets, sliderFromSpeed, speedFromSlider,
} from '../../shared/playbackSpeed'

const props = defineProps<{ modelValue: number }>()
const emit = defineEmits<{ 'update:modelValue': [value: number]; commit: [value: number] }>()
const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLDivElement>()
const slider = ref<HTMLInputElement>()
const opened = ref(false)
const panelStyle = ref<Record<string, string>>({})
const current = computed(() => isPlaybackSpeed(props.modelValue) ? props.modelValue : 1)
const draft = ref(String(current.value))
const validDraft = computed(() => draft.value.trim() !== '' && isPlaybackSpeed(Number(draft.value)))
const draftError = computed(() => validDraft.value ? '' : '请输入 0.0001～40 之间的数字。')
const marks = [40, 1, 0.01, 0.0001]
let latest = current.value
let dirty = false

watch(current, value => {
  // A restored preference replaces a pending local value; ordinary model updates keep it pending.
  if (value !== latest) dirty = false
  latest = value
  draft.value = String(value)
})

function setSpeed(value: number, commit = false) {
  if (!isPlaybackSpeed(value)) return
  latest = Number(value.toFixed(4))
  dirty = true
  draft.value = String(latest)
  emit('update:modelValue', latest)
  if (commit) commitCurrent()
}
function commitCurrent() {
  if (!dirty) return
  dirty = false
  emit('commit', latest)
}
function applyDraft() {
  if (validDraft.value) setSpeed(Number(draft.value), true)
}
function slide(event: Event) {
  setSpeed(speedFromSlider(Number((event.target as HTMLInputElement).value)))
}
const sliderKeys = ['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft', 'PageUp', 'PageDown', 'Home', 'End']
function sliderKey(event: KeyboardEvent) {
  if (!sliderKeys.includes(event.key)) return
  event.preventDefault()
  if (event.key === 'Home') { setSpeed(minPlaybackSpeed); return }
  if (event.key === 'End') { setSpeed(maxPlaybackSpeed); return }
  const direction = ['ArrowUp', 'ArrowRight', 'PageUp'].includes(event.key) ? 1 : -1
  let value = speedFromSlider(sliderFromSpeed(latest) + direction * (event.key.startsWith('Page') ? 50 : 1))
  // At the slowest speeds, rounding should not make the arrow keys appear unresponsive.
  if (value === latest) value = Math.max(minPlaybackSpeed, Math.min(maxPlaybackSpeed, Number((latest + direction * 0.0001).toFixed(4))))
  setSpeed(value)
}
function sliderKeyUp(event: KeyboardEvent) {
  if (sliderKeys.includes(event.key)) commitCurrent()
}
function positionPanel() {
  const rect = trigger.value?.getBoundingClientRect()
  if (!rect) return
  const width = Math.min(292, window.innerWidth - 24)
  const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12))
  const above = Math.max(0, rect.top - 20)
  const below = Math.max(0, window.innerHeight - rect.bottom - 20)
  const openAbove = above >= below
  panelStyle.value = {
    width: width + 'px', left: left + 'px',
    top: openAbove ? 'auto' : rect.bottom + 8 + 'px',
    bottom: openAbove ? window.innerHeight - rect.top + 8 + 'px' : 'auto',
    maxHeight: Math.max(1, openAbove ? above : below) + 'px',
  }
}
function toggled() {
  opened.value = !!panel.value?.matches(':popover-open')
  if (opened.value) {
    positionPanel()
    draft.value = String(current.value)
    void nextTick(() => slider.value?.focus({ preventScroll: true }))
  } else commitCurrent()
}
function reposition() { if (opened.value) positionPanel() }
onMounted(() => window.addEventListener('resize', reposition))
onBeforeUnmount(() => {
  commitCurrent()
  window.removeEventListener('resize', reposition)
  if (panel.value?.matches(':popover-open')) panel.value.hidePopover()
})
</script>

<template>
  <div class="playback-speed">
    <button ref="trigger" type="button" class="speed-trigger" popovertarget="playback-speed-panel"
      aria-label="调整播放速度" :aria-expanded="opened" aria-controls="playback-speed-panel"
      :title="'播放速度 ' + formatPlaybackSpeed(current) + '，点击调整'" @click="positionPanel">
      <span>{{ formatPlaybackSpeed(current) }}</span><span class="speed-chevron" aria-hidden="true">⌃</span>
    </button>
    <div id="playback-speed-panel" ref="panel" popover="auto" class="speed-panel" role="dialog"
      aria-label="播放速度设置" :style="panelStyle" @toggle="toggled" @keydown.stop @wheel.stop>
      <header class="speed-heading">
        <strong>播放速度</strong><output aria-label="当前播放倍速">{{ formatPlaybackSpeed(current) }}</output>
        <button type="button" popovertarget="playback-speed-panel" popovertargetaction="hide" aria-label="关闭速度设置">×</button>
      </header>
      <div class="speed-adjustment">
        <div class="speed-track">
          <input ref="slider" class="speed-slider" type="range" min="0" max="1000" step="1"
            :value="sliderFromSpeed(current)" aria-label="播放速度滑块" aria-orientation="vertical"
            :aria-valuetext="formatPlaybackSpeed(current)" @input="slide" @change="commitCurrent"
            @keydown="sliderKey" @keyup="sliderKeyUp" />
          <div class="speed-marks" aria-hidden="true">
            <span v-for="value in marks" :key="value" :style="{ bottom: sliderFromSpeed(value) / 10 + '%' }">{{ formatPlaybackSpeed(value) }}</span>
          </div>
        </div>
        <div class="speed-shortcuts">
          <small>常用倍速</small>
          <div class="speed-presets">
            <button v-for="value in playbackSpeedPresets" :key="value" type="button"
              :aria-pressed="current === value" @click="setSpeed(value, true)">{{ formatPlaybackSpeed(value) }}</button>
          </div>
        </div>
      </div>
      <form class="speed-number" novalidate @submit.prevent="applyDraft">
        <label for="playback-speed-number">精确倍速</label>
        <div class="speed-number-row">
          <input id="playback-speed-number" :value="draft" @input="draft = ($event.target as HTMLInputElement).value"
            type="number" :min="minPlaybackSpeed" :max="maxPlaybackSpeed"
            step="0.0001" inputmode="decimal" aria-label="播放速度倍数" :aria-invalid="!validDraft"
            :aria-describedby="draftError ? 'playback-speed-error' : undefined" />
          <button type="submit" :disabled="!validDraft">应用</button>
          <button type="button" @click="setSpeed(1, true)">恢复 1×</button>
        </div>
        <small v-if="draftError" id="playback-speed-error" class="speed-error" role="status">{{ draftError }}</small>
      </form>
      <small class="speed-hint">上快下慢，拖动即时生效；低速区可细调。</small>
    </div>
  </div>
</template>

<style scoped>
.playback-speed { flex: 0 0 auto; }
.speed-trigger { min-width: 100px; display: flex; align-items: center; justify-content: space-between; gap: 8px; font-variant-numeric: tabular-nums; }
.speed-trigger[aria-expanded="true"] { border-color: var(--mint); color: var(--mint); }
.speed-chevron { color: var(--muted); }
.speed-panel { position: fixed; inset: auto; margin: 0; padding: 12px; border: 1px solid #40586a; border-radius: 10px; color: #dfe9ef; background: #17222dfc; box-shadow: 0 10px 36px #0009; overflow: auto; overscroll-behavior: contain; font-size: 12px; }
.speed-panel:popover-open { display: grid; gap: 10px; }
.speed-panel:not(:popover-open) { display: none; }
.speed-heading { display: flex; align-items: center; gap: 8px; }
.speed-panel .speed-heading output { width: auto; flex: 1; text-align: right; color: var(--mint); font-variant-numeric: tabular-nums; }
.speed-heading button { min-width: 28px; min-height: 26px; padding: 0 6px; font-size: 18px; }
.speed-adjustment { display: grid; grid-template-columns: 84px minmax(0, 1fr); gap: 10px; }
.speed-track { display: flex; position: relative; min-height: 236px; padding-block: 8px; }
.speed-panel .speed-track input.speed-slider { appearance: auto; writing-mode: vertical-lr; direction: rtl; flex: 0 0 28px; width: 28px; min-width: 0; height: 220px; margin: 0; touch-action: none; cursor: ns-resize; }
.speed-marks { position: relative; flex: 1; margin-block: 8px; }
.speed-marks span { position: absolute; left: 4px; transform: translateY(50%); color: var(--muted); white-space: nowrap; font-size: 10px; font-variant-numeric: tabular-nums; }
.speed-shortcuts { display: grid; align-content: start; gap: 5px; }
.speed-presets { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; }
.speed-presets button { min-width: 0; min-height: 27px; padding: 2px 3px; font-size: 11px; font-variant-numeric: tabular-nums; }
.speed-presets button[aria-pressed="true"] { color: var(--mint); border-color: var(--mint); background: #203a38; }
.speed-number { display: grid; gap: 5px; }
.speed-panel .speed-number label { display: block; }
.speed-number-row { display: flex; align-items: center; gap: 5px; }
.speed-number-row input { flex: 1; width: 0; min-width: 72px; border: 1px solid #40586a; border-radius: 5px; padding: 5px 6px; background: #0d1820; color: inherit; font-variant-numeric: tabular-nums; }
.speed-number-row button { min-height: 29px; padding: 3px 7px; }
.speed-number-row input[aria-invalid="true"] { border-color: #e5b85c; }
.speed-error { color: #ffd5b4; }
.speed-hint { line-height: 1.5; color: var(--muted); }
</style>
