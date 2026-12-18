import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  /** base 必须是 /tools/<slug>/，否则部署到子路径后资源 404 */
  base: '/tools/api-mock-studio/',
  plugins: [react()],
  // 不设 @sc/ui 别名：交给 pnpm workspace 按 package.json exports 解析，
  // 这样 '@sc/ui' 和 '@sc/ui/tokens.css' 都能正确落到文件。
  server: {
    port: 5616,
    host: true,
    proxy: {
      // dev 模式下前端发的请求带 base（/tools/api-mock-studio/），
      // 所以按实际前缀配代理，并重写回后端根路径。
      '/tools/api-mock-studio/api': {
        target: 'http://127.0.0.1:8113',
        rewrite: (p) => p.replace('/tools/api-mock-studio', ''),
      },
      '/tools/api-mock-studio/mock': {
        target: 'http://127.0.0.1:8113',
        rewrite: (p) => p.replace('/tools/api-mock-studio', ''),
      },
    },
  },
  // preview（本地验收用）同样需要代理，否则页面能开但请求全挂
  preview: {
    port: 4180,
    host: true,
    proxy: {
      '/tools/api-mock-studio/api': {
        target: 'http://127.0.0.1:8113',
        rewrite: (p) => p.replace('/tools/api-mock-studio', ''),
      },
      '/tools/api-mock-studio/mock': {
        target: 'http://127.0.0.1:8113',
        rewrite: (p) => p.replace('/tools/api-mock-studio', ''),
      },
    },
  },
  build: { outDir: 'dist', sourcemap: false },
})
