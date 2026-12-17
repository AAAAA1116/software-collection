/* ============================================================
   环境体检 · 核心逻辑测试

   重点验证两件事：
   1. 规则能被真实报错文本命中（用真实踩坑的原文，不是编的）
   2. 匹配不到时不瞎猜
   ============================================================ */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  diagnose,
  parseSnapshot,
  buildSetupPlan,
  toMarkdown,
} from './core.ts'
import { RULES } from './rules.ts'

describe('规则库健康度', () => {
  test('每条规则都有根因、修复步骤、严重度', () => {
    for (const r of RULES) {
      assert.ok(r.id, 'id 不能为空')
      assert.ok(r.title, `${r.id} 缺 title`)
      assert.ok(r.cause.length > 10, `${r.id} 的 cause 太短，疑似敷衍`)
      assert.ok(r.fixes.length > 0, `${r.id} 缺 fixes`)
      assert.ok(r.patterns.length > 0, `${r.id} 缺 patterns`)
      assert.ok(['blocking', 'warning', 'info'].includes(r.severity), `${r.id} severity 非法`)
    }
  })

  test('规则 id 唯一', () => {
    const ids = RULES.map((r) => r.id)
    assert.equal(new Set(ids).size, ids.length)
  })

  test('所有正则都能编译（不能有写坏的规则）', () => {
    for (const r of RULES) {
      for (const p of r.patterns) {
        assert.doesNotThrow(() => new RegExp(p), `${r.id} 的正则写坏了：${p}`)
      }
    }
  })

  test('supersedes 引用的 id 都真实存在', () => {
    const ids = new Set(RULES.map((r) => r.id))
    for (const r of RULES) {
      for (const s of r.supersedes ?? []) {
        assert.ok(ids.has(s), `${r.id} supersedes 了不存在的 ${s}`)
      }
    }
  })
})

describe('诊断：真实踩坑原文', () => {
  test('esbuild EPERM', () => {
    const r = diagnose(
      `Error: spawnSync C:\\Program Files\\nodejs\\node.exe EPERM
    at Object.spawnSync (node:child_process:1120:20)`,
    )
    assert.equal(r.ok, true)
    assert.ok(r.matches.some((m) => m.rule.id === 'esbuild-eperm'))
  })

  test('pnpm 跳过构建脚本', () => {
    const r = diagnose(`Error: ERR_PNPM_IGNORED_BUILDS
  × installing dependencies
  ╰─▶ Ignored build scripts: esbuild@0.25.12`)
    assert.ok(r.matches.some((m) => m.rule.id === 'pnpm-ignored-builds'))
  })

  test('pino-pretty 缺失（真实原文）', () => {
    const r = diagnose(
      `Error: unable to determine transport target for "pino-pretty"`,
    )
    assert.ok(r.matches.some((m) => m.rule.id === 'pino-pretty-missing'))
  })

  test('模块找不到', () => {
    const r = diagnose(`Error: Cannot find module 'fastify'`)
    assert.ok(r.matches.some((m) => m.rule.id === 'module-not-found'))
  })

  test('端口占用', () => {
    const r = diagnose(`Error: listen EADDRINUSE: address already in use :::5173`)
    assert.ok(r.matches.some((m) => m.rule.id === 'port-in-use'))
  })

  test('OOM（exit 137）', () => {
    const r = diagnose(`npm ERR! code 137
FORCE: process exited with exit code 137`)
    assert.ok(r.matches.some((m) => m.rule.id === 'oom'))
  })

  test('nginx 权限 700（真实原文）', () => {
    const r = diagnose(
      `2026/12/17 17:06:29 [crit] stat() "/var/www/software-collection/tools/ddl-board/" failed (13: Permission denied)`,
    )
    assert.ok(r.matches.some((m) => m.rule.id === 'nginx-permission-403'))
  })

  test('SSH 私钥权限', () => {
    const r = diagnose(
      `WARNING: UNPROTECTED PRIVATE KEY FILE!
Permissions 0644 for '/home/user/.ssh/id.pem' are too open.`,
    )
    assert.ok(r.matches.some((m) => m.rule.id === 'ssh-key-permissions'))
  })

  test('SSL 证书失败', () => {
    const r = diagnose(`Error: unable to verify the first certificate`)
    assert.ok(r.matches.some((m) => m.rule.id === 'ssl-cert'))
  })

  test('网络请求失败', () => {
    const r = diagnose(`Error: connect ETIMEDOUT 1.2.3.4:443`)
    assert.ok(r.matches.some((m) => m.rule.id === 'network-fail'))
  })

  test('TypeScript 找不到模块', () => {
    const r = diagnose(
      `src/App.tsx(2,54): error TS2307: Cannot find module '@sc/ui' or its corresponding type declarations.`,
    )
    assert.ok(r.matches.some((m) => m.rule.id === 'ts-module-type'))
  })

  test('ChunkLoadError', () => {
    const r = diagnose(`Error: ChunkLoadError: Loading chunk 123 failed.`)
    assert.ok(r.matches.some((m) => m.rule.id === 'chunk-load-error'))
  })

  test('子路径 404（base 没配）', () => {
    const r = diagnose(`Uncaught SyntaxError: Unexpected token '<'`)
    assert.ok(r.matches.some((m) => m.rule.id === 'deploy-404-base'))
  })
})

describe('诊断：排序与去重', () => {
  test('阻塞级排在警告级之前', () => {
    const r = diagnose(`EADDRINUSE and also some warning about EACCES`)
    const first = r.matches[0]
    assert.ok(first)
    assert.equal(first.rule.severity, 'blocking')
  })

  test('被 supersedes 的泛规则不会重复出现', () => {
    // pino-pretty 缺失同时也会命中 module-not-found？
    // 触发 supersedes：pino-pretty-missing supersedes module-not-found
    const r = diagnose(`unable to determine transport target for "pino-pretty"`)
    assert.ok(r.matches.some((m) => m.rule.id === 'pino-pretty-missing'))
    assert.ok(
      !r.matches.some((m) => m.rule.id === 'module-not-found'),
      '被更具体规则覆盖的泛规则不该重复出现',
    )
  })

  test('多条规则可以同时命中', () => {
    const r = diagnose(`
      Error: listen EADDRINUSE :::3000
      Error: connect ECONNREFUSED 127.0.0.1:7890
    `)
    assert.ok(r.matches.length >= 2, '一个日志里有多个问题应能都识别')
  })
})

describe('诊断：边界与错误', () => {
  test('空输入返回 ok:false', () => {
    const r = diagnose('   ')
    assert.equal(r.ok, false)
    assert.equal(r.matches.length, 0)
  })

  test('匹配不到不瞎猜', () => {
    const r = diagnose('今天天气不错，一切正常')
    assert.equal(r.ok, true)
    assert.equal(r.matches.length, 0, '不该强行匹配')
  })

  test('超长输入不会崩', () => {
    const r = diagnose('x'.repeat(100_000))
    assert.equal(r.ok, true)
  })

  test('中文报错也能匹配（Windows）', () => {
    const r = diagnose('“pnpm”不是内部或外部命令，也不是可运行的程序')
    assert.ok(r.matches.some((m) => m.rule.id === 'windows-cmd-not-found'))
  })
})

describe('环境快照解析', () => {
  test('解析 key=value 行', () => {
    const s = parseSnapshot(`node=v22.11.0
npm=10.9.0
pnpm=12.3.4
git=git version 2.52.0`)
    assert.equal(s.parsed, true)
    assert.equal(s.fields.find((f) => f.key === 'node')?.value, 'v22.11.0')
    assert.equal(s.fields.length, 4)
  })

  test('识别未安装（not found）', () => {
    const s = parseSnapshot(`node=v22.11.0
pnpm=not found`)
    const pnpm = s.fields.find((f) => f.key === 'pnpm')
    assert.equal(pnpm?.missing, true)
  })

  test('Node 版本过低 → blocking 提示', () => {
    const s = parseSnapshot(`node=v16.20.0`)
    assert.ok(s.findings.some((f) => f.severity === 'blocking' && /过旧/.test(f.message)))
  })

  test('Node 20 → warning（低于 22 要求）', () => {
    const s = parseSnapshot(`node=v20.11.0`)
    assert.ok(s.findings.some((f) => f.severity === 'warning'))
  })

  test('Node 22 → 无版本告警', () => {
    const s = parseSnapshot(`node=v22.11.0\npnpm=12.3.4\ngit=git version 2.52.0`)
    assert.equal(s.findings.length, 0)
  })

  test('pnpm 缺失 → 提示 corepack', () => {
    const s = parseSnapshot(`pnpm=not found`)
    assert.ok(s.findings.some((f) => /corepack/.test(f.suggestion)))
  })

  test('无法解析的文本 → parsed:false', () => {
    const s = parseSnapshot('随便一段文字')
    assert.equal(s.parsed, false)
    assert.equal(s.fields.length, 0)
  })
})

describe('复现脚本生成', () => {
  const healthy = parseSnapshot(`node=v22.11.0\npnpm=12.3.4\ngit=git version 2.52.0`)

  test('健康环境：不含「安装 Node」步骤', () => {
    const plan = buildSetupPlan(healthy)
    assert.ok(!plan.steps.some((s) => /安装 Node/.test(s.title)))
  })

  test('缺 Node：包含安装步骤', () => {
    const plan = buildSetupPlan(parseSnapshot(`node=not found`))
    assert.ok(plan.steps.some((s) => /安装 Node/.test(s.title)))
  })

  test('Node 20：也包含升级步骤', () => {
    const plan = buildSetupPlan(parseSnapshot(`node=v20.11.0`))
    assert.ok(plan.steps.some((s) => /安装 Node/.test(s.title)))
  })

  test('总是包含装依赖 / 启动 / 验证', () => {
    const plan = buildSetupPlan(healthy)
    assert.ok(plan.steps.some((s) => /依赖/.test(s.title)))
    assert.ok(plan.checks.length >= 3)
    assert.ok(plan.checks.some((c) => /pnpm check/.test(c)))
  })
})

describe('报告导出', () => {
  test('markdown 包含根因和修复', () => {
    const r = diagnose(`EADDRINUSE: address already in use :::5173`)
    const md = toMarkdown(r)
    assert.match(md, /# 环境体检报告/)
    assert.match(md, /根因/)
    assert.match(md, /怎么修/)
    assert.match(md, /怎么确认修好了/)
  })

  test('无匹配时有明确说明，不编造', () => {
    const r = diagnose('完全无关的内容')
    const md = toMarkdown(r)
    assert.match(md, /没有匹配到已知规则/)
  })
})
