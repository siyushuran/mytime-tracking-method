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

function exportJson() {
  downloadFile('/api/export?format=json')
}

function exportCsv() {
  downloadFile('/api/export?format=csv')
}

async function onFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!confirm('导入会按备份内容覆盖同名记录，确定继续？')) return
  busy.value = true
  try {
    const text = await file.text()
    const payload = JSON.parse(text)
    const res = await api.importBackup(payload)
    toast.show(`已导入 ${res.imported} 条${res.skipped ? `，跳过异常 ${res.skipped} 条` : ''}，正在同步…`)
    // 本地缓存全量重拉
    await data.reset()
    await data.init()
    await data.syncNow()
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
      <p class="text-xs t-sub mt-0.5">JSON 用于完整备份与恢复，CSV 用于 Excel 二次分析。</p>
    </div>
    <div class="p-4 grid grid-cols-1 sm:grid-cols-3 gap-2">
      <button class="btn btn-ghost" @click="exportJson"><Icon name="download" :size="17" /> 导出 JSON</button>
      <button class="btn btn-ghost" @click="exportCsv"><Icon name="download" :size="17" /> 导出 CSV</button>
      <button class="btn btn-soft" :disabled="busy" @click="fileInput?.click()">
        <Icon name="upload" :size="17" /> {{ busy ? '导入中…' : '导入备份' }}
      </button>
      <input ref="fileInput" type="file" accept="application/json,.json" class="hidden" @change="onFile" />
    </div>
    <p class="px-4 pb-4 text-xs t-sub">
      当前本地缓存：{{ data.records.length }} 条记录、{{ data.categories.length }} 个分类、{{ data.tags.length }} 个标签。
    </p>
  </section>
</template>
