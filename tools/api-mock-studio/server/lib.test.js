/* ============================================================
   路由匹配测试

   注意：server/index.js 顶层会 listen，不能直接 import。
   所以把纯逻辑（路径匹配、变量替换、header 清洗）抽到
   独立模块 `server/lib.js`，两边共用。
   ============================================================ */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  allowedMethodsForPath,
  buildRouteHint,
  findRoute,
  headerKeys,
  interpolate,
  isAllowedMethod,
  isValidOwnerKey,
  matchPath,
  normalizeMethod,
  sanitizeHeaders,
  truncateText,
} from './lib.js'

describe('路径匹配', () => {
  test('精确匹配', () => {
    assert.deepEqual(matchPath('/users', '/users'), {})
  })

  test('参数匹配', () => {
    assert.deepEqual(matchPath('/users/:id', '/users/42'), { id: '42' })
  })

  test('多参数', () => {
    assert.deepEqual(matchPath('/users/:id/posts/:postId', '/users/7/posts/99'), {
      id: '7',
      postId: '99',
    })
  })

  test('段数不同 → 不匹配', () => {
    assert.equal(matchPath('/users/:id', '/users/42/posts'), null)
    assert.equal(matchPath('/users/:id/posts', '/users/42'), null)
  })

  test('静态段不同 → 不匹配', () => {
    assert.equal(matchPath('/users/:id', '/orders/42'), null)
  })

  test('参数值会被 URL 解码', () => {
    assert.deepEqual(matchPath('/search/:q', '/search/hello%20world'), { q: 'hello world' })
  })

  test('尾部斜杠容错', () => {
    assert.deepEqual(matchPath('/users/:id', '/users/42/'), { id: '42' })
  })
})

describe('变量替换', () => {
  test('字符串里的 {{name}}', () => {
    assert.equal(interpolate('hello {{name}}', { name: 'world' }), 'hello world')
  })

  test('多个变量', () => {
    assert.equal(interpolate('{{a}}-{{b}}', { a: '1', b: '2' }), '1-2')
  })

  test('嵌套对象里的替换', () => {
    const out = interpolate({ id: '{{id}}', nested: { name: '{{name}}' } }, { id: '42', name: 'x' })
    assert.deepEqual(out, { id: '42', nested: { name: 'x' } })
  })

  test('数组里的替换', () => {
    const out = interpolate(['{{a}}', '{{b}}'], { a: '1', b: '2' })
    assert.deepEqual(out, ['1', '2'])
  })

  test('未定义的变量 → 空串（MOCK-1 反馈：不再把模板漏进响应体）', () => {
    assert.equal(interpolate('{{missing}}', {}), '')
  })

  test('数字 / 布尔 / null 原样返回', () => {
    assert.equal(interpolate(42, {}), 42)
    assert.equal(interpolate(true, {}), true)
    assert.equal(interpolate(null, {}), null)
  })

  test('不做表达式求值（安全边界）', () => {
    // {{id * 2}} 不会被算成 84，保持原样
    assert.equal(interpolate('{{id * 2}}', { id: '42' }), '{{id * 2}}')
  })
})

describe('header 清洗', () => {
  test('正常 header 保留', () => {
    assert.deepEqual(sanitizeHeaders({ 'X-Custom': 'v' }), { 'X-Custom': 'v' })
  })

  test('危险 header 被剔除', () => {
    const out = sanitizeHeaders({
      'Content-Length': '999',
      'Transfer-Encoding': 'chunked',
      Connection: 'keep-alive',
      'Set-Cookie': 'a=b',
      'X-Ok': 'yes',
    })
    assert.deepEqual(out, { 'X-Ok': 'yes' })
  })

  test('非字符串值被忽略', () => {
    assert.deepEqual(sanitizeHeaders({ a: 1, b: 'ok' }), { b: 'ok' })
  })

  test('null / 非对象 → 空对象', () => {
    assert.deepEqual(sanitizeHeaders(null), {})
    assert.deepEqual(sanitizeHeaders(undefined), {})
  })
})

describe('路由查找（精确优先于参数）', () => {
  const routes = [
    { id: '1', method: 'GET', path: '/users/:id' },
    { id: '2', method: 'GET', path: '/users/me' },
    { id: '3', method: 'GET', path: '/users/:id/posts/:postId' },
    { id: '4', method: 'POST', path: '/users/:id' },
  ]

  test('精确路径优先于参数路由', () => {
    const m = findRoute(routes, 'GET', '/users/me')
    assert.equal(m?.route.id, '2')
  })

  test('参数路由命中', () => {
    const m = findRoute(routes, 'GET', '/users/42')
    assert.equal(m?.route.id, '1')
    assert.deepEqual(m?.params, { id: '42' })
  })

  test('方法必须匹配', () => {
    const m = findRoute(routes, 'DELETE', '/users/42')
    assert.equal(m, null)
  })

  test('多段参数路由优先于单参数（参数更少优先——这里同参数数，按定义顺序）', () => {
    const m = findRoute(routes, 'GET', '/users/7/posts/9')
    assert.equal(m?.route.id, '3')
    assert.deepEqual(m?.params, { id: '7', postId: '9' })
  })

  test('无匹配返回 null', () => {
    assert.equal(findRoute(routes, 'GET', '/nope'), null)
  })
})

describe('方法校验与 405 支持', () => {
  test('小写方法归一化为大写', () => {
    assert.equal(normalizeMethod(' post '), 'POST')
  })

  test('只允许 5 个方法（FOO 不再穿过白名单）', () => {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      assert.equal(isAllowedMethod(method), true, method)
    }
    for (const method of ['FOO', 'HEAD', 'OPTIONS', '', 'get']) {
      assert.equal(isAllowedMethod(method), false, method)
    }
  })

  test('路径命中但方法不命中时列出允许的方法', () => {
    const routes = [
      { id: '1', method: 'GET', path: '/users/:id' },
      { id: '2', method: 'POST', path: '/users/me' },
      { id: '3', method: 'DELETE', path: '/orders' },
    ]
    assert.deepEqual(allowedMethodsForPath(routes, '/users/42'), ['GET'])
    assert.deepEqual(allowedMethodsForPath(routes, '/users/me'), ['GET', 'POST'])
    assert.deepEqual(allowedMethodsForPath(routes, '/nope'), [])
  })
})

describe('owner key 校验', () => {
  test('接受浏览器生成的 UUID / 32 位 hex', () => {
    assert.equal(isValidOwnerKey('550e8400-e29b-41d4-a716-446655440000'), true)
    assert.equal(isValidOwnerKey('0123456789abcdef0123456789abcdef'), true)
  })

  test('拒绝过短、空、带空格或特殊字符的 key', () => {
    for (const key of ['', 'short', '123456789012345', 'owner key 123456', 'owner.1234567890', 'x'.repeat(129)]) {
      assert.equal(isValidOwnerKey(key), false, key)
    }
  })
})

describe('模板增强', () => {
  test('支持默认值 {{name|fallback}}', () => {
    assert.equal(interpolate('{{name|匿名}}', {}), '匿名')
    assert.equal(interpolate('{{name|匿名}}', { name: 'Alice' }), 'Alice')
    assert.equal(interpolate('{{name|}}', {}), '')
  })

  test('{{now}} / {{uuid}} 支持注入，且一次调用内取值一致', () => {
    const options = { now: '2026-12-18T00:00:00.000Z', uuid: 'fixed-uuid' }
    assert.deepEqual(
      interpolate({ at: '{{now}}', copy: '{{now}}', id: '{{uuid}}' }, {}, options),
      { at: options.now, copy: options.now, id: 'fixed-uuid' },
    )
  })

  test('没有默认值的未知变量 → 空串（MOCK-1 的 M3 验收）', () => {
    assert.equal(interpolate('{{missing}}', {}), '')
    assert.equal(interpolate('{{missing|默认}}/{{alsoMissing}}', {}), '默认/')
  })

  test('路径参数优先于内置变量', () => {
    assert.equal(interpolate('{{now}}', { now: 'param-wins' }, { now: 'builtin' }), 'param-wins')
  })
})

describe('MOCK-1 模板上下文：query / body', () => {
  test('query 参数可被 {{q}} 引用', () => {
    assert.equal(interpolate('{{q}}', {}, { query: { q: 'hello' } }), 'hello')
  })

  test('query 里有值 → 优先于默认值；没有 → 用默认值', () => {
    assert.equal(interpolate('{{q|默认}}', {}, { query: { q: 'hello' } }), 'hello')
    assert.equal(interpolate('{{q|默认}}', {}, { query: {} }), '默认')
  })

  test('body 里的字段可被引用（标量）', () => {
    assert.equal(interpolate('{{a}}', {}, { body: { a: 'frombody' } }), 'frombody')
  })

  test('body 嵌套对象用点号路径引用', () => {
    assert.equal(interpolate('{{user.name}}', {}, { body: { user: { name: 'Alice' } } }), 'Alice')
  })

  test('优先级：路径参数 > query > body', () => {
    assert.equal(
      interpolate('{{x}}', { x: 'param' }, { query: { x: 'query' }, body: { x: 'body' } }),
      'param',
    )
    assert.equal(interpolate('{{x}}', {}, { query: { x: 'query' }, body: { x: 'body' } }), 'query')
  })

  test('query 的重复键取第一个值', () => {
    assert.equal(interpolate('{{q}}', {}, { query: { q: ['first', 'second'] } }), 'first')
  })

  test('原型链键不会被模板命中（安全）', () => {
    assert.equal(interpolate('{{__proto__}}', {}, { body: { __proto__: 'x' } }), '')
    assert.equal(interpolate('{{constructor}}', {}, {}), '')
  })

  test('值里带引号不会破坏 JSON 结构（只做字符串替换）', () => {
    const out = interpolate({ q: '{{q}}' }, {}, { query: { q: 'he said "hi"' } })
    assert.equal(out.q, 'he said "hi"')
    // 序列化后仍是合法 JSON
    assert.doesNotThrow(() => JSON.parse(JSON.stringify(out)))
  })
})

describe('路径参数安全', () => {
  test('参数名是 __proto__ 时不会污染原型', () => {
    const params = matchPath('/x/:__proto__', '/x/polluted')
    assert.equal(params.__proto__, 'polluted')
    assert.equal(Object.prototype.polluted, undefined)
    assert.deepEqual(Object.keys(params), ['__proto__'])
  })

  test('非法百分号编码当作不匹配，而不是抛异常', () => {
    assert.equal(matchPath('/x/:id', '/x/%E0%A4%A'), null)
  })
})

describe('日志辅助', () => {
  test('只留下请求头键名，不留下值', () => {
    assert.deepEqual(headerKeys({ Authorization: 'Bearer secret', 'X-Trace': 'abc' }), [
      'Authorization',
      'X-Trace',
    ])
  })

  test('超长文本被截断并标记', () => {
    assert.deepEqual(truncateText('abcdef', 3), { text: 'abc', truncated: true })
    assert.deepEqual(truncateText('abc', 3), { text: 'abc', truncated: false })
  })
})

describe('404 提示限流', () => {
  const makeRoutes = (n) =>
    Array.from({ length: n }, (_, i) => ({
      method: 'GET',
      path: `/route-${i}-${'x'.repeat(20)}`,
    }))

  test('最多列 5 条并说明总条数', () => {
    const hint = buildRouteHint(makeRoutes(9))
    assert.ok(hint.startsWith('可用路由：'))
    assert.ok(hint.includes('共 9 条'))
    assert.ok(!hint.includes('route-6'))
  })

  test('总长度受限，不拼接全量路由表', () => {
    const hint = buildRouteHint(makeRoutes(200))
    assert.ok(hint.length <= 284, `实际 ${hint.length}`)
  })

  test('没有自己的路由时不返回 hint', () => {
    assert.equal(buildRouteHint([]), null)
  })
})
