import Fastify from 'fastify'

/* ============================================================
   hello-tool 后端
   规则 4：必须有 /health、结构化日志、全局错误捕获
   ============================================================ */

const app = Fastify({
  // 结构化日志：线上排障靠它，不靠 console.log
  // 生产环境输出纯 JSON（方便 grep / 采集），开发环境用人话格式
  logger:
    process.env.NODE_ENV === 'production'
      ? { level: process.env.LOG_LEVEL ?? 'info' }
      : {
          level: process.env.LOG_LEVEL ?? 'info',
          transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss' } },
        },
})

const startedAt = Date.now()

/** 健康检查 —— 部署脚本和监控都打这个 */
app.get('/health', async () => ({
  ok: true,
  service: 'hello-tool',
  uptimeSec: Math.round((Date.now() - startedAt) / 1000),
  version: process.env.APP_VERSION ?? '0.1.0',
}))

/** 业务接口：换成你的真实逻辑 */
app.post('/api/run', async (request) => {
  const { input } = request.body ?? {}
  if (typeof input !== 'string' || !input.trim()) {
    const err = new Error('input 不能为空')
    err.statusCode = 400
    throw err
  }
  return { ok: true, output: `收到 ${input.length} 个字符` }
})

/** 全局错误处理：不许把堆栈漏给前端 */
app.setErrorHandler((error, request, reply) => {
  const status = error.statusCode ?? 500
  if (status >= 500) request.log.error({ err: error }, '请求处理失败')
  reply.status(status).send({
    ok: false,
    message: status >= 500 ? '服务器开小差了，稍后再试' : error.message,
  })
})

const port = Number(process.env.PORT ?? 8136)
await app.listen({ port, host: '0.0.0.0' })
app.log.info(`hello-tool listening on ${port}`)

