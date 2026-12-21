#!/usr/bin/env node
/**
 * 交付物自检 —— 防止「我以为做完了」
 *
 * 用法：pnpm check
 *
 * 检查每个 tools/<slug>/ 是否满足 PROJECT_GUIDE §4 的验收清单。
 * 这是硬性关卡：不通过就不该进门户首页。
 */

import { readdir, readFile, access } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TOOLS_DIR = join(ROOT, 'tools')

const RED = '\x1b[31m'
const GREEN = '\x1b[32m'
const YELLOW = '\x1b[33m'
const DIM = '\x1b[2m'
const RESET = '\x1b[0m'

async function exists(p) {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

/** 只把 TODO 占位符判定为「没填」——真实内容里也可能出现 TODO 字样，所以只在特定位置检查 */
function hasUnfilledTodo(text) {
  // 独占一行的 TODO，或 "TODO:" 开头
  return /^\s*TODO\s*$/m.test(text) || /^\s*TODO:/m.test(text)
}

async function checkTool(slug) {
  const dir = join(TOOLS_DIR, slug)
  const problems = []
  const notes = []

  // --- 必需文件 ---
  const required = ['README.md', 'CHANGELOG.md', 'specs/spec.md', 'package.json', 'src/App.tsx']
  for (const f of required) {
    if (!(await exists(join(dir, f)))) {
      problems.push(`缺少 ${f}`)
    }
  }

  // --- README 内容 ---
  const readmePath = join(dir, 'README.md')

  // --- 版本一致性：CHANGELOG 首条版本必须等于 package.json ---
  // 背景：2026-12-18 体检轮的修复改完代码直接合进大提交，CHANGELOG/版本号没跟上，
  // 直到 12-19 才补记。「改了代码没记账」当时没有任何检查能拦住，这里补上。
  const pkgPath = join(dir, 'package.json')
  const changelogPath = join(dir, 'CHANGELOG.md')
  if (await exists(pkgPath) && await exists(changelogPath)) {
    try {
      const pkg = JSON.parse(await readFile(pkgPath, 'utf8'))
      const cl = await readFile(changelogPath, 'utf8')
      const m = cl.match(/^## \[(\d+\.\d+\.\d+)\]/m)
      if (!m) {
        problems.push('CHANGELOG 里找不到 `## [x.y.z]` 版本标题')
      } else if (m[1] !== pkg.version) {
        problems.push(
          `版本不同步：CHANGELOG 最新 [${m[1]}] ≠ package.json ${pkg.version}（改了行为就要同步记账 + 升版本）`,
        )
      }
    } catch (e) {
      problems.push(`版本一致性检查失败：${e.message}`)
    }
  }

  if (await exists(readmePath)) {
    const readme = await readFile(readmePath, 'utf8')

    if (/线上：\s*TODO/m.test(readme)) {
      problems.push('README 没填在线地址')
    }
    if (hasUnfilledTodo(readme)) {
      problems.push('README 还有未填的 TODO')
    }
    if (!readme.includes('AI 第一版')) {
      notes.push('README 缺「AI 第一版哪里挂了」一节 —— 面试必问')
    }
  }

  // --- spec 必须有否决记录 ---
  const specPath = join(dir, 'specs/spec.md')
  if (await exists(specPath)) {
    const spec = await readFile(specPath, 'utf8')
    if (hasUnfilledTodo(spec)) {
      problems.push('spec.md 还有未填的 TODO（尤其否决记录）')
    }
  }

  // --- ErrorBoundary 必须被使用 ---
  const mainPath = join(dir, 'src/main.tsx')
  if (await exists(mainPath)) {
    const main = await readFile(mainPath, 'utf8')
    if (!main.includes('ErrorBoundary')) {
      problems.push('main.tsx 没用 ErrorBoundary —— 违反规则 4')
    }
  }

  // --- 有后端的必须有 /health ---
  if (await exists(join(dir, 'server'))) {
    const serverFiles = await readdir(join(dir, 'server'))
    let hasHealth = false
    for (const f of serverFiles) {
      const content = await readFile(join(dir, 'server', f), 'utf8').catch(() => '')
      if (/['"`]\/health['"`]/.test(content)) hasHealth = true
    }
    if (!hasHealth) problems.push('有 server/ 但没有 /health 路由 —— 违反规则 4')
  }

  return { slug, problems, notes }
}

async function checkManifest() {
  const problems = []
  const manifestPath = join(ROOT, 'apps/hub/src/tools.manifest.json')
  let manifest
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  } catch (e) {
    return { problems: [`tools.manifest.json 无法解析: ${e.message}`], notes: [] }
  }

  const featured = manifest.tools.filter((t) => t.featured)
  if (featured.length > 8) {
    problems.push(`首页精选 ${featured.length} 个，超过上限 8（见 PROJECT_GUIDE §6）`)
  }

  // 重复 slug 检测：new:tool 会自动追加 manifest 条目，
  // 如果之后又手动加了一遍，就会出现两条同 slug → 门户渲染重复卡片。
  const seen = new Map()
  for (const t of manifest.tools) {
    seen.set(t.slug, (seen.get(t.slug) ?? 0) + 1)
  }
  for (const [slug, count] of seen) {
    if (count > 1) {
      problems.push(`manifest 里 ${slug} 出现 ${count} 次（重复条目，删掉多余的）`)
    }
  }

  // 每个工具目录都应该在 manifest 里登记过
  try {
    const dirs = (await readdir(TOOLS_DIR, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
    for (const d of dirs) {
      if (!seen.has(d)) {
        problems.push(`${d}: 工具目录存在但 manifest 里没登记（门户看不到）`)
      }
    }
  } catch {
    // tools 目录不存在，忽略
  }

  for (const t of manifest.tools) {
    if (t.status === 'archived' && !t.archiveReason) {
      problems.push(`${t.slug}: 已归档但没写 archiveReason`)
    }
    if (t.flagship && !t.flagshipReason) {
      problems.push(`${t.slug}: 标了旗舰但没写 flagshipReason`)
    }
    if (t.status === 'live' && !t.url) {
      problems.push(`${t.slug}: 标了 live 但没有 url`)
    }
    if (t.hours === 0 && t.status === 'live') {
      problems.push(`${t.slug}: 已上线但 hours=0，去补 docs/耗时台账.md`)
    }
  }

  return { problems, notes: [] }
}

// ---------- 主流程 ----------
let toolDirs = []
try {
  const entries = await readdir(TOOLS_DIR, { withFileTypes: true })
  toolDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name)
} catch {
  toolDirs = []
}

console.log(`\n${DIM}检查 ${toolDirs.length} 个工具…${RESET}\n`)

let failCount = 0
for (const slug of toolDirs) {
  const { problems, notes } = await checkTool(slug)
  if (problems.length === 0 && notes.length === 0) {
    console.log(`${GREEN}✓${RESET} ${slug}`)
  } else {
    if (problems.length > 0) failCount++
    console.log(`${problems.length ? RED + '✗' + RESET : YELLOW + '!' + RESET} ${slug}`)
    for (const p of problems) console.log(`    ${RED}·${RESET} ${p}`)
    for (const n of notes) console.log(`    ${YELLOW}·${RESET} ${n}`)
  }
}

const manifestResult = await checkManifest()
if (manifestResult.problems.length > 0) {
  failCount++
  console.log(`\n${RED}✗${RESET} tools.manifest.json`)
  for (const p of manifestResult.problems) console.log(`    ${RED}·${RESET} ${p}`)
}

console.log('')
if (failCount === 0) {
  console.log(`${GREEN}全部通过。${RESET}\n`)
} else {
  console.log(`${RED}${failCount} 处不合格。按 PROJECT_GUIDE §4 修完才算交付。${RESET}\n`)
  process.exit(1)
}