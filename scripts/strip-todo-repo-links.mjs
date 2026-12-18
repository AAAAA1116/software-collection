#!/usr/bin/env node
/**
 * 移除「源码」占位链接（github.com/TODO/...）
 *
 * 背景：仓库还没推到 GitHub，但每个工具的 ToolShell 都写死了
 *   sourceUrl="https://github.com/TODO/software_collection/tree/main/tools/<slug>"
 * 点开是 404。对面试官来说「点开源码 404」比「没有源码按钮」更糟。
 *
 * 处理：把所有占位 sourceUrl 去掉（按钮不渲染），README/manifest 里的占位链接
 * 改成一句诚实的说明。等仓库推上 GitHub 后，再统一填回真实地址。
 *
 * 用法：node scripts/strip-todo-repo-links.mjs
 */

import { readFile, writeFile, readdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const TODO_RE = /https:\/\/github\.com\/TODO\/software_collection[^\s"')]*/g

let changed = 0

async function processFile(path, transform) {
  try {
    const before = await readFile(path, 'utf8')
    const after = transform(before)
    if (after !== before) {
      await writeFile(path, after, 'utf8')
      console.log('✓', path.replace(ROOT + '\\', '').replace(ROOT + '/', ''))
      changed++
    }
  } catch {
    // 文件不存在等
  }
}

// 1. 所有工具的 App.tsx：去掉 sourceUrl prop
const toolsDir = join(ROOT, 'tools')
const toolNames = (await readdir(toolsDir, { withFileTypes: true }))
  .filter((e) => e.isDirectory())
  .map((e) => e.name)

for (const slug of toolNames) {
  await processFile(join(toolsDir, slug, 'src', 'App.tsx'), (s) =>
    // 去掉整行 sourceUrl="..."
    s.replace(/^\s*sourceUrl="https:\/\/github\.com\/TODO\/[^"]*"\r?\n/gm, ''),
  )

  // 2. README：把占位源码链接改成诚实说明
  await processFile(join(toolsDir, slug, 'README.md'), (s) =>
    s
      .replace(/^.*源码：https:\/\/github\.com\/TODO\/[^\n]*\r?\n/gm, '')
      .replace(TODO_RE, '（仓库尚未公开，开源后在此补上）'),
  )
}

// 3. manifest：清空 source（占位）
const manifestPath = join(ROOT, 'apps', 'hub', 'src', 'tools.manifest.json')
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
let manifestChanged = false
for (const t of manifest.tools) {
  if (typeof t.source === 'string' && t.source.includes('github.com/TODO')) {
    t.source = ''
    manifestChanged = true
  }
}
if (manifestChanged) {
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  console.log('✓ apps/hub/src/tools.manifest.json (清空占位 source)')
  changed++
}

// 4. new:tool 模板：不再生成占位 sourceUrl / source / README 源码行
const newToolPath = join(ROOT, 'scripts', 'new-tool.mjs')
await processFile(newToolPath, (s) =>
  s
    .replace(/^\s*sourceUrl="https:\/\/github\.com\/TODO\/software_collection\/tree\/main\/tools\/\$\{slug\}"\r?\n/gm, '')
    .replace(/- 源码：https:\/\/github\.com\/TODO\/software_collection\/tree\/main\/tools\/\$\{slug\}\r?\n/g, '')
    .replace(/^\s*source: `https:\/\/github\.com\/TODO\/software_collection\/tree\/main\/tools\/\$\{slug\}`,?\r?\n/gm, "    source: '',\n")
    .replace(/^.*source: `https:\/\/github\.com\/TODO[^\n]*\r?\n/gm, "    source: '',\n"),
)

// 5. 清理工具里 README 的「源码：TODO」残留（比如 ddl-board）
for (const slug of toolNames) {
  await processFile(join(toolsDir, slug, 'README.md'), (s) =>
    s.replace(/^.*src\/暂无.*\r?\n/gm, ''),
  )
}

console.log(`\n共修改 ${changed} 处`)
