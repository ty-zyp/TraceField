<script setup lang="ts">
import { ref } from 'vue'
import type { DesktopInfo, Preferences, RecentFile } from '../../shared/desktop'
defineProps<{ recent: RecentFile[]; preferences: Preferences; info?: DesktopInfo; busy: boolean; hasFile: boolean;
  hasPath: boolean; rows: { label: string; value: string }[]; exporting: boolean; status: string }>()
const emit = defineEmits<{
  recent: [id: string]; clearRecent: []; preference: [key: 'defaultView', value: Preferences['defaultView']];
  resetPreferences: []; export: [kind: 'screenshot' | 'report' | 'diagnostics'];
}>()
const dialog = ref<HTMLDialogElement>()
const tab = ref<'file' | 'settings' | 'about'>('file')
function show(value: typeof tab.value) { tab.value = value; dialog.value?.showModal() }
</script>

<template>
  <details class="recent-files">
    <summary>最近文件</summary>
    <div class="recent-list">
      <span v-if="!recent.length">暂无记录</span>
      <button v-for="entry in recent" :key="entry.id" type="button" :title="entry.path" :disabled="busy"
        @click="emit('recent', entry.id); ($event.currentTarget as HTMLElement).closest('details')?.removeAttribute('open')">
        <strong>{{ entry.name }}</strong><small>{{ entry.path }}</small>
      </button>
      <button v-if="recent.length" type="button" @click="emit('clearRecent')">清空记录</button>
    </div>
  </details>
  <button type="button" class="desktop-tools-button" @click="show(hasFile ? 'file' : 'settings')">工具与信息</button>
  <dialog ref="dialog" class="desktop-dialog" @click="event => { if (event.target === dialog) dialog?.close() }">
    <header><strong>TraceField</strong><button type="button" aria-label="关闭工具与信息" @click="dialog?.close()">关闭</button></header>
    <nav aria-label="工具分类">
      <button type="button" :aria-pressed="tab === 'file'" @click="tab = 'file'">文件信息</button>
      <button type="button" :aria-pressed="tab === 'settings'" @click="tab = 'settings'">偏好设置</button>
      <button type="button" :aria-pressed="tab === 'about'" @click="tab = 'about'">版本与诊断</button>
    </nav>
    <section v-if="tab === 'file'">
      <p v-if="!hasFile">打开文件后可查看统计与导出。</p>
      <dl v-else><template v-for="row in rows" :key="row.label"><dt>{{ row.label }}</dt><dd>{{ row.value }}</dd></template></dl>
      <div class="dialog-actions">
        <button type="button" :disabled="!hasFile || busy || exporting" @click="emit('export', 'screenshot')">导出视口截图</button>
        <button type="button" :disabled="!hasPath || busy || exporting" @click="emit('export', 'report')">导出解析报告</button>
      </div>
      <small>截图保存当前视角和已显示的轨迹，不包含源码、按钮和浮动提示。统计按当前预览计算。</small>
    </section>
    <section v-else-if="tab === 'settings'">
      <label class="preference-row">打开文件时的视角
        <select :value="preferences.defaultView" @change="emit('preference', 'defaultView', ($event.target as HTMLSelectElement).value as Preferences['defaultView'])">
          <option value="auto">自动选择</option><option value="top">XY 顶视</option><option value="orbit">三维</option>
        </select>
      </label>
      <p>点大小、点云配色、播放倍速、移动路径开关和功率灰度会自动记住。窗口大小及位置也会保留。</p>
      <p>文件只在本机读取。最近文件最多记录 10 项，可在顶部清空记录。</p>
      <button type="button" @click="emit('resetPreferences')">恢复默认显示设置</button>
    </section>
    <section v-else>
      <h3>迹域 · TraceField {{ info?.version ?? '' }}</h3>
      <p>激光路径与三维文件查看器</p>
      <p v-if="info">{{ info.platform }} · {{ info.arch }} · Electron {{ info.electron }}</p>
      <p>播放用于预览轨迹，倍速不代表设备实际加工用时。跳过指令的文件应结合解析报告检查。</p>
      <button type="button" :disabled="exporting" @click="emit('export', 'diagnostics')">导出诊断信息</button>
      <p><small>诊断文件含版本、运行环境和本次会话的错误记录；可能包含文件路径，分享前可检查。不会自动上传。</small></p>
    </section>
    <p class="export-status" role="status"><span v-if="exporting" class="spinner" aria-hidden="true"></span>{{ exporting ? '正在导出…' : status }}</p>
  </dialog>
</template>
