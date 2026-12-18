import { useState, useEffect, useCallback } from 'react'
import { ToolShell, toMessage } from '@sc/ui'

/* ============================================================
   API Mock 工作室
   配几条 mock 路由 → 立刻获得可被 curl 调用的真实地址
   ============================================================ */

interface MockRoute {
  id: string
  method: string
  path: string
  status: number
  delayMs: number
  headers: Record<string, string>
  body: unknown
  description: string
  createdAt: number
}

interface LogEntry {
  ts: number
  method: string
  path: string
  matched: boolean
  routeId: string | null
  status: number
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

/**
 * 子路径部署时的 base（如 /tools/api-mock-studio/）。
 * 所有后端请求都必须带上它 —— 否则部署到子路径后
 * /api/routes 会跑到站点根，被打到别的服务上。
 */
const BASE = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '')

/**
 * 判断当前是不是跑在静态镜像（Cloudflare Pages）上。
 *
 * 这个工具是「静态前端 + 常驻 Node 后端」的架构：
 * - 自建服务器：前端和后端同源，直接走相对路径，功能完整
 * - Cloudflare Pages：只有静态文件，没有后端。
 *   而且页面是 HTTPS、后端是 HTTP —— 浏览器会按「混合内容」拦掉请求。
 *   所以镜像页只能展示界面，不能真实调用；要给出明确提示和跳转。
 */
const IS_STATIC_MIRROR =
  typeof window !== 'undefined' && window.location.hostname.endsWith('.pages.dev')

/** 完整版（带后端）的地址 */
const FULL_VERSION_URL = 'http://180.76.227.104/tools/api-mock-studio/'

const FORM_DEFAULT = {
  method: 'GET',
  path: '/api/hello',
  status: 200,
  delayMs: 0,
  description: '',
  body: '{\n  "message": "hello from mock",\n  "id": "{{id}}"\n}',
}

export function App() {
  const [routes, setRoutes] = useState<MockRoute[]>([])
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [form, setForm] = useState(FORM_DEFAULT)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [testResult, setTestResult] = useState<{ url: string; status: number; body: string } | null>(null)
  const [loaded, setLoaded] = useState(false)

  const api = useCallback(async (path: string, init?: RequestInit) => {
    const res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.message ?? `请求失败（${res.status}）`)
    return data
  }, [])

  const refresh = useCallback(async () => {
    try {
      const [r, l] = await Promise.all([api('/api/routes'), api('/api/logs')])
      setRoutes(r.routes ?? [])
      setLogs(l.logs ?? [])
    } catch (err) {
      setError(toMessage(err))
    }
  }, [api])

  useEffect(() => {
    // 静态镜像（CF Pages）上没有后端，跳过自动请求，避免满屏 404 报错
    if (IS_STATIC_MIRROR) {
      setLoaded(true)
      return
    }
    refresh().finally(() => setLoaded(true))
    const timer = setInterval(refresh, 4000)
    return () => clearInterval(timer)
  }, [refresh])

  const handleCreate = useCallback(async () => {
    setError(null)
    setBusy(true)
    try {
      let body: unknown
      try {
        body = JSON.parse(form.body)
      } catch {
        throw new Error('响应体不是合法 JSON，请检查括号和引号')
      }

      await api('/api/routes', {
        method: 'POST',
        body: JSON.stringify({
          method: form.method,
          path: form.path,
          status: form.status,
          delayMs: form.delayMs,
          description: form.description,
          body,
        }),
      })
      await refresh()
      setForm((f) => ({ ...f, path: f.path + (f.path.endsWith('/x') ? '' : '') }))
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(false)
    }
  }, [form, api, refresh])

  const handleDelete = useCallback(
    async (id: string) => {
      try {
        await api(`/api/routes/${id}`, { method: 'DELETE' })
        await refresh()
      } catch (err) {
        setError(toMessage(err))
      }
    },
    [api, refresh],
  )

  const handleTry = useCallback(
    async (route: MockRoute) => {
      setError(null)
      setTestResult(null)
      try {
        // 把 :id 这类参数替换成示例值，方便直接试
        const url = route.path.replace(/:([a-zA-Z0-9_]+)/g, '123')
        const res = await fetch(`${BASE}/mock${url}`, { method: route.method })
        const text = await res.text()
        setTestResult({ url: `/mock${url}`, status: res.status, body: text.slice(0, 2000) })
      } catch (err) {
        setError(toMessage(err))
      }
    },
    [],
  )

  return (
    <ToolShell
      title="API Mock 工作室"
      subtitle="把接口约定变成可用的 mock 服务：写几个响应模板，立刻拿到可调用的地址——前端不用等后端。"
      slug="api-mock-studio"
      sourceUrl="https://github.com/TODO/software_collection/tree/main/tools/api-mock-studio"
    >
      <div className="sc-stack" style={{ gap: 'var(--sc-space-5)' }}>
        {/* 静态镜像提示：CF Pages 没有后端 */}
        {IS_STATIC_MIRROR && (
          <div
            className="sc-card"
            style={{
              borderColor: 'var(--sc-warning)',
              background: 'rgba(245, 158, 11, 0.08)',
            }}
            role="status"
          >
            <strong style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-warning)' }}>
              这是静态镜像页，后端不在这里
            </strong>
            <p style={{ fontSize: 'var(--sc-text-sm)', marginTop: 4, lineHeight: 1.7 }}>
              这个工具需要常驻 Node 后端（mock 服务要真的能被 curl 调用），
              而当前页面托管在 Cloudflare Pages（只有静态文件）。
              <br />
              完整功能请到：{' '}
              <a href={FULL_VERSION_URL} target="_blank" rel="noopener noreferrer">
                {FULL_VERSION_URL}
              </a>
            </p>
          </div>
        )}

        {/* 服务状态 */}
        <div className="sc-card" style={{ background: 'var(--sc-ink-100)' }}>
          <div className="sc-row-between sc-wrap" style={{ gap: 'var(--sc-space-3)' }}>
            <div>
              <strong style={{ fontSize: 'var(--sc-text-sm)' }}>Mock 服务</strong>
              <p className="sc-hint" style={{ marginTop: 2 }}>
                {loaded
                  ? `运行中 · 已有 ${routes.length} 条路由`
                  : '正在连接后端…'}
              </p>
            </div>
            <button type="button" className="sc-btn sc-btn-sm" onClick={refresh}>
              刷新
            </button>
          </div>
          <div
            style={{
              marginTop: 'var(--sc-space-3)',
              padding: 'var(--sc-space-2) var(--sc-space-3)',
              background: 'var(--sc-ink-50)',
              borderRadius: 'var(--sc-radius-sm)',
              fontFamily: 'var(--sc-font-mono)',
              fontSize: 'var(--sc-text-xs)',
              color: 'var(--sc-ink-500)',
              overflowX: 'auto',
            }}
          >
            外部调用地址：<code>/mock/&lt;你配的路径&gt;</code>
            <br />
            例：<code>curl {typeof window !== 'undefined' ? window.location.origin : ''}/mock/users/42</code>
          </div>
        </div>

        {/* 错误 */}
        {error && (
          <div className="sc-card" style={{ borderColor: 'var(--sc-danger)' }} role="alert">
            <strong style={{ color: 'var(--sc-danger)', fontSize: 'var(--sc-text-sm)' }}>出错了</strong>
            <p style={{ fontSize: 'var(--sc-text-sm)', marginTop: 4 }}>{error}</p>
          </div>
        )}

        {/* 新建路由 */}
        <div className="sc-card">
          <h3 style={{ fontSize: 'var(--sc-text-base)', marginBottom: 'var(--sc-space-3)' }}>
            新建 mock 路由
          </h3>

          <div style={{ display: 'grid', gap: 'var(--sc-space-3)', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))' }}>
            <div>
              <label className="sc-label" htmlFor="m-method">方法</label>
              <select
                id="m-method"
                className="sc-select"
                value={form.method}
                onChange={(e) => setForm({ ...form, method: e.target.value })}
              >
                {METHODS.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </div>
            <div style={{ gridColumn: 'span 2' }}>
              <label className="sc-label" htmlFor="m-path">路径</label>
              <input
                id="m-path"
                className="sc-input"
                value={form.path}
                onChange={(e) => setForm({ ...form, path: e.target.value })}
                placeholder="/users/:id"
              />
              <p className="sc-hint">支持 :id 这类路径参数，响应里可用 {'{{id}}'} 引用</p>
            </div>
            <div>
              <label className="sc-label" htmlFor="m-status">状态码</label>
              <input
                id="m-status"
                className="sc-input"
                type="number"
                value={form.status}
                onChange={(e) => setForm({ ...form, status: Number(e.target.value) })}
              />
            </div>
            <div>
              <label className="sc-label" htmlFor="m-delay">延迟 (ms)</label>
              <input
                id="m-delay"
                className="sc-input"
                type="number"
                value={form.delayMs}
                onChange={(e) => setForm({ ...form, delayMs: Number(e.target.value) })}
                placeholder="0"
              />
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <label className="sc-label" htmlFor="m-desc">说明（可选）</label>
              <input
                id="m-desc"
                className="sc-input"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="这个接口是干嘛的"
              />
            </div>
          </div>

          <div style={{ marginTop: 'var(--sc-space-3)' }}>
            <label className="sc-label" htmlFor="m-body">响应体（JSON）</label>
            <textarea
              id="m-body"
              className="sc-textarea"
              value={form.body}
              onChange={(e) => setForm({ ...form, body: e.target.value })}
              aria-invalid={Boolean(error)}
            />
          </div>

          <div className="sc-row sc-wrap" style={{ marginTop: 'var(--sc-space-3)', gap: 'var(--sc-space-2)' }}>
            <button
              type="button"
              className="sc-btn sc-btn-primary"
              onClick={handleCreate}
              disabled={busy}
            >
              {busy ? '创建中…' : '创建路由'}
            </button>
          </div>
        </div>

        {/* 路由列表 */}
        <section className="sc-card">
          <h3 style={{ fontSize: 'var(--sc-text-base)', marginBottom: 'var(--sc-space-3)' }}>
            已有路由 {routes.length}
          </h3>

          {routes.length === 0 ? (
            <div className="sc-empty" style={{ padding: 'var(--sc-space-5)' }}>
              <strong>还没有 mock 路由</strong>
              <p style={{ fontSize: 'var(--sc-text-sm)', maxWidth: 360 }}>
                在上面配一条，比如 <code>GET /users/:id</code>，然后就能用 curl 调它了。
              </p>
            </div>
          ) : (
            <div className="sc-stack" style={{ gap: 'var(--sc-space-2)' }}>
              {routes.map((r) => (
                <div
                  key={r.id}
                  className="sc-card"
                  style={{ padding: 'var(--sc-space-3) var(--sc-space-4)' }}
                >
                  <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)' }}>
                    <span className="sc-badge sc-mono">{r.method}</span>
                    <code style={{ fontSize: 'var(--sc-text-sm)', fontWeight: 550 }}>{r.path}</code>
                    <span className="sc-badge sc-badge-neutral">{r.status}</span>
                    {r.delayMs > 0 && (
                      <span className="sc-badge sc-badge-neutral">{r.delayMs}ms</span>
                    )}
                    <div style={{ flex: 1 }} />
                    <button
                      type="button"
                      className="sc-btn sc-btn-ghost sc-btn-sm"
                      onClick={() => handleTry(r)}
                    >
                      试调
                    </button>
                    <button
                      type="button"
                      className="sc-btn sc-btn-ghost sc-btn-sm"
                      onClick={() => handleDelete(r.id)}
                      aria-label={`删除 ${r.method} ${r.path}`}
                    >
                      删除
                    </button>
                  </div>
                  {r.description && (
                    <p className="sc-hint" style={{ marginTop: 4 }}>{r.description}</p>
                  )}
                </div>
              ))}
            </div>
          )}

          {testResult && (
            <div style={{ marginTop: 'var(--sc-space-3)' }}>
              <div className="sc-row" style={{ gap: 'var(--sc-space-2)', marginBottom: 4 }}>
                <span className="sc-badge sc-badge-neutral sc-mono">{testResult.url}</span>
                <span
                  className="sc-badge"
                  style={{
                    background: 'transparent',
                    border: `1px solid ${testResult.status < 400 ? 'var(--sc-success)' : 'var(--sc-danger)'}`,
                    color: testResult.status < 400 ? 'var(--sc-success)' : 'var(--sc-danger)',
                  }}
                >
                  {testResult.status}
                </span>
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: 'var(--sc-space-3)',
                  background: 'var(--sc-ink-100)',
                  borderRadius: 'var(--sc-radius-sm)',
                  fontSize: 'var(--sc-text-xs)',
                  fontFamily: 'var(--sc-font-mono)',
                  whiteSpace: 'pre-wrap',
                  overflowX: 'auto',
                }}
              >
                {testResult.body}
              </pre>
            </div>
          )}
        </section>

        {/* 请求日志 */}
        <section className="sc-card">
          <div className="sc-row-between" style={{ marginBottom: 'var(--sc-space-3)' }}>
            <h3 style={{ fontSize: 'var(--sc-text-base)' }}>最近请求 {logs.length}</h3>
            <button
              type="button"
              className="sc-btn sc-btn-ghost sc-btn-sm"
              onClick={async () => {
                try {
                  await api('/api/logs', { method: 'DELETE' })
                  await refresh()
                } catch (err) {
                  setError(toMessage(err))
                }
              }}
            >
              清空日志
            </button>
          </div>

          {logs.length === 0 ? (
            <p className="sc-hint">还没有外部请求。用 curl 调一下 <code>/mock/...</code> 试试。</p>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--sc-text-xs)', minWidth: 420 }}>
                <thead>
                  <tr style={{ textAlign: 'left', color: 'var(--sc-ink-400)' }}>
                    <th style={th}>时间</th>
                    <th style={th}>方法</th>
                    <th style={th}>路径</th>
                    <th style={th}>状态</th>
                    <th style={th}>命中</th>
                  </tr>
                </thead>
                <tbody>
                  {[...logs].reverse().slice(0, 30).map((l, i) => (
                    <tr key={i} style={{ borderTop: 'var(--sc-border)' }}>
                      <td style={td} className="sc-mono">{new Date(l.ts).toLocaleTimeString('zh-CN')}</td>
                      <td style={td} className="sc-mono">{l.method}</td>
                      <td style={td} className="sc-mono">{l.path}</td>
                      <td style={td} className="sc-mono">{l.status}</td>
                      <td style={td}>{l.matched ? '✓' : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </ToolShell>
  )
}

const th: React.CSSProperties = { padding: '6px 8px', fontWeight: 550, whiteSpace: 'nowrap' }
const td: React.CSSProperties = { padding: '6px 8px', color: 'var(--sc-ink-600)', whiteSpace: 'nowrap' }

