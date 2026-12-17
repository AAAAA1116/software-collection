import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  /** base 必须是 /tools/<slug>/，否则部署到子路径后资源 404 */
  base: '/tools/hello-tool/',
  plugins: [react()],
  // 不设 @sc/ui 别名：交给 pnpm workspace 按 package.json exports 解析，
  // 这样 '@sc/ui' 和 '@sc/ui/tokens.css' 都能正确落到文件。
  server: {
    port: 5397,
    host: true,
    proxy: { '/api': 'http://127.0.0.1:8373' },
  },
  build: { outDir: 'dist', sourcemap: false },
})
