<script setup lang="ts">
import { ref, watch } from 'vue'
import type { PathData } from '../../shared/gcode'
import { playbackEndpoint, playbackInterval, type PlaybackEndpoint, type PlaybackInterval } from '../../shared/playbackRange'
const props = defineProps<{ path: PathData; first: number; last: number; currentLine?: number; iteration?: number; disabled: boolean; interval: PlaybackInterval | null; stop: PlaybackEndpoint | null }>()
const emit = defineEmits<{ interval: [value: PlaybackInterval | null, repeat: boolean]; stop: [value: PlaybackEndpoint | null] }>()
const firstLine = ref<number | string>(1), lastLine = ref<number | string>(1), firstPass = ref<number | string>(1), lastPass = ref<number | string>(1)
const stopLine = ref<number | string>(1), stopPass = ref<number | string>(1), repeat = ref(true), message = ref('')
watch(() => props.path, () => { firstLine.value = props.first; lastLine.value = props.last; firstPass.value = lastPass.value = 1; stopLine.value = props.currentLine ?? props.first; stopPass.value = 1; message.value = '' }, { immediate: true })
function validLine(value: unknown) { return Number.isSafeInteger(Number(value)) && Number(value) >= props.first && Number(value) <= props.last }
function applyRange() {
  if (!validLine(firstLine.value) || !validLine(lastLine.value)) { message.value = `请输入当前加载范围 ${props.first}～${props.last} 内的行号。`; return }
  const value = playbackInterval(props.path, { line: Number(firstLine.value), iteration: Number(firstPass.value) }, { line: Number(lastLine.value), iteration: Number(lastPass.value) })
  if (!value) { message.value = '起止顺序或循环遍数无效，范围内须有运动轨迹。'; return }
  emit('interval', value, repeat.value); message.value = `已选第 ${value.start.line}～${value.end.line} 行的运动${repeat.value ? '，重复播放' : '，到终点暂停'}。`
}
function applyStop() {
  if (!validLine(stopLine.value)) { message.value = '暂停行须位于当前加载范围。'; return }
  const value = playbackEndpoint(props.path, { line: Number(stopLine.value), iteration: Number(stopPass.value) }, 'end')
  if (!value) { message.value = '无法定位该行或循环遍次。'; return }
  emit('stop', value); message.value = `执行到第 ${value.line} 行${props.path.loops?.length ? `第 ${value.iteration} 遍` : ''}后暂停一次。`
}
function useCurrent(which: 'first' | 'last') {
  if (which === 'first') { firstLine.value = props.currentLine ?? props.first; firstPass.value = props.iteration ?? 1 }
  else { lastLine.value = props.currentLine ?? props.last; lastPass.value = props.iteration ?? 1 }
}
</script>
<template>
  <details class="playback-tools"><summary>局部播放与到行暂停<span v-if="interval || stop"> · 已启用</span></summary>
    <p v-if="disabled">请先加载完整路径或一个行区间；概览不提供精确的局部播放。</p>
    <fieldset :disabled="disabled">
      <div class="controls"><label>A 起始行<input v-model="firstLine" type="number" :min="first" :max="last" aria-label="局部播放起始行" /></label><label v-if="path.loops?.length">第<input v-model="firstPass" type="number" min="1" aria-label="局部播放起始遍数" />遍</label><button @click="useCurrent('first')">用当前行设 A</button>
        <label>B 结束行<input v-model="lastLine" type="number" :min="first" :max="last" aria-label="局部播放结束行" /></label><label v-if="path.loops?.length">第<input v-model="lastPass" type="number" min="1" aria-label="局部播放结束遍数" />遍</label><button @click="useCurrent('last')">用当前行设 B</button>
        <label><input v-model="repeat" type="checkbox" />重复播放</label><button @click="applyRange">应用播放范围</button><button :disabled="!interval" @click="emit('interval', null, false); message = ''">清除播放范围</button></div>
      <div class="controls"><label>到行暂停<input v-model="stopLine" type="number" :min="first" :max="last" aria-label="到行暂停行号" /></label><label v-if="path.loops?.length">第<input v-model="stopPass" type="number" min="1" aria-label="到行暂停遍数" />遍</label><button @click="stopLine = currentLine ?? first; stopPass = iteration ?? 1">用当前行</button><button @click="applyStop">设置暂停点</button><button :disabled="!stop" @click="emit('stop', null)">清除暂停点</button></div>
    </fieldset>
    <p v-if="interval">范围：第 {{ interval.start.line }} 行第 {{ interval.start.iteration }} 遍 → 第 {{ interval.end.line }} 行第 {{ interval.end.iteration }} 遍。点击底部播放开始；拖动进度条仍可查看整段。</p>
    <p v-if="stop">暂停点：第 {{ stop.line }} 行第 {{ stop.iteration }} 遍，命中后自动清除。</p>
    <small role="status">{{ message || '非运动行按范围内邻近运动定位。范围只作用于当前加载路径，换文件或换区间后清除。' }}</small>
  </details>
</template>
<style scoped>
.playback-tools{padding:8px 14px;border-top:1px solid var(--line);font-size:12px}summary{cursor:pointer;color:var(--mint)}fieldset{border:0;padding:0;margin:0}.controls{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:10px}label{display:flex;align-items:center;gap:4px}input[type=number]{width:95px;background:#0d1820;color:inherit;border:1px solid var(--line);padding:6px}p,small{color:var(--muted)}
</style>
