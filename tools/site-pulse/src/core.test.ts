/* ============================================================
   site-pulse · 前端核心逻辑测试
   运行：node --test --experimental-strip-types src/core.test.ts
   ============================================================ */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  bucketize,
  dataAge,
  fmtAge,
  fmtUptime,
  lastDownTs,
  nextAlertEvent,
  uptime24h,
  type HistoryRow,
} from './core.ts'

const BS = 300 // 桶宽（秒）——bucketize 的参数是 bucketSec
const B = BS * 1000 // 毫秒，用于构造时间戳
const T0 = 1_797_900_000_000 // 固定时刻，恰好桶对齐
const row = (id: string, ts: number, ok: boolean, ms: number | null = 50): HistoryRow => ({ ts, id, ok, ms })

describe('新鲜度判定', () => {
  test('60s 前的数据是新鲜的', () => {
    assert.deepEqual(dataAge(T0 - 60_000, T0), { sec: 60, stale: false })
  })

  test('3 分钟以上没更新 = 探测器可疑，必须标 stale', () => {
    assert.equal(dataAge(T0 - 181_000, T0).stale, true)
  })

  test('未来时间戳钳到 0，不出现负数', () => {
    assert.equal(dataAge(T0 + 5000, T0).sec, 0)
  })

  test('时长文案：秒/分钟/小时', () => {
    assert.equal(fmtAge(45), '45 秒')
    assert.equal(fmtAge(120), '2 分钟')
    assert.equal(fmtAge(7200), '2.0 小时')
  })
})

describe('时间线分桶', () => {
  test('无数据 → 全灰 nodata', () => {
    const bs = bucketize([], T0, BS, 10)
    assert.equal(bs.length, 10)
    assert.ok(bs.every((b) => b.state === 'nodata'))
  })

  test('全成功 → 绿', () => {
    const bs = bucketize([row('a', T0, true), row('a', T0 + 60_000, true)], T0, BS, 5)
    const filled = bs.filter((b) => b.samples > 0)
    assert.ok(filled.length >= 1)
    assert.ok(filled.every((b) => b.state === 'up'))
  })

  test('过半失败 → 红 down', () => {
    const rows = [row('a', T0, false, null), row('a', T0 + 1000, false, null), row('a', T0 + 2000, true)]
    const bs = bucketize(rows, T0, BS, 5)
    assert.equal(bs[bs.length - 1]!.state, 'down')
  })

  test('偶发失败（不过半）→ 黄 slow', () => {
    const rows = [row('a', T0, false, null), ...Array.from({ length: 5 }, (_, i) => row('a', T0 + i * 1000, true))]
    const bs = bucketize(rows, T0, BS, 5)
    assert.equal(bs[bs.length - 1]!.state, 'slow')
  })

  test('成功但 ≥3s → 算慢，标黄', () => {
    const rows = Array.from({ length: 4 }, (_, i) => row('a', T0 + i * 1000, true, 3500))
    const bs = bucketize(rows, T0, BS, 5)
    assert.equal(bs[bs.length - 1]!.state, 'slow')
  })

  test('超出 24h 窗口的样本被丢弃', () => {
    const old = row('a', T0 - 25 * 3600e3, false, null)
    const bs = bucketize([old], T0, BS, 288)
    assert.ok(bs.every((b) => b.samples === 0))
  })

  test('桶边界对齐：跨桶样本分别计数', () => {
    const rows = [row('a', T0 - B - 1000, false, null), row('a', T0 - 1000, true)]
    const bs = bucketize(rows, T0, BS, 5)
    const withData = bs.filter((b) => b.samples > 0)
    assert.equal(withData.length, 2)
  })
})

describe('可用率与最近宕机', () => {
  test('全绿 → 100%', () => {
    const bs = bucketize([row('a', T0, true)], T0, BS, 12)
    assert.equal(fmtUptime(uptime24h(bs)!), '100%')
  })

  test('无数据不参与分母（12 格只 1 格有数据且绿 → 仍是 100%）', () => {
    const bs = bucketize([row('a', T0, true)], T0, BS, 12)
    assert.equal(uptime24h(bs), 100)
  })

  test('6 格 down 6 格 up → 50%', () => {
    const buckets = Array.from({ length: 12 }, (_, i) => ({
      startTs: T0 + i * B,
      state: i < 6 ? ('down' as const) : ('up' as const),
      samples: 1,
      fails: i < 6 ? 1 : 0,
      slows: 0,
    }))
    assert.equal(uptime24h(buckets), 50)
    assert.equal(lastDownTs(buckets), T0 + 5 * B) // 最靠右的 down 桶
  })

  test('全 nodata → 可用率 null（不谎报 100%）', () => {
    assert.equal(uptime24h(bucketize([], T0, BS, 10)), null)
    assert.equal(lastDownTs(bucketize([], T0, BS, 10)), null)
  })
})

describe('告警状态机', () => {
  test('单次失败不告警，连续 3 次才 down', () => {
    assert.deepEqual(nextAlertEvent({ failed: true, wasDown: false, fails: 1 }), { event: 'none', wasDown: false })
    assert.deepEqual(nextAlertEvent({ failed: true, wasDown: false, fails: 2 }), { event: 'none', wasDown: false })
    assert.deepEqual(nextAlertEvent({ failed: true, wasDown: false, fails: 3 }), { event: 'down', wasDown: true })
  })

  test('持续宕机只发一次 down（轰炸防线）', () => {
    let s = { event: 'none', wasDown: false } as ReturnType<typeof nextAlertEvent>
    const events: string[] = []
    for (let i = 1; i <= 10; i++) {
      s = nextAlertEvent({ failed: true, wasDown: s.wasDown, fails: i })
      events.push(s.event)
    }
    assert.equal(events.filter((e) => e === 'down').length, 1)
  })

  test('恢复发一次 recover 并重置状态', () => {
    const down = nextAlertEvent({ failed: true, wasDown: false, fails: 3 })
    const rec = nextAlertEvent({ failed: false, wasDown: down.wasDown, fails: 0 })
    assert.equal(rec.event, 'recover')
    assert.equal(rec.wasDown, false)
  })

  test('恢复后再次挂 → 走完整阈值，重新告警', () => {
    let s = nextAlertEvent({ failed: true, wasDown: false, fails: 3 }) // down
    s = nextAlertEvent({ failed: false, wasDown: s.wasDown, fails: 0 }) // recover
    assert.equal(s.event, 'recover')
    s = nextAlertEvent({ failed: true, wasDown: s.wasDown, fails: 1 })
    assert.equal(s.event, 'none')
    s = nextAlertEvent({ failed: true, wasDown: s.wasDown, fails: 3 })
    assert.equal(s.event, 'down')
  })

  test('自定义阈值可配', () => {
    assert.equal(nextAlertEvent({ failed: true, wasDown: false, fails: 2, threshold: 5 }).event, 'none')
    assert.equal(nextAlertEvent({ failed: true, wasDown: false, fails: 5, threshold: 5 }).event, 'down')
  })
})


