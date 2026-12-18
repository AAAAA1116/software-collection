/* ============================================================
   日志分拣 · 核心测试

   重点验证：
   1. 时间 / 级别解析（多种格式）
   2. 归一化（顺序、占位符、截断）
   3. 分组统计
   4. 突增检测（前后半段对比）
   5. 性能：几万行不超时
   ============================================================ */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseTimestamp,
  parseLevel,
  normalizeLine,
  triage,
  formatTs,
  toMarkdown,
} from './core.ts'

describe('时间解析', () => {
  test('ISO 8601', () => {
    const ts = parseTimestamp('2026-12-18T10:20:30.123 ERROR something')
    assert.ok(ts !== null)
    const d = new Date(ts!)
    assert.equal(d.getFullYear(), 2026)
    assert.equal(d.getMonth(), 11)
    assert.equal(d.getDate(), 18)
    assert.equal(d.getHours(), 10)
    assert.equal(d.getMinutes(), 20)
    assert.equal(d.getSeconds(), 30)
    assert.equal(d.getMilliseconds(), 123)
  })

  test('ISO 用空格分隔', () => {
    const ts = parseTimestamp('2026-12-18 10:20:30 INFO started')
    assert.ok(ts !== null)
    assert.equal(new Date(ts!).getHours(), 10)
  })

  test('nginx 格式：18/Dec/2026:10:20:30 +0800', () => {
    const ts = parseTimestamp('127.0.0.1 - - [18/Dec/2026:10:20:30 +0800] "GET / HTTP/1.1" 200')
    assert.ok(ts !== null)
    const d = new Date(ts!)
    assert.equal(d.getFullYear(), 2026)
    assert.equal(d.getMonth(), 11)
    assert.equal(d.getDate(), 18)
  })

  test('斜杠格式 2026/12/18 10:20:30', () => {
    const ts = parseTimestamp('2026/12/18 10:20:30 x')
    assert.ok(ts !== null)
    assert.equal(new Date(ts!).getMonth(), 11)
  })

  test('没有时间戳 → null（不瞎猜）', () => {
    assert.equal(parseTimestamp('ERROR something broke'), null)
  })

  test('非法日期被拒绝', () => {
    // 2 月 30 日
    assert.equal(parseTimestamp('2026-02-30T10:00:00 x'), null)
  })
})

describe('级别解析', () => {
  test('ERROR / FATAL / CRITICAL', () => {
    assert.equal(parseLevel('ERROR: boom'), 'error')
    assert.equal(parseLevel('FATAL: dead'), 'error')
    assert.equal(parseLevel('[CRITICAL] x'), 'error')
  })

  test('WARN / WARNING', () => {
    assert.equal(parseLevel('WARN slow query'), 'warn')
    assert.equal(parseLevel('WARNING: deprecated'), 'warn')
  })

  test('INFO / DEBUG', () => {
    assert.equal(parseLevel('INFO started'), 'info')
    assert.equal(parseLevel('DEBUG ctx'), 'debug')
  })

  test('JSON 日志的 level 字段', () => {
    assert.equal(parseLevel('{"level":"error","msg":"x"}'), 'error')
    assert.equal(parseLevel('{"level":"warn","msg":"x"}'), 'warn')
  })

  test('logfmt 风格 level=error', () => {
    assert.equal(parseLevel('ts=1 level=error msg=boom'), 'error')
  })

  test('判断不出 → unknown（不瞎猜）', () => {
    assert.equal(parseLevel('some plain text'), 'unknown')
  })
})

describe('归一化', () => {
  test('数字 → <N>', () => {
    assert.equal(normalizeLine('retry 3 times in 500 ms'), 'retry <N> times in <N> ms')
  })

  test('UUID → <UUID>', () => {
    const s = normalizeLine('req 550e8400-e29b-41d4-a716-446655440000 failed')
    assert.ok(s.includes('<UUID>'))
    assert.ok(!s.includes('550e8400'))
  })

  test('IP → <IP>', () => {
    const s = normalizeLine('client 192.168.1.5:8080 refused')
    assert.ok(s.includes('<IP>'))
    assert.ok(!s.includes('192.168.1.5'))
  })

  test('长十六进制 → <HEX>', () => {
    const s = normalizeLine('hash deadbeefdeadbeefdeadbeef deadbeefdeadbeefdeadbeef')
    assert.ok(s.includes('<HEX>'))
  })

  test('时间戳先被替换，不会被数字替换拆碎', () => {
    // 关键顺序：如果先替换数字，2026 会变成 <N>，时间戳模式就毁了
    const s = normalizeLine('2026-12-18T10:20:30.123 ERROR boom')
    assert.ok(s.includes('<TS>'), `实际: ${s}`)
    assert.ok(!s.includes('<N>-<N>-<N>'))
  })

  test('同样结构但数字不同的两行 → 同一个模式', () => {
    const a = normalizeLine('2026-12-18T10:20:30 ERROR timeout after 30s')
    const b = normalizeLine('2026-12-18T10:20:31 ERROR timeout after 45s')
    assert.equal(a, b)
  })

  test('引号里短字符串保留（错误信息主体）', () => {
    const s = normalizeLine('ERROR "connection refused" on port 5432')
    assert.ok(s.includes('"connection refused"'))
  })

  test('超长模式被截断', () => {
    const long = 'x'.repeat(500)
    const s = normalizeLine(long)
    assert.ok(s.length <= 241, `长度 ${s.length}`)
  })
})

describe('分组统计', () => {
  const logs = [
    '2026-12-18T10:00:01 ERROR timeout after 30s',
    '2026-12-18T10:00:02 ERROR timeout after 31s',
    '2026-12-18T10:00:03 INFO started',
    '2026-12-18T10:00:04 ERROR timeout after 32s',
    '2026-12-18T10:00:05 INFO started',
  ].join('\n')

  test('相同模式合并成一个组', () => {
    const r = triage(logs)
    // 期望 2 个模式：timeout 和 started
    assert.equal(r.groups.length, 2)
    const timeout = r.groups.find((g) => /timeout after/.test(g.pattern))!
    assert.ok(timeout)
    assert.equal(timeout.count, 3)
  })

  test('error 级排在前面', () => {
    const r = triage(logs)
    assert.equal(r.groups[0]!.level, 'error')
  })

  test('时间范围正确', () => {
    const r = triage(logs)
    assert.ok(r.firstTs !== null && r.lastTs !== null)
    assert.ok(r.lastTs! > r.firstTs!)
  })

  test('级别分布统计', () => {
    const r = triage(logs)
    assert.equal(r.levelCounts.error, 3)
    assert.equal(r.levelCounts.info, 2)
  })

  test('样例最多保留 3 条且带行号', () => {
    const r = triage(logs)
    const timeout = r.groups.find((g) => /timeout after/.test(g.pattern))!
    assert.equal(timeout.samples.length, 3)
    assert.equal(timeout.sampleLineNos.length, 3)
  })

  test('空行被跳过并计数', () => {
    const r = triage('ERROR a\n\n\nINFO b')
    assert.equal(r.skippedLines, 2)
    assert.equal(r.parsedLines, 2)
  })
})

describe('突增检测', () => {
  test('后半段大量重复的模式被标为 spike', () => {
    // 前半段只有 1 条 ERROR timeout，后半段 8 条同样的 ERROR timeout
    const lines: string[] = []
    for (let i = 0; i < 10; i++) {
      lines.push(`2026-12-18T10:00:${String(i).padStart(2, '0')} INFO healthy`)
    }
    lines.push('2026-12-18T10:01:00 ERROR timeout after 30s')
    for (let i = 0; i < 8; i++) {
      lines.push(`2026-12-18T10:02:${String(i).padStart(2, '0')} ERROR timeout after 30s`)
    }
    const r = triage(lines.join('\n'))
    const timeout = r.groups.find((g) => /timeout after/.test(g.pattern))!
    assert.ok(timeout, '应找到 timeout 模式')
    assert.equal(timeout.spike, true, `应标为突增，实际 firstHalf=${timeout.firstHalfShare}, secondHalf=${timeout.secondHalfShare}`)
  })

  test('全程均匀出现的模式不算突增', () => {
    const lines: string[] = []
    for (let i = 0; i < 20; i++) {
      const min = String(Math.floor(i / 2)).padStart(2, '0')
      lines.push(`2026-12-18T10:${min}:${String(i % 2).padStart(2, '0')} ERROR boom`)
    }
    const r = triage(lines.join('\n'))
    const boom = r.groups.find((g) => /boom/.test(g.pattern))!
    assert.equal(boom.spike, false)
  })

  test('没有时间戳 → 不做突增检测（不瞎猜）', () => {
    const r = triage('ERROR a\nERROR a\nERROR a')
    assert.equal(r.groups[0]!.spike, false)
  })

  test('关了检测开关就不标 spike', () => {
    const lines: string[] = []
    for (let i = 0; i < 8; i++) lines.push(`2026-12-18T10:00:0${i} ERROR x`)
    for (let i = 0; i < 8; i++) lines.push(`2026-12-18T10:01:0${i} ERROR y`)
    const r = triage(lines.join('\n'), { detectSpikes: false })
    assert.ok(r.groups.every((g) => !g.spike))
  })
})

describe('性能', () => {
  test('2 万行能在合理时间内完成（< 2000ms）', () => {
    const lines: string[] = []
    for (let i = 0; i < 20_000; i++) {
      const kind = i % 5
      lines.push(
        `2026-12-18T10:${String(i % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')} ` +
          `${kind === 0 ? 'ERROR' : 'INFO'} request id=${i} took ${i % 500}ms ${kind === 0 ? 'timeout' : 'ok'}`,
      )
    }
    const started = performance.now()
    const r = triage(lines.join('\n'))
    const ms = performance.now() - started
    assert.ok(r.parsedLines === 20_000)
    assert.ok(ms < 2000, `耗时 ${ms.toFixed(0)}ms 太慢`)
  })

  test('超过 maxLines 时截断而不是卡死', () => {
    const lines = Array.from({ length: 1000 }, (_, i) => `ERROR line ${i}`)
    const r = triage(lines.join('\n'), { maxLines: 100 })
    assert.equal(r.parsedLines, 100)
  })
})

describe('错误路径与边界', () => {
  test('空输入', () => {
    const r = triage('   ')
    assert.equal(r.parsedLines, 0)
    assert.equal(r.groups.length, 0)
  })

  test('单行也能处理', () => {
    const r = triage('2026-12-18T10:00:00 ERROR boom')
    assert.equal(r.parsedLines, 1)
    assert.equal(r.groups.length, 1)
  })

  test('没有时间戳的日志也能分析', () => {
    const r = triage('ERROR a\nERROR a\nINFO b')
    assert.equal(r.timedLines, 0)
    assert.equal(r.groups.length, 2)
  })
})

describe('输出格式', () => {
  test('formatTs', () => {
    assert.equal(formatTs(null), '—')
    assert.match(formatTs(Date.now()), /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)
  })

  test('markdown 含关键信息', () => {
    const r = triage('2026-12-18T10:00:00 ERROR boom\n2026-12-18T10:00:01 ERROR boom')
    const md = toMarkdown(r)
    assert.match(md, /# 日志分拣报告/)
    assert.match(md, /总行数/)
    assert.match(md, /模式排行/)
  })
})
