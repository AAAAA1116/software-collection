/* ============================================================
   api-mock-studio · 前端纯逻辑测试
   运行：node --test --experimental-strip-types src/ui-utils.test.ts
   ============================================================ */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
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
} from './ui-utils.ts'

describe('mock 地址拼接', () => {
  test('子路径部署使用当前 origin + base，不写死 IP', () => {
    assert.equal(
      buildMockBase('http://180.76.227.104', '/tools/api-mock-studio/'),
      'http://180.76.227.104/tools/api-mock-studio/mock',
    )
  })

  test('本地根路径部署', () => {
    assert.equal(buildMockBase('http://127.0.0.1:4180', '/'), 'http://127.0.0.1:4180/mock')
    assert.equal(buildMockBase('http://127.0.0.1:4180', ''), 'http://127.0.0.1:4180/mock')
  })
})

describe('参数替换（前端试调）', () => {
  test('多参数保序去重', () => {
    assert.deepEqual(paramNames('/users/:id/posts/:postId/comments/:id'), ['id', 'postId'])
    assert.deepEqual(paramNames('/users/me'), [])
  })

  test('填参数并做 URL 编码', () => {
    assert.equal(
      fillMockPath('/users/:id/posts/:postId', { id: 'a/b', postId: 'hello world' }),
      '/users/a%2Fb/posts/hello%20world',
    )
  })

  test('空参数回退 123', () => {
    assert.equal(fillMockPath('/users/:id', {}), '/users/123')
    assert.equal(fillMockPath('/users/:id', { id: '' }), '/users/123')
  })

  test('没有参数的静态路径原样返回', () => {
    assert.equal(fillMockPath('/users/new', {}), '/users/new')
  })

  test('参数值里的单引号不会破坏 curl 单引号包裹', () => {
    const url = "http://example.test/mock/users/o'brien"
    assert.equal(buildCurl(url, 'GET'), "curl -i -X GET 'http://example.test/mock/users/o'\\''brien'")
  })
})

describe('调用代码片段', () => {
  const url = 'http://example.test/tools/api-mock-studio/mock/users/42'

  test('curl 含完整地址和方法', () => {
    const snippet = buildCurl(url, 'POST')
    assert.match(snippet, /^curl -i -X POST 'http:\/\/example\.test\/tools\/api-mock-studio\/mock\/users\/42'$/)
  })

  test('fetch 片段可直接运行', () => {
    const snippet = buildFetchSnippet(url, 'GET')
    assert.ok(snippet.includes(`await fetch(${JSON.stringify(url)}, { method: "GET" })`))
    assert.ok(snippet.includes('console.log(res.status'))
  })

  test('axios 片段带 validateStatus，能拿到 mock 的 4xx/5xx', () => {
    const snippet = buildAxiosSnippet(url, 'DELETE')
    assert.ok(snippet.includes('delete'))
    assert.ok(snippet.includes('validateStatus: () => true'))
    assert.ok(snippet.includes(url))
  })
})

describe('日志增量合并 / 过滤', () => {
  const current = [
    { seq: 2, matched: true, path: '/b' },
    { seq: 1, matched: false, path: '/a' },
  ]
  const incoming = [
    { seq: 2, matched: true, path: '/b-new' },
    { seq: 3, matched: false, path: '/c' },
  ]

  test('按 seq 去重并以新数据覆盖旧数据', () => {
    const merged = mergeLogs(current, incoming)
    assert.deepEqual(merged.map((l) => l.seq), [1, 2, 3])
    assert.equal(merged.find((l) => l.seq === 2)?.path, '/b-new')
  })

  test('只保留最近 limit 条', () => {
    assert.deepEqual(mergeLogs(current, incoming, 2).map((l) => l.seq), [2, 3])
  })

  test('只看未命中', () => {
    assert.deepEqual(
      filterLogs([...current, { seq: 3, matched: true, path: '/c' }], true).map((l) => l.seq),
      [1],
    )
  })
})

describe('导入导出与文案', () => {
  test('支持导出的 { routes } 与裸数组', () => {
    assert.deepEqual(parseImportPayload('{"version":1,"routes":[{"method":"GET"}]}'), [
      { method: 'GET' },
    ])
    assert.deepEqual(parseImportPayload('[{"method":"GET"}]'), [{ method: 'GET' }])
  })

  test('非法格式给出中文错误', () => {
    assert.throws(() => parseImportPayload('{oops'), /不是合法 JSON/)
    assert.throws(() => parseImportPayload('{"foo":1}'), /格式不正确/)
  })

  test('未命中原因中文化', () => {
    assert.equal(reasonLabel('matched'), '命中路由')
    assert.equal(reasonLabel('not_found'), '路径不存在')
    assert.equal(reasonLabel('method_not_allowed'), '路径存在，但方法不匹配')
    assert.equal(reasonLabel(undefined), '未记录')
  })
})
