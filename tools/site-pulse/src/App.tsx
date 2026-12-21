import { useCallback, useEffect, useMemo, useState } from 'react'
import { ToolShell, toMessage } from '@sc/ui'
import {
  bucketize,
  dataAge,
  fmtAge,
  fmtUptime,
  lastDownTs,
  uptime24h,
  type Bucket,
  type CellState,
  type HistoryRow,
  type PulseStatus,
} from './core'

/* ============================================================
   站点心跳
   探测结果墙 + 24h 时间线。数据来自同域静态 JSON：
   探测器（systemd timer）每分钟覆盖 status.json / 追加 history.jsonl，
   本页面只读不写——页面挂了不影响探测，探测挂了页面会明说。
   ============================================================ */

const BASE = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '')
const POLL_MS = 30_000

/**
 * 静态镜像（CF Pages）上没有探测数据——数据由服务器上的 timer 每分钟
 * 写进站点目录，镜像只带构建时的产物。镜像页只引导，不空转报错。
 */
const IS_STATIC_MIRROR =
  typeof window !== 'undefined' && window.location.hostname.endsWith('.pages.dev')

const LIVE_URL = import.meta.env.VITE_PULSE_LIVE_URL || 'http://180.76.227.104/tools/site-pulse/'

interface HistoryCache {
  rows: HistoryRow[]
  /** 已加载到哪些天 */
  days: Set<string>
}

const isoDay = (ts: number) => new Date(ts).toISOString().slice(0, 10)

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}/data/${path}`, { cache: 'no-store', ...init })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json() as Promise<T>
}

/** 拉某天的 history JSONL；404 视为当天无数据 */
async function fetchDay(day: string): Promise<HistoryRow[]> {
  try {
    const res = await fetch(`${BASE}/data/history-${day}.jsonl`, { cache: 'no-store' })
    if (!res.ok) return []
    const text = await res.text()
    return text
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => {
        try {
          return JSON.parse(l) as HistoryRow
        } catch {
          return null
        }
      })
      .filter((r): r is HistoryRow => r !== null)
  } catch {
    return []
  }
}

function relTime(ts: number, now: number): string {
  const sec = Math.max(0, Math.round((now - ts) / 1000))
  return `${fmtAge(sec)}前`
}

const cellColors: Record<string, string> = {
  up: 'var(--sc-success)',
  slow: 'var(--sc-warning)',
  down: 'var(--sc-danger)',
  nodata: 'var(--sc-ink-200)',
}
const cellLabels: Record<string, string> = {
  up: '正常',
  slow: '慢/偶发失败',
  down: '宕机',
  nodata: '无数据',
}

export function App() {
  const [status, setStatus] = useState<PulseStatus | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [history, setHistory] = useState<HistoryCache>({ rows: [], days: new Set() })
  const [error, setError] = useState<string | null>(null)

  const loadStatus = useCallback(async () => {
    try {
      const s = await fetchJson<PulseStatus>('status.json')
      setStatus(s)
      setError(null)
      setNow(Date.now())
      // 只拉数据契约里声明存在、且落在 25h 窗口内的天数（historyDays 缺省时退化为今天——
      // 盲猜昨天文件会制造 404 console error，e2e 抓到过）
      const cutoffDay = isoDay(Date.now() - 25 * 3600e3)
      const wanted = (s.historyDays ?? [isoDay(Date.now())])
        .filter((d) => d >= cutoffDay && !history.days.has(d))
        .slice(-2)
      if (wanted.length > 0) {
        const chunks = await Promise.all(wanted.map(fetchDay))
        setHistory((prev) => {
          const days = new Set(prev.days)
          wanted.forEach((d) => days.add(d))
          // 丢弃超出窗口的旧天数行，控制内存
          const cutoff = Date.now() - 25 * 3600e3
          return { days, rows: [...prev.rows.filter((r) => r.ts >= cutoff), ...chunks.flat()] }
        })
      }
    } catch (err) {
      // status.json 缺失/过期是「探测器挂了」的直接信号，必须显性说明
      setError(`读不到探测数据：${toMessage(err)}。可能探测器没在跑（systemctl status site-pulse）。`)
    }
  }, [history.days])

  useEffect(() => {
    if (IS_STATIC_MIRROR) return
    void loadStatus()
    const timer = window.setInterval(() => void loadStatus(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [loadStatus])

  const bucketsById = useMemo(() => {
    const map = new Map<string, ReturnType<typeof bucketize>>()
    if (!status) return map
    const byId = new Map<string, HistoryRow[]>()
    for (const r of history.rows) {
      if (!byId.has(r.id)) byId.set(r.id, [])
      byId.get(r.id)!.push(r)
    }
    for (const t of status.targets) {
      // soft（观察型）不进 history，也就没有桶可画——跳过避免全灰误导
      if (!t.soft) map.set(t.id, bucketize(byId.get(t.id) ?? [], now))
    }
    return map
  }, [status, history.rows, now])

  const overall = useMemo(() => {
    if (!status) return null
    const perTarget = [...bucketsById.values()]
    if (perTarget.length === 0) return null
    // 总体：同一桶里只要有任一目标 down → 该桶 down
    const len = perTarget[0]!.length
    const merged: Bucket[] = []
    for (let i = 0; i < len; i++) {
      const bs = perTarget.map((p) => p[i]!)
      const states: CellState[] = bs.map((b) => b.state)
      const startTs = bs[0]!.startTs
      if (states.includes('down')) merged.push({ startTs, state: 'down', samples: 1, fails: 1, slows: 0 })
      else if (states.includes('slow')) merged.push({ startTs, state: 'slow', samples: 1, fails: 0, slows: 1 })
      else if (states.some((s) => s === 'up')) merged.push({ startTs, state: 'up', samples: 1, fails: 0, slows: 0 })
      else merged.push({ startTs, state: 'nodata', samples: 0, fails: 0, slows: 0 })
    }
    return { buckets: merged, uptime: uptime24h(merged), lastDown: lastDownTs(merged) }
  }, [status, bucketsById])

  const age = status ? dataAge(status.generatedAt, now) : null
  const hard = status?.targets.filter((t) => !t.soft) ?? []
  const soft = status?.targets.filter((t) => t.soft) ?? []
  const allUp = hard.every((t) => t.ok)

  return (
    <ToolShell
      title="站点心跳"
      subtitle="这个站点自己监控自己：每分钟探一次全链路，宕机 3 分钟自动告警。探测视角与盲区都在页面上，不吹无所不能。"
      slug="site-pulse"
    >
      {IS_STATIC_MIRROR ? (
        <div
          className="sc-card"
          style={{ borderColor: 'var(--sc-warning)', background: 'rgba(245, 158, 11, 0.08)' }}
          role="status"
        >
          <strong style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-warning)' }}>
            这是静态镜像页，探测数据不在这里
          </strong>
          <p style={{ fontSize: 'var(--sc-text-sm)', marginTop: 4, lineHeight: 1.7 }}>
            心跳数据由服务器上的 systemd timer 每分钟写入站点目录，Cloudflare Pages
            只有构建时的静态产物。实时状态请看：{' '}
            <a href={LIVE_URL} target="_blank" rel="noopener noreferrer">
              {LIVE_URL}
            </a>
          </p>
        </div>
      ) : (
      <div className="sc-stack" style={{ gap: 'var(--sc-space-4)' }}>
        {error && (
          <div className="sc-card" style={{ borderColor: 'var(--sc-danger)' }} role="alert">
            <strong style={{ color: 'var(--sc-danger)', fontSize: 'var(--sc-text-sm)' }}>探测数据异常</strong>
            <p style={{ fontSize: 'var(--sc-text-sm)', marginTop: 4 }}>{error}</p>
          </div>
        )}

        {!status && !error && (
          <div className="sc-stack" aria-live="polite">
            <div className="sc-skeleton" style={{ height: 64 }} />
            <div className="sc-skeleton" style={{ height: 200 }} />
          </div>
        )}

        {status && (
          <>
            {/* 总览 */}
            <section className="sc-card">
              <div className="sc-row-between sc-wrap" style={{ gap: 'var(--sc-space-3)' }}>
                <div>
                  <strong style={{ fontSize: 'var(--sc-text-base)' }}>
                    <span style={{ color: allUp ? 'var(--sc-success)' : 'var(--sc-danger)' }}>●</span>{' '}
                    {allUp ? '全部在线' : `${hard.filter((t) => !t.ok).length} 个目标异常`}
                  </strong>
                  <p className="sc-hint" style={{ marginTop: 2 }}>
                    24h 可用率 <strong className="sc-mono">{fmtUptime(overall?.uptime ?? null)}</strong>
                    {overall?.lastDown ? ` · 最近一次宕机 ${relTime(overall.lastDown, now)}` : ' · 24h 内无宕机'}
                  </p>
                </div>
                <p className="sc-hint" style={{ margin: 0 }}>
                  {age?.stale ? (
                    <span style={{ color: 'var(--sc-warning)' }}>
                      ⚠ 数据是 {fmtAge(age.sec)}前的——可能探测器挂了
                    </span>
                  ) : (
                    <>每 {POLL_MS / 1000}s 自动刷新 · 上次探测 {relTime(status.generatedAt, now)}</>
                  )}
                </p>
              </div>

              {/* 总体时间线 */}
              {overall && (
                <div style={{ marginTop: 'var(--sc-space-3)' }} title="每格 5 分钟，共 24 小时">
                  <Timeline buckets={overall.buckets} />
                  <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-3)', marginTop: 8 }}>
                    {Object.keys(cellLabels).map((k) => (
                      <span key={k} className="sc-hint" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <i style={{ width: 10, height: 10, borderRadius: 2, background: cellColors[k], display: 'inline-block' }} />
                        {cellLabels[k]}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* 目标列表 */}
            <section className="sc-card">
              <h3 style={{ fontSize: 'var(--sc-text-base)', marginBottom: 'var(--sc-space-3)' }}>探测目标 {hard.length + soft.length}</h3>
              <div className="sc-stack" style={{ gap: 'var(--sc-space-3)' }}>
                {[...hard, ...soft].map((t) => (
                  <div key={t.id}>
                    <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)' }}>
                      <span
                        className="sc-badge"
                        style={{
                          background: 'transparent',
                          border: `1px solid ${t.ok ? 'var(--sc-success)' : t.soft ? 'var(--sc-warning)' : 'var(--sc-danger)'}`,
                          color: t.ok ? 'var(--sc-success)' : t.soft ? 'var(--sc-warning)' : 'var(--sc-danger)',
                        }}
                      >
                        {t.ok ? 'OK' : t.soft ? '观察不通' : t.down ? '宕机' : '异常'}
                      </span>
                      <strong style={{ fontSize: 'var(--sc-text-sm)' }}>{t.label}</strong>
                      {t.chain && <span className="sc-badge sc-badge-neutral">全链路事务</span>}
                      {t.soft && <span className="sc-badge sc-badge-neutral" title="出境网络慢不算宕机，只做参考：不进 24h 可用率、不出告警">观察型 · 不计入 SLO</span>}
                      <span className="sc-hint" style={{ marginTop: 0, marginLeft: 'auto' }}>
                        {t.ok ? `${Math.round(t.latencyMs ?? 0)} ms` : (t.note ?? '')}
                      </span>
                    </div>
                    {!t.soft && bucketsById.get(t.id) && (
                      <Timeline buckets={bucketsById.get(t.id)!} compact />
                    )}
                  </div>
                ))}
              </div>
            </section>

            {/* 盲区声明 */}
            <section
              className="sc-card"
              style={{ background: 'var(--sc-ink-100)', padding: 'var(--sc-space-3) var(--sc-space-4)' }}
            >
              <p className="sc-hint" style={{ marginTop: 0 }}>
                {status.scope ?? '探测视角：服务器本机。'}
                页面和探测器同机同生共死，整机断电要靠外部拨测——这是当前架构的已知盲区，
                写在数据契约里而不是藏起来。
              </p>
            </section>
          </>
        )}
      </div>
      )}
    </ToolShell>
  )
}

function Timeline({ buckets, compact = false }: { buckets: ReturnType<typeof bucketize>; compact?: boolean }) {
  const size = compact ? 6 : 8
  return (
    <div style={{ display: 'flex', gap: 1.5, flexWrap: 'nowrap', overflow: 'hidden', marginTop: compact ? 4 : 8 }}>
      {buckets.map((b) => (
        <div
          key={b.startTs}
          title={`${new Date(b.startTs).toLocaleString('zh-CN')} · ${cellLabels[b.state]}${b.fails ? ` · 失败样本 ${b.fails}` : ''}`}
          style={{
            width: size,
            height: size,
            borderRadius: 2,
            background: cellColors[b.state],
            flexShrink: 1,
            minWidth: 2,
          }}
          aria-label={`${cellLabels[b.state]}`}
        />
      ))}
    </div>
  )
}
