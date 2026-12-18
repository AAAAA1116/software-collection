/* ============================================================
   api-mock-studio · 纯逻辑（可测试）

   从 server/index.js 抽出来的原因：
   测试直接 import index.js 会触发 listen（顶层副作用）。
   把纯函数放这里，两边都能用，且能被单测覆盖。
   ============================================================ */

import { randomUUID } from 'node:crypto'

/** 后端只接受这 5 个方法；前端下拉框只是 UI，API 直连也必须过这一关 */
export const ALLOWED_METHODS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const ALLOWED_METHOD_SET = new Set(ALLOWED_METHODS)

/** 小写 get / 前后空格统一成 GET；不做任意字符串透传 */
export function normalizeMethod(value) {
  return String(value ?? 'GET').trim().toUpperCase()
}

export function isAllowedMethod(method) {
  return ALLOWED_METHOD_SET.has(method)
}

/**
 * owner key 是浏览器本地随机生成的 bearer 串。
 * 只允许 URL-safe 字符，长度至少 16（避免用户手填 "1" 这种可枚举 key）。
 */
export function isValidOwnerKey(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value)
}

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
      let decoded
      try {
        decoded = decodeURIComponent(a)
      } catch {
        // 非法百分号编码：当成不匹配，交给 404/405，而不是抛 500
        return null
      }
      // 用 defineProperty 而不是 params[name] = ...
      // 防止参数名正好是 __proto__ / constructor 时改到对象原型
      Object.defineProperty(params, name, {
        value: decoded,
        enumerable: true,
        configurable: true,
        writable: true,
      })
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
 * 路径命中、但方法不命中时，列出该路径实际允许的方法。
 * 用于 405 + Allow，而不是笼统的 404。
 */
export function allowedMethodsForPath(routes, urlPath) {
  const found = new Set()
  for (const r of routes) {
    if (r.path === urlPath || matchPath(r.path, urlPath)) found.add(r.method)
  }
  // 固定方法按 HTTP 语义顺序；历史脏数据里的 FOO 之类的排在后面
  return [
    ...ALLOWED_METHODS.filter((m) => found.has(m)),
    ...[...found].filter((m) => !ALLOWED_METHOD_SET.has(m)).sort(),
  ]
}

/** {{name}} / {{name|默认值}} / {{now}} / {{uuid}} 的匹配器；name 允许点号（{{user.name}}） */
const TEMPLATE_RE = /\{\{\s*([a-zA-Z0-9_.]+)\s*(?:\|\s*([^{}]*?)\s*)?\}\}/g

/** 这些键绝不能从请求里映射到模板上下文（原型链污染面） */
const FORBIDDEN_CONTEXT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** 把对象按点号路径压平：{ user: { name: 'a' } } → { 'user.name': 'a' } */
export function flattenContext(value, prefix = '', out = Object.create(null)) {
  if (!value || typeof value !== 'object') return out
  for (const [key, v] of Object.entries(value)) {
    if (FORBIDDEN_CONTEXT_KEYS.has(key)) continue
    const full = prefix ? `${prefix}.${key}` : key
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenContext(v, full, out)
    } else {
      // 数组和标量都直接作为值；null 视作空串
      out[full] = Array.isArray(v) ? v : v === null || v === undefined ? '' : v
    }
  }
  return out
}

/** query 里的重复键取第一个值；其余是字符串 */
function flattenQuery(query) {
  const out = Object.create(null)
  if (!query || typeof query !== 'object') return out
  for (const [k, v] of Object.entries(query)) {
    if (FORBIDDEN_CONTEXT_KEYS.has(k)) continue
    out[k] = Array.isArray(v) ? v[0] ?? '' : v
  }
  return out
}

/**
 * 构造模板上下文：路径参数 > query > body 里的字段（后者被前者覆盖）。
 * 用 Object.create(null) —— 原型链上的键（toString 等）不会被 {{...}} 命中。
 */
export function buildTemplateContext({ params = {}, query = {}, body } = {}) {
  const ctx = Object.create(null)
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    Object.assign(ctx, flattenContext(body))
  }
  Object.assign(ctx, flattenQuery(query))
  for (const [k, v] of Object.entries(params ?? {})) {
    if (FORBIDDEN_CONTEXT_KEYS.has(k)) continue
    ctx[k] = v
  }
  return ctx
}

function interpolateString(value, context) {
  return value.replace(TEMPLATE_RE, (raw, name, fallback) => {
    if (Object.prototype.hasOwnProperty.call(context.values, name)) {
      const v = context.values[name]
      return Array.isArray(v) ? v.join(',') : String(v)
    }
    if (name === 'now') {
      context.now ??= new Date().toISOString()
      return context.now
    }
    if (name === 'uuid') {
      context.uuid ??= randomUUID()
      return context.uuid
    }
    if (fallback !== undefined) return fallback
    // 未定义且没有默认值：返回空串（不是原文）。
    // 按工作单 M3：`{{missing}}` 应解析为 ""，而不是把模板原样漏进响应体。
    return ''
  })
}

function interpolateValue(value, context) {
  if (typeof value === 'string') return interpolateString(value, context)
  if (Array.isArray(value)) return value.map((v) => interpolateValue(v, context))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = interpolateValue(v, context)
    return out
  }
  return value
}

/**
 * 把 {{name}} 替换成上下文里的值；支持 {{name|默认值}}、{{now}}、{{uuid}}。
 * 只做字符串替换，不做表达式求值——安全边界。
 *
 * options 可传：
 *   now / uuid            可注入，方便单测
 *   query                 请求 query 对象（如 { q: 'hello' }）
 *   body                  已解析的 JSON 请求体（会压平为点号路径）
 * 优先级：路径参数 params > query > body。
 *
 * 未定义且没有默认值的 {{x}} → 空串（见 M3）。
 */
export function interpolate(value, params = {}, options = {}) {
  const values = Object.create(null)
  if (options.body !== undefined) Object.assign(values, flattenContext(options.body))
  if (options.query !== undefined) Object.assign(values, flattenQuery(options.query))
  for (const [k, v] of Object.entries(params ?? {})) {
    if (FORBIDDEN_CONTEXT_KEYS.has(k)) continue
    values[k] = v
  }
  const context = { now: options.now, uuid: options.uuid, values }
  return interpolateValue(value, context)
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

/** 日志里只留键名，不留值——避免把 Authorization / owner key 写进日志 */
export function headerKeys(headers) {
  if (!headers || typeof headers !== 'object') return []
  return Object.keys(headers).slice(0, 60)
}

/** 请求体/查询串写日志前截断，避免一条日志撑爆内存 */
export function truncateText(value, maxLength) {
  const text = String(value ?? '')
  if (text.length <= maxLength) return { text, truncated: false }
  return { text: text.slice(0, Math.max(0, maxLength)), truncated: true }
}

/**
 * 404 提示只列调用者自己的路由，且限制条数/总长度。
 * 不再把所有人的路由表拼接回显。
 */
export function buildRouteHint(routes, { maxItems = 5, maxChars = 260 } = {}) {
  if (!Array.isArray(routes) || routes.length === 0) return null
  const shown = []
  let length = 0
  for (const route of routes) {
    if (shown.length >= maxItems) break
    const item = `${route.method} ${route.path}`
    const nextLength = length + (shown.length > 0 ? 3 : 0) + item.length
    if (shown.length > 0 && nextLength > maxChars) break
    shown.push(item)
    length = nextLength
  }
  if (shown.length === 0) return null

  const remaining = routes.length - shown.length
  let hint = `可用路由：${shown.join(' | ')}`
  if (remaining > 0) hint += ` …等共 ${routes.length} 条`
  return truncateText(hint, maxChars + 24).text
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
