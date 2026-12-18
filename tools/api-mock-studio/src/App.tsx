import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
} from 'react'
import { ToolShell, toMessage, LiveStatus } from '@sc/ui'
import {
  buildAxiosSnippet,
  buildCurl,
  buildFetchSnippet,
  buildMockBase,
  fillMockPath,
  filterLogs,
  mergeLogs,
  paramNames,
  parseImportPayload,
  reasonLabel,
} from './ui-utils'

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
  updatedAt?: number
}

interface LogEntry {
  seq: number
  ts: number
  method: string
  path: string
  query: string
  matched: boolean
  routeId: string | null
  status: number
  reason: string
  durationMs: number
  contentType: string | null
  headerKeys: string[]
  requestBody: string | null
  requestBodyTruncated: boolean
}

interface RoutesResponse {
  ok: boolean
  unchanged?: boolean
  revision?: number
  routes?: MockRoute[]
}

interface LogsResponse {
  ok: boolean
  logs: LogEntry[]
  latestSeq?: number
  epoch?: string
  total?: number
}

interface FormState {
  method: string
  path: string
  status: number
  delayMs: number
  description: string
  body: string
}

interface TestResult {
  url: string
  status: number
  body: string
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
 *   所以镜像页只保留引导条，不渲染表单和试调。
 */
const IS_STATIC_MIRROR =
  typeof window !== 'undefined' && window.location.hostname.endsWith('.pages.dev')

const IS_HTTPS = typeof window !== 'undefined' && window.location.protocol === 'https:'

/** 完整版（带后端）的地址。换域名时改这里，或构建时注入 VITE_FULL_VERSION_URL */
const FULL_VERSION_URL =
  import.meta.env.VITE_FULL_VERSION_URL || 'http://180.76.227.104/tools/api-mock-studio/'

const ORIGIN = typeof window !== 'undefined' ? window.location.origin : ''
/** mock 地址始终按当前页面动态拼，不在页面里写死 IP */
const MOCK_BASE_URL = buildMockBase(ORIGIN, BASE)

/** 每个浏览器一个随机 owner key，作为访问自己路由的 bearer 凭证 */
const OWNER_STORAGE_KEY = 'sc-api-mock-owner'

const FORM_DEFAULT: FormState = {
  method: 'GET',
  path: '/api/hello',
  status: 200,
  delayMs: 0,
  description: '',
  body: '{\n  "message": "hello from mock",\n  "id": "{{id}}"\n}',
}

const LOG_STATE_LIMIT = 500
const LOG_PAGE_SIZE = 20

function generateOwnerKey(): string {
  // randomUUID 只在安全上下文可用；IP + http 下走 getRandomValues（也是密码学随机）
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function getOwnerKey(): string {
  try {
    const saved = window.localStorage.getItem(OWNER_STORAGE_KEY)
    if (saved && /^[A-Za-z0-9_-]{16,128}$/.test(saved)) return saved
  } catch {
    /* localStorage 不可用（隐私模式等）：下面用内存里的 key 兜底 */
  }
  const key = generateOwnerKey()
  try {
    window.localStorage.setItem(OWNER_STORAGE_KEY, key)
  } catch {
    /* ignore */
  }
  return key
}

const OWNER_KEY = getOwnerKey()

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  // 只在真的有 body 时才声明 JSON。DELETE / 清空日志没有 body，
  // 若硬带 Content-Type: application/json，Fastify 会按“空 JSON 体”报 400。
  if (init?.body !== undefined && init?.body !== null) {
    headers.set('content-type', 'application/json')
  }
  headers.set('X-Mock-Owner', OWNER_KEY)

  const res = await fetch(`${BASE}${path}`, {
    ...init,
    cache: 'no-store',
    headers,
  })
  const data = (await res.json().catch(() => null)) as { message?: string } | null
  if (!res.ok) throw new Error(data?.message ?? `请求失败（${res.status}）`)
  if (!data) throw new Error('服务器返回了空响应')
  return data as T
}

/**
 * 复制到剪贴板。
 * http://<IP> 不是安全上下文，navigator.clipboard 不存在或不可用，
 * 所以必须有 textarea + execCommand 的降级路径。
 */
async function copyText(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      /* 降级 */
    }
  }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.position = 'fixed'
  ta.style.top = '0'
  ta.style.left = '-9999px'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } finally {
    document.body.removeChild(ta)
  }
  if (!ok) throw new Error('复制失败，请手动选择文本复制')
}

export function App() {
  const [routes, setRoutes] = useState<MockRoute[]>([])
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [form, setForm] = useState<FormState>(FORM_DEFAULT)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** X-1：屏幕阅读器播报（与 notice 同步） */
  const [announce, setAnnounce] = useState('')
  const [busy, setBusy] = useState(false)
  const [importing, setImporting] = useState(false)
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [paramValues, setParamValues] = useState<Record<string, Record<string, string>>>({})
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [onlyMissed, setOnlyMissed] = useState(false)
  const [logPage, setLogPage] = useState(1)
  const [expandedLogSeq, setExpandedLogSeq] = useState<number | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const routeRevisionRef = useRef<number | null>(null)
  const logCursorRef = useRef(0)
  const logEpochRef = useRef<string | null>(null)
  const pollInFlightRef = useRef(false)

  // 复制成功的提示 2.6 秒后自动消失
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 2600)
    return () => window.clearTimeout(timer)
  }, [notice])

  const flash = useCallback((message: string) => {
    setNotice(message)
    // X-1：同一句也播报给屏幕阅读器
    setAnnounce(message)
  }, [])

  const loadRoutes = useCallback(async (incremental = false) => {
    const revision = routeRevisionRef.current
    const query = incremental && revision !== null ? `?revision=${revision}` : ''
    const data = await requestJson<RoutesResponse>(`/api/routes${query}`)
    if (typeof data.revision === 'number') routeRevisionRef.current = data.revision
    // unchanged 响应不带 routes；保持当前列表不动
    if (Array.isArray(data.routes)) setRoutes(data.routes)
  }, [])

  const loadLogs = useCallback(async (incremental = false) => {
    const previousEpoch = logEpochRef.current
    const canIncremental = incremental && previousEpoch !== null
    const query = canIncremental ? `?sinceSeq=${logCursorRef.current}` : ''
    let data = await requestJson<LogsResponse>(`/api/logs${query}`)
    let full = !canIncremental

    // 别的标签页清空了日志，或服务重启：epoch 变化，必须重新全量拿
    if (canIncremental && data.epoch !== previousEpoch) {
      data = await requestJson<LogsResponse>('/api/logs')
      full = true
    }

    if (data.epoch) logEpochRef.current = data.epoch
    if (typeof data.latestSeq === 'number') logCursorRef.current = data.latestSeq
    const incoming = Array.isArray(data.logs) ? data.logs : []
    if (full) setLogs(incoming.slice(-LOG_STATE_LIMIT))
    else setLogs((prev) => mergeLogs(prev, incoming, LOG_STATE_LIMIT))
  }, [])

  useEffect(() => {
    // 静态镜像（CF Pages）上没有后端，跳过自动请求，避免满屏 404 报错
    if (IS_STATIC_MIRROR) {
      setLoaded(true)
      return
    }

    let cancelled = false
    const initial = async () => {
      try {
        await Promise.all([loadRoutes(false), loadLogs(false)])
      } catch (err) {
        if (!cancelled) setError(toMessage(err))
      } finally {
        if (!cancelled) setLoaded(true)
      }
    }
    void initial()

    const timer = window.setInterval(() => {
      if (cancelled || pollInFlightRef.current) return
      pollInFlightRef.current = true
      void (async () => {
        try {
          // 路由用 revision 条件拉；日志用 sinceSeq 增量拉
          await Promise.all([loadRoutes(true), loadLogs(true)])
        } catch (err) {
          if (!cancelled) setError(toMessage(err))
        } finally {
          pollInFlightRef.current = false
        }
      })()
    }, 4000)

    return () => {
      cancelled = true
      pollInFlightRef.current = false
      window.clearInterval(timer)
    }
  }, [loadRoutes, loadLogs])

  const refreshAll = useCallback(async () => {
    setError(null)
    try {
      await Promise.all([loadRoutes(false), loadLogs(false)])
    } catch (err) {
      setError(toMessage(err))
    }
  }, [loadRoutes, loadLogs])

  const handleCopy = useCallback(
    async (label: string, text: string) => {
      try {
        await copyText(text)
        flash(`已复制：${label}`)
      } catch (err) {
        setError(toMessage(err))
      }
    },
    [flash],
  )

  const handleSubmit = useCallback(async () => {
    setError(null)
    setBusy(true)
    try {
      let body: unknown
      try {
        body = JSON.parse(form.body)
      } catch {
        throw new Error('响应体不是合法 JSON，请检查括号和引号')
      }

      const payload = {
        method: form.method,
        path: form.path,
        status: form.status,
        delayMs: form.delayMs,
        description: form.description,
        body,
      }

      const editing = editingId
      if (editing) {
        await requestJson(`/api/routes/${editing}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        })
      } else {
        await requestJson('/api/routes', { method: 'POST', body: JSON.stringify(payload) })
      }

      await loadRoutes(false)
      setForm(FORM_DEFAULT)
      setEditingId(null)
      if (editing) {
        setParamValues((prev) => {
          const next = { ...prev }
          delete next[editing]
          return next
        })
      }
      flash(editing ? '路由已更新' : '路由已创建')
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(false)
    }
  }, [form, editingId, loadRoutes, flash])

  const startEditing = useCallback((route: MockRoute) => {
    setEditingId(route.id)
    setForm({
      method: route.method,
      path: route.path,
      status: route.status,
      delayMs: route.delayMs,
      description: route.description,
      body: JSON.stringify(route.body ?? {}, null, 2) ?? '{}',
    })
    setError(null)
    setConfirmDeleteId(null)
    window.requestAnimationFrame(() => {
      document.getElementById('m-path')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }, [])

  const cancelEditing = useCallback(() => {
    setEditingId(null)
    setForm(FORM_DEFAULT)
    setError(null)
  }, [])

  const handleDelete = useCallback(
    async (id: string) => {
      setError(null)
      setConfirmDeleteId(null)
      try {
        await requestJson(`/api/routes/${id}`, { method: 'DELETE' })
        await loadRoutes(false)
        if (editingId === id) {
          setEditingId(null)
          setForm(FORM_DEFAULT)
        }
        setParamValues((prev) => {
          const next = { ...prev }
          delete next[id]
          return next
        })
        flash('路由已删除')
      } catch (err) {
        setError(toMessage(err))
      }
    },
    [editingId, loadRoutes, flash],
  )

  const handleTry = useCallback(
    async (route: MockRoute) => {
      setError(null)
      setTestResult(null)
      try {
        const values = paramValues[route.id] ?? {}
        const mockPath = fillMockPath(route.path, values)
        const absoluteUrl = `${MOCK_BASE_URL}${mockPath}`
        // 带上 owner：404 提示只回显自己的路由，试调日志也能归到自己名下
        const res = await fetch(`${BASE}/mock${mockPath}`, {
          method: route.method,
          headers: { 'X-Mock-Owner': OWNER_KEY },
        })
        const text = await res.text()
        setTestResult({
          url: absoluteUrl,
          status: res.status,
          body: text.slice(0, 4000) || '（空响应）',
        })
        try {
          await loadLogs(true)
        } catch (err) {
          setError(toMessage(err))
        }
      } catch (err) {
        setError(toMessage(err))
      }
    },
    [paramValues, loadLogs],
  )

  const handleClearLogs = useCallback(async () => {
    setError(null)
    try {
      await requestJson('/api/logs', { method: 'DELETE' })
      setLogs([])
      await loadLogs(false)
      setLogPage(1)
      setExpandedLogSeq(null)
      flash('日志已清空')
    } catch (err) {
      setError(toMessage(err))
    }
  }, [loadLogs, flash])

  const handleExport = useCallback(() => {
    if (routes.length === 0) return
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      routes: routes.map((r) => ({
        method: r.method,
        path: r.path,
        status: r.status,
        delayMs: r.delayMs,
        headers: r.headers,
        body: r.body,
        description: r.description,
      })),
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const href = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = href
    a.download = `api-mock-routes-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(href), 1000)
    flash(`已导出 ${routes.length} 条路由`)
  }, [routes, flash])

  const handleImportChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0]
      // 先清空 value，同一个文件改完还能再次选择
      event.target.value = ''
      if (!file) return

      setError(null)
      setImporting(true)
      try {
        const list = parseImportPayload(await file.text())
        if (list.length === 0) {
          flash('文件里没有路由')
          return
        }

        let success = 0
        const failures: string[] = []
        for (const item of list) {
          const record =
            item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
          try {
            await requestJson('/api/routes', {
              method: 'POST',
              body: JSON.stringify({
                method: record.method,
                path: record.path,
                status: record.status,
                delayMs: record.delayMs,
                description: record.description,
                body: record.body,
                headers: record.headers,
              }),
            })
            success += 1
          } catch (err) {
            failures.push(toMessage(err))
          }
        }

        await loadRoutes(false)
        if (failures.length === 0) {
          flash(`已导入 ${success} 条路由`)
        } else {
          setError(
            `导入完成：成功 ${success} 条，失败 ${failures.length} 条。${failures
              .slice(0, 2)
              .join('；')}${failures.length > 2 ? '…' : ''}`,
          )
        }
      } catch (err) {
        setError(toMessage(err))
      } finally {
        setImporting(false)
      }
    },
    [loadRoutes, flash],
  )

  const setParamValue = useCallback((routeId: string, name: string, value: string) => {
    setParamValues((prev) => ({
      ...prev,
      [routeId]: { ...(prev[routeId] ?? {}), [name]: value },
    }))
  }, [])

  const filteredLogs = filterLogs(logs, onlyMissed)
  const orderedLogs = [...filteredLogs].reverse()
  const pageCount = Math.max(1, Math.ceil(orderedLogs.length / LOG_PAGE_SIZE))
  const currentPage = Math.min(logPage, pageCount)
  const pageLogs = orderedLogs.slice(
    (currentPage - 1) * LOG_PAGE_SIZE,
    currentPage * LOG_PAGE_SIZE,
  )

  return (
    <ToolShell
      title="API Mock 工作室"
      subtitle="把接口约定变成可用的 mock 服务：写几个响应模板，立刻拿到可调用的地址——前端不用等后端。"
      slug="api-mock-studio"
    >
      {/* X-1：屏幕阅读器播报（视觉上不可见） */}
      <LiveStatus message={announce} />
      {IS_STATIC_MIRROR ? (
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
            而当前页面托管在 Cloudflare Pages（只有静态文件）。本页不提供表单和试调。
            <br />
            完整功能请到：{' '}
            <a href={FULL_VERSION_URL} target="_blank" rel="noopener noreferrer">
              {FULL_VERSION_URL}
            </a>
          </p>
          <p className="sc-hint" style={{ marginTop: 'var(--sc-space-2)' }}>
            完整版目前只支持 HTTP 调用：HTTPS 页面里的 fetch 会被浏览器按混合内容拦截，
            请在终端用 curl，或直接打开上面的 http 页面。
          </p>
        </div>
      ) : (
        <div className="sc-stack" style={{ gap: 'var(--sc-space-5)' }}>
          {/* 服务状态 */}
          <div className="sc-card" style={{ background: 'var(--sc-ink-100)' }}>
            <div className="sc-row-between sc-wrap" style={{ gap: 'var(--sc-space-3)' }}>
              <div>
                <strong style={{ fontSize: 'var(--sc-text-sm)' }}>Mock 服务</strong>
                <p className="sc-hint" style={{ marginTop: 2 }}>
                  {loaded ? `运行中 · 已有 ${routes.length} 条路由` : '正在连接后端…'}
                </p>
              </div>
              <button type="button" className="sc-btn sc-btn-sm" onClick={() => void refreshAll()}>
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
              外部调用地址：
              <code style={{ wordBreak: 'break-all' }}>
                {MOCK_BASE_URL}/&lt;你配的路径&gt;
              </code>
              <br />
              例：<code>curl {MOCK_BASE_URL}/users/42</code>
            </div>

            <p className="sc-hint" style={{ marginTop: 'var(--sc-space-2)' }}>
              路由按当前浏览器隔离：换浏览器或清除本站数据后需要重新创建（可用导入/导出迁移）。
            </p>
            <p className="sc-hint">
              当前服务只提供 HTTP 调用：HTTPS 页面无法直接 fetch，请在终端用 curl 测试。
            </p>
            {IS_HTTPS && (
              <p className="sc-hint" style={{ color: 'var(--sc-warning)' }} role="alert">
                当前页面是 HTTPS，而 mock 服务是 HTTP —— 浏览器会拦截这里的 fetch；请用 curl
                或打开 HTTP 完整版。
              </p>
            )}
          </div>

          {/* 错误 / 提示 */}
          {error && (
            <div className="sc-card" style={{ borderColor: 'var(--sc-danger)' }} role="alert">
              <strong style={{ color: 'var(--sc-danger)', fontSize: 'var(--sc-text-sm)' }}>
                出错了
              </strong>
              <p style={{ fontSize: 'var(--sc-text-sm)', marginTop: 4 }}>{error}</p>
            </div>
          )}
          {notice && (
            <div
              className="sc-card"
              style={{
                borderColor: 'var(--sc-success)',
                background: 'rgba(16, 185, 129, 0.06)',
                padding: 'var(--sc-space-3) var(--sc-space-4)',
              }}
              role="status"
            >
              <span style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-success)' }}>
                {notice}
              </span>
            </div>
          )}

          {/* 新建 / 编辑路由 */}
          <div className="sc-card">
            <div className="sc-row-between sc-wrap" style={{ marginBottom: 'var(--sc-space-3)' }}>
              <h3 style={{ fontSize: 'var(--sc-text-base)' }}>
                {editingId ? '编辑 mock 路由' : '新建 mock 路由'}
              </h3>
              {editingId && (
                <span className="sc-badge sc-badge-neutral">正在编辑，不会影响其它路由</span>
              )}
            </div>

            <div
              style={{
                display: 'grid',
                gap: 'var(--sc-space-3)',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))',
              }}
            >
              <div>
                <label className="sc-label" htmlFor="m-method">
                  方法
                </label>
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
                <label className="sc-label" htmlFor="m-path">
                  路径
                </label>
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
                <label className="sc-label" htmlFor="m-status">
                  状态码
                </label>
                <input
                  id="m-status"
                  className="sc-input"
                  type="number"
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: Number(e.target.value) })}
                />
              </div>
              <div>
                <label className="sc-label" htmlFor="m-delay">
                  延迟 (ms)
                </label>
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
                <label className="sc-label" htmlFor="m-desc">
                  说明（可选）
                </label>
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
              <label className="sc-label" htmlFor="m-body">
                响应体（JSON）
              </label>
              <textarea
                id="m-body"
                className="sc-textarea"
                value={form.body}
                onChange={(e) => setForm({ ...form, body: e.target.value })}
                aria-invalid={Boolean(error)}
              />
              <p className="sc-hint">
                模板支持 {'{{param}}'}、{'{{param|默认值}}'}、{'{{now}}'}、{'{{uuid}}'}
                ——只做替换，不执行表达式。
                <br />
                {'{{param}}'} 的取值来源（优先级从高到低）：路径参数（/users/:id → {'{{id}}'}）、
                query 字符串（?q=hello → {'{{q}}'}）、JSON 请求体（{'{"a":1}'} → {'{{a}}'}、
                嵌套用 {'{{user.name}}'}）。都没找到且没写默认值 → 输出空串。
              </p>
            </div>

            <div
              className="sc-row sc-wrap"
              style={{ marginTop: 'var(--sc-space-3)', gap: 'var(--sc-space-2)' }}
            >
              <button
                type="button"
                className="sc-btn sc-btn-primary"
                onClick={() => void handleSubmit()}
                disabled={busy}
              >
                {busy
                  ? editingId
                    ? '保存中…'
                    : '创建中…'
                  : editingId
                    ? '保存修改'
                    : '创建路由'}
              </button>
              {editingId && (
                <button
                  type="button"
                  className="sc-btn"
                  onClick={cancelEditing}
                  disabled={busy}
                >
                  取消编辑
                </button>
              )}
            </div>
          </div>

          {/* 路由列表 */}
          <section className="sc-card">
            <div className="sc-row-between sc-wrap" style={{ marginBottom: 'var(--sc-space-3)' }}>
              <h3 style={{ fontSize: 'var(--sc-text-base)' }}>已有路由 {routes.length}</h3>
              <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)' }}>
                <button
                  type="button"
                  className="sc-btn sc-btn-ghost sc-btn-sm"
                  onClick={handleExport}
                  disabled={routes.length === 0}
                >
                  导出 JSON
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn-ghost sc-btn-sm"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={importing}
                >
                  {importing ? '导入中…' : '导入 JSON'}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={(e) => void handleImportChange(e)}
                />
              </div>
            </div>

            {routes.length === 0 ? (
              <div className="sc-empty" style={{ padding: 'var(--sc-space-5)' }}>
                <strong>还没有 mock 路由</strong>
                <p style={{ fontSize: 'var(--sc-text-sm)', maxWidth: 360 }}>
                  在上面配一条，比如 <code>GET /users/:id</code>，然后就能用 curl 调它了。
                </p>
              </div>
            ) : (
              <div className="sc-stack" style={{ gap: 'var(--sc-space-2)' }}>
                {routes.map((r) => {
                  const names = paramNames(r.path)
                  const values = paramValues[r.id] ?? {}
                  const mockPath = fillMockPath(r.path, values)
                  const url = `${MOCK_BASE_URL}${mockPath}`
                  const curl = buildCurl(url, r.method)
                  const fetchSnippet = buildFetchSnippet(url, r.method)
                  const axiosSnippet = buildAxiosSnippet(url, r.method)

                  return (
                    <div
                      key={r.id}
                      className="sc-card"
                      style={{ padding: 'var(--sc-space-3) var(--sc-space-4)' }}
                    >
                      <div
                        className="sc-row sc-wrap"
                        style={{ gap: 'var(--sc-space-2)' }}
                      >
                        <span className="sc-badge sc-mono">{r.method}</span>
                        <code style={{ fontSize: 'var(--sc-text-sm)', fontWeight: 550 }}>
                          {r.path}
                        </code>
                        <span className="sc-badge sc-badge-neutral">{r.status}</span>
                        {r.delayMs > 0 && (
                          <span className="sc-badge sc-badge-neutral">{r.delayMs}ms</span>
                        )}
                        <div style={{ flex: 1 }} />
                        <button
                          type="button"
                          className="sc-btn sc-btn-ghost sc-btn-sm"
                          onClick={() => void handleTry(r)}
                        >
                          试调
                        </button>
                        <button
                          type="button"
                          className="sc-btn sc-btn-ghost sc-btn-sm"
                          onClick={() => void handleCopy('curl', curl)}
                        >
                          复制 curl
                        </button>
                        <button
                          type="button"
                          className="sc-btn sc-btn-ghost sc-btn-sm"
                          onClick={() => startEditing(r)}
                        >
                          编辑
                        </button>
                        {confirmDeleteId === r.id ? (
                          <>
                            <button
                              type="button"
                              className="sc-btn sc-btn-danger sc-btn-sm"
                              onClick={() => void handleDelete(r.id)}
                            >
                              确认删除
                            </button>
                            <button
                              type="button"
                              className="sc-btn sc-btn-ghost sc-btn-sm"
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              取消
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="sc-btn sc-btn-ghost sc-btn-sm"
                            onClick={() => setConfirmDeleteId(r.id)}
                            aria-label={`删除 ${r.method} ${r.path}`}
                          >
                            删除
                          </button>
                        )}
                      </div>

                      {names.length > 0 && (
                        <div
                          className="sc-row sc-wrap"
                          style={{ gap: 'var(--sc-space-2)', marginTop: 'var(--sc-space-2)' }}
                        >
                          <span className="sc-hint" style={{ marginTop: 0 }}>
                            试调参数
                          </span>
                          {names.map((name) => (
                            <label
                              key={name}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                                fontSize: 'var(--sc-text-xs)',
                                color: 'var(--sc-ink-400)',
                              }}
                            >
                              <code>:{name}</code>
                              <input
                                className="sc-input"
                                style={{ width: 120, padding: '5px 8px', minHeight: 30 }}
                                value={values[name] ?? ''}
                                onChange={(e) => setParamValue(r.id, name, e.target.value)}
                                placeholder="123"
                                aria-label={`${r.method} ${r.path} 的 ${name} 参数`}
                              />
                            </label>
                          ))}
                        </div>
                      )}

                      {r.description && (
                        <p className="sc-hint" style={{ marginTop: 4 }}>
                          {r.description}
                        </p>
                      )}

                      <details style={{ marginTop: 'var(--sc-space-2)' }}>
                        <summary
                          style={{
                            cursor: 'pointer',
                            fontSize: 'var(--sc-text-xs)',
                            color: 'var(--sc-ink-400)',
                          }}
                        >
                          fetch / axios 调用片段
                        </summary>
                        <div style={{ marginTop: 'var(--sc-space-2)' }}>
                          <pre style={codeBlock}>{fetchSnippet}</pre>
                          <div className="sc-row sc-wrap" style={{ marginTop: 6, gap: 6 }}>
                            <button
                              type="button"
                              className="sc-btn sc-btn-ghost sc-btn-sm"
                              onClick={() => void handleCopy('fetch', fetchSnippet)}
                            >
                              复制 fetch
                            </button>
                          </div>
                          <pre style={{ ...codeBlock, marginTop: 'var(--sc-space-2)' }}>
                            {axiosSnippet}
                          </pre>
                          <div className="sc-row sc-wrap" style={{ marginTop: 6, gap: 6 }}>
                            <button
                              type="button"
                              className="sc-btn sc-btn-ghost sc-btn-sm"
                              onClick={() => void handleCopy('axios', axiosSnippet)}
                            >
                              复制 axios
                            </button>
                          </div>
                        </div>
                      </details>
                    </div>
                  )
                })}
              </div>
            )}

            {testResult && (
              <div style={{ marginTop: 'var(--sc-space-3)' }} role="status">
                <div
                  className="sc-row sc-wrap"
                  style={{ gap: 'var(--sc-space-2)', marginBottom: 4 }}
                >
                  <span className="sc-hint" style={{ marginTop: 0 }}>
                    试调结果
                  </span>
                  <span
                    className="sc-badge sc-badge-neutral sc-mono"
                    style={{ whiteSpace: 'normal', wordBreak: 'break-all' }}
                  >
                    {testResult.url}
                  </span>
                  <span
                    className="sc-badge"
                    style={{
                      background: 'transparent',
                      border: `1px solid ${
                        testResult.status < 400 ? 'var(--sc-success)' : 'var(--sc-danger)'
                      }`,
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
            <div className="sc-row-between sc-wrap" style={{ marginBottom: 'var(--sc-space-3)' }}>
              <h3 style={{ fontSize: 'var(--sc-text-base)' }}>
                最近请求 {filteredLogs.length}
                {filteredLogs.length !== logs.length ? ` / ${logs.length}` : ''}
              </h3>
              <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)' }}>
                <label
                  className="sc-row"
                  style={{
                    gap: 6,
                    fontSize: 'var(--sc-text-xs)',
                    color: 'var(--sc-ink-400)',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={onlyMissed}
                    onChange={(e) => {
                      setOnlyMissed(e.target.checked)
                      setLogPage(1)
                    }}
                  />
                  只看未命中
                </label>
                <button
                  type="button"
                  className="sc-btn sc-btn-ghost sc-btn-sm"
                  onClick={() => void handleClearLogs()}
                  disabled={logs.length === 0}
                >
                  清空日志
                </button>
              </div>
            </div>

            {logs.length === 0 ? (
              <p className="sc-hint">
                还没有外部请求。用 curl 调一下 <code>{MOCK_BASE_URL}/...</code> 试试。
              </p>
            ) : filteredLogs.length === 0 ? (
              <p className="sc-hint">没有未命中的请求。</p>
            ) : (
              <>
                <div style={{ overflowX: 'auto' }}>
                  <table
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      fontSize: 'var(--sc-text-xs)',
                      minWidth: 560,
                    }}
                  >
                    <thead>
                      <tr style={{ textAlign: 'left', color: 'var(--sc-ink-400)' }}>
                        <th style={th}>时间</th>
                        <th style={th}>方法</th>
                        <th style={th}>路径</th>
                        <th style={th}>状态</th>
                        <th style={th}>命中</th>
                        <th style={th}>耗时</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageLogs.map((l) => {
                        const expanded = expandedLogSeq === l.seq
                        const toggle = () =>
                          setExpandedLogSeq((prev) => (prev === l.seq ? null : l.seq))
                        return (
                          <Fragment key={l.seq}>
                            <tr
                              style={{ borderTop: 'var(--sc-border)', cursor: 'pointer' }}
                              onClick={toggle}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault()
                                  toggle()
                                }
                              }}
                              tabIndex={0}
                              aria-expanded={expanded}
                              title="点击展开请求详情"
                            >
                              <td style={td} className="sc-mono">
                                {new Date(l.ts).toLocaleTimeString('zh-CN')}
                              </td>
                              <td style={td} className="sc-mono">
                                {l.method}
                              </td>
                              <td style={td} className="sc-mono">
                                {l.path}
                              </td>
                              <td style={td} className="sc-mono">
                                {l.status}
                              </td>
                              <td
                                style={td}
                                title={l.matched ? '命中' : reasonLabel(l.reason)}
                              >
                                {l.matched ? '✓' : '—'}
                              </td>
                              <td style={td} className="sc-mono">
                                {l.durationMs} ms
                              </td>
                            </tr>
                            {expanded && (
                              <tr>
                                <td
                                  colSpan={6}
                                  style={{
                                    padding: 0,
                                    background: 'var(--sc-ink-100)',
                                    borderTop: 'var(--sc-border)',
                                    whiteSpace: 'normal',
                                  }}
                                >
                                  <div
                                    style={{
                                      display: 'grid',
                                      gap: 6,
                                      padding: 'var(--sc-space-3)',
                                      fontSize: 'var(--sc-text-xs)',
                                      color: 'var(--sc-ink-400)',
                                      lineHeight: 1.7,
                                    }}
                                  >
                                    <div>
                                      <strong>原因：</strong>
                                      {reasonLabel(l.reason)}
                                    </div>
                                    <div>
                                      <strong>真实耗时：</strong>
                                      {l.durationMs} ms（含配置的延迟）
                                    </div>
                                    <div style={{ wordBreak: 'break-all' }}>
                                      <strong>查询串：</strong>
                                      <code>{l.query || '（无）'}</code>
                                    </div>
                                    <div style={{ wordBreak: 'break-all' }}>
                                      <strong>Content-Type：</strong>
                                      <code>{l.contentType ?? '（无）'}</code>
                                    </div>
                                    <div style={{ wordBreak: 'break-all' }}>
                                      <strong>请求头键名（值不记录）：</strong>
                                      <code>
                                        {l.headerKeys.length > 0
                                          ? l.headerKeys.join(', ')
                                          : '（无）'}
                                      </code>
                                    </div>
                                    <div>
                                      <strong>请求体{l.requestBodyTruncated ? '（已截断）' : ''}：</strong>
                                      {l.requestBody !== null ? (
                                        <pre
                                          style={{
                                            margin: '4px 0 0',
                                            padding: 'var(--sc-space-2)',
                                            background: 'var(--sc-ink-50)',
                                            borderRadius: 'var(--sc-radius-sm)',
                                            whiteSpace: 'pre-wrap',
                                            overflowX: 'auto',
                                          }}
                                        >
                                          {l.requestBody}
                                        </pre>
                                      ) : (
                                        <span>（无）</span>
                                      )}
                                    </div>
                                    <div style={{ wordBreak: 'break-all' }}>
                                      <strong>Route ID：</strong>
                                      <code>{l.routeId ?? '（未命中）'}</code>
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {filteredLogs.length > LOG_PAGE_SIZE && (
                  <div
                    className="sc-row-between sc-wrap"
                    style={{ marginTop: 'var(--sc-space-3)' }}
                  >
                    <span className="sc-hint" style={{ marginTop: 0 }}>
                      第 {currentPage} / {pageCount} 页 · 每页 {LOG_PAGE_SIZE} 条（点击行看详情）
                    </span>
                    <div className="sc-row" style={{ gap: 6 }}>
                      <button
                        type="button"
                        className="sc-btn sc-btn-sm"
                        disabled={currentPage <= 1}
                        onClick={() => setLogPage(Math.max(1, currentPage - 1))}
                      >
                        上一页
                      </button>
                      <button
                        type="button"
                        className="sc-btn sc-btn-sm"
                        disabled={currentPage >= pageCount}
                        onClick={() => setLogPage(Math.min(pageCount, currentPage + 1))}
                      >
                        下一页
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </ToolShell>
  )
}

const th: CSSProperties = { padding: '6px 8px', fontWeight: 550, whiteSpace: 'nowrap' }
const td: CSSProperties = {
  padding: '6px 8px',
  color: 'var(--sc-ink-600)',
  whiteSpace: 'nowrap',
}
const codeBlock: CSSProperties = {
  margin: 0,
  padding: 'var(--sc-space-2)',
  background: 'var(--sc-ink-100)',
  borderRadius: 'var(--sc-radius-sm)',
  fontSize: 'var(--sc-text-xs)',
  fontFamily: 'var(--sc-font-mono)',
  whiteSpace: 'pre-wrap',
  overflowX: 'auto',
  wordBreak: 'break-all',
}

