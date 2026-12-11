<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { PathData } from '../../shared/gcode'
import type { GcodeLineRange } from '../../shared/gcodeFile'
import { calibrationFromMeasurement, defaultTimeParameters, estimateTime, formatDuration, validTimeParameters, type TimeEstimate, type TimeParameters } from '../../shared/timeEstimate'
import { cleanTimeProfiles, copyTimeParameters, createTimeProfile, maxTimeProfiles, saveTimeProfile, type TimeProfile } from '../../shared/timeProfiles'

const props = defineProps<{ path: PathData; parameters: TimeParameters; partial: boolean; range?: GcodeLineRange; profiles?: TimeProfile[] }>()
const emit = defineEmits<{ close: []; save: [parameters: TimeParameters]; profiles: [profiles: TimeProfile[]] }>()
const dialog = ref<HTMLDialogElement>()
const params = reactive(copyTimeParameters(props.parameters))
const busy = ref(false), error = ref(''), result = ref<TimeEstimate>()
const profiles = computed(() => cleanTimeProfiles(props.profiles))
const selectedProfileId = ref(''), profileName = ref(''), profileStatus = ref('')
const selectedProfile = computed(() => profiles.value.find(profile => profile.id === selectedProfileId.value))
const canSaveProfile = computed(() => profileName.value.trim() !== '' && validTimeParameters(params))
const actualTime = ref<number | string>(''), actualUnit = ref<'minute' | 'second'>('minute')
const completePath = computed(() => !props.partial && !props.range && props.path.diagnostics.length === 0 && !props.path.issue)
const calibration = computed(() => result.value && actualTime.value !== ''
  ? calibrationFromMeasurement(result.value.rawSeconds, Number(actualTime.value) * (actualUnit.value === 'minute' ? 60 : 1)) : null)
let controller: AbortController | undefined
watch(params, () => { controller?.abort(); result.value = undefined; error.value = '' })
watch(() => props.path, () => emit('close'))
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => controller?.abort())
async function calculate() {
  if (!validTimeParameters(params)) { error.value = '速度需大于 0，等待与加速度需不小于 0，份数为 1～1000000 的整数，校准系数为 0.1～10。'; return }
  const task = controller = new AbortController()
  busy.value = true; error.value = ''; result.value = undefined
  const input = copyTimeParameters(params)
  try {
    await nextTick(); await new Promise(resolve => setTimeout(resolve, 0))
    const value = await estimateTime(props.path, input, task.signal)
    if (!task.signal.aborted) { result.value = value; emit('save', input) }
  } catch (failure) { if (!task.signal.aborted) error.value = (failure as Error).message }
  finally { if (controller === task) busy.value = false }
}
function applyProfile() {
  const selected = selectedProfile.value
  if (!selected) { profileName.value = ''; profileStatus.value = ''; return }
  Object.assign(params, copyTimeParameters(selected.parameters))
  profileName.value = selected.name; profileStatus.value = '已应用配置；点击计算查看结果。'
}
function storeProfile(replace = false) {
  try {
    if (!canSaveProfile.value) throw new Error('请填写配置名称和有效的估算参数。')
    const previous = replace ? selectedProfile.value : undefined
    if (replace && !previous) return
    const profile = createTimeProfile(profileName.value, params, previous?.id)
    emit('profiles', saveTimeProfile(profiles.value, profile))
    selectedProfileId.value = profile.id
    profileStatus.value = replace ? '已更新所选配置的名称、参数与校准系数。' : '已添加配置。'
  } catch (failure) { profileStatus.value = (failure as Error).message }
}
function renameProfile() {
  const selected = selectedProfile.value
  if (!selected || !profileName.value.trim()) return
  emit('profiles', saveTimeProfile(profiles.value, { ...selected, name: profileName.value.trim(), updatedAt: Date.now() }))
  profileStatus.value = '已重命名配置，原有参数保持不变。'
}
function deleteProfile() {
  if (!selectedProfile.value) return
  emit('profiles', profiles.value.filter(profile => profile.id !== selectedProfileId.value))
  selectedProfileId.value = ''; profileName.value = ''; profileStatus.value = '已删除配置，当前填写的参数保留。'
}
async function calibrate() {
  if (!completePath.value || !result.value || !calibration.value) return
  // Always compare actual duration against the raw total, including copies, rather
  // than multiplying an already calibrated result for a second time.
  const factor = Math.max(0.1, Math.min(10, Number(calibration.value.toFixed(6))))
  params.calibrationFactor = factor
  await nextTick()
  await calculate()
}
</script>

<template>
  <dialog ref="dialog" class="desktop-dialog time-dialog" aria-labelledby="time-title" @close="emit('close')" @cancel.prevent="emit('close')">
    <header><h2 id="time-title">加工时间估算</h2><button aria-label="关闭时间估算" @click="emit('close')">关闭</button></header>
    <p>范围：{{ range ? '第 ' + range.first.toLocaleString() + '～' + range.last.toLocaleString() + ' 行内的已确认路径（非全文件）' : partial ? '当前已确认的部分路径（非全文件）' : '当前文件的完整已解析路径' }}；包含空移、Z 移动及已解析的 M98/M99 重复。显示筛选不影响计算。</p>
    <p class="muted">初始数值是可编辑的估算示例，不是设备推荐值。请按机器实际参数填写。不会修改文件或控制机器。</p>
    <p v-if="path.crystal || path.curved" class="muted">LDS 专用坐标：按预览坐标距离计算，光学深度转换可能与机器轴行程不同，Z 移动时间仅供参考。</p>
    <fieldset :disabled="busy" class="time-profiles">
      <legend>机型／工艺配置（{{ profiles.length }} / {{ maxTimeProfiles }}）</legend>
      <div class="time-profile-row"><label>选择配置<select v-model="selectedProfileId" aria-label="时间估算配置" @change="applyProfile"><option value="">当前自定义参数</option><option v-for="profile in profiles" :key="profile.id" :value="profile.id">{{ profile.name }}</option></select></label>
        <label>配置名称<input v-model="profileName" type="text" maxlength="60" placeholder="例如：设备 A · 内雕" aria-label="时间配置名称" /></label></div>
      <div class="time-profile-row"><button type="button" :disabled="!canSaveProfile || profiles.length >= maxTimeProfiles" @click="storeProfile(false)">新增配置</button>
        <button type="button" :disabled="!selectedProfile || !canSaveProfile" @click="storeProfile(true)">覆盖所选配置</button>
        <button type="button" :disabled="!selectedProfile || !profileName.trim()" @click="renameProfile">重命名</button>
        <button type="button" :disabled="!selectedProfile" @click="deleteProfile">删除配置</button></div>
      <small role="status">{{ profileStatus || '配置保存参数及校准系数，可按设备、材料或工艺分别命名。' }}</small>
    </fieldset>
    <fieldset :disabled="busy" class="time-fields">
      <label>加工速度来源<select v-model="params.feedMode"><option value="program">优先使用程序 F</option><option value="manual">统一手动速度</option></select></label>
      <label>程序 F 的含义<select v-model="params.feedUnit" :disabled="params.feedMode !== 'program'"><option value="minute">mm/min（标准 G-code）</option><option value="second">mm/s（设备约定）</option></select></label>
      <label>{{ params.feedMode === 'program' ? '缺失或无效 F 时的速度' : '统一加工速度' }}（mm/s）<input v-model.number="params.workSpeed" type="number" min="0.001" max="1000000" step="any" /></label>
      <label>空移／点间跳转速度（mm/s）<input v-model.number="params.rapidSpeed" type="number" min="0.001" max="1000000" step="any" /></label>
      <label>Z 轴速度上限（mm/s）<input v-model.number="params.zSpeed" type="number" min="0.001" max="1000000" step="any" /></label>
      <label>加速度模型<select :value="params.acceleration > 0 ? 'stop' : 'constant'" @change="params.acceleration = ($event.target as HTMLSelectElement).value === 'stop' ? 1000 : 0"><option value="constant">匀速估算（不计加减速）</option><option value="stop">逐条指令停稳（偏保守）</option></select></label>
      <label v-if="params.acceleration > 0">假设加速度（mm/s²）<input v-model.number="params.acceleration" type="number" min="0.001" max="1000000000" step="any" /></label>
      <label v-if="path.pointMode">每个 G25 点的加工等待（ms）<input v-model.number="params.pointMs" type="number" min="0" max="1000000000" step="any" /></label>
      <label>每条运动指令额外等待（ms）<input v-model.number="params.instructionMs" type="number" min="0" max="1000000000" step="any" /></label>
      <label>每份额外耗时（秒）<input v-model.number="params.extraSeconds" type="number" min="0" max="1000000000" step="any" /></label>
      <label>加工份数（额外倍数）<input v-model.number="params.copies" type="number" min="1" max="1000000" step="1" /></label>
      <label>实测校准系数<input v-model.number="params.calibrationFactor" type="number" min="0.1" max="10" step="0.01" aria-label="时间校准系数" /></label>
    </fieldset>
    <p class="muted">点加工等待需手动填写，不从 T/Q 推断。设备通信、未解释的等待指令、连续转角规划及机器专用速度约定不在自动模型内。文件中的重复已计入，份数默认为 1。</p>
    <div class="dialog-actions"><button :disabled="busy" :aria-busy="busy" @click="calculate"><span v-if="busy" class="spinner"></span>{{ busy ? '正在计算' : '计算预估时间' }}</button><button :disabled="busy" @click="Object.assign(params, defaultTimeParameters)">恢复估算初值</button></div>
    <p v-if="error" role="alert">{{ error }}</p>
    <div v-if="result" role="status" class="time-result">
      <strong>预计 {{ formatDuration(result.seconds) }}</strong>
      <p>原始估算 {{ formatDuration(result.rawSeconds) }} · 校准系数 {{ params.calibrationFactor ?? 1 }}× · 校准后 {{ formatDuration(result.seconds) }}</p>
      <p>原始每份：运动 {{ formatDuration(result.moving) }} · 点等待 {{ formatDuration(result.point) }} · 额外耗时 {{ formatDuration(result.overhead) }}</p>
      <p>{{ result.instructions.toLocaleString() }} 条运动执行 · {{ result.points.toLocaleString() }} 个点 · {{ params.copies }} 份</p>
      <p v-if="result.missing">{{ result.missing.toLocaleString() }} 条执行未提供有效 F，已使用手动补充值。</p>
      <p v-if="result.points && !params.pointMs">尚未计入点加工等待，结果可能明显偏短。</p>
      <p v-if="path.diagnostics.length || partial">文件有跳过指令或仅加载部分路径，此结果不能代表整份文件的实际加工时间。</p>
      <p>这是所选参数下的估算值。逐条停稳模型可能高估连续运动，匀速模型可能低估加减速影响。</p>
    </div>
    <fieldset :disabled="busy || !completePath || !result || result.rawSeconds <= 0" class="time-calibration">
      <legend>用实测加工时间校准</legend>
      <div class="time-profile-row"><label>本次 {{ params.copies }} 份的实际总用时<input v-model="actualTime" type="number" min="0" step="any" aria-label="实测加工用时" /></label>
        <select v-model="actualUnit" aria-label="实测时间单位"><option value="minute">分钟</option><option value="second">秒</option></select>
        <button type="button" :disabled="!calibration" @click="calibrate">应用实测校准</button></div>
      <small v-if="!completePath">仅完整、没有跳过指令的路径可用实测时间校准；分段和中断预览不可校准。</small>
      <small v-else-if="!result">先计算原始估算，再填写相同份数和参数下的实际加工总用时。</small>
      <small v-else-if="actualTime !== '' && !calibration">实际用时需大于 0，所得系数需在 0.1～10；请检查速度单位、等待时间和份数。</small>
      <small v-else>校准针对相同设备与工艺，用实际用时 ÷ 原始估算得到系数；可覆盖或新增配置保留结果。</small>
    </fieldset>
  </dialog>
</template>

<style scoped>
.time-profiles,.time-calibration{border:1px solid var(--line);border-radius:6px;margin:14px 0;padding:12px}
.time-profile-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0}.time-profile-row label{display:flex;gap:8px;align-items:center}
.time-profile-row input{max-width:180px}.time-profiles small,.time-calibration small{color:var(--muted)}
</style>
