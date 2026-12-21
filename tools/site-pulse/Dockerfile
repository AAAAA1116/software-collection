# 多阶段构建：产物小，2G 机器友好
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml* ./
RUN corepack enable && pnpm install --frozen-lockfile=false
COPY . .
RUN pnpm build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/dist ./dist
COPY server ./server
COPY package.json ./
RUN corepack enable && pnpm install --prod --frozen-lockfile=false

EXPOSE 8080
# 健康检查：容器挂了 Docker 会自动重启
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# 内存上限：单服务不超过 256MB，给 2G 机器留余量
CMD ["node", "--max-old-space-size=256", "server/index.js"]
