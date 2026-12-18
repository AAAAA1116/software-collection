/* ============================================================
   api-mock-studio · 前端纯逻辑
   不碰 DOM、不碰网络，方便 Node 直接写单测。
   ============================================================ */

/**
 * 拼出 mock 地址前缀。不能写死域名/IP：
 * - 子路径部署：origin + /tools/api-mock-studio + /mock
 * - 本地开发：origin + /mock（dev proxy 配了 /mock）
 */
export function buildMockBase(origin: string, base: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '')
  const cleanBase = base.replace(/\/+$/, '')
  return `${cleanOrigin}${cleanBase}/mock`
}

/** 从 /users/:id/posts/:postId 抽出 ["id", "postId"]，保序去重 */
export function paramNames(path: string): string[] {
  const names: string[] = []
  const re = /:([A-Za-z0-9_]+)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(path))) {
    const name = match[1]
    if (name && !names.includes(name)) names.push(name)
  }
  return names
}

/**
 * 把路径模板填成可调用的真实路径。
 * 空值回退到 123；所有值都必须 URL 编码，避免参数里的 / 或 ? 改变路由。
 */
export function fillMockPath(
  pattern: string,
  values: Record<string, string> = {},
  fallback = '123',
): string {
  return pattern.replace(/:([A-Za-z0-9_]+)/g, (_raw, name: string) => {
    const value = values[name]
    return encodeURIComponent(value && value.length > 0 ? value : fallback)
  })
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** 复制即可跑的 curl（带响应头，方便看状态码） */
export function buildCurl(url: string, method: string): string {
  return `curl -i -X ${method} ${shellSingleQuote(url)}`
}

export function buildFetchSnippet(url: string, method: string): string {
  return [
    `const res = await fetch(${JSON.stringify(url)}, { method: ${JSON.stringify(method)} })`,
    'console.log(res.status, await res.text())',
  ].join('\n')
}

export function buildAxiosSnippet(url: string, method: string): string {
  return [
    "import axios from 'axios'",
    '',
    'const res = await axios.request({',
    `  method: ${JSON.stringify(method.toLowerCase())},`,
    `  url: ${JSON.stringify(url)},`,
    '  validateStatus: () => true,',
    '})',
    'console.log(res.status, res.data)',
  ].join('\n')
}

/**
 * 增量轮询时的合并：按 seq 去重、按 seq 升序，只保留最近 limit 条。
 * 不修改入参，避免 React 状态被意外原地修改。
 */
export function mergeLogs<T extends { seq: number }>(
  current: T[],
  incoming: T[],
  limit = 500,
): T[] {
  const bySeq = new Map<number, T>()
  for (const log of current) bySeq.set(log.seq, log)
  for (const log of incoming) bySeq.set(log.seq, log)
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-limit)
}

export function filterLogs<T extends { matched: boolean }>(
  logs: T[],
  onlyMissed: boolean,
): T[] {
  return onlyMissed ? logs.filter((l) => !l.matched) : logs
}

/** 导入文件既支持导出的 { version, routes }，也支持裸路由数组 */
export function parseImportPayload(text: string): unknown[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('导入文件不是合法 JSON')
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed &&
        typeof parsed === 'object' &&
        Array.isArray((parsed as { routes?: unknown }).routes)
      ? ((parsed as { routes: unknown[] }).routes)
      : null
  if (!list) throw new Error('导入文件格式不正确：需要 routes 数组，或直接是路由数组')
  if (list.length > 500) throw new Error('一次最多导入 500 条路由')
  return list
}

export function reasonLabel(reason: string | undefined): string {
  switch (reason) {
    case 'matched':
      return '命中路由'
    case 'not_found':
      return '路径不存在'
    case 'method_not_allowed':
      return '路径存在，但方法不匹配'
    default:
      return reason ? reason : '未记录'
  }
}
