<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue'
import {
  cleanInteractionSensitivity, defaultInteractionSensitivity,
  maxInteractionSensitivity, minInteractionSensitivity, type InteractionSensitivity,
} from '../../shared/interactionSettings'

const props = defineProps<{ modelValue: InteractionSensitivity }>()
const emit = defineEmits<{ 'update:modelValue': [value: InteractionSensitivity]; commit: [value: InteractionSensitivity] }>()
const value = computed(() => cleanInteractionSensitivity(props.modelValue))
let pending: InteractionSensitivity | undefined
watch(value, next => {
  // An external preference reset replaces any unfinished drag rather than being
  // overwritten by its delayed change/unmount commit.
  if (pending && (next.rotationSensitivity !== pending.rotationSensitivity || next.zoomSensitivity !== pending.zoomSensitivity)) pending = undefined
})
function change(key: keyof InteractionSensitivity, event: Event) {
  const number = Number((event.target as HTMLInputElement).value)
  pending = cleanInteractionSensitivity({ ...value.value, [key]: number })
  emit('update:modelValue', { ...pending })
}
function commit() {
  if (!pending) return
  emit('commit', { ...pending }); pending = undefined
}
function reset() {
  pending = { ...defaultInteractionSensitivity }
  emit('update:modelValue', { ...pending }); commit()
}
onBeforeUnmount(commit)
</script>

<template>
  <details class="interaction-settings">
    <summary>旋转与缩放灵敏度</summary>
    <div class="interaction-settings-row">
      <label v-for="(label, key) in { rotationSensitivity: '旋转', zoomSensitivity: '缩放' }" :key="key">
        <span>{{ label }}</span>
        <input type="range" :min="minInteractionSensitivity" :max="maxInteractionSensitivity" step="0.1"
          :value="value[key]" :aria-label="label + '灵敏度'" @input="change(key, $event)" @change="commit" @keyup="commit" />
        <output>{{ value[key].toFixed(1) }}×</output>
      </label>
      <button type="button" @click="reset">恢复默认灵敏度</button>
    </div>
    <small>左键左右绕 Z 轴转向、上下翻转；右键平移，滚轮以鼠标位置缩放。数值越小越慢，1× 为默认。</small>
  </details>
</template>

<style scoped>
.interaction-settings{padding:8px 0;font-size:12px}.interaction-settings summary{cursor:pointer;color:var(--muted)}
.interaction-settings-row{display:flex;gap:16px;align-items:center;flex-wrap:wrap;margin:10px 0}
.interaction-settings-row label{display:flex;align-items:center;gap:8px}.interaction-settings-row input{width:140px;accent-color:var(--accent)}
.interaction-settings-row output{min-width:34px;font-variant-numeric:tabular-nums}.interaction-settings small{color:var(--muted)}
</style>
