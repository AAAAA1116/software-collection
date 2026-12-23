/* ============================================================
   site-pulse · 探测器逻辑测试
   运行：node --test tools/site-pulse/probe/lib.test.mjs

   关键原则：状态机行为必须与前端 core.ts 一致（两份实现，测试锁死），
   probeChain 用假 fetch 全分支覆盖（含 finally 清场）。
   ============================================================ */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { buildStatus, decideAlert, probeChain, probeHttp, renderPayload, updateTargetState } from './lib.mjs'

/* ---------- 假 fetch 工具 ---------- */

function fakeFetch(handler) {
  return async (url, init = {}) => {
    const r = handler(url, init)
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: { get: (k) => r.headers?.[k.toLowerCase()] ?? null },
      text: async () => r.body ?? '',
      json: async () => JSON.parse(r.body ?? 'null'),
    }
  }
}

describe('probeHttp', () => {
  test('200 即成功并给延迟', async () => {
    const res = await probeHttp('http://x/', { fetchImpl: fakeFetch(() => ({ status: 200, body: 'ok' })) })
    assert.equal(res.ok, true)
    assert.equal(typeof res.ms, 'number')
  })

  test('非 2xx 失败并报状态码', async () => {
    const res = await probeHttp('http://x/', { fetchImpl: fakeFetch(() => ({ status: 502, body: '' })) })
    assert.equal(res.ok, false)
    assert.match(res.note, /502/)
  })

  test('200 但缺内容标记 → 失败（12-18 SPA fallback 事故形态）', async () => {
    const res = await probeHttp('http://x/', {
      fetchImpl: fakeFetch(() => ({ status: 200, body: '<html>别的站点</html>' })),
      mustInclude: '期望标题',
    })
    assert.equal(res.ok, false)
    assert.match(res.note, /fallback/)
  })

  test('期望 JSON：非 JSON / 校验不过都失败', async () => {
    const bad1 = await probeHttp('http://x/', { fetchImpl: fakeFetch(() => ({ status: 200, body: 'plain' })), checkJson: () => true })
    assert.equal(bad1.ok, false)
    assert.match(bad1.note, /JSON/)
    const bad2 = await probeHttp('http://x/', {
      fetchImpl: fakeFetch(() => ({ status: 200, body: '{"ok":false}' })),
      checkJson: (j) => j.ok === true || 'ok 字段不为 true',
    })
    assert.equal(bad2.ok, false)
    assert.match(bad2.note, /ok 字段/)
  })

  test('网络异常失败但不抛（探测循环不能被单点炸穿）', async () => {
    const res = await probeHttp('http://x/', {
      fetchImpl: async () => {
        throw Object.assign(new Error('boom'), { name: 'TypeError', cause: { code: 'ECONNREFUSED' } })
      },
    })
    assert.equal(res.ok, false)
    assert.match(res.note, /ECONNREFUSED/)
  })
})

describe('probeChain：mock 全链路事务', () => {
  test('四步全对 → ok', async () => {
    let createdPath = null
    const deleted = new Set()
    const fetchImpl = async (url, init = {}) => {
      if (init.method === 'POST') {
        createdPath = JSON.parse(init.body).path
        return resp(201, { route: { id: 'r-1' } })
      }
      if (init.method === 'DELETE') {
        deleted.add(createdPath)
        return resp(200, {})
      }
      if (url.includes('/mock')) {
        if (deleted.has(url.replace(/^.*\/mock/, ''))) return resp(404, {})
        const rand = url.split('pulse_')[1]
        return resp(200, { echo: rand, at: 'x' }, { 'access-control-allow-origin': '*' })
      }
      return resp(404, {})
    }
    const res = await probeChain('http://h/api-mock', { fetchImpl })
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(typeof res.ms, 'number')
  })

  test('反代断（建路由成功但 mock 404）→ step=mock，正是 12-18 事故', async () => {
    const fetchImpl = async (url, init = {}) => {
      if (init.method === 'POST') return resp(201, { route: { id: 'r-1' } })
      if (init.method === 'DELETE') return resp(200, {})
      return resp(404, { message: '没有匹配' }) // mock 永远 404
    }
    const res = await probeChain('http://h/api-mock', { fetchImpl })
    assert.equal(res.ok, false)
    assert.equal(res.step, 'mock')
    assert.match(res.note, /反代|匹配/)
  })

  test('建路由就挂（502）→ step=create', async () => {
    const res = await probeChain('http://h/api-mock', { fetchImpl: fakeFetch(() => ({ status: 502 })) })
    assert.equal(res.ok, false)
    assert.equal(res.step, 'create')
  })

  test('CORS 头丢失 → 失败（0.2.0 加固回退会被抓到）', async () => {
    const fetchImpl = async (url, init = {}) => {
      if (init.method === 'POST') return resp(201, { route: { id: 'r' } })
      if (init.method === 'DELETE') return resp(200, {})
      return resp(200, { echo: url.split('pulse_')[1] }) // 无 CORS 头
    }
    const res = await probeChain('http://h/api-mock', { fetchImpl })
    assert.equal(res.ok, false)
    assert.match(res.note, /CORS/)
  })

  test('无论哪步挂，DELETE 都被调用过（探针不留垃圾）', async () => {
    const calls = []
    const fetchImpl = async (url, init = {}) => {
      calls.push(init.method ?? 'GET')
      if (init.method === 'POST') return resp(201, { route: { id: 'r-1' } })
      if (init.method === 'DELETE') return resp(200, {})
      return resp(404, {}) // mock 挂
    }
    await probeChain('http://h/api-mock', { fetchImpl })
    assert.ok(calls.includes('DELETE'), `实际调用: ${calls}`)
  })

  test('网络层异常 → ok:false 且不外抛', async () => {
    const res = await probeChain('http://h/api-mock', {
      fetchImpl: async () => {
        throw new Error('socket hang up')
      },
    })
    assert.equal(res.ok, false)
  })
})

function resp(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    text: async () => JSON.stringify(body),
    json: async () => body,
  }
}

describe('告警状态机与前端一致性', () => {
  test('lib.decideAlert 与 core.nextAlertEvent 行为逐一对齐', async () => {
    const cases = [
      { failed: true, wasDown: false, fails: 1 },
      { failed: true, wasDown: false, fails: 2 },
      { failed: true, wasDown: false, fails: 3 },
      { failed: true, wasDown: true, fails: 9 },
      { failed: false, wasDown: true, fails: 0 },
      { failed: false, wasDown: false, fails: 0 },
    ]
    const core = await import('../src/core.ts')
    for (const c of cases) {
      assert.deepEqual(
        decideAlert({ failed: c.failed, wasDown: c.wasDown, fails: c.fails, threshold: 3 }),
        core.nextAlertEvent(c),
        JSON.stringify(c),
      )
    }
  })
})

describe('updateTargetState 与 buildStatus', () => {
  test('连续失败计数累积、成功清零', () => {
    let prev
    prev = updateTargetState(prev, { ok: false }, 1000).state
    assert.equal(prev.fails, 1)
    prev = updateTargetState(prev, { ok: false }, 2000).state
    assert.equal(prev.fails, 2)
    assert.equal(prev.down, false) // 还没到阈值
    prev = updateTargetState(prev, { ok: false }, 3000).state
    assert.equal(prev.down, true) // 第 3 次 → down
    prev = updateTargetState(prev, { ok: true }, 4000).state
    assert.equal(prev.fails, 0)
  })

  test('soft 是配置属性：成功轮也保持 soft=true，且不进宕机统计', () => {
    const results = [
      { id: 'a', label: 'A', url: 'http://a', ok: true, soft: true, ms: 1800 },
      { id: 'b', label: 'B', url: 'http://b', ok: true, ms: 50 },
    ]
    const status = buildStatus(results, {}, 1000)
    const t = status.targets.find((x) => x.id === 'a')
    assert.equal(t.soft, true) // 不再被 ok 冲掉（曾导致永远算失败）
    assert.equal(t.ok, true)
    assert.equal(status.summary.total, 1)
    assert.equal(status.summary.up, 1)
    assert.equal(status.summary.soft, 1)
  })

  test('status.json 契约：summary/盲区声明/字段齐全', () => {
    const status = buildStatus(
      [{ id: 'a', label: 'A', url: 'http://a', ok: true, ms: 42 }],
      { a: { fails: 0, down: false } },
      999,
    )
    assert.equal(status.generatedAt, 999)
    assert.ok(typeof status.scope === 'string' && status.scope.includes('本机'))
    const t = status.targets[0]
    for (const key of ['id', 'label', 'url', 'ok', 'latencyMs', 'checkedAt', 'fails', 'note']) {
      assert.ok(key in t, `缺字段 ${key}`)
    }
  })

  test('自定义阈值（PULSE_ALERT_THRESHOLD）确实生效——曾被读入但没传下去', () => {
    let prev = {}
    let last = null
    for (let i = 1; i <= 2; i++) {
      last = updateTargetState(prev, { ok: false }, i, 2)
      prev = last.state
    }
    assert.equal(last.state.fails, 2)
    assert.equal(last.state.down, true)
    assert.equal(last.event, 'down')
  })
})

describe('renderPayload：告警模板渲染（ntfy JSON 通道接入时抓出的坑）', () => {
  test('换行和引号不会破坏 JSON——必须在序列化前替换', () => {
    const out = renderPayload(
      { topic: 't', title: 'TITLE', message: 'MESSAGE' },
      '🔴 宕机：Mock /health',
      '第一行\n第二行 "带引号"\n\t第三行',
    )
    // 若按旧写法（先 stringify 再 replaceAll），这里 JSON.parse 会炸（裸换行）
    const parsed = JSON.parse(JSON.stringify(out))
    assert.equal(parsed.title, '🔴 宕机：Mock /health')
    assert.equal(parsed.message, '第一行\n第二行 "带引号"\n\t第三行')
  })

  test('数组与嵌套对象里的占位符也替换', () => {
    const out = renderPayload(
      { tags: ['TITLE'], nested: { deep: 'MESSAGE' }, num: 3, flag: true },
      'T',
      'M',
    )
    assert.deepEqual(out, { tags: ['T'], nested: { deep: 'M' }, num: 3, flag: true })
  })

  test('旧实现（先 stringify 再 replaceAll）确实产出非法 JSON——防回退说明', () => {
    const oldWay = JSON.stringify({ message: 'MESSAGE' }).replaceAll('MESSAGE', 'a\nb')
    assert.throws(() => JSON.parse(oldWay))
  })
})
