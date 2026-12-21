import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  /** base 必须是 /tools/<slug>/，否则部署到子路径后资源 404 */
  base: '/tools/site-pulse/',
  plugins: [react()],
  // 不设 @sc/ui 别名：交给 pnpm workspace 按 package.json exports 解析，
  // 这样 '@sc/ui' 和 '@sc/ui/tokens.css' 都能正确落到文件。
  server: {
    port: 5653,
    host: true,
    // 零后端：本地开发时直接读线上服务器导出的 status/history JSON（代理同域路径）
    proxy: {
      '/tools/site-pulse/data': {
        target: process.env.PULSE_ORIGIN ?? 'http://180.76.227.104',
      },
    },
  },
  preview: {
    port: 4182,
    host: true,
    proxy: {
      '/tools/site-pulse/data': {
        target: process.env.PULSE_ORIGIN ?? 'http://180.76.227.104',
      },
    },
  },
  build: { outDir: 'dist', sourcemap: false },
})
