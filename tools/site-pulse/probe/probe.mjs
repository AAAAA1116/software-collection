#!/usr/bin/env node
/* ============================================================
   site-pulse · 探测主脚本（systemd timer 每 60s 拉起的一次性进程）

   设计（见 specs/spec.md 否决记录）：
   - 零常驻：timer + oneshot，进程活几十秒就退出
   - 输出就是静态文件：status.json / history-YYYY-MM-DD.jsonl
     直接写进站点目录（同机同盘，nginx 顺手就发了，没有推送环节）
   - 告警：连续 3 次失败才发（防抖），恢复发一条；webhook 配置在
     /etc/site-pulse/config.json（不进 git），没配则只记录不通知
   ============================================================ */

import { appendFile, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildStatus, probeChain, probeHttp, renderPayload, updateTargetState } from './lib.mjs'

const DATA_DIR = process.env.PULSE_DATA ?? '/var/www/software-collection/tools/site-pulse/data'
const STATE_DIR = process.env.PULSE_STATE ?? '/var/lib/site-pulse'
const CONFIG_FILE = process.env.PULSE_CONFIG ?? '/etc/site-pulse/config.json'
const KEEP_DAYS = Number(process.env.PULSE_KEEP_DAYS ?? 7)
const ALERT_THRESHOLD = Number(process.env.PULSE_ALERT_THRESHOLD ?? 3)

const LOCAL = 'http://127.0.0.1'
const REMOTE = 'http://180.76.227.104'
const CF = 'https://software-collection.pages.dev'

/** 默认目标清单；/var/lib/site-pulse/targets.json 存在则覆盖（部署时可微调） */
const DEFAULT_TARGETS = [
  { id: 'server-portal', label: '门户（本机）', url: `${LOCAL}/`, mustInclude: '软件集' },
  { id: 'tool-ddl', label: 'DDL 汇总台', url: `${LOCAL}/tools/ddl-board/`, mustInclude: 'DDL' },
  { id: 'tool-env', label: '环境体检', url: `${LOCAL}/tools/env-doctor/`, mustInclude: '环境体检' },
  { id: 'tool-sql', label: 'EXPLAIN 透镜', url: `${LOCAL}/tools/sql-explain-lens/`, mustInclude: 'EXPLAIN' },
  { id: 'tool-log', label: '日志分拣', url: `${LOCAL}/tools/log-triage/`, mustInclude: '日志分拣' },
  { id: 'tool-mock', label: 'API Mock 工作室', url: `${LOCAL}/tools/api-mock-studio/`, mustInclude: 'API Mock' },
  { id: 'tool-pulse', label: '站点心跳页', url: `${LOCAL}/tools/site-pulse/`, mustInclude: '站点心跳' },
  { id: 'mock-health', label: 'Mock /health', url: `${LOCAL}/tools/api-mock-studio/health`, jsonOkField: true },
  // 全链路事务：建路由→调用→删除→确认。这是本工具的灵魂探针——
  // 12-18 事故形态就是「health 200 但 mock 链路 404」，只探 health 看不见
  { id: 'mock-chain', label: 'Mock 全链路事务', chain: `${LOCAL}/tools/api-mock-studio` },
  // 外部视角抽测：从服务器出境打 Pages。国内出境慢≠宕机 → soft 只标黄不定红
  { id: 'cf-portal', label: '门户（Pages 出境抽测）', url: `${CF}/`, mustInclude: '软件集', timeoutMs: 2500, soft: true },
  { id: 'public-mock-page', label: '公网入口（IP 访问）', url: `${REMOTE}/tools/api-mock-studio/`, mustInclude: 'API Mock' },
]

const isoDay = (ts) => new Date(ts).toISOString().slice(0, 10)

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return fallback
  }
}

async function atomicWrite(path, text) {
  const tmp = `${path}.tmp`
  await writeFile(tmp, text, 'utf8')
  await rename(tmp, path)
}

/** 发告警（ntfy/Bark/ServerChan 都用 POST JSON；配置里给完整格式） */
async function sendAlert(config, event, target, now) {
  const hook = config?.webhook
  if (!hook?.url) return { sent: false, reason: '未配置 webhook，仅记录' }
  const title = event === 'down' ? `🔴 宕机：${target.label}` : `🟢 恢复：${target.label}`
  const body =
    event === 'down'
      ? `${target.url ?? target.chain}\n连续失败 ${target.fails} 次，起于 ${new Date(now).toISOString()}\n${target.note ?? ''}`
      : `${target.url ?? target.chain}\n恢复于 ${new Date(now).toISOString()}`
  const template = hook.payload ?? { topic: 'site-pulse', title: 'TITLE', message: 'MESSAGE' }
  // 在对象层级替换占位符再序列化——先 stringify 再 replaceAll 会因正文换行产生非法 JSON
  // （ntfy 真实通道接入时暴露，见 CHANGELOG 0.1.1 Fixed）
  const payload = JSON.stringify(renderPayload(template, title, body))
  try {
    const res = await fetch(hook.url, {
      method: hook.method ?? 'POST',
      headers: { 'content-type': 'application/json', ...(hook.headers ?? {}) },
      body: payload,
      signal: AbortSignal.timeout(8000),
    })
    return { sent: res.ok, reason: `HTTP ${res.status}` }
  } catch (err) {
    return { sent: false, reason: String(err?.message ?? err).slice(0, 100) }
  }
}

async function main() {
  const now = Date.now()
  await mkdir(DATA_DIR, { recursive: true })
  await mkdir(STATE_DIR, { recursive: true })

  const targets = await readJson(join(STATE_DIR, 'targets.json'), DEFAULT_TARGETS)
  const config = await readJson(CONFIG_FILE, {})
  const prevStates = await readJson(join(STATE_DIR, 'states.json'), {})

  // ---------- 探测（并发；每个 fetch 自带超时） ----------
  const results = await Promise.all(
    targets.map(async (t) => {
      if (t.chain) {
        const r = await probeChain(t.chain, { timeoutMs: t.timeoutMs ?? 12000 })
        // 保留 chain 地址进 url 字段：之前 ...r 之后 chain:true 把原 URL 覆盖成布尔，
        // 告警正文里链条目标写成 "true"（真实 ntfy 通道演习抓到的 cosmetic bug）
        return { ...t, ...r, chain: true, url: t.chain }
      }
      const r = await probeHttp(t.url, {
        timeoutMs: t.timeoutMs ?? 8000,
        mustInclude: t.mustInclude ?? null,
        checkJson: t.jsonOkField ? (j) => j?.ok === true || 'ok 字段不为 true' : null,
      })
      return { ...t, ...r }
    }),
  )

  // ---------- 状态机 + 事件 ----------
  // soft（观察型）目标不进状态机：不出告警、不计 fails/down，只在 status 里展示当轮结果。
  // （历史 bug：这里曾用 ok && !soft 折算，导致出境抽测「永远失败永远挂 down」——
  //  是故障演习把 cf-portal 打成自相矛盾状态才暴露的，见 CHANGELOG 0.1.0 Fixed）
  const states = {}
  const events = []
  for (const r of results) {
    if (r.soft) continue
    const prev = prevStates[r.id]
    const { state, event } = updateTargetState(prev, { ok: r.ok }, now, ALERT_THRESHOLD)
    states[r.id] = state
    if (event !== 'none') {
      events.push({ event, target: { ...r, fails: state.fails } })
    }
  }

  // ---------- 写数据文件 ----------
  // 把已存在的历史天数写进契约，页面按需拉取——不靠「猜昨天也有文件」
  // （e2e 抓到过盲猜导致的 404 console error）
  const historyDays = []
  try {
    for (const f of await readdir(DATA_DIR)) {
      const m = f.match(/^history-(\d{4}-\d{2}-\d{2})\.jsonl$/)
      if (m) historyDays.push(m[1])
    }
  } catch {
    /* 读不到就当没有 */
  }
  const status = buildStatus(results, states, now)
  status.historyDays = historyDays.sort()

  const historyLines = results
    .filter((r) => !r.soft)
    .map((r) => JSON.stringify({ ts: now, id: r.id, ok: r.ok, ms: r.ms }))
    .join('\n')
  if (historyLines) {
    await appendFile(join(DATA_DIR, `history-${isoDay(now)}.jsonl`), `${historyLines}\n`, 'utf8')
  }
  await atomicWrite(join(DATA_DIR, 'status.json'), JSON.stringify(status))
  await atomicWrite(join(STATE_DIR, 'states.json'), JSON.stringify(states))

  // ---------- 告警 ----------
  const alertLog = []
  for (const e of events) {
    const res = await sendAlert(config, e.event, e.target, now)
    alertLog.push(`${e.event}:${e.target.id}(${res.sent ? 'sent' : res.reason})`)
  }

  // ---------- 磁盘治理：只留 KEEP_DAYS 天（spec 红线：单日 <1MB，不引数据库） ----------
  const cutoff = isoDay(now - (KEEP_DAYS - 1) * 864e5)
  try {
    for (const f of await readdir(DATA_DIR)) {
      const m = f.match(/^history-(\d{4}-\d{2}-\d{2})\.jsonl$/)
      if (m && m[1] < cutoff) await rm(join(DATA_DIR, f))
    }
  } catch {
    /* 清理失败不影响探测 */
  }

  const down = status.targets.filter((t) => t.down).length
  console.log(
    `[site-pulse] ${new Date(now).toISOString()} up=${status.summary.up}/${status.summary.total} softFail=${status.targets.filter((t) => t.soft && !t.ok).length} down=${down} events=${alertLog.join(',') || '无'}`,
  )
}

await main()
