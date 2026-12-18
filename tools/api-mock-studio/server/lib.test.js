/* ============================================================
   路由匹配测试

   注意：server/index.js 顶层会 listen，不能直接 import。
   所以把纯逻辑（路径匹配、变量替换、header 清洗）抽到
   独立模块 `server/lib.js`，两边共用。
   ============================================================ */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { matchPath, interpolate, sanitizeHeaders, findRoute } from './lib.js'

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

  test('未定义的变量保持原样（不变成 undefined）', () => {
    assert.equal(interpolate('{{missing}}', {}), '{{missing}}')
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
