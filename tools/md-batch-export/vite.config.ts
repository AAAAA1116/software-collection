import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  /** base 必须是 /tools/<slug>/，否则部署到子路径后资源 404 */
  base: '/tools/md-batch-export/',
  plugins: [react()],
  // 不设 @sc/ui 别名：交给 pnpm workspace 按 package.json exports 解析，
  // 这样 '@sc/ui' 和 '@sc/ui/tokens.css' 都能正确落到文件。
  server: {
    port: 5514,
    host: true,
  },
  // preview（本地验收用）对齐 e2e 默认端口 4181
  preview: { port: 4181, host: true },
  build: { outDir: 'dist', sourcemap: false },
})
