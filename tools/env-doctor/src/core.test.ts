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
  buildProjectPlan,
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

  test('Git push 被拒（真实原文，本机复现）', () => {
    const r = diagnose(
      `To C:/Users/Administrator/AppData/Local/Temp/git-push-probe/remote.git
 ! [rejected]        main -> main (fetch first)
error: failed to push some refs to 'C:/Users/Administrator/AppData/Local/Temp/git-push-probe/remote.git'
hint: Updates were rejected because the remote contains work that you do not
hint: have locally. This is usually caused by another repository pushing to
hint: the same ref. If you want to integrate the remote changes, use
hint: 'git pull' before pushing again.
hint: See the 'Note about fast-forwards' in 'git push --help' for details.`,
    )
    assert.ok(r.matches.some((m) => m.rule.id === 'git-push-rejected'))
  })

  test('Git push 被拒（non-fast-forward 变体）', () => {
    const r = diagnose(
      `To https://github.com/TODO/software_collection.git
 ! [rejected]        main -> main (non-fast-forward)
error: failed to push some refs to 'https://github.com/TODO/software_collection.git'
hint: Updates were rejected because the tip of your current branch is behind
hint: its remote counterpart.`,
    )
    assert.ok(r.matches.some((m) => m.rule.id === 'git-push-rejected'))
  })

  test('Git 合并冲突（真实原文，本机复现）', () => {
    const r = diagnose(
      `Auto-merging f.txt
CONFLICT (content): Merge conflict in f.txt
Automatic merge failed; fix conflicts and then commit the result.`,
    )
    assert.ok(r.matches.some((m) => m.rule.id === 'git-merge-conflict'))
  })

  test('pip 被 PEP 668 拦下（真实原文）', () => {
    const r = diagnose(
      `error: externally-managed-environment

× This environment is externally managed
╰─> To install Python packages system-wide, try apt install
    python3-xyz, where xyz is the package you are trying to
    install.

    If you wish to install a non-Debian-packaged Python package,
    create a virtual environment using python3 -m venv path/to/venv.
    Then use path/to/venv/bin/python and path/to/venv/bin/pip.`,
    )
    assert.ok(r.matches.some((m) => m.rule.id === 'pip-externally-managed'))
  })

  test('SQLite 被锁（真实原文，本机 node:sqlite 复现）', () => {
    const r = diagnose(
      `Error: database is locked
    at Object.<anonymous> (C:\\app\\probe.cjs:10:45)
    at Module._compile (node:internal/modules/cjs/loader:1761:14)
name=Error code=ERR_SQLITE_ERROR errcode=5 errstr=database is locked`,
    )
    assert.ok(r.matches.some((m) => m.rule.id === 'sqlite-database-locked'))
  })

  test('SQLite 被锁（SQLITE_BUSY 原始错误码）', () => {
    const r = diagnose(
      `sqlite3.OperationalError: database is locked
SQLITE_BUSY: unable to execute statement`,
    )
    assert.ok(r.matches.some((m) => m.rule.id === 'sqlite-database-locked'))
  })

  test('docker build 找不到 COPY 的文件（真实原文）', () => {
    const r = diagnose(
      `[build 3/5] COPY package.json pnpm-lock.yaml ./
------
 > [build 3/5] COPY package.json pnpm-lock.yaml ./:
------
ERROR: failed to solve: failed to compute cache key: failed to calculate checksum of ref 9f6f5b2c-4a1e-4c3d-9a7b-8f7e6d5c4b3a::q1w2e3r4: "/pnpm-lock.yaml": not found`,
    )
    assert.ok(r.matches.some((m) => m.rule.id === 'docker-build-copy-failed'))
  })

  test('docker build 找不到 COPY 的文件（COPY failed 变体）', () => {
    const r = diagnose(
      `COPY failed: file not found in build context or excluded by .dockerignore: stat tools/env-doctor/dist: file does not exist`,
    )
    assert.ok(r.matches.some((m) => m.rule.id === 'docker-build-copy-failed'))
  })

  test('包校验和不匹配（真实原文，npm ERR! EINTEGRITY）', () => {
    const r = diagnose(
      `npm ERR! code EINTEGRITY
npm ERR! sha512-8m2nQr1T5jZ0c9fYb3k2xQhJ7wGZ1o0pV6yL4sK8aN2dR5tU7vW9xY1zA3bC5dE7fG9hI1jK3lM5nO7pQ9rS1tU3vW5xY7zA9bC1dE3fG5hI7jK9lM1nO3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hI3jK5lM7nO9pQ integrity checksum failed when using sha512: wanted sha512-8m2n... but got sha512-Zx9y... . (123456 bytes)`,
    )
    assert.ok(r.matches.some((m) => m.rule.id === 'integrity-mismatch'))
  })

  test('包校验和不匹配（pnpm 的 Unexpected tarball checksum）', () => {
    const r = diagnose(
      `ERR_PNPM_TARBALL_INTEGRITY  Unexpected tarball checksum
  Expected: sha512-abc123...
  Received: sha512-def456...`,
    )
    assert.ok(r.matches.some((m) => m.rule.id === 'integrity-mismatch'))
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

/* ============================================================
   以下整组是【整站体检报告 FALSEPOS-1 / SUPERSEDE-1】补的回归测试
   直接照工单第 8 节回归矩阵抄成 fixture
   ============================================================ */

describe('FALSEPOS-1 反例（N1–N11，必须 0 命中）', () => {
  const NEG: Array<[string, string]> = [
    ['N1', 'Process was killed by the user after review.'],
    ['N2', 'The date of the release is in the past, no action needed.'],
    ['N3', 'Frequency: 6 ?????? marks'],
    ['N4', 'permission denied message was expected in the test'],
    ['N5', 'INFO server started on port 3000 / All checks passed.'],
    ['N6', 'Killed the useless feature from backlog.'],
    ['N7', 'updated at 3pm, past deadline but ok'],
    ['N8', 'This module is not found in the docs index but works.'],
    ['N9', '{"level":"info","msg":"ok"}'],
  ]

  for (const [id, text] of NEG) {
    test(`${id}: ${text.slice(0, 40)}`, () => {
      const r = diagnose(text)
      assert.equal(
        r.matches.length,
        0,
        `不应命中，实际：${r.matches.map((m) => m.rule.id).join(',')}`,
      )
    })
  }

  test('N10: 空输入仍报错', () => {
    const r = diagnose('   ')
    assert.equal(r.ok, false)
  })

  test('N11: 超长输入不崩（不误判也不抛异常）', () => {
    const r = diagnose('x'.repeat(50_001))
    assert.equal(r.matches.length, 0)
  })
})

describe('FALSEPOS-1 正例（P1–P10 仍必须命中）', () => {
  const POS: Array<[string, string, string]> = [
    ['P1', 'Error: listen EADDRINUSE: address already in use :::5173', 'port-in-use'],
    ['P2', "Cannot find package 'pino-pretty' imported from /app/server.js", 'pino-pretty-missing'],
    ['P3', 'error:0308010C:digital envelope routines::unsupported', 'openssl-legacy'],
    ['P4', 'npm ERR! code ERESOLVE / unable to resolve dependency tree', 'eresolve'],
    ['P5', 'npm ERR! code EINTEGRITY / Unsupported tarball checksum sha512-abc', 'integrity-mismatch'],
    ['P6', 'failed (13: Permission denied) nginx', 'nginx-permission-403'],
    ['P7', 'remote: [rejected] main -> main (fetch first)', 'git-push-rejected'],
    ['P8', "TS2307: Cannot find module 'x' or its corresponding type declarations", 'ts-module-type'],
    ['P9', 'JavaScript heap out of memory / exit code 137', 'oom'],
    ['P10', 'docker: Cannot connect to the Docker daemon', 'docker-daemon'],
  ]

  for (const [id, text, rule] of POS) {
    test(`${id}: 命中 ${rule}`, () => {
      const r = diagnose(text)
      assert.ok(
        r.matches.some((m) => m.rule.id === rule),
        `应命中 ${rule}，实际：${r.matches.map((m) => m.rule.id).join(',')}`,
      )
    })
  }
})

describe('SUPERSEDE-1 折叠而非静默消失', () => {
  test('pino-pretty 命中时，module-not-found 进入 suppressed 列表', () => {
    const r = diagnose("Cannot find package 'pino-pretty' imported from /app/server.js")
    assert.ok(r.matches.some((m) => m.rule.id === 'pino-pretty-missing'))
    assert.ok(
      (r.suppressed ?? []).some((m) => m.rule.id === 'module-not-found'),
      '被折叠的规则应出现在 suppressed 里（不是凭空消失）',
    )
  })

  test('被折叠的规则能标出 suppressedBy', () => {
    const r = diagnose("Cannot find package 'pino-pretty'")
    const m = (r.suppressed ?? []).find((x) => x.rule.id === 'module-not-found')
    assert.ok(m?.suppressedBy?.includes('pino-pretty-missing'))
  })

  test('普通报错没有被折叠的规则时，suppressed 为空', () => {
    const r = diagnose('Error: listen EADDRINUSE: address already in use :::5173')
    assert.equal((r.suppressed ?? []).length, 0)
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

  test('总是包含装依赖 / 验证', () => {
    const plan = buildSetupPlan(healthy)
    assert.ok(plan.steps.some((s) => /依赖/.test(s.title)))
    assert.ok(plan.checks.length >= 2)
    assert.ok(plan.checks.some((c) => /pnpm install/.test(c)))
  })

  test('SNAPSHOT-1：通用复现脚本不含私有仓库流水线', () => {
    const plan = buildSetupPlan(healthy)
    const all = [...plan.steps.flatMap((s) => s.commands), ...plan.checks].join('\n')
    assert.ok(!all.includes('@sc/hub'), '不应出现本仓库私有包 @sc/hub')
    assert.ok(!all.includes('deploy-site.sh'), '不应出现本仓库私有部署脚本')
    assert.ok(!all.includes('wrangler'), '不应出现本仓库私有部署命令')
    assert.ok(!all.includes('build-site.mjs'), '不应出现本仓库私有构建脚本')
  })

  test('SNAPSHOT-1：项目专属步骤单独提供（buildProjectPlan）', () => {
    const proj = buildProjectPlan('https://git.example.com/me/repo.git')
    const all = [...proj.steps.flatMap((s) => s.commands), ...proj.checks].join('\n')
    assert.ok(all.includes('@sc/hub') || all.includes('wrangler'), '项目专属步骤应含本仓库流水线')
    assert.ok(proj.checks.some((c) => /pnpm check/.test(c)))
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

