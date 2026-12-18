#!/usr/bin/env node
/* ============================================================
   api-mock-studio 后端

   职责：
   1. 管理路由 CRUD（存内存 + 落 JSON 文件）
   2. 对外提供真实 mock 服务：/mock/* 可被 curl/Postman 调用
   3. 请求日志记录（最近 N 条）
   4. /health

   规则 4：/health、结构化日志、全局错误捕获、内存上限。
   ============================================================ */

import Fastify from 'fastify'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findRoute, interpolate, sanitizeHeaders, isValidRoute } from './lib.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR ?? join(__dirname, '..', 'data')
const ROUTES_FILE = join(DATA_DIR, 'routes.json')

const MAX_ROUTES = 200
const MAX_BODY_BYTES = 1024 * 1024 // 1MB
const MAX_LOG_ENTRIES = 200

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

/** @typedef {{ id: string, method: string, path: string, status: number, delayMs: number, headers: Record<string,string>, body: unknown, description: string, createdAt: number }} MockRoute */

/** @type {MockRoute[]} */
let routes = []
/** 请求日志（内存环形） */
let requestLog = []

async function loadRoutes() {
  try {
    const raw = await readFile(ROUTES_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      routes = parsed.filter(isValidRoute)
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

/* ---------- 路由匹配 ---------- */

/* ============================================================
   管理接口
   ============================================================ */

app.get('/health', async () => ({
  ok: true,
  service: 'api-mock-studio',
  uptimeSec: Math.round((Date.now() - startedAt) / 1000),
  routes: routes.length,
  version: process.env.APP_VERSION ?? '0.1.0',
}))

app.get('/api/routes', async () => ({ ok: true, routes }))

app.post('/api/routes', async (request, reply) => {
  const body = request.body ?? {}
  const method = String(body.method ?? 'GET').toUpperCase()
  const path = String(body.path ?? '').trim()

  if (!path) {
    return reply.status(400).send({ ok: false, message: 'path 不能为空' })
  }
  if (!path.startsWith('/')) {
    return reply.status(400).send({ ok: false, message: 'path 必须以 / 开头' })
  }
  if (!/^[A-Z]+$/.test(method)) {
    return reply.status(400).send({ ok: false, message: 'method 不合法' })
  }
  if (routes.length >= MAX_ROUTES) {
    return reply.status(400).send({ ok: false, message: `路由数已达上限（${MAX_ROUTES}）` })
  }
  // 同 method+path 不允许重复
  if (routes.some((r) => r.method === method && r.path === path)) {
    return reply
      .status(409)
      .send({ ok: false, message: `已有相同的 ${method} ${path}，请先删除或改路径` })
  }

  const status = Number(body.status ?? 200)
  const delayMs = Number(body.delayMs ?? 0)
  if (!Number.isFinite(status) || status < 100 || status > 599) {
    return reply.status(400).send({ ok: false, message: 'status 需在 100–599 之间' })
  }
  if (!Number.isFinite(delayMs) || delayMs < 0 || delayMs > 10000) {
    return reply.status(400).send({ ok: false, message: 'delayMs 需在 0–10000 之间' })
  }

  const route = {
    id: `r-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    method,
    path,
    status: Math.round(status),
    delayMs: Math.round(delayMs),
    headers: sanitizeHeaders(body.headers),
    body: body.body ?? {},
    description: String(body.description ?? '').slice(0, 200),
    createdAt: Date.now(),
  }

  routes.push(route)
  await saveRoutes()
  return reply.status(201).send({ ok: true, route })
})

app.delete('/api/routes/:id', async (request, reply) => {
  const { id } = request.params
  const before = routes.length
  routes = routes.filter((r) => r.id !== id)
  if (routes.length === before) {
    return reply.status(404).send({ ok: false, message: '路由不存在' })
  }
  await saveRoutes()
  return { ok: true }
})

app.get('/api/logs', async () => ({ ok: true, logs: requestLog }))

app.delete('/api/logs', async () => {
  requestLog = []
  return { ok: true }
})

/* ============================================================
   对外 mock 服务：/mock/<path>
   ============================================================ */

app.all('/mock/*', async (request, reply) => {
  const url = request.url
  const mockPath = url.slice('/mock'.length).split('?')[0] || '/'

  const match = findRoute(routes, request.method, mockPath)

  // 记录日志（无论命中与否）
  const entry = {
    ts: Date.now(),
    method: request.method,
    path: mockPath,
    matched: Boolean(match),
    routeId: match?.route.id ?? null,
    status: match?.route.status ?? 404,
  }
  requestLog.push(entry)
  if (requestLog.length > MAX_LOG_ENTRIES) {
    requestLog = requestLog.slice(-MAX_LOG_ENTRIES)
  }

  if (!match) {
    return reply.status(404).send({
      ok: false,
      message: `没有匹配的 mock 路由：${request.method} ${mockPath}`,
      hint: `可用路由：${routes.map((r) => `${r.method} ${r.path}`).join(' | ') || '（空）'}`,
    })
  }

  const { route, params } = match
  if (route.delayMs > 0) {
    await new Promise((r) => setTimeout(r, route.delayMs))
  }

  // 合并自定义 header（不覆盖 content-type 的 JSON 默认）
  for (const [k, v] of Object.entries(route.headers ?? {})) {
    reply.header(k, v)
  }
  reply.header('X-Mock-Route', route.id)

  return reply.status(route.status).send(interpolate(route.body, params))
})

/* ============================================================
   全局错误处理
   ============================================================ */

app.setErrorHandler((error, request, reply) => {
  const status = error.statusCode ?? 500
  if (status >= 500) request.log.error({ err: error }, '请求处理失败')
  reply.status(status).send({
    ok: false,
    message: status >= 500 ? '服务器开小差了，稍后再试' : error.message,
  })
})

/* ============================================================
   启动
   ============================================================ */

await loadRoutes()

const port = Number(process.env.PORT ?? 8113)
await app.listen({ port, host: '0.0.0.0' })
app.log.info(`api-mock-studio listening on ${port}`)


