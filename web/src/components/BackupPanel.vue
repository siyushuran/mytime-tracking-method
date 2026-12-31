<script setup lang="ts">
import { ref } from 'vue'
import Icon from './Icon.vue'
import { api, downloadFile } from '../api'
import { useDataStore } from '../stores/data'
import { useToastStore } from '../stores/toast'

const data = useDataStore()
const toast = useToastStore()
const busy = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
/** 待导入文件的模式：用户点「合并导入」或「替换恢复」后置位，onFile 据此提交。 */
const pendingMode = ref<'merge' | 'replace'>('merge')

function exportJson() {
  downloadFile('/api/export?format=json')
}

function exportCsv() {
  downloadFile('/api/export?format=csv')
}

function pick(mode: 'merge' | 'replace') {
  if (mode === 'replace') {
    const ok = confirm(
      '「替换恢复」会删除备份里没有的记录，回到备份当时的时点。\n\n' +
        '备份之后新增的记录在其他设备上也会被删除，且不可撤销。\n\n继续吗？'
    )
    if (!ok) return
  }
  pendingMode.value = mode
  fileInput.value?.click()
}

async function onFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const mode = pendingMode.value
  if (mode === 'merge' && !confirm('导入会按备份内容覆盖同名记录，备份里没有的记录保持不变。确定继续？')) return
  busy.value = true
  try {
    const text = await file.text()
    const payload = JSON.parse(text)
    if (payload && typeof payload === 'object') payload.mode = mode
    const res = await api.importBackup(payload)
    const parts = [`已导入 ${res.imported} 条`]
    if (res.removed) parts.push(`删除备份外 ${res.removed} 条`)
    if (res.skipped) parts.push(`跳过异常 ${res.skipped} 条`)
    if (res.backup) parts.push(`恢复前快照 ${res.backup}`)
    toast.show(`${parts.join('，')}，正在同步…`, 'info', 6000)
    // 全量重拉：lastRev 归零即可拿到服务端最新全集，同时保留本地未同步的修改。
    await data.fullResync()
  } catch (err: any) {
    toast.show(err?.message || '导入失败：文件不是有效的备份', 'error', 4000)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="card overflow-hidden">
    <div class="px-4 py-3 border-b" style="border-color: var(--sep)">
      <h2 class="text-sm font-medium">数据备份</h2>
      <p class="text-xs t-sub mt-0.5">
        JSON 用于完整备份与恢复，CSV 用于 Excel 二次分析。导入分两种：合并只覆盖同名记录，替换会回到备份时点；
        替换恢复前服务端会自动留一份快照（data/backups/pre-restore-*.db）。
      </p>
    </div>
    <div class="p-4 grid grid-cols-1 sm:grid-cols-2 gap-2">
      <button class="btn btn-ghost" @click="exportJson"><Icon name="download" :size="17" /> 导出 JSON</button>
      <button class="btn btn-ghost" @click="exportCsv"><Icon name="download" :size="17" /> 导出 CSV</button>
      <button class="btn btn-soft" :disabled="busy" @click="pick('merge')">
        <Icon name="upload" :size="17" /> {{ busy ? '导入中…' : '合并导入' }}
      </button>
      <button class="btn btn-danger" :disabled="busy" @click="pick('replace')">
        <Icon name="upload" :size="17" /> 替换恢复
      </button>
      <input ref="fileInput" type="file" accept="application/json,.json" class="hidden" @change="onFile" />
    </div>
    <p class="px-4 pb-4 text-xs t-sub">
      当前本地缓存：{{ data.records.length }} 条记录、{{ data.categories.length }} 个分类、{{ data.tags.length }} 个标签。
    </p>
  </section>
</template>
