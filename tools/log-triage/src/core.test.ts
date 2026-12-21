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
  parseTimestampInfo,
  parseLevel,
  normalizeLine,
  displayPattern,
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

  test('MERGE-1：归一化不截断（截断只发生在展示层）', () => {
    const long = 'x'.repeat(500)
    const s = normalizeLine(long)
    // 聚类 key 必须是完整模式：截断会让不同日志合并成同一模式
    assert.equal(s.length, 500, `归一化不应截断，实际长度 ${s.length}`)
    // 展示层才截断
    assert.ok(displayPattern(s).length <= 241)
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



/* ============================================================
   以下整组是【整站体检报告 / log-triage 工作单】补的回归测试
   TZ-1 / TRUNC-1 / MERGE-1 / MULTI-1 / FMT-1 / LVL-1
   ============================================================ */

describe('TZ-1 时区偏移解析', () => {
  test('+08:00 与 Z 混排：时间轴对齐到绝对时刻（跨度 2 秒而不是 8 小时）', () => {
    const logs = `2026-12-18T10:00:01+08:00 ERROR a
2026-12-18T02:00:02Z ERROR b
2026-12-18T10:00:03.123+08:00 ERROR c`
    const r = triage(logs)
    assert.equal(r.timedLines, 3)
    assert.ok(r.firstTs !== null && r.lastTs !== null)
    const spanSec = (r.lastTs! - r.firstTs!) / 1000
    assert.ok(spanSec > 1.9 && spanSec < 2.2, `跨度应约 2 秒，实际 ${spanSec}`)
  })

  test('识别出多种时区标记', () => {
    const logs = `2026-12-18T10:00:01+08:00 a
2026-12-18T02:00:02Z b`
    const r = triage(logs)
    assert.ok((r.tzOffsets ?? []).length >= 2)
  })

  test('带 Z 的时间解析成 UTC 绝对时刻', () => {
    const t = parseTimestamp('2026-12-18T02:00:02Z ERROR x')
    assert.equal(t, Date.UTC(2026, 11, 18, 2, 0, 2))
  })

  test('带 +08:00 的时间解析成 UTC 绝对时刻（减 8 小时）', () => {
    const t = parseTimestamp('2026-12-18T10:00:01+08:00 ERROR x')
    assert.equal(t, Date.UTC(2026, 11, 18, 2, 0, 1))
  })
})

describe('TRUNC-1 截断提示', () => {
  test('超 5 万行：返回 truncated 结构与正确数字', () => {
    const lines = Array.from({ length: 60000 }, (_, i) => `2026-12-18T10:00:00 INFO line ${i}`)
    const r = triage(lines.join('\n'))
    assert.ok(r.truncated, '应返回 truncated')
    assert.equal(r.truncated!.limit, 50000)
    assert.equal(r.truncated!.analysedLines, 50000)
    assert.equal(r.truncated!.droppedLines, 10000)
  })

  test('未超限时 truncated 为 null', () => {
    const r = triage('2026-12-18T10:00:00 INFO a')
    assert.equal(r.truncated, null)
  })

  test('tail:true 分析最后 N 行', () => {
    const lines = Array.from({ length: 10 }, (_, i) => `2026-12-18T10:00:0${i} INFO line${i}`)
    const r = triage(lines.join('\n'), { maxLines: 3, tail: true })
    assert.equal(r.truncated!.analysedLines, 3)
    // 最后三行是 line7/8/9
    assert.ok(r.groups.some((g) => g.pattern.includes('line9')))
  })

  test('报告里写出截断信息', () => {
    const lines = Array.from({ length: 100 }, (_, i) => `2026-12-18T10:00:00 INFO line ${i}`)
    const r = triage(lines.join('\n'), { maxLines: 10 })
    const md = toMarkdown(r)
    assert.match(md, /截断/)
  })
})

describe('MERGE-1 长模式不合并', () => {
  test('两条 320 字符仅尾部不同 → 2 个模式', () => {
    const pad = 'x'.repeat(300)
    const logs = `2026-12-18T10:00:01 INFO ${pad} TAIL_ONE
2026-12-18T10:00:02 INFO ${pad} TAIL_TWO`
    const r = triage(logs)
    assert.equal(r.groups.length, 2)
  })

  test('展示层被截断但 key 保留完整', () => {
    const pad = 'x'.repeat(300)
    const r = triage(`2026-12-18T10:00:01 INFO ${pad} END`)
    assert.ok(r.groups[0]!.pattern.length <= 241, '展示用模式应被截断')
    assert.ok((r.groups[0]!.fullPattern ?? '').length > 300, '完整模式应保留')
  })
})

describe('MULTI-1 多行记录装配', () => {
  test('Java 异常栈合并成 1 条记录', () => {
    const java = `2026-12-18T10:00:01 ERROR Failed to process request
java.lang.NullPointerException: x is null
    at com.example.Foo.bar(Foo.java:10)
    at com.example.Main.main(Main.java:5)`
    const r = triage(java)
    assert.equal(r.groups.length, 1, `模式数应 1，实际 ${r.groups.length}`)
    assert.equal(r.groups[0]!.level, 'error')
  })

  test('Python traceback 合并成 1 条记录', () => {
    const py = `2026-12-18T10:00:01 ERROR Request failed
Traceback (most recent call last):
  File "app.py", line 10, in <module>
    raise ValueError("bad")
ValueError: bad`
    const r = triage(py)
    assert.equal(r.groups.length, 1, `模式数应 1，实际 ${r.groups.length}`)
  })

  test('没有时间戳的独立日志不会被合并', () => {
    const r = triage('ERROR a\nERROR a\nINFO b')
    assert.equal(r.groups.length, 2)
  })

  test('recordCount 反映记录数', () => {
    const r = triage('2026-12-18T10:00:01 ERROR boom\n    at x.Y.z(Y.java:1)\n2026-12-18T10:00:02 INFO ok')
    assert.equal(r.recordCount, 2)
  })
})

describe('FMT-1 时间格式覆盖', () => {
  const NOW = new Date(2026, 11, 18, 12, 0, 0).getTime()

  test('RFC3164 syslog（无年份）能解析', () => {
    const t = parseTimestamp('Dec 18 10:00:01 web01 nginx[3312]: upstream timed out', NOW)
    assert.ok(t !== null)
    const d = new Date(t!)
    assert.equal(d.getMonth(), 11)
    assert.equal(d.getDate(), 18)
    assert.equal(d.getHours(), 10)
  })

  test('epoch 秒能解析', () => {
    const t = parseTimestamp('1702872001 ERROR timeout', NOW)
    assert.ok(t !== null)
    assert.equal(t, 1702872001 * 1000)
  })

  test('epoch 毫秒能解析', () => {
    const t = parseTimestamp('1702872001000 ERROR timeout', NOW)
    assert.equal(t, 1702872001000)
  })

  test('纯时间（无日期）能解析且标记 hasDate=false', () => {
    const info = parseTimestampInfo('10:00:01 ERROR x', NOW)
    assert.ok(info !== null)
    assert.equal(info!.hasDate, false)
  })

  test('glog 格式能解析', () => {
    const t = parseTimestamp('I1218 10:00:01.123456 something', NOW)
    assert.ok(t !== null)
    assert.equal(new Date(t!).getMonth(), 11)
  })

  test('完整 syslog 日志能聚类（3 行同一模式）', () => {
    const logs = `Dec 18 10:00:01 web01 nginx[3312]: upstream timed out
Dec 18 10:00:02 web01 nginx[3312]: upstream timed out
Dec 18 10:00:03 web01 nginx[3312]: upstream timed out`
    const r = triage(logs, { now: NOW })
    assert.equal(r.timedLines, 3)
    assert.equal(r.groups.length, 1)
  })
})

describe('LVL-1 级别识别增强', () => {
  test('HTTP 500 → error', () => {
    assert.equal(parseLevel('GET /api/foo 500 1234ms'), 'error')
  })

  test('HTTP 404 → warn', () => {
    assert.equal(parseLevel('GET /api/foo 404 12ms'), 'warn')
  })

  test('syslog 优先级 <3> → error', () => {
    assert.equal(parseLevel('<3>Dec 18 10:00:01 x'), 'error')
  })

  test('panic → error', () => {
    assert.equal(parseLevel('panic: runtime error'), 'error')
  })

  test('中文「错误」→ error', () => {
    assert.equal(parseLevel('数据加载错误'), 'error')
  })

  test('0 errors 反例不应判为 error', () => {
    assert.equal(parseLevel('0 errors found'), 'unknown')
  })

  test('no failures 反例', () => {
    assert.equal(parseLevel('no failures detected'), 'unknown')
  })
})

describe('真实反馈：组合 access log 的状态码判定', () => {
  // 2026-12-19 第 1 次真实使用（自己的服务器 nginx access log，441 行）抓到两个问题：
  // ① 旧兜底 `\s(4\d\d)\b` 不区分状态码和**响应字节数**——`" 201 402` 的 402 是字节，
  //    会被当成 4xx 判 warn（本批样本字节恰好都是 1xx/6xx/10xx，侥幸没炸，但迟早会）；
  // ② 正常 200/301/304 行从没被识别过 → 全进 unknown（真实日志里 282 个）。
  // 另外迭代修复时还暴露 ③：URL 里的 info/error 单词会劫持裸关键字规则
  //    （`GET /info.php" 404` 被判 info）→ 组合状态码必须排在裸关键字之前。
  const line = (status: string, bytes: string) =>
    `200.82.212.12 - - [19/Dec/2026:00:01:15 +0800] "POST /tools/api-mock-studio/api/routes HTTP/1.1" ${status} ${bytes} "-" "node"`

  test('201 后跟 402（字节数）→ info，不是 warn', () => {
    assert.equal(parseLevel(line('201', '402')), 'info')
  })

  test('200 → info（不再是 unknown）', () => {
    assert.equal(parseLevel(line('200', '689')), 'info')
  })

  test('304 后跟 0 字节 → info', () => {
    assert.equal(parseLevel(line('304', '0')), 'info')
  })

  test('真 404 → warn', () => {
    assert.equal(parseLevel(line('404', '1027')), 'warn')
  })

  test('真 502 → error', () => {
    assert.equal(parseLevel(line('502', '552')), 'error')
  })

  test('显式 level 字段优先于组合状态码', () => {
    assert.equal(
      parseLevel('{"level":"error","ts":"..."} 10.0.0.1 - - [19/Dec/2026:00:01:15 +0800] "GET / HTTP/1.1" 200 689'),
      'error',
    )
  })

  test('不带 HTTP/x.x 的行仍走通用兜底（不受影响）', () => {
    assert.equal(parseLevel('GET /api/foo 404 12ms'), 'warn')
    assert.equal(parseLevel('status=503 upstream'), 'error')
  })

  test('URL 含 info 的 404 → warn（状态码优先于 URL 关键词）', () => {
    assert.equal(
      parseLevel('129.213.151.234 - - [19/Dec/2026:08:15:53 +0800] "GET /info.php HTTP/1.1" 404 689 "-" "Mozilla/5.0 (compatible; research-scan/1.0)"'),
      'warn',
    )
  })

  test('URL 含 error 的 200 → info', () => {
    assert.equal(
      parseLevel('1.2.3.4 - - [19/Dec/2026:15:04:54 +0800] "GET /error-report HTTP/1.1" 200 812 "-" "curl"'),
      'info',
    )
  })

  test('nginx error log 的 [error] 不被组合规则劫持', () => {
    assert.equal(
      parseLevel('2026/12/19 10:00:01 [error] 123#0: *1 open() failed, client: 1.2.3.4, request: "GET /x HTTP/1.1", host: "example.com"'),
      'error',
    )
  })

  test('真实 access log 样本：正常状态码不产生 warn 大头', () => {
    const raw = [
      line('201', '402'), line('201', '402'), line('200', '689'),
      line('304', '0'), line('404', '1027'),
    ].join('\n')
    const r = triage(raw)
    assert.equal(r.levelCounts.warn, 1)
    assert.equal(r.levelCounts.info, 4)
    assert.equal(r.levelCounts.error, 0)
  })
})

