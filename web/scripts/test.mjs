// 领域单测入口：esbuild 打包成单文件后交给 node --test。
// 不引入测试框架依赖 —— 领域规则是纯函数，node:test 足够。
import { build } from 'esbuild'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = resolve(root, 'node_modules/.tmp')
const outfile = resolve(outDir, 'domain.test.mjs')

await mkdir(outDir, { recursive: true })
await build({
  entryPoints: [resolve(root, 'tests/domain.test.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'warning'
})

const res = spawnSync(process.execPath, ['--test', outfile], { stdio: 'inherit' })
await rm(outfile, { force: true })
process.exit(res.status ?? 1)
