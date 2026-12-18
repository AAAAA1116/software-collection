#!/usr/bin/env node
/**
 * 规则库自检 —— 独立于子代理产出的验收工具
 *
 * 用法：node --experimental-strip-types scripts/audit-rules.mjs
 *
 * 直接 import 真实的 RULES 数组来审计，而不是解析源码字符串
 * （第一版用正则解析源码，结果在转义和换行上翻了车 —— 见 docs/故障档案.md）。
 *
 * 检查项：
 *   1. 规则数量、id 唯一
 *   2. 每条规则字段完整（id/title/severity/tags/patterns/cause/fixes/verify）
 *   3. 正则可编译
 *   4. cause 不是敷衍话
 *   5. fixes 至少 2 条
 *   6. supersedes 引用的 id 存在
 */

import { RULES } from '../tools/env-doctor/src/rules.ts'

const GREEN = '\x1b[32m'
const RED = '\x1b[31m'
const YELLOW = '\x1b[33m'
const DIM = '\x1b[2m'
const RESET = '\x1b[0m'

console.log(`\n${DIM}审计规则库（现 ${RULES.length} 条）${RESET}\n`)

let problems = 0
const warn = (msg) => {
  problems++
  console.log(`  ${RED}✗${RESET} ${msg}`)
}

const ids = RULES.map((r) => r.id)

// id 唯一
const dup = ids.filter((x, i) => ids.indexOf(x) !== i)
if (dup.length > 0) warn(`重复 id：${[...new Set(dup)].join(', ')}`)

const idSet = new Set(ids)

for (const r of RULES) {
  const tag = r.id || '(无 id)'

  if (!r.id) warn('某条规则缺 id')
  if (!r.title || r.title.trim().length < 4) warn(`${tag} title 太短`)
  if (!['blocking', 'warning', 'info'].includes(r.severity)) {
    warn(`${tag} severity 非法：${r.severity}`)
  }
  if (!Array.isArray(r.tags) || r.tags.length === 0) warn(`${tag} 缺 tags`)
  if (!Array.isArray(r.patterns) || r.patterns.length === 0) warn(`${tag} 缺 patterns`)

  // 正则编译
  for (const p of r.patterns ?? []) {
    try {
      new RegExp(p, 'i')
    } catch (e) {
      warn(`${tag} 的正则写坏了：${p} → ${e.message}`)
    }
  }

  // cause 质量
  const cause = (r.cause ?? '').trim()
  if (cause.length < 30) warn(`${tag} 的 cause 太短（${cause.length} 字符），疑似敷衍`)
  if (/可能是网络问题|可能是版本问题|重装一下|百度一下/.test(cause)) {
    warn(`${tag} 的 cause 是敷衍话`)
  }

  // fixes
  if (!Array.isArray(r.fixes) || r.fixes.length < 2) {
    warn(`${tag} fixes 只有 ${r.fixes?.length ?? 0} 条（要求 ≥2）`)
  }

  // verify
  if (!r.verify || !r.verify.trim()) warn(`${tag} 缺 verify（怎么确认修好了）`)

  // supersedes 引用存在
  for (const s of r.supersedes ?? []) {
    if (!idSet.has(s)) warn(`${tag} supersedes 了不存在的 ${s}`)
  }
}

console.log(`\n规则总数：${RULES.length}`)
if (problems === 0) {
  console.log(`${GREEN}全部合格${RESET}\n`)
} else {
  console.log(`${YELLOW}${problems} 处问题${RESET}\n`)
  process.exit(1)
}