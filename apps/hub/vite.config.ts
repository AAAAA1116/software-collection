import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // 不设 `@sc/ui` 别名：让 pnpm workspace 链接按 package.json 的 exports 解析，
  // 这样 `@sc/ui`（TS 源码）和 `@sc/ui/tokens.css`（子路径）都能正确落到文件。
  server: {
    port: 5173,
    host: true, // 允许手机在同一局域网访问（验证移动端）
  },
  build: {
    outDir: 'dist',
    // 2G 服务器审美：产物越小越好，不做 sourcemap
    sourcemap: false,
    chunkSizeWarningLimit: 700,
  },
})