import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { defaultPreferences, type DesktopInfo, type Preferences, type RecentFile } from '../../shared/desktop'

export function useDesktop() {
  const preferences = reactive<Preferences>({ ...defaultPreferences })
  const recent = ref<RecentFile[]>([])
  const info = ref<DesktopInfo>()
  const preferenceError = ref('')
  let ready = false
  const api = window.viewer
  const unsubscribe = api?.onRecent(value => { recent.value = value })
  const initialized = api?.initialize().then(state => {
    Object.assign(preferences, state.preferences)
    recent.value = state.recent
    info.value = state.info
    ready = true
  }).catch(() => { preferenceError.value = '无法读取本地设置，本次使用默认设置。' }) ?? Promise.resolve()
  function save() {
    if (!ready || !api) return
    void api.savePreferences(JSON.parse(JSON.stringify(preferences))).then(() => { preferenceError.value = '' })
      .catch(() => { preferenceError.value = '设置保存失败，关闭后可能无法保留。' })
  }
  watch(preferences, save, { flush: 'sync' })
  onBeforeUnmount(() => { unsubscribe?.() })
  function setting<K extends keyof Preferences>(key: K) {
    return computed({ get: () => preferences[key], set: (value: Preferences[K]) => { preferences[key] = value } })
  }
  return { preferences, recent, info, preferenceError, setting, initialized }
}
