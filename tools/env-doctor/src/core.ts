/* ============================================================
   环境体检 · 核心逻辑（纯函数，可测）

   三块能力：
   1. diagnose(text)     报错文本 → 命中的规则
   2. parseSnapshot(text) 采集命令输出 → 结构化环境快照
   3. buildSetupScript()  快照 → 可复制的新机环境复现脚本
   ============================================================ */

import { RULES, type Rule, type Severity } from './rules.ts'

/* ---------- 1. 诊断 ---------- */

export interface RuleMatch {
  rule: Rule
  /** 命中的具体文本片段 */
  hits: string[]
  /** SUPERSEDE-1：被哪些更具体的规则折叠了（仅 suppressed 列表里有值） */
  suppressedBy?: string[]
}

export interface DiagnoseResult {
  ok: boolean
  /** 命中的规则，按严重度 + 命中数排序 */
  matches: RuleMatch[]
  /** 被 supersedes 折叠的规则（不再静默消失，SUPERSEDE-1） */
  suppressed?: RuleMatch[]
  /** 输入文本的基本信息 */
  input: {
    length: number
    lines: number
  }
}

const SEVERITY_ORDER: Record<Severity, number> = {
  blocking: 0,
  warning: 1,
  info: 2,
}

/**
 * 把一段报错文本匹配到规则库。
 *
 * 设计要点：
 * - 多条可以同时命中（一个报错常常有多个症状）
 * - 但被 supersedes 的规则不重复展示（避免刷屏）
 * - 匹配不到 ≠ 结束：返回 ok:false + 建议，而不是瞎猜
 *
 * FALSEPOS-1（2026-12-18 深测反馈）：
 * 之前是「裸正则全文命中」——一句正常英文就能触发阻塞级误诊
 * （"Process was killed by the user" → oom、"the date ... is in the past" → ssl-time）。
 * 现在每条规则可以带：
 *   - excludes：命中任一负例 → 整条规则作废
 *   - requires：命中 pattern 后，还必须命中其中至少一个「上下文」才算数
 * 两者都是「收窄」而不是「删规则」——`Killed` 在真正的 OOM 语境里仍是真信号。
 */
export function diagnose(raw: string): DiagnoseResult {
  const text = raw.trim()
  const input = {
    length: text.length,
    lines: text ? text.split(/\r?\n/).length : 0,
  }

  if (!text) {
    return { ok: false, matches: [], input }
  }

  const matched: RuleMatch[] = []

  for (const rule of RULES) {
    // 负例优先：命中任一 excludes → 这条规则直接不成立
    if (rule.excludes && rule.excludes.length > 0) {
      const excluded = rule.excludes.some((p) => safeTest(p, text))
      if (excluded) continue
    }

    // 上下文要求：规则声明了 requires，就必须至少命中一个
    if (rule.requires && rule.requires.length > 0) {
      const contextOk = rule.requires.some((p) => safeTest(p, text))
      if (!contextOk) continue
    }

    const hits: string[] = []
    for (const pattern of rule.patterns) {
      const m = safeMatch(pattern, text)
      if (m) hits.push(m.slice(0, 120))
    }
    if (hits.length > 0) {
      matched.push({ rule, hits: [...new Set(hits)] })
    }
  }

  // 处理 supersedes：被更具体的规则覆盖的泛规则移除，
  // 但不再「静默消失」——记到 suppressed 里（SUPERSEDE-1）。
  const suppressedBy = new Map<string, string[]>()
  for (const m of matched) {
    for (const s of m.rule.supersedes ?? []) {
      const arr = suppressedBy.get(s) ?? []
      arr.push(m.rule.id)
      suppressedBy.set(s, arr)
    }
  }
  const pruned: RuleMatch[] = []
  const suppressed: RuleMatch[] = []
  for (const m of matched) {
    if (suppressedBy.has(m.rule.id)) {
      suppressed.push({ ...m, suppressedBy: suppressedBy.get(m.rule.id) })
    } else {
      pruned.push(m)
    }
  }

  // 排序：阻塞优先 → 命中数多的优先 → 规则 id（稳定）
  const sorter = (a: RuleMatch, b: RuleMatch) => {
    const sa = SEVERITY_ORDER[a.rule.severity] - SEVERITY_ORDER[b.rule.severity]
    if (sa !== 0) return sa
    if (a.hits.length !== b.hits.length) return b.hits.length - a.hits.length
    return a.rule.id.localeCompare(b.rule.id)
  }
  pruned.sort(sorter)
  suppressed.sort(sorter)

  return { ok: true, matches: pruned, suppressed, input }
}

/** 编译失败的正则不该让整个工具崩（规则写错是规则的问题） */
function safeTest(pattern: string, text: string): boolean {
  try {
    return new RegExp(pattern, 'i').test(text)
  } catch {
    return false
  }
}

function safeMatch(pattern: string, text: string): string | null {
  try {
    const m = text.match(new RegExp(pattern, 'i'))
    return m ? m[0] : null
  } catch {
    return null
  }
}

/* ---------- 2. 环境快照解析 ---------- */

export interface SnapshotField {
  key: string
  value: string
  /** 是否识别失败（值看起来像 "command not found" 之类） */
  missing: boolean
}

export interface Snapshot {
  fields: SnapshotField[]
  /** 按版本号判断的「已知风险」 */
  findings: SnapshotFinding[]
  parsed: boolean
}

export interface SnapshotFinding {
  severity: Severity
  message: string
  suggestion: string
}

/** 解析 `node=v22.11.0` 这种 key=value 行 */
export function parseSnapshot(raw: string): Snapshot {
  const text = raw.trim()
  const fields: SnapshotField[] = []

  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([a-zA-Z0-9_.-]+)\s*[=:]\s*(.*)$/)
    if (!m) continue
    const key = m[1]!.toLowerCase()
    const value = m[2]!.trim()
    const missing =
      /not found|not recognized|不是内部|无法将|command not found|'$|no such file|unknown/i.test(
        value,
      )
    fields.push({ key, value, missing })
  }

  const findings: SnapshotFinding[] = []

  const node = fields.find((f) => f.key === 'node')
  if (node) {
    if (node.missing) {
      findings.push({
        severity: 'blocking',
        message: 'Node 未安装或不在 PATH 里',
        suggestion: '装 Node 22+（建议用 nvm 或 winget install OpenJS.NodeJS.LTS），装完重开终端',
      })
    } else {
      const major = Number(node.value.replace(/^v/i, '').split('.')[0])
      if (Number.isFinite(major)) {
        if (major < 20) {
          findings.push({
            severity: 'blocking',
            message: `Node 版本过旧（${node.value}）`,
            suggestion: '本项目要求 Node >= 22；用 nvm install 22 && nvm use 22 升级',
          })
        } else if (major < 22) {
          findings.push({
            severity: 'warning',
            message: `Node ${node.value} 低于项目要求（>= 22）`,
            suggestion: '建议升级到 22 LTS，避免 engine 校验失败',
          })
        }
      }
    }
  }

  const pnpm = fields.find((f) => f.key === 'pnpm')
  if (pnpm?.missing) {
    findings.push({
      severity: 'warning',
      message: 'pnpm 未安装',
      suggestion: 'Node 22 自带 corepack：执行 `corepack enable pnpm` 即可',
    })
  }

  const git = fields.find((f) => f.key === 'git')
  if (git?.missing) {
    findings.push({
      severity: 'warning',
      message: 'git 未安装',
      suggestion: '装 Git：Windows `winget install Git.Git` / Debian `apt install git`',
    })
  }

  return { fields, findings, parsed: fields.length > 0 }
}

/* ---------- 3. 复现脚本生成 ---------- */

export interface SetupPlan {
  /** 按顺序执行的步骤 */
  steps: Array<{ title: string; commands: string[] }>
  /** 复现后必须能跑通的验证命令 */
  checks: string[]
}

/**
 * 根据快照生成「新机器环境复现」计划。
 * 目标不是列出所有可能的东西，而是**让新机器能跑起这个仓库**。
 */
export function buildSetupPlan(snapshot: Snapshot): SetupPlan {
  const steps: SetupPlan['steps'] = []

  const hasNode = snapshot.fields.some(
    (f) => f.key === 'node' && !f.missing,
  )
  const nodeMajor = (() => {
    const f = snapshot.fields.find((x) => x.key === 'node' && !x.missing)
    if (!f) return null
    const n = Number(f.value.replace(/^v/i, '').split('.')[0])
    return Number.isFinite(n) ? n : null
  })()

  if (!hasNode || (nodeMajor !== null && nodeMajor < 22)) {
    steps.push({
      title: '安装 Node 22 LTS',
      commands: [
        '# Linux/mac（推荐 nvm）',
        'curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash',
        'nvm install 22 && nvm use 22',
        '# Windows',
        'winget install OpenJS.NodeJS.LTS',
      ],
    })
  }

  steps.push({
    title: '启用 pnpm（Node 22 自带 corepack）',
    commands: ['corepack enable pnpm', 'pnpm -v'],
  })

  steps.push({
    title: '获取代码',
    commands: ['git clone <你的仓库地址> software_collection', 'cd software_collection'],
  })

  steps.push({
    title: '安装依赖',
    commands: [
      'pnpm install',
      '# 若 esbuild 的 postinstall 在受限环境报 EPERM：',
      '# pnpm install --ignore-scripts（详见诊断规则 esbuild-eperm）',
    ],
  })

  const checks = [
    'node -v   # 期望 v22+',
    'pnpm -v   # 期望 12+',
    'pnpm install   # 依赖装完无报错',
  ]

  return { steps, checks }
}

/**
 * 项目专属步骤（SNAPSHOT-1）。
 *
 * 之前把本仓库的构建/部署流水线（@sc/hub、build-site.mjs、deploy-site.sh、
 * wrangler）直接塞进「通用复现脚本」——那是这个仓库的私有流水线，
 * 对别人的项目毫无意义，也很容易被误当成"环境复现"。
 * 现在拆开：这张表只在用户填了仓库地址之后才展示。
 */
export function buildProjectPlan(repoUrl: string): SetupPlan {
  const repo = repoUrl.trim() || '<你的仓库地址>'
  return {
    steps: [
      {
        title: '构建与部署（本仓库专属）',
        commands: [
          `cd ${repo}`,
          'pnpm --filter @sc/hub build',
          'pnpm -r --filter "./tools/*" build',
          'node scripts/build-site.mjs',
          '# 或：npx wrangler pages deploy site --project-name=软件集',
        ],
      },
    ],
    checks: [
      'pnpm check        # 交付物自检应全绿',
      'pnpm test:all     # 全部单测应全绿',
    ],
  }
}

/* ---------- 4. 导出 ---------- */

export interface DiagnoseExport {
  input: string
  matches: Array<{
    id: string
    title: string
    severity: Severity
    cause: string
    fixes: string[]
    verify?: string
  }>
}

export function toMarkdown(result: DiagnoseResult): string {
  const lines: string[] = []
  lines.push('# 环境体检报告')
  lines.push('')
  lines.push(`- 诊断时间：${new Date().toISOString()}`)
  lines.push(`- 输入长度：${result.input.length} 字符 / ${result.input.lines} 行`)
  lines.push(`- 命中规则：${result.matches.length} 条`)
  if ((result.suppressed ?? []).length > 0) {
    lines.push(`- 被折叠：${(result.suppressed ?? []).length} 条（见文末「已折叠的规则」）`)
  }
  lines.push('')

  if (result.matches.length === 0) {
    lines.push('## 没有匹配到已知规则')
    lines.push('')
    lines.push('建议：把报错里**最关键的 1–2 行**（含错误码/关键字）单独贴出来再试；')
    lines.push('或检查是不是拼写/路径问题。')
    lines.push('')
  } else {
    result.matches.forEach((m, i) => {
      lines.push(`## ${i + 1}. ${m.rule.title}  \`[${m.rule.severity}]\`  \`${m.rule.id}\``)
      lines.push('')
      lines.push(`**命中片段**：\`${m.hits.join('` / `')}\``)
      lines.push('')
      lines.push('**根因**')
      lines.push('')
      lines.push(m.rule.cause)
      lines.push('')
      lines.push('**怎么修**')
      lines.push('')
      m.rule.fixes.forEach((f) => lines.push(`- ${f}`))
      lines.push('')
      if (m.rule.verify) {
        // REPORT-1：verify 是中文散文 + 行内代码，不是可执行 shell。
        // 之前用 ```bash 围栏，复制出来直接跑会报语法错误 → 改 ```text。
        lines.push('**怎么确认修好了**')
        lines.push('')
        lines.push(`\`\`\`text\n${m.rule.verify}\n\`\`\``)
        lines.push('')
      }
      if (m.rule.note) {
        lines.push(`> 判断依据：${m.rule.note}`)
        lines.push('')
      }
    })
  }

  // SUPERSEDE-1：被折叠的规则不再静默消失，报告里列出
  const suppressed = result.suppressed ?? []
  if (suppressed.length > 0) {
    lines.push('## 已折叠的规则（被更具体的规则覆盖）')
    lines.push('')
    for (const s of suppressed) {
      lines.push(
        `- \`${s.rule.id}\`（${s.rule.title}）← 被 ${(s.suppressedBy ?? []).map((x) => `\`${x}\``).join('、')} 折叠`,
      )
    }
    lines.push('')
  }

  return lines.join('\n')
}