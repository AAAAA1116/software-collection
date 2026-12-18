/* ============================================================
   api-mock-studio · 端到端测试

   两部分：
   A. 后端 HTTP 真实调用（起真实 server，用 http 请求验证）
   B. 前端 UI（Playwright）

   用法：
     node scripts/e2e-api-mock.mjs
   需要前端已启动在 UI_BASE（默认 http://127.0.0.1:4180/tools/api-mock-studio/）

   脚本自己起一个后端（用临时数据目录），测完关掉。
   第二轮加固覆盖：owner 隔离、CORS/预检、405、中文错误、日志字段、
   PUT 编辑、模板增强、配额、增量轮询。

   UI 测试前会把 localStorage 的 owner 设成 OWNER_A，这样浏览器和
   前面用 HTTP 创建的路由是同一个 owner（真实用户就是浏览器本地生成）。
   ============================================================ */

import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TOOL_DIR = join(ROOT, 'tools/api-mock-studio')
const BACKEND_PORT = 8113
const BACKEND = `http://127.0.0.1:${BACKEND_PORT}`
const UI_BASE = process.env.UI_BASE ?? 'http://127.0.0.1:4180/tools/api-mock-studio/'
const UI_ORIGIN = new URL(UI_BASE).origin

const OWNER_A = 'e2e-owner-a-1234567890'
const OWNER_B = 'e2e-owner-b-1234567890'
const OWNER_C = 'e2e-owner-c-1234567890'
const OWNER_STORAGE_KEY = 'sc-api-mock-owner'
const ORIGIN = 'http://localhost:5173'
const MAX_PER_OWNER = 12

const RED = '\x1b[31m'
const GREEN = '\x1b[32m'
const RESET = '\x1b[0m'

let failed = 0
function check(name, ok, detail = '') {
  if (ok) console.log(`${GREEN}✓${RESET} ${name}`)
  else {
    failed++
    console.log(`${RED}✗${RESET} ${name} ${detail}`)
  }
}

/* ---------- HTTP 小工具 ---------- */

async function jsonReq(path, { owner, method = 'GET', body, headers = {} } = {}) {
  const h = { ...headers }
  if (owner) h['x-mock-owner'] = owner
  if (body !== undefined) h['content-type'] = 'application/json'
  const res = await fetch(`${BACKEND}${path}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let json = null
  try {
    json = await res.json()
  } catch {
    /* 某些错误响应可能没有 body */
  }
  return { res, status: res.status, json }
}

async function callMock(path, { method = 'GET', owner, body, headers = {} } = {}) {
  const h = { ...headers }
  if (owner) h['x-mock-owner'] = owner
  if (body !== undefined && h['content-type'] === undefined) {
    h['content-type'] = 'application/json'
  }
  const res = await fetch(`${BACKEND}/mock${path}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* 非 JSON */
  }
  return { res, status: res.status, text, json }
}

const createRoute = (owner, route) =>
  jsonReq('/api/routes', { owner, method: 'POST', body: route })

const getRoutes = (owner, query = '') => jsonReq(`/api/routes${query}`, { owner })
const getLogs = (owner, query = '') => jsonReq(`/api/logs${query}`, { owner })

/* ---------- A. 起后端 ---------- */

const dataDir = await mkdtemp(join(tmpdir(), 'mock-e2e-'))
const backend = spawn(process.execPath, ['server/index.js'], {
  cwd: TOOL_DIR,
  env: {
    ...process.env,
    PORT: String(BACKEND_PORT),
    DATA_DIR: dataDir,
    NODE_ENV: 'production',
    MAX_ROUTES_PER_OWNER: String(MAX_PER_OWNER),
    MAX_ROUTES_GLOBAL: '30',
    MAX_LOG_ENTRIES: '1000',
  },
  stdio: 'ignore',
})

async function waitForBackend() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BACKEND}/health`)
      if (r.ok) return true
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

const up = await waitForBackend()
check('后端启动成功（/health 200）', up, BACKEND)

if (up) {
  try {
    /* ---------- 1. 管理接口不再裸奔 ---------- */
    const noOwnerRoutes = await fetch(`${BACKEND}/api/routes`)
    check('GET /api/routes 无 owner → 401', noOwnerRoutes.status === 401)

    const noOwnerLogs = await fetch(`${BACKEND}/api/logs`)
    check('GET /api/logs 无 owner → 401', noOwnerLogs.status === 401)

    const noOwnerCreate = await fetch(`${BACKEND}/api/routes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'GET', path: '/no-owner' }),
    })
    check('POST /api/routes 无 owner → 401', noOwnerCreate.status === 401)

    /* ---------- 2. 创建路由 + owner 隔离 ---------- */
    const createUsers = await createRoute(OWNER_A, {
      method: 'get',
      path: '/users/:id',
      status: 200,
      body: { id: '{{id}}', name: 'mock user', at: '{{now}}', fallback: '{{missing|默认值}}' },
      headers: { 'X-Original': 'yes' },
      description: '测试用户详情',
    })
    const usersId = createUsers.json?.route?.id
    check('创建路由返回 201', createUsers.status === 201)
    check('小写 get 自动转 GET', createUsers.json?.route?.method === 'GET')
    check('响应不泄漏 owner token', !('owner' in (createUsers.json?.route ?? {})))

    const createDuplicateByB = await createRoute(OWNER_B, { method: 'GET', path: '/users/:id' })
    check('不同 owner 也不能占用同一个 mock 地址（409）', createDuplicateByB.status === 409)

    const bCreate = await createRoute(OWNER_B, {
      method: 'GET',
      path: '/b-only',
      body: { who: 'b' },
    })
    check('owner B 创建自己的路由', bCreate.status === 201)

    const listA = await getRoutes(OWNER_A)
    const listB = await getRoutes(OWNER_B)
    const revisionA = listA.json?.revision
    check('owner A 能看到自己的路由', (listA.json?.routes ?? []).some((r) => r.path === '/users/:id'))
    check(
      'owner A 看不到 owner B 的路由',
      !(listA.json?.routes ?? []).some((r) => r.path === '/b-only'),
    )
    check(
      'owner B 看不到 owner A 的路由',
      !(listB.json?.routes ?? []).some((r) => r.path === '/users/:id'),
    )

    const unchanged = await getRoutes(OWNER_A, `?revision=${revisionA}`)
    check('revision 未变化时返回 unchanged（不重传全量）', unchanged.json?.unchanged === true)

    const bDeleteA = await jsonReq(`/api/routes/${usersId}`, {
      owner: OWNER_B,
      method: 'DELETE',
    })
    check('owner B 删 owner A 的路由 → 404', bDeleteA.status === 404)

    /* ---------- 3. 其余测试路由 ---------- */
    const createSlow = await createRoute(OWNER_A, {
      method: 'GET',
      path: '/slow',
      delayMs: 300,
      body: { slow: true },
    })
    const slowId = createSlow.json?.route?.id
    await createRoute(OWNER_A, {
      method: 'GET',
      path: '/teapot',
      status: 418,
      body: { nope: true },
    })
    await createRoute(OWNER_A, {
      method: 'POST',
      path: '/echo',
      status: 201,
      body: { echoed: true },
    })
    const createEdit = await createRoute(OWNER_A, {
      method: 'GET',
      path: '/edit-target',
      description: 'original',
      headers: { 'X-Original': 'yes' },
      body: { v: 1 },
    })
    const editId = createEdit.json?.route?.id
    check('owner A 后续路由创建成功', createSlow.status === 201 && createEdit.status === 201)

    /* ---------- 4. 非法输入 ---------- */
    const badMethod = await createRoute(OWNER_A, { method: 'FOO', path: '/bad' })
    check('method 白名单拒绝 FOO（400）', badMethod.status === 400)

    const dup = await createRoute(OWNER_A, { method: 'GET', path: '/users/:id' })
    check('重复路由被拒（409）', dup.status === 409)

    const badPath = await createRoute(OWNER_A, { method: 'GET', path: 'no-leading-slash' })
    check('非法 path 被拒（400）', badPath.status === 400)

    const badStatus = await createRoute(OWNER_A, { method: 'GET', path: '/x', status: 999 })
    check('非法 status 被拒（400）', badStatus.status === 400)

    const invalidJson = await fetch(`${BACKEND}/api/routes`, {
      method: 'POST',
      headers: { 'x-mock-owner': OWNER_A, 'content-type': 'application/json' },
      body: '{"__proto__":{"polluted":true}}',
    })
    const invalidJsonBody = await invalidJson.json().catch(() => ({}))
    check('非法 JSON / 原型键 → 400 中文错误', invalidJson.status === 400)
    check('错误信息已统一成中文', invalidJsonBody.message === '请求体不是合法 JSON')

    /* ---------- 5. mock 正常调用 + CORS ---------- */
    const callUsers = await callMock('/users/42?foo=bar', { owner: OWNER_A, headers: { Origin: ORIGIN } })
    check('mock 调用返回 200', callUsers.status === 200)
    check('路径参数已替换（{{id}} → 42）', callUsers.json?.id === '42')
    check('固定字段保留', callUsers.json?.name === 'mock user')
    check('{{now}} 有值', typeof callUsers.json?.at === 'string' && !callUsers.json.at.includes('{{'))
    check('{{missing|默认值}} 使用默认值', callUsers.json?.fallback === '默认值')
    check('200 响应带 Access-Control-Allow-Origin: *', callUsers.res.headers.get('access-control-allow-origin') === '*')
    check('200 响应带 Access-Control-Allow-Methods', (callUsers.res.headers.get('access-control-allow-methods') ?? '').includes('DELETE'))

    const trailing = await callMock('/users/42/')
    check('尾斜杠容错仍生效（200）', trailing.status === 200)

    /* ---------- 5b. MOCK-1 模板上下文：query / body / 默认值 / 缺失 ---------- */
    {
      await createRoute(OWNER_A, {
        method: 'GET',
        path: '/tpl-query',
        body: { q: '{{q}}', q2: '{{q2|默认}}', missing: '{{nope}}' },
      })
      const q1 = await callMock('/tpl-query?q=hello')
      check('M1: query 参数可被 {{q}} 引用', q1.json?.q === 'hello', JSON.stringify(q1.json))
      check('M4: query 缺失时用默认值 {{q2|默认}}', q1.json?.q2 === '默认', JSON.stringify(q1.json))
      check('M3: 未定义且无默认值 → 空串（不是原文）', q1.json?.missing === '', JSON.stringify(q1.json))

      await createRoute(OWNER_A, {
        method: 'POST',
        path: '/tpl-body',
        body: { a: '{{a}}', nested: '{{user.name}}' },
      })
      const b1 = await callMock('/tpl-body', {
        method: 'POST',
        body: { a: 'frombody', user: { name: 'Alice' } },
      })
      check('M2: POST body 字段可被 {{a}} 引用', b1.json?.a === 'frombody', JSON.stringify(b1.json))
      check('M2: 嵌套 body 用点号路径 {{user.name}}', b1.json?.nested === 'Alice', JSON.stringify(b1.json))

      await createRoute(OWNER_A, { method: 'POST', path: '/tpl-echo', body: { a: '{{a}}' } })
      const b2 = await callMock('/tpl-echo', { method: 'POST', body: { a: 1 } })
      check('M2: 数字 body 值也能替换', b2.json?.a === '1', JSON.stringify(b2.json))
    }

    /* ---------- 6. 延迟 / 状态码 ---------- */
    const t0 = Date.now()
    const slow = await callMock('/slow')
    const elapsed = Date.now() - t0
    check('delayMs 生效（≥ 250ms）', elapsed >= 250, `实际 ${elapsed}ms`)

    const teapot = await callMock('/teapot')
    check('自定义状态码 418 生效', teapot.status === 418)

    /* ---------- 7. 405 + hint 只回显自己的路由 ---------- */
    const wrongMethod = await callMock('/users/42', {
      method: 'POST',
      owner: OWNER_A,
      headers: { Origin: ORIGIN },
    })
    check('路径命中但方法不命中 → 405', wrongMethod.status === 405)
    check('405 带 Allow: GET', wrongMethod.res.headers.get('allow') === 'GET')
    check('405 的 Allow 在 JSON 里也有', wrongMethod.json?.allow?.includes('GET'))
    check('405 响应也带 CORS', wrongMethod.res.headers.get('access-control-allow-origin') === '*')

    const notFoundAnon = await callMock('/does-not-exist', { headers: { Origin: ORIGIN } })
    check('未匹配路由返回 404', notFoundAnon.status === 404)
    check('404 匿名请求不带全量路由表', !('hint' in notFoundAnon.json))
    check('404 响应也带 CORS', notFoundAnon.res.headers.get('access-control-allow-origin') === '*')

    const notFoundOwn = await callMock('/does-not-exist', { owner: OWNER_A })
    check('404 只给 owner 自己的路由 hint', String(notFoundOwn.json?.hint ?? '').includes('GET /users/:id'))
    check('404 hint 不泄漏 owner B 的路由', !String(notFoundOwn.json?.hint ?? '').includes('/b-only'))

    /* ---------- 8. OPTIONS 预检：204 + CORS + 不记日志 ---------- */
    const logsBeforeOptions = await getLogs(OWNER_A)
    const preflight = await fetch(`${BACKEND}/mock/users/42`, {
      method: 'OPTIONS',
      headers: {
        Origin: ORIGIN,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'content-type,x-trace-id',
        'x-mock-owner': OWNER_A,
      },
    })
    check('OPTIONS 预检 → 204', preflight.status === 204)
    check('预检回显 Access-Control-Allow-Origin', preflight.headers.get('access-control-allow-origin') === '*')
    check(
      '预检放行自定义请求头',
      (preflight.headers.get('access-control-allow-headers') ?? '').includes('x-trace-id'),
    )
    check(
      '预检允许 DELETE 等方法',
      (preflight.headers.get('access-control-allow-methods') ?? '').includes('DELETE'),
    )
    const logsAfterOptions = await getLogs(OWNER_A)
    check(
      'OPTIONS 不进路由匹配、不记日志',
      logsAfterOptions.json?.total === logsBeforeOptions.json?.total,
    )

    // 解析错误也要有 CORS（onSend 统一加）
    const badMockJson = await callMock('/echo', {
      method: 'POST',
      headers: { Origin: ORIGIN, 'content-type': 'application/json' },
      body: '{bad',
    })
    check('mock 请求体非法 JSON → 400 中文', badMockJson.status === 400 && badMockJson.json?.message === '请求体不是合法 JSON')
    check('mock 错误响应也带 CORS', badMockJson.res.headers.get('access-control-allow-origin') === '*')

    /* ---------- 9. 日志字段 ---------- */
    const echo = await callMock('/echo?a=1&b=two', {
      method: 'POST',
      owner: OWNER_A,
      headers: { 'x-trace-id': 'secret-should-not-appear' },
      body: { hello: 'world' },
    })
    check('POST mock 返回 201', echo.status === 201)

    const huge = await callMock('/echo?trunc=1', {
      method: 'POST',
      owner: OWNER_A,
      body: { blob: 'x'.repeat(800) },
    })
    check('超长请求体仍能正常调用', huge.status === 201)

    const bCall = await callMock('/b-only', { owner: OWNER_B })
    check('owner B 的 mock 可调用', bCall.status === 200)

    const logsA = await getLogs(OWNER_A)
    const ownLogs = logsA.json?.logs ?? []
    const echoLog = ownLogs.find((l) => l.path === '/echo' && l.query === 'a=1&b=two')
    check('日志记录 query', echoLog?.query === 'a=1&b=two')
    check('日志记录 Content-Type', String(echoLog?.contentType ?? '').includes('application/json'))
    check('日志记录自定义请求头键名', (echoLog?.headerKeys ?? []).includes('x-trace-id'))
    check('日志不记录请求头值', !JSON.stringify(echoLog ?? {}).includes('secret-should-not-appear'))
    check('日志记录请求体', String(echoLog?.requestBody ?? '').includes('"hello":"world"'))
    check('日志记录真实耗时', typeof echoLog?.durationMs === 'number' && echoLog.durationMs >= 0)
    check('日志记录命中原因', echoLog?.reason === 'matched')

    const truncLog = ownLogs.find((l) => l.path === '/echo' && l.query === 'trunc=1')
    check('日志请求体截断标记', truncLog?.requestBodyTruncated === true)
    check('日志请求体长度上限 500', truncLog?.requestBody?.length === 500)

    const slowLog = ownLogs.find((l) => l.path === '/slow')
    check('日志耗时包含 delayMs（≥ 250ms）', (slowLog?.durationMs ?? 0) >= 250)

    const log405 = ownLogs.find((l) => l.method === 'POST' && l.path === '/users/42')
    check('405 日志 reason=method_not_allowed', log405?.reason === 'method_not_allowed' && log405?.status === 405)

    const log404 = ownLogs.find((l) => l.path === '/does-not-exist')
    check('404 日志 reason=not_found', log404?.reason === 'not_found' && log404?.status === 404)

    const logsB = await getLogs(OWNER_B)
    check('owner A 的日志里没有 owner B 的路由记录', !ownLogs.some((l) => l.path === '/b-only'))
    check('owner B 能看到自己的日志', (logsB.json?.logs ?? []).some((l) => l.path === '/b-only'))

    /* ---------- 10. 日志增量拉取 ---------- */
    const fullA = await getLogs(OWNER_A)
    const cursor = fullA.json?.latestSeq
    const afterCursorTeapot = await callMock('/teapot', { owner: OWNER_A })
    check('增量基准调用成功', afterCursorTeapot.status === 418)
    const incremental = await getLogs(OWNER_A, `?sinceSeq=${cursor}`)
    check('sinceSeq 只返回新日志', incremental.json?.logs?.length === 1)
    check('增量日志内容是刚发生的调用', incremental.json?.logs?.[0]?.path === '/teapot')

    /* ---------- 11. 清空日志是按 owner 的 ---------- */
    const logsBBeforeClear = await getLogs(OWNER_B)
    await jsonReq('/api/logs', { owner: OWNER_A, method: 'DELETE' })
    const logsAAfterClear = await getLogs(OWNER_A)
    const logsBAfterClear = await getLogs(OWNER_B)
    check('清空后 owner A 日志为空', logsAAfterClear.json?.total === 0)
    check('owner B 的日志不受影响', logsBAfterClear.json?.total === logsBBeforeClear.json?.total)

    /* ---------- 12. PUT 编辑 ---------- */
    const putA = await jsonReq(`/api/routes/${editId}`, {
      owner: OWNER_A,
      method: 'PUT',
      body: {
        method: 'GET',
        path: '/edit-target',
        status: 202,
        delayMs: 0,
        description: 'edited by PUT',
        body: { v: 2 },
      },
    })
    check('PUT 编辑成功', putA.status === 200 && putA.json?.route?.status === 202)
    check('PUT 未传 headers 时保留原 header', putA.json?.route?.headers?.['X-Original'] === 'yes')

    const editedMock = await callMock('/edit-target')
    check('编辑后 mock 使用新状态码 202', editedMock.status === 202)
    check('编辑后自定义 header 仍生效', editedMock.res.headers.get('x-original') === 'yes')
    check('编辑后 body 已更新', editedMock.json?.v === 2)

    const putOtherOwner = await jsonReq(`/api/routes/${editId}`, {
      owner: OWNER_B,
      method: 'PUT',
      body: { method: 'GET', path: '/hijack' },
    })
    check('owner B 不能编辑 owner A 的路由 → 404', putOtherOwner.status === 404)

    const putBadMethod = await jsonReq(`/api/routes/${editId}`, {
      owner: OWNER_A,
      method: 'PUT',
      body: { method: 'FOO', path: '/edit-target' },
    })
    check('PUT 同样执行 method 白名单（400）', putBadMethod.status === 400)

    /* ---------- 13. 配额 ---------- */
    let quotaOk = 0
    for (let i = 0; i < MAX_PER_OWNER; i++) {
      const r = await createRoute(OWNER_C, { method: 'GET', path: `/quota-${i}` })
      if (r.status === 201) quotaOk++
    }
    const overQuota = await createRoute(OWNER_C, { method: 'GET', path: '/quota-over' })
    check(`单 owner 配额 ${MAX_PER_OWNER} 条生效`, quotaOk === MAX_PER_OWNER)
    check('超出配额返回 429', overQuota.status === 429)

    /* ---------- 14. 删除路由 ---------- */
    const delSlow = await jsonReq(`/api/routes/${slowId}`, { owner: OWNER_A, method: 'DELETE' })
    check('删除路由成功', delSlow.status === 200)

    const afterDelete = await callMock('/slow', { owner: OWNER_A })
    check('删除后该路由 404', afterDelete.status === 404)

    // 留下 owner A 的几条路由给 UI 测试（/users/:id、/teapot、/echo、/edit-target、/teapot）
    const listBeforeUi = await getRoutes(OWNER_A)
    check('UI 测试前 owner A 仍有路由', (listBeforeUi.json?.routes ?? []).length >= 3)
  } catch (err) {
    failed++
    console.log(`${RED}✗ 后端测试中断：${err.message}${RESET}`)
  }
}

/* ---------- B. 前端 UI ---------- */

if (up) {
  const CHANNELS = ['msedge', 'chrome']
  let browser = null
  for (const c of CHANNELS) {
    try {
      browser = await chromium.launch({ channel: c })
      break
    } catch {
      /* next */
    }
  }
  if (!browser) browser = await chromium.launch()

  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } })
    // 让浏览器沿用前面 owner A 的身份，模拟“这个浏览器之前建过路由”
    await page.addInitScript(
      ([key, value]) => {
        localStorage.setItem(key, value)
      },
      [OWNER_STORAGE_KEY, OWNER_A],
    )

    const errors = []
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    await page.goto(UI_BASE, { waitUntil: 'networkidle' })
    await page.waitForTimeout(800)

    const body = await page.locator('body').innerText()
    check('前端可打开', (await page.title()).includes('API Mock'))
    check('连上后端（显示运行中）', body.includes('运行中'))
    check('能看到已有路由', body.includes('/users/:id'))
    check('页面展示的是当前 origin + 子路径 mock 地址', body.includes(`${UI_ORIGIN}/tools/api-mock-studio/mock`))
    check('页面不再给错的根 /mock 示例（未命中只做引导）', !body.includes('curl http://180.76.227.104/mock/users/42'))
    check('无 console 错误', errors.length === 0, errors.slice(0, 2).join(' | '))

    // 新建一条路由（用前端表单）
    await page.locator('#m-path').fill('/health-check')
    await page.locator('#m-method').selectOption('GET')
    await page.getByRole('button', { name: '创建路由' }).click()
    await page.waitForTimeout(800)
    const body2 = await page.locator('body').innerText()
    check('前端创建路由成功', body2.includes('/health-check'))

    // 真实浏览器的跨源 fetch：预检 + 自定义头 + 非 2xx 状态，CORS 必须真的放行
    const browserCors = await page.evaluate(async (url) => {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-trace-id': 'browser-cors' },
          body: '{}',
        })
        return { status: res.status, body: await res.text() }
      } catch (err) {
        return { error: String(err) }
      }
    }, `${BACKEND}/mock/echo`)
    check(
      '浏览器真实跨源 fetch 通过 CORS（预检 + 自定义头）',
      browserCors.status === 201 && String(browserCors.body).includes('"echoed":true'),
      browserCors.error ?? JSON.stringify(browserCors),
    )

    // 参数输入框 + 试调：不能再写死 123
    const paramInput = page.locator('input[aria-label="GET /users/:id 的 id 参数"]')
    await paramInput.waitFor({ state: 'visible', timeout: 5000 })
    await paramInput.fill('777')
    const userCard = paramInput.locator(
      'xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " sc-card ")][1]',
    )
    await userCard.getByRole('button', { name: '试调' }).click()
    await page.waitForTimeout(700)
    const body3 = await page.locator('body').innerText()
    check('试调参数输入框生效（URL 显示 777）', body3.includes('/mock/users/777'))
    check('试调结果回显完整地址', body3.includes(`${UI_ORIGIN}/tools/api-mock-studio/mock/users/777`))
    check('试调结果包含响应体', body3.includes('"id": "777"') || body3.includes('"id":"777"'))

    // 点日志行展开：验证新增日志字段在页面上可见
    const firstLogRow = page.locator('table tbody tr').first()
    await firstLogRow.waitFor({ state: 'visible', timeout: 5000 })
    await firstLogRow.click()
    await page.waitForTimeout(200)
    const body4 = await page.locator('body').innerText()
    check('日志可点行展开', body4.includes('真实耗时') && body4.includes('查询串'))

    // 导出 JSON（带版本号）
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '导出 JSON' }).click(),
    ])
    const downloadPath = await download.path()
    const exported = downloadPath ? JSON.parse(await readFile(downloadPath, 'utf8')) : null
    check('导出 JSON 带版本号和路由列表', exported?.version === 1 && (exported?.routes?.length ?? 0) >= 4)

    // 导入 JSON（文件里的路由创建到当前 owner 名下）
    await page.locator('input[type=file]').setInputFiles({
      name: 'routes.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          version: 1,
          routes: [
            {
              method: 'GET',
              path: '/imported',
              status: 200,
              body: { imported: true },
              description: 'imported from file',
            },
          ],
        }),
      ),
    })
    await page.waitForTimeout(900)
    check('前端导入 JSON 成功', (await page.locator('body').innerText()).includes('/imported'))

    // 编辑：回填表单并保存
    const editCard = page.locator('div.sc-card').filter({ hasText: '/edit-target' }).last()
    await editCard.getByRole('button', { name: '编辑' }).click()
    await page.locator('#m-desc').fill('ui-edited')
    await page.getByRole('button', { name: '保存修改' }).click()
    await page.waitForTimeout(800)
    const body5 = await page.locator('body').innerText()
    check('前端编辑回填并保存成功', body5.includes('ui-edited'))

    // 删除需要二次确认（第一次点删除不删除）
    const healthCard = page.locator('div.sc-card').filter({ hasText: '/health-check' }).last()
    await healthCard.getByRole('button', { name: '删除' }).click()
    await page.waitForTimeout(150)
    check('删除第一次点击出现确认', await healthCard.getByRole('button', { name: '确认删除' }).isVisible())
    check('确认前路由还在', (await healthCard.count()) > 0)
    await healthCard.getByRole('button', { name: '取消', exact: true }).click()
    await page.waitForTimeout(150)
    check('取消删除后路由还在', (await healthCard.count()) > 0)

    // 真正删一次：确认后请求必须带 owner 成功（DELETE 不能误带 JSON content-type）
    await healthCard.getByRole('button', { name: '删除' }).click()
    await healthCard.getByRole('button', { name: '确认删除' }).click()
    await page.waitForTimeout(700)
    check('确认后路由真的被删除', (await healthCard.count()) === 0)

    // 清空日志也是 bodyless DELETE，同样要成功
    const clearLogsButton = page.getByRole('button', { name: '清空日志' })
    await clearLogsButton.click()
    await page.waitForTimeout(600)
    check('前端清空日志成功', (await page.locator('table').count()) === 0)
    check(
      '清空后显示空态文案',
      (await page.locator('body').innerText()).includes('还没有外部请求'),
    )

    // 移动端
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(300)
    const overflow = await page.evaluate(() => document.body.scrollWidth)
    check('移动端无横向溢出', overflow <= 392, `scrollWidth=${overflow}`)

    // 静态镜像（pages.dev）只留引导条：表单、试调、API 请求全部隐藏/跳过
    const mirrorPage = await browser.newPage()
    const mirrorRequests = []
    const mirrorOrigin = `http://mirror.pages.dev:${new URL(UI_BASE).port || '80'}`
    mirrorPage.on('request', (req) => {
      if (req.url().includes('/api/')) mirrorRequests.push(req.url())
    })
    await mirrorPage.route(`${mirrorOrigin}/**`, async (route) => {
      const local = route.request().url().replace(mirrorOrigin, UI_ORIGIN)
      const response = await route.fetch({ url: local })
      await route.fulfill({ response })
    })
    await mirrorPage.goto(`${mirrorOrigin}/tools/api-mock-studio/`, { waitUntil: 'networkidle' })
    const mirrorBody = await mirrorPage.locator('body').innerText()
    check('pages.dev 镜像显示引导条', mirrorBody.includes('这是静态镜像页'))
    check('镜像页隐藏表单与错例', (await mirrorPage.locator('#m-path').count()) === 0 && !mirrorBody.includes('/mock/users/42'))
    check('镜像页不请求管理 API', mirrorRequests.length === 0, mirrorRequests.join(' | '))
    await mirrorPage.close()
  } catch (err) {
    failed++
    console.log(`${RED}✗ UI 测试中断：${err.message}${RESET}`)
  } finally {
    await browser.close()
  }
}

/* ---------- 清理 ---------- */

try {
  backend.kill()
} catch {
  /* ignore */
}
await new Promise((r) => setTimeout(r, 300))
await rm(dataDir, { recursive: true, force: true }).catch(() => {})

console.log('')
if (failed > 0) {
  console.log(`${RED}${failed} 项失败${RESET}\n`)
  process.exit(1)
} else {
  console.log(`${GREEN}全部通过${RESET}\n`)
}

