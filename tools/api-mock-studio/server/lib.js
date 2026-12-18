/* ============================================================
   api-mock-studio · 纯逻辑（可测试）

   从 server/index.js 抽出来的原因：
   测试直接 import index.js 会触发 listen（顶层副作用）。
   把纯函数放这里，两边都能用，且能被单测覆盖。
   ============================================================ */

/**
 * 把 /users/:id 与 /users/42 匹配，返回参数对象；不匹配返回 null
 */
export function matchPath(pattern, actual) {
  const ps = pattern.split('/').filter(Boolean)
  const as = actual.split('/').filter(Boolean)
  if (ps.length !== as.length) return null

  const params = {}
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i]
    const a = as[i]
    if (p.startsWith(':')) {
      const name = p.slice(1)
      if (!name || !a) return null
      params[name] = decodeURIComponent(a)
    } else if (p !== a) {
      return null
    }
  }
  return params
}

/**
 * 在 routes 里找最匹配的一条：精确路径优先，其次参数路由（参数少的优先）
 */
export function findRoute(routes, method, urlPath) {
  const list = routes.filter((r) => r.method === method)

  const exact = list.find((r) => r.path === urlPath)
  if (exact) return { route: exact, params: {} }

  let best = null
  let bestParams = null
  for (const r of list) {
    const params = matchPath(r.path, urlPath)
    if (!params) continue
    const paramCount = Object.keys(params).length
    if (!best || paramCount < Object.keys(bestParams ?? {}).length) {
      best = r
      bestParams = params
    }
  }
  if (best) return { route: best, params: bestParams ?? {} }
  return null
}

/**
 * 把 {{name}} 替换成路径参数值。
 * 只做字符串替换，不做表达式求值——安全边界。
 */
export function interpolate(value, params) {
  if (typeof value === 'string') {
    return value.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, name) =>
      name in params ? params[name] : `{{${name}}}`,
    )
  }
  if (Array.isArray(value)) return value.map((v) => interpolate(v, params))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = interpolate(v, params)
    return out
  }
  return value
}

/** 过滤掉会导致响应拆分/安全问题的 header */
export function sanitizeHeaders(h) {
  const out = {}
  if (!h || typeof h !== 'object') return out
  for (const [k, v] of Object.entries(h)) {
    if (typeof k !== 'string' || typeof v !== 'string') continue
    const lower = k.toLowerCase()
    if (['content-length', 'transfer-encoding', 'connection', 'set-cookie'].includes(lower)) continue
    out[k] = v.slice(0, 500)
  }
  return out
}

export function isValidRoute(r) {
  return (
    r &&
    typeof r === 'object' &&
    typeof r.id === 'string' &&
    typeof r.method === 'string' &&
    typeof r.path === 'string'
  )
}
