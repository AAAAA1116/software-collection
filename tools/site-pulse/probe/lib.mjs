/* ============================================================
   site-pulse · 探测器纯逻辑（Node，无 fs 依赖）

   放这里的原因同其他工具：IO 与决策分离，决策全部可单测。
   probe.mjs 负责读配置/写文件/发通知，本文件负责「怎么算挂了、
   什么时候该告警、status.json 长什么样」。
   ============================================================ */

/** 单目标 HTTP 探测：超时 + 内容断言双保险 */
export async function probeHttp(url, opts = {}) {
  const { timeoutMs = 8000, fetchImpl = fetch, mustInclude = null, checkJson = null, headers = {} } = opts
  const started = Date.now()
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    })
    const ms = Date.now() - started
    if (!res.ok) return { ok: false, ms, note: `HTTP ${res.status}` }
    const text = await res.text().catch(() => '')
    if (mustInclude && !text.includes(mustInclude)) {
      // 状态码 200 但内容不对：正是 12-18 那类「SPA fallback 兜到别的站点」的事故形态
      return { ok: false, ms, note: '200 但内容缺标记（可能被 fallback 劫走）' }
    }
    if (checkJson) {
      let json = null
      try {
        json = JSON.parse(text)
      } catch {
        return { ok: false, ms, note: '期望 JSON 实际非 JSON' }
      }
      const verdict = checkJson(json)
      if (verdict !== true) return { ok: false, ms, note: typeof verdict === 'string' ? verdict : 'JSON 校验失败' }
    }
    return { ok: true, ms }
  } catch (err) {
    const ms = Date.now() - started
    const name = err?.name ?? ''
    const note = name === 'TimeoutError' ? `超时 >${timeoutMs}ms` : String(err?.cause?.code ?? err?.message ?? err).slice(0, 100)
    return { ok: false, ms, note }
  }
}

/**
 * api-mock 全链路事务探针：建路由 → 调它 → 删 → 确认没了。
 * 存在的意义：12-18 体检抓到的就是「/health 200 但 /mock 链路 404」——
 * 只探 health 永远发现不了反代/匹配层断裂。
 */
export async function probeChain(base, opts = {}) {
  const { fetchImpl = fetch, ownerKey = 'site-pulse-probe-owner-key', timeoutMs = 12000 } = opts
  const started = Date.now()
  const rand = Math.random().toString(36).slice(2, 8)
  const probePath = `/__pulse_${rand}`
  const jsonHeaders = { 'content-type': 'application/json', 'x-mock-owner': ownerKey }
  // ⚠️ DELETE 不能带 content-type: application/json——空 JSON 体会被
  // Fastify 以 FST_ERR_CTP_EMPTY_JSON_BODY 拒成 400（api-mock 0.2.0 修过的坑，
  // 探针要是栽在这儿，每分钟都会漏一条垃圾路由）
  const delHeaders = { 'x-mock-owner': ownerKey }
  let routeId = null
  try {
    // 1) 建路由（期望 201）
    let created
    try {
      created = await fetchImpl(`${base}/api/routes`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ method: 'GET', path: probePath, status: 200, body: { echo: rand, at: '{{now}}' } }),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      return { ok: false, ms: Date.now() - started, step: 'create', note: String(err?.cause?.code ?? err?.message ?? err).slice(0, 100) }
    }
    if (created.status === 409) {
      return { ok: false, ms: Date.now() - started, step: 'create', note: '探针路由撞名 409（应不可能，检查随机数）' }
    }
    if (created.status !== 201) {
      return { ok: false, ms: Date.now() - started, step: 'create', note: `建路由 HTTP ${created.status}` }
    }
    const cj = await created.json().catch(() => null)
    routeId = cj?.route?.id ?? null
    if (!routeId) return { ok: false, ms: Date.now() - started, step: 'create', note: '201 但没返回 route.id' }

    try {
      // 2) 调 mock（期望 200 + body 正确 + CORS 头在——0.2.0 加固过的点一并守住）
      const mockRes = await fetchImpl(`${base}/mock${probePath}`, {
        headers: { origin: 'https://pulse.probe' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (mockRes.status !== 200) {
        return { ok: false, ms: Date.now() - started, step: 'mock', note: `mock 调用 HTTP ${mockRes.status}（链路断在反代/匹配层）` }
      }
      const mj = await mockRes.json().catch(() => null)
      if (mj?.echo !== rand) {
        return { ok: false, ms: Date.now() - started, step: 'mock', note: 'mock 响应内容不对' }
      }
      if (mockRes.headers.get('access-control-allow-origin') !== '*') {
        return { ok: false, ms: Date.now() - started, step: 'mock', note: 'CORS 头丢失（0.2.0 加固被回退？）' }
      }
    } finally {
      // 3) 删——无论成败都要清场，探针不留垃圾（0.1.0 被残留坑过）
      try {
        await fetchImpl(`${base}/api/routes/${routeId}`, { method: 'DELETE', headers: delHeaders, signal: AbortSignal.timeout(timeoutMs) })
      } catch {
        /* 删除失败下一轮会撞 409，note 会说明 */
      }
    }

    // 4) 确认删除生效（期望 404）
    const after = await fetchImpl(`${base}/mock${probePath}`, { signal: AbortSignal.timeout(timeoutMs) }).catch(() => null)
    if (after && after.status !== 404) {
      return { ok: false, ms: Date.now() - started, step: 'cleanup', note: `删除后 mock 仍返回 ${after.status}` }
    }
    return { ok: true, ms: Date.now() - started }
  } catch (err) {
    return { ok: false, ms: Date.now() - started, step: 'unknown', note: String(err?.message ?? err).slice(0, 100) }
  }
}

/**
 * 告警状态机（单目标）。见 core.ts 同逻辑——探测器侧独立实现一份
 * （避免 Node 端 import TS），由 probe.test 锁死行为一致。
 */
export function decideAlert({ failed, wasDown, fails, threshold = 3 }) {
  if (!wasDown) {
    if (failed && fails >= threshold) return { event: 'down', wasDown: true }
    return { event: 'none', wasDown: false }
  }
  if (!failed) return { event: 'recover', wasDown: false }
  return { event: 'none', wasDown: true }
}

/** 一轮探测后更新的目标状态 */
export function updateTargetState(prev, res, now, threshold = 3) {
  const fails = res.ok ? 0 : (prev?.fails ?? 0) + 1
  const decision = decideAlert({ failed: !res.ok, wasDown: Boolean(prev?.down), fails, threshold })
  return {
    state: {
      fails,
      down: decision.wasDown,
      since: res.ok ? (prev?.since ?? null) : (prev?.down ? prev?.since ?? now : now),
      lastOkAt: res.ok ? now : (prev?.lastOkAt ?? null),
      lastFailAt: res.ok ? (prev?.lastFailAt ?? null) : now,
    },
    event: decision.event,
  }
}

/**
 * 告警模板渲染：在**对象层级**替换 TITLE / MESSAGE 占位符，再交给 JSON.stringify。
 *
 * ⚠️ 不能先 JSON.stringify 再对序列化文本 replaceAll：
 * down 事件正文里有换行，直接替换会把裸换行塞进 JSON 字符串字面量 → 非法 JSON。
 * 这个坑在接入 ntfy 真实通道时暴露（之前只记录不发，看不出来），
 * 见 CHANGELOG 0.1.1 Fixed。
 */
export function renderPayload(template, title, body) {
  const sub = (s) => s.replaceAll('TITLE', title).replaceAll('MESSAGE', body)
  const walk = (v) => {
    if (typeof v === 'string') return sub(v)
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object') {
      const out = {}
      for (const [k, val] of Object.entries(v)) out[k] = walk(val)
      return out
    }
    return v
  }
  return walk(template)
}

/** 组装 status.json（唯一的前后端契约） */
export function buildStatus(results, states, now) {
  const targets = results.map((r) => ({
    id: r.id,
    label: r.label,
    url: r.url ?? null,
    ok: r.ok,
    // soft 是配置属性（观察型目标），与本轮成败无关：
    // 出境抽测成功也是「软」——它不进 SLO、不进告警、不进时间线
    soft: Boolean(r.soft),
    latencyMs: r.ok ? r.ms : null,
    note: r.note ?? null,
    checkedAt: now,
    fails: states[r.id]?.fails ?? 0,
    down: Boolean(states[r.id]?.down),
  }))
  const hard = targets.filter((t) => !t.soft)
  const up = hard.filter((t) => t.ok).length
  return {
    generatedAt: now,
    // 探测视角如实标注：整机宕机时探测器同死，这个盲区必须写在数据里（见 spec 否决 3）
    scope: '本机视角：服务器内部 + 出境抽测；整机断电/断网探测不到',
    summary: { up, total: hard.length, soft: targets.length - hard.length },
    targets,
  }
}
