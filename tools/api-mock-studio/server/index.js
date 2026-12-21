#!/usr/bin/env node
/* ============================================================
   api-mock-studio 后端

   职责：
   1. 管理路由 CRUD（存内存 + 落 JSON 文件）
   2. 对外提供真实 mock 服务：/mock/* 可被 curl/Postman 调用
   3. 请求日志记录（最近 N 条）
   4. /health

   2026-12-18 第二轮加固：
   - 管理接口按浏览器 owner key 隔离；mock URL 保持公开
   - mock 响应统一 CORS + OPTIONS 预检
   - 路径命中但方法不命中返回 405
   - 路由支持 PUT 编辑、模板支持默认值/now/uuid
   - 日志增加查询串、请求体、请求头键名、真实耗时、未命中原因

   规则 4：/health、结构化日志、全局错误捕获、内存上限。
   ============================================================ */

import Fastify from 'fastify'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  allowedMethodsForPath,
  buildRouteHint,
  findRoute,
  headerKeys,
  interpolate,
  isAllowedMethod,
  isValidOwnerKey,
  isValidRoute,
  normalizeMethod,
  sanitizeHeaders,
  truncateText,
} from './lib.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR ?? join(__dirname, '..', 'data')
const ROUTES_FILE = join(DATA_DIR, 'routes.json')

function envInt(name, fallback) {
  const n = Number(process.env[name])
  return Number.isInteger(n) && n > 0 ? n : fallback
}

const MAX_ROUTES_PER_OWNER = envInt('MAX_ROUTES_PER_OWNER', 200)
const MAX_ROUTES_GLOBAL = envInt('MAX_ROUTES_GLOBAL', 1000)
const MAX_BODY_BYTES = 1024 * 1024 // 1MB
const MAX_LOG_ENTRIES = envInt('MAX_LOG_ENTRIES', 1000)
const MAX_LOG_BODY_CHARS = 500
const MAX_LOG_QUERY_CHARS = 1000

const app = Fastify({
  logger:
    process.env.NODE_ENV === 'production'
      ? { level: process.env.LOG_LEVEL ?? 'info' }
      : {
          level: process.env.LOG_LEVEL ?? 'info',
          transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss' } },
        },
  bodyLimit: MAX_BODY_BYTES,
})

const startedAt = Date.now()

/* ---------- 存储 ---------- */

/** @typedef {{ id: string, owner: string | null, method: string, path: string, status: number, delayMs: number, headers: Record<string,string>, body: unknown, description: string, createdAt: number, updatedAt?: number }} MockRoute */

/** @type {MockRoute[]} */
let routes = []
/** 请求日志（内存环形，全局上限 MAX_LOG_ENTRIES） */
let requestLog = []
/** 单调递增的日志序号，前端用它做增量拉取 */
let logSeq = 0
/** 路由版本号，前端轮询时带 ?revision= 可跳过未变化的全量列表 */
let routesRevision = 0
/** 每个 owner 的清空代数：清空日志/服务重启后前端据此重置增量游标 */
const ownerLogEpoch = new Map()

function logEpochForOwner(owner) {
  return `${startedAt}:${ownerLogEpoch.get(owner) ?? 0}`
}

async function loadRoutes() {
  try {
    const raw = await readFile(ROUTES_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      // 旧版本路由没有 owner：保留为 null，mock 仍可调用，但管理界面不再展示。
      routes = parsed.filter(isValidRoute).map((r) => ({
        ...r,
        owner: typeof r.owner === 'string' ? r.owner : null,
      }))
      routesRevision += 1
      app.log.info(`已加载 ${routes.length} 条 mock 路由`)
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      app.log.warn({ err: err.message }, '读取 routes.json 失败，从空开始')
    }
  }
}

async function saveRoutes() {
  try {
    await mkdir(DATA_DIR, { recursive: true })
    await writeFile(ROUTES_FILE, JSON.stringify(routes, null, 2), 'utf8')
  } catch (err) {
    app.log.error({ err: err.message }, '保存 routes.json 失败')
  }
}

/* ---------- 通用小工具 ---------- */

function readOwnerKey(request) {
  const raw = request.headers['x-mock-owner']
  return isValidOwnerKey(raw) ? raw : null
}

function requireOwnerKey(request, reply) {
  const owner = readOwnerKey(request)
  if (!owner) {
    reply.status(401).send({
      ok: false,
      message: '缺少或非法的 X-Mock-Owner 请求头（请刷新页面，让浏览器重新生成身份）',
    })
    return null
  }
  return owner
}

/** 不把 owner token 返回给前端（也不写进日志响应） */
function publicRoute(route) {
  const { owner: _owner, ...rest } = route
  return rest
}

function publicLog(entry) {
  const { owner: _owner, ...rest } = entry
  return rest
}

function duplicateRoute(method, path, ignoreId = null) {
  return routes.find((r) => r.id !== ignoreId && r.method === method && r.path === path)
}

/**
 * 校验并归一化路由输入。
 * 返回 { status, message } 或 { values }，供 POST / PUT 共用。
 */
function validateRouteInput(rawBody, existing = null) {
  const body = rawBody && typeof rawBody === 'object' ? rawBody : {}
  const method = normalizeMethod(body.method ?? 'GET')
  const path = String(body.path ?? '').trim()

  if (!path) return { status: 400, message: 'path 不能为空' }
  if (!path.startsWith('/')) return { status: 400, message: 'path 必须以 / 开头' }
  if (!isAllowedMethod(method)) {
    return { status: 400, message: 'method 仅支持 GET / POST / PUT / PATCH / DELETE' }
  }

  const status = Number(body.status ?? 200)
  const delayMs = Number(body.delayMs ?? 0)
  if (!Number.isFinite(status) || status < 100 || status > 599) {
    return { status: 400, message: 'status 需在 100–599 之间' }
  }
  if (!Number.isFinite(delayMs) || delayMs < 0 || delayMs > 10000) {
    return { status: 400, message: 'delayMs 需在 0–10000 之间' }
  }

  if (duplicateRoute(method, path, existing?.id)) {
    return {
      status: 409,
      message: `已有相同的 ${method} ${path}（mock 地址全局唯一），请换一个路径`,
    }
  }

  const headers =
    existing && body.headers === undefined
      ? (existing.headers ?? {})
      : sanitizeHeaders(body.headers)

  return {
    values: {
      method,
      path,
      status: Math.round(status),
      delayMs: Math.round(delayMs),
      headers,
      body: body.body ?? {},
      description: String(body.description ?? '').slice(0, 200),
    },
  }
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

function elapsedMs(startNs) {
  return Math.max(0, Math.round(Number(process.hrtime.bigint() - startNs) / 1e6))
}

function captureRequestBody(body) {
  if (body === undefined || body === null) {
    return { requestBody: null, requestBodyTruncated: false }
  }
  let text
  try {
    text = typeof body === 'string' ? body : JSON.stringify(body)
  } catch {
    text = String(body)
  }
  if (text === undefined) return { requestBody: null, requestBodyTruncated: false }
  const cut = truncateText(text, MAX_LOG_BODY_CHARS)
  return { requestBody: cut.text, requestBodyTruncated: cut.truncated }
}

/**
 * 追加一条日志。
 * 注意：请求头只记录键名，不记录值；owner token / Authorization 值永远不会落日志。
 */
function recordLog({
  request,
  owner,
  path,
  matched,
  routeId,
  status,
  reason,
  startNs,
}) {
  const rawUrl = request.raw.url ?? request.url ?? '/'
  const queryIndex = rawUrl.indexOf('?')
  const rawQuery = queryIndex >= 0 ? rawUrl.slice(queryIndex + 1) : ''
  const cutQuery = truncateText(rawQuery, MAX_LOG_QUERY_CHARS)
  const contentType = request.headers['content-type']
  const body = captureRequestBody(request.body)

  const entry = {
    seq: ++logSeq,
    ts: Date.now(),
    method: request.method,
    path,
    query: cutQuery.text,
    matched,
    routeId,
    status,
    reason,
    durationMs: elapsedMs(startNs),
    contentType: typeof contentType === 'string' ? truncateText(contentType, 200).text : null,
    headerKeys: headerKeys(request.headers),
    requestBody: body.requestBody,
    requestBodyTruncated: body.requestBodyTruncated,
    owner,
  }
  requestLog.push(entry)
  if (requestLog.length > MAX_LOG_ENTRIES) {
    requestLog = requestLog.slice(-MAX_LOG_ENTRIES)
  }
  return entry
}

/* ---------- CORS：所有 /mock 响应（含 404/405/错误） ---------- */

function isMockRequest(request) {
  const url = request.raw.url ?? request.url ?? ''
  return url === '/mock' || url.startsWith('/mock/') || url.startsWith('/mock?')
}

function applyCorsHeaders(request, reply) {
  reply.header('Access-Control-Allow-Origin', '*')
  reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')

  const requested = request.headers['access-control-request-headers']
  const canEcho =
    typeof requested === 'string' &&
    requested.length > 0 &&
    requested.length <= 512 &&
    /^[\x20-\x7E]+$/.test(requested)

  if (canEcho) {
    reply.header('Access-Control-Allow-Headers', requested)
    reply.header('Vary', 'Access-Control-Request-Headers')
  } else {
    reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Mock-Owner')
  }
  reply.header('Access-Control-Expose-Headers', 'X-Mock-Route, Allow')
  reply.header('Access-Control-Max-Age', '600')
}

// 必须在注册路由之前挂；这样 404/405/JSON 解析错误也会带上 CORS。
app.addHook('onSend', async (request, reply, payload) => {
  if (isMockRequest(request)) applyCorsHeaders(request, reply)
  return payload
})

/* ============================================================
   健康检查
   ============================================================ */

app.get('/health', async () => ({
  ok: true,
  service: 'api-mock-studio',
  uptimeSec: Math.round((Date.now() - startedAt) / 1000),
  routes: routes.length,
  version: process.env.APP_VERSION ?? '0.2.1',
}))

/* ============================================================
   管理接口：必须带 X-Mock-Owner
   ============================================================ */

app.get('/api/routes', async (request, reply) => {
  const owner = requireOwnerKey(request, reply)
  if (!owner) return reply

  // 轮询优化：内容没变就只回 revision，不再传整张路由表
  if (request.query?.revision !== undefined) {
    const revision = Number(request.query.revision)
    if (Number.isInteger(revision) && revision === routesRevision) {
      return { ok: true, unchanged: true, revision: routesRevision }
    }
  }

  return {
    ok: true,
    routes: routes.filter((r) => r.owner === owner).map(publicRoute),
    revision: routesRevision,
  }
})

app.post('/api/routes', async (request, reply) => {
  const owner = requireOwnerKey(request, reply)
  if (!owner) return reply

  const input = validateRouteInput(request.body ?? {}, null)
  if (input.status) {
    return reply.status(input.status).send({ ok: false, message: input.message })
  }

  if (routes.filter((r) => r.owner === owner).length >= MAX_ROUTES_PER_OWNER) {
    return reply.status(429).send({
      ok: false,
      message: `当前浏览器的路由数已达上限（${MAX_ROUTES_PER_OWNER} 条），请先删除不用的路由`,
    })
  }
  if (routes.length >= MAX_ROUTES_GLOBAL) {
    return reply.status(429).send({
      ok: false,
      message: `服务总路由数已达上限（${MAX_ROUTES_GLOBAL} 条），请稍后再试`,
    })
  }

  const route = {
    id: `r-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    owner,
    ...input.values,
    createdAt: Date.now(),
  }

  routes.push(route)
  routesRevision += 1
  await saveRoutes()
  return reply.status(201).send({ ok: true, route: publicRoute(route) })
})

app.put('/api/routes/:id', async (request, reply) => {
  const owner = requireOwnerKey(request, reply)
  if (!owner) return reply

  const existing = routes.find((r) => r.id === request.params.id && r.owner === owner)
  if (!existing) {
    return reply.status(404).send({ ok: false, message: '路由不存在' })
  }

  const input = validateRouteInput(request.body ?? {}, existing)
  if (input.status) {
    return reply.status(input.status).send({ ok: false, message: input.message })
  }

  Object.assign(existing, input.values, { updatedAt: Date.now() })
  routesRevision += 1
  await saveRoutes()
  return { ok: true, route: publicRoute(existing) }
})

app.delete('/api/routes/:id', async (request, reply) => {
  const owner = requireOwnerKey(request, reply)
  if (!owner) return reply

  const existing = routes.find((r) => r.id === request.params.id && r.owner === owner)
  if (!existing) {
    return reply.status(404).send({ ok: false, message: '路由不存在' })
  }
  routes = routes.filter((r) => r.id !== existing.id)
  routesRevision += 1
  await saveRoutes()
  return { ok: true }
})

app.get('/api/logs', async (request, reply) => {
  const owner = requireOwnerKey(request, reply)
  if (!owner) return reply

  let sinceSeq = 0
  if (request.query?.sinceSeq !== undefined) {
    const raw = String(request.query.sinceSeq)
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
      return reply.status(400).send({ ok: false, message: 'sinceSeq 必须是非负整数' })
    }
    sinceSeq = Number(raw)
  }

  const ownLogs = requestLog.filter((l) => l.owner === owner)
  const logs = sinceSeq > 0 ? ownLogs.filter((l) => l.seq > sinceSeq) : ownLogs

  return {
    ok: true,
    logs: logs.map(publicLog),
    latestSeq: logSeq,
    epoch: logEpochForOwner(owner),
    total: ownLogs.length,
  }
})

app.delete('/api/logs', async (request, reply) => {
  const owner = requireOwnerKey(request, reply)
  if (!owner) return reply

  requestLog = requestLog.filter((l) => l.owner !== owner)
  ownerLogEpoch.set(owner, (ownerLogEpoch.get(owner) ?? 0) + 1)
  return { ok: true, epoch: logEpochForOwner(owner) }
})

/* ============================================================
   对外 mock 服务：/mock/<path>
   ============================================================ */

async function handleMock(request, reply) {
  const startNs = process.hrtime.bigint()

  // 预检不参与路由匹配、不写日志；CORS 头由 onSend 统一补
  if (request.method === 'OPTIONS') {
    return reply.status(204).send()
  }

  const rawUrl = request.raw.url ?? request.url ?? '/'
  const beforeQuery = rawUrl.split('?')[0] ?? ''
  const mockPath = beforeQuery.slice('/mock'.length) || '/'
  const callerOwner = readOwnerKey(request)

  const match = findRoute(routes, request.method, mockPath)

  if (!match) {
    const allowed = allowedMethodsForPath(routes, mockPath)
    const status = allowed.length > 0 ? 405 : 404
    const ownRoutes = callerOwner ? routes.filter((r) => r.owner === callerOwner) : []
    const hint = buildRouteHint(ownRoutes)

    recordLog({
      request,
      owner: callerOwner,
      path: mockPath,
      matched: false,
      routeId: null,
      status,
      reason: allowed.length > 0 ? 'method_not_allowed' : 'not_found',
      startNs,
    })

    if (allowed.length > 0) {
      reply.header('Allow', allowed.join(', '))
      return reply.status(405).send({
        ok: false,
        message: `该路径存在，但不支持 ${request.method}：${mockPath}`,
        allow: allowed,
        ...(hint ? { hint } : {}),
      })
    }

    return reply.status(404).send({
      ok: false,
      message: `没有匹配的 mock 路由：${request.method} ${mockPath}`,
      ...(hint ? { hint } : {}),
    })
  }

  const { route, params } = match

  if (route.delayMs > 0) await sleep(route.delayMs)

  // 合并自定义 header（不覆盖 content-type 的 JSON 默认）；CORS 由 onSend 最后覆盖
  for (const [k, v] of Object.entries(route.headers ?? {})) {
    reply.header(k, v)
  }
  reply.header('X-Mock-Route', route.id)

  // 模板上下文：路径参数 > query > body（MOCK-1）。
  // 之前只传了路径参数，所以 {{q}} / {{a}} 这类引用永远落空，模板卖点打折扣。
  // Fastify 已把 query 解析到 request.query；JSON body 解析到 request.body
  //（非 JSON body 时为字符串，interpolate 会忽略非对象值）。
  const templateQuery = request.query && typeof request.query === 'object' ? request.query : undefined
  const templateBody =
    request.body && typeof request.body === 'object' && !Array.isArray(request.body)
      ? request.body
      : undefined
  const body = interpolate(route.body, params, { query: templateQuery, body: templateBody })

  recordLog({
    request,
    // 命中的路由归路由所有者：谁的路由被调用，谁能在自己页面看到日志
    owner: route.owner ?? callerOwner,
    path: mockPath,
    matched: true,
    routeId: route.id,
    status: route.status,
    reason: 'matched',
    startNs,
  })

  return reply.status(route.status).send(body)
}

// /mock 与 /mock/* 都接住，避免 /mock 根路径漏掉
app.all('/mock', handleMock)
app.all('/mock/*', handleMock)

/* ============================================================
   全局错误处理 / 404
   ============================================================ */

const ERROR_TEXT = {
  FST_ERR_CTP_INVALID_JSON_BODY: '请求体不是合法 JSON',
  FST_ERR_CTP_EMPTY_JSON_BODY: '请求体不能为空（Content-Type 为 application/json 时需传 JSON）',
  FST_ERR_CTP_INVALID_MEDIA_TYPE: '不支持的内容类型，请使用 application/json',
  FST_ERR_CTP_BODY_TOO_LARGE: '请求体过大（上限 1MB）',
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: '请求体长度与 Content-Length 不一致',
}

app.setErrorHandler((error, request, reply) => {
  const status = Number(error.statusCode) || 500
  if (status >= 500) request.log.error({ err: error }, '请求处理失败')
  const message =
    status >= 500
      ? '服务器开小差了，稍后再试'
      : (ERROR_TEXT[error.code] ?? error.message ?? '请求不合法')
  reply.status(status).send({ ok: false, message })
})

app.setNotFoundHandler((request, reply) => {
  reply.status(404).send({ ok: false, message: '接口不存在' })
})

/* ============================================================
   启动
   ============================================================ */

await loadRoutes()

const port = Number(process.env.PORT ?? 8113)
await app.listen({ port, host: '0.0.0.0' })
app.log.info(`api-mock-studio listening on ${port}`)
