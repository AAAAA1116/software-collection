/* ============================================================
   环境体检 · 规则库

   每条规则必须有五段：patterns / cause / fixes / verify / severity
   缺一条都不合格 —— 只给命令是「百度一下」，给出根因 + 验证才是理解。

   规则来源都是真实踩过的坑：
   - 本仓库开发过程中遇到的：esbuild EPERM、pino-pretty 缺失、
     nginx 权限 700、SSH 私钥权限、CSV BOM、校验和不匹配
   - 高频通用类：端口占用、内存不足、依赖没装、代理/证书、模块找不到
   ============================================================ */

export type Severity = 'blocking' | 'warning' | 'info'

export interface Rule {
  /** 唯一 id，稳定，用于记录与抑制 */
  id: string
  /** 一句话标题 */
  title: string
  severity: Severity
  tags: string[]
  /** 命中正则（源码字符串，大小写不敏感） */
  patterns: string[]
  /** 根因：为什么会这样。禁止写「可能是网络问题」这种废话 */
  cause: string
  /** 可复制执行的修复步骤 */
  fixes: string[]
  /** 怎么确认修好了 */
  verify?: string
  /** 若命中本规则则抑制这些较泛的规则，避免刷屏 */
  supersedes?: string[]
  /** 补充说明 / 面试可讲的判断依据 */
  note?: string
}

export const RULES: Rule[] = [
  /* ---------------- 依赖与构建 ---------------- */
  {
    id: 'esbuild-eperm',
    title: 'esbuild 二进制校验被拒（spawnSync EPERM）',
    severity: 'warning',
    tags: ['依赖', '构建', 'Windows/沙箱'],
    patterns: [
      'spawnSync .*EPERM',
      'esbuild.*EPERM',
      'esbuild.*Failed',
      'node install\\.js.*exited with exit code 1',
    ],
    cause:
      'esbuild 的 postinstall 脚本会 spawnSync 启动自身二进制做版本校验。' +
      '在受限环境（沙箱、CI、权限策略较严的机器）里不允许创建管道，于是抛 EPERM。' +
      '**二进制本身通常是好的**，只是那次校验没跑成。',
    fixes: [
      '先确认二进制真的能用：`node_modules/@esbuild/win32-x64/esbuild.exe --version`（Linux/mac 路径相应调整）',
      '若能打印版本，说明只是校验被拒，可跳过 postinstall：`pnpm install --ignore-scripts`',
      '长期方案：在 package.json 的 `pnpm.ignoredBuiltDependencies` 里加 esbuild，或设 `strictDepBuilds: false`',
      '若二进制也坏了（文件不存在），再执行 `pnpm rebuild esbuild` 重新下载',
    ],
    verify: '`node -e "console.log(require(\'esbuild\').version)"` 能打印版本；再跑一次 `pnpm build` 无报错',
    note: '判断原则：先区分「校验失败」和「二进制缺失」，这两者修法完全不同，不要一上来就删 node_modules 重装。',
  },
  {
    id: 'pnpm-ignored-builds',
    title: 'pnpm 跳过了依赖的构建脚本',
    severity: 'warning',
    tags: ['依赖', 'pnpm'],
    patterns: [
      'ERR_PNPM_IGNORED_BUILDS',
      'Ignored build scripts',
      'approve-builds',
    ],
    cause:
      'pnpm 默认不执行未知依赖的 postinstall 脚本（防供应链攻击）。' +
      '有的包必须跑 postinstall 才能用（典型：esbuild、sharp、playwright）。',
    fixes: [
      '`pnpm approve-builds` 交互式允许需要的包',
      '或在 pnpm-workspace.yaml 里写 `onlyBuiltDependencies: [esbuild]` 显式白名单',
      '如果只是 esbuild 校验被沙箱拦（见 esbuild-eperm 规则），可用 `ignoredBuiltDependencies` + `strictDepBuilds: false`',
    ],
    verify: '重跑 `pnpm install` 不再报这个错，且 `pnpm build` 通过',
    supersedes: ['esbuild-eperm'],
  },
  {
    id: 'pino-pretty-missing',
    title: '日志插件 pino-pretty 没装（启动即崩）',
    severity: 'blocking',
    tags: ['依赖', '后端', 'Node'],
    patterns: [
      'unable to determine transport target for "pino-pretty"',
      "Cannot find package 'pino-pretty'",
      "Cannot find module 'pino-pretty'",
    ],
    cause:
      'Fastify / pino 的 logger 配了 `transport: { target: "pino-pretty" }`，' +
      '但 pino-pretty 没写进 dependencies。本地可能因为别处装过而碰巧能跑，换台机器就崩。' +
      '**这是典型的「开发能用、部署就崩」依赖缺失。**',
    fixes: [
      '把 pino-pretty 加入 dependencies：`pnpm add pino-pretty`',
      '更好的做法：生产环境根本不需要 pino-pretty（它只是美化输出）。按环境分支：',
      '  `logger: process.env.NODE_ENV === "production" ? { level: "info" } : { level: "info", transport: { target: "pino-pretty" } }`',
      '若生产也用了 pino-pretty，确保它在 dependencies 而不是 devDependencies',
    ],
    verify: '`NODE_ENV=production node server/index.js` 能启动并打印 `Server listening`；`curl /health` 返回 200',
    supersedes: ['module-not-found'],
    note: '生产输出纯 JSON 更利于日志采集；pino-pretty 只应在开发环境使用。',
  },
  {
    id: 'module-not-found',
    title: '模块 / 依赖找不到',
    severity: 'blocking',
    tags: ['依赖', 'Node'],
    patterns: [
      'ERR_MODULE_NOT_FOUND',
      'MODULE_NOT_FOUND',
      'Cannot find module',
      'Cannot find package',
      "ERR_PNPM_NO_MATCHING_VERSION",
    ],
    cause:
      'Node 按 node_modules 逐层向上查找模块，找不到就抛这个错。' +
      '常见原因：依赖没装、装在了错误的包（monorepo 里装到了根而非子包）、' +
      'import 路径写错、或 ESM/CJS 混用。',
    fixes: [
      '先确认依赖在 package.json 里：`node -e "const p=require(\'./package.json\');console.log(p.dependencies)"`',
      '在正确的位置安装：monorepo 用 `pnpm --filter <包名> add <依赖>`，不要 `pnpm add -w` 装到根',
      '检查 import 路径拼写、大小写（Linux 区分大小写，Windows 不区分——本地能跑线上崩的常见原因）',
      '必要时 `pnpm install` 重新链接',
    ],
    verify: '重跑命令不再报错；`pnpm --filter <包名> build` 通过',
  },
  {
    id: 'eresolve',
    title: '依赖版本冲突（ERESOLVE）',
    severity: 'warning',
    tags: ['依赖', 'npm/pnpm'],
    patterns: ['ERESOLVE', 'unable to resolve dependency tree', 'peer dep'],
    cause: '两个依赖对同一个包的版本要求互相矛盾（常见于 React 17/18/19 混用）。',
    fixes: [
      '先看完整报错里是哪个 peer dependency 冲突',
      '升级到兼容版本（首选），或 `--legacy-peer-deps` 临时绕过',
      'pnpm 可在 package.json 加 `pnpm.overrides` 强制统一版本',
    ],
    verify: '`pnpm install` 无 ERESOLVE 报错；`pnpm why <冲突的包>` 只剩一个版本',
  },
  {
    id: 'node-version-too-old',
    title: 'Node 版本不满足要求',
    severity: 'blocking',
    tags: ['Node', '环境'],
    patterns: [
      'EBADENGINE',
      'Unsupported engine',
      'The engine "node" is incompatible',
      'engines.*node.*required',
    ],
    cause: '项目声明的 engines.node 高于当前 Node 版本（本项目要求 >= 22）。',
    fixes: [
      '查看当前版本：`node -v`',
      '用 nvm（Linux/mac）或 nvm-windows 安装并切换：`nvm install 22 && nvm use 22`',
      '或直接装 LTS 新版本（Windows 可用 `winget install OpenJS.NodeJS.LTS`）',
    ],
    verify: '`node -v` 显示 v22+；重跑安装/构建无 EBADENGINE',
  },
  {
    id: 'openssl-legacy',
    title: 'OpenSSL 3 与旧工具链不兼容',
    severity: 'blocking',
    tags: ['构建', 'Node'],
    patterns: [
      'error:0308010C',
      'digital envelope routines::unsupported',
      'ERR_OSSL_EVP_UNSUPPORTED',
    ],
    cause:
      'Node 17+ 的 OpenSSL 3 移除了旧算法，而旧版 webpack/vite 插件还在用 MD4。' +
      '通常出现在老项目或老依赖上。',
    fixes: [
      '首选：升级构建工具/依赖（这是根因）',
      '临时绕过：`export NODE_OPTIONS=--openssl-legacy-provider`（Windows: `$env:NODE_OPTIONS="--openssl-legacy-provider"`）',
    ],
    verify: '重新构建不再报 0308010C；能正常产出 dist',
  },

  /* ---------------- 网络与证书 ---------------- */
  {
    id: 'network-fail',
    title: '网络请求失败（超时 / 拒连 / 解析不了域名）',
    severity: 'blocking',
    tags: ['网络', '代理'],
    patterns: [
      'ETIMEDOUT',
      'ECONNREFUSED',
      'ENOTFOUND',
      'EAI_AGAIN',
      'getaddrinfo',
      'fetch failed',
      'network is unreachable',
      'ERR_SOCKET_TIMEOUT',
    ],
    cause:
      '请求没到目标就失败了。三种常见情况：' +
      '① 域名解析不了（DNS / 代理配置错）；② 代理进程没起（ECONNREFUSED 127.0.0.1:xxxx）；' +
      '③ 目标确实不可达（外网被墙、公司网络限制）。',
    fixes: [
      '先分清是哪类：`curl -I https://registry.npmmirror.com` 能通就是 DNS/外网 OK',
      '检查代理变量：`echo $HTTP_PROXY $HTTPS_PROXY`（Windows: `$env:HTTP_PROXY`）',
      '若代理端口变了/代理没开：修正环境变量或停掉代理设置',
      '国内环境可临时换源：`npm config set registry https://registry.npmmirror.com`',
      '注意：某些工具会读取 `ALL_PROXY`，只看 HTTP_PROXY 可能漏',
    ],
    verify: '`curl -I <目标地址>` 返回 200/301；重跑命令不再超时',
    note: '不要一上来就「重装依赖」——网络问题重装一百次也没用。',
  },
  {
    id: 'ssl-cert',
    title: 'SSL / 证书校验失败',
    severity: 'blocking',
    tags: ['网络', '证书', '代理'],
    patterns: [
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'unable to verify the first certificate',
      'self signed certificate',
      'certificate has expired',
      'SSL connection could not be established',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'ERR_TLS_CERT_ALTNAME_INVALID',
      'CERT_HAS_EXPIRED',
    ],
    cause:
      'TLS 握手时证书校验没过。常见于：① 中间人代理（抓包工具/公司网关）签发了自签证书；' +
      '② 系统时间不对导致证书「过期」；③ 目标站证书真过期。',
    fixes: [
      '先看是不是代理引起的：临时关闭代理或换网络试一次',
      '检查系统时间：`date` / Windows「设置 → 时间与语言」确认已同步',
      'Node 场景可显式信任企业根证书：`NODE_EXTRA_CA_CERTS=/path/to/ca.pem`（不要直接设 `NODE_TLS_REJECT_UNAUTHORIZED=0`，那会关掉全部校验）',
      '确认目标站证书：`openssl s_client -connect host:443 -servername host`',
    ],
    verify: '`curl -I <地址>` 或 `node -e "fetch(\'<地址>\').then(r=>console.log(r.status))"` 能拿到响应',
    note: '`NODE_TLS_REJECT_UNAUTHORIZED=0` 是面试官最不想听到的「修复」——它等于把安全检查整个关掉。',
  },
  {
    id: 'proxy-detected',
    title: '检测到代理环境变量',
    severity: 'info',
    tags: ['网络', '代理'],
    patterns: ['HTTP_PROXY=', 'HTTPS_PROXY=', 'ALL_PROXY='],
    cause: '环境里设置了代理变量。部分工具不读代理、部分工具读，行为不一致会导致「有的命令能通、有的不通」。',
    fixes: [
      '确认代理确实在运行：`curl -x $HTTP_PROXY -I https://example.com`',
      '若只是临时代理，用完记得清掉：`Remove-Item Env:HTTP_PROXY`',
      'Node 18+ 默认不读代理变量，需要 `NODE_USE_ENV_PROXY=1` 或手动设置 agent',
    ],
    verify: '不设代理时也能完成你的操作（或者确认代理进程在跑）',
  },

  /* ---------------- 系统与进程 ---------------- */
  {
    id: 'port-in-use',
    title: '端口被占用',
    severity: 'blocking',
    tags: ['端口', '进程'],
    patterns: ['EADDRINUSE', 'address already in use', 'listen EADDRINUSE'],
    cause: '要监听的端口已经被别的进程占着（上次没退干净的 dev server 最常见）。',
    fixes: [
      '查是谁占的：Linux `ss -tlnp | grep :<端口>` / Windows `netstat -ano | findstr :<端口>`',
      '结束它：Linux `kill <pid>` / Windows `taskkill /PID <pid> /F`',
      '或换个端口启动：`PORT=3100 pnpm dev`',
    ],
    verify: '`ss -tlnp | grep :<端口>` 为空，或应用启动日志显示监听成功',
    note: '别看到 EADDRINUSE 就直接 `pkill node`——可能把别人（包括自己的别的服务）一起杀了。',
  },
  {
    id: 'oom',
    title: '内存不足 / 进程被 OOM 杀掉',
    severity: 'blocking',
    tags: ['内存', '服务器'],
    patterns: [
      'JavaScript heap out of memory',
      'exit code 137',
      'Killed',
      'OutOfMemory',
      'OOMKilled',
      'Cannot allocate memory',
      'std::bad_alloc',
    ],
    cause:
      '进程申请的内存超过可用上限。两种：① Node 堆到上限（V8 默认约 2G / 视机器而定）；' +
      '② 整机内存不够被内核 OOM killer 杀掉（exit 137 = 128+9 SIGKILL）。' +
      '2G 小机器上构建时最容易中招。',
    fixes: [
      '先确认是哪一种：`dmesg | grep -i "killed process"`（Linux）或看崩溃前的内存峰值',
      '构建类：别在 2G 服务器上构建，改成本地/CI 构建后只传产物',
      '必须本地构建时：加 swap `fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile`',
      '调低 Node 堆：`node --max-old-space-size=512`，或降低构建并发',
      '容器场景：给容器设内存上限并观察 `docker stats`，避免单个服务拖垮整机',
    ],
    verify: '`free -h` 显示 swap 已启用且不再出现 exit 137；构建能跑完',
    note: 'exit 137 不是「代码错误」，是「资源不够」。看日志前先看内存。',
  },
  {
    id: 'nginx-permission-403',
    title: 'nginx 403/404 但文件明明在（目录权限 700）',
    severity: 'blocking',
    tags: ['部署', 'nginx', 'Linux'],
    patterns: [
      'Permission denied\\)',
      'Permission denied.*nginx',
      'failed \\(13: Permission denied\\)',
      '403 Forbidden',
      'stat\\(\\).*Permission denied',
    ],
    cause:
      'nginx worker 通常以 www-data 运行，而 `scp -r` 上传的目录权限是 700（仅属主可进）。' +
      'worker 连目录都进不去，`stat()` 失败 → 403 或被配置成 404。' +
      '**现象很有迷惑性：文件在，却访问不到。**',
    fixes: [
      '看日志确认：`tail -20 /var/log/nginx/error.log`，找 `Permission denied`',
      '修目录权限：`find /var/www -type d -exec chmod 755 {} \\;`',
      '修文件权限：`find /var/www -type f -exec chmod 644 {} \\;`',
      '属主：`chown -R root:www-data /var/www/<站点>`',
      '把这几步写进部署脚本，每次部署后自动执行',
    ],
    verify: '`curl -I http://<host>/<路径>` 返回 200；`/var/log/nginx/error.log` 不再新增 Permission denied',
  },
  {
    id: 'ssh-key-permissions',
    title: 'SSH 私钥权限过于宽松',
    severity: 'blocking',
    tags: ['SSH', 'Linux/Windows'],
    patterns: [
      'UNPROTECTED PRIVATE KEY FILE',
      'Permissions .* are too open',
      'bad permissions',
      'WARNING: UNPROTECTED',
    ],
    cause: 'OpenSSH 要求私钥只能本人读写；权限过宽（如 777/644）会直接拒绝使用。',
    fixes: [
      'Linux/mac：`chmod 600 ~/.ssh/id_xxx.pem`',
      'Windows（PowerShell）：`icacls C:\\Users\\你\\.ssh\\id_xxx.pem /inheritance:r /grant:r "$env:USERNAME:F"`',
      '注意 Windows 上还要确认「继承」被去掉，光改 ACL 不够',
    ],
    verify: '`ssh -i <私钥> -o IdentitiesOnly=yes user@host "echo ok"` 能连上',
  },
  {
    id: 'windows-cmd-not-found',
    title: '命令找不到（PATH / 没装）',
    severity: 'blocking',
    tags: ['环境', 'Windows'],
    patterns: [
      'is not recognized as an internal or external command',
      '不是内部或外部命令',
      'CommandNotFoundException',
      '无法将.*项识别为',
      'command not found',
      'not found.*PATH',
    ],
    cause: '要执行的命令不在 PATH 里：没装、装了没加进 PATH、或装完终端没重启。',
    fixes: [
      '先确认装没装：`where node`（Windows）/ `which node`（Linux/mac）',
      '装完要重开终端，PATH 才会刷新',
      'Windows 可查 PATH：`$env:Path -split ";"`',
      'pnpm 可用 `corepack enable pnpm` 启用（Node 自带 corepack）',
    ],
    verify: '新开终端执行 `node -v` / `pnpm -v` 有版本输出',
  },
  {
    id: 'docker-daemon',
    title: 'Docker 不可用',
    severity: 'blocking',
    tags: ['Docker', '服务器'],
    patterns: [
      'Cannot connect to the Docker daemon',
      'Is the docker daemon running',
      'docker: command not found',
      'Cannot connect to the Docker',
    ],
    cause: '要么没装 Docker，要么守护进程没启动，要么当前用户没权限访问 socket。',
    fixes: [
      '检查：`docker info` 能否返回信息',
      '服务没起：`sudo systemctl start docker && sudo systemctl enable docker`',
      '权限：`sudo usermod -aG docker $USER`，之后**重新登录**才生效',
      '没装：`curl -fsSL https://get.docker.com | sh`',
    ],
    verify: '`docker ps` 能列出容器（哪怕是空列表）而不是报错',
  },
  {
    id: 'eacces',
    title: '权限不足（EACCES）',
    severity: 'blocking',
    tags: ['权限', '文件系统'],
    patterns: ['EACCES', 'operation not permitted', 'permission denied'],
    cause: '对目标文件/目录没有写权限，或文件被占用（Windows 上删除/改名正在被打开的文件）。',
    fixes: [
      '看报错里的具体路径，确认属主和权限：`ls -l <路径>`',
      'Linux：对目录加写权限或用有权限的用户执行；不要盲目 `chmod 777`',
      'Windows：关闭占用该文件的程序（编辑器/终端/杀毒）后重试',
      'npm 全局安装遇 EACCES：不要用 sudo 硬装，改用 nvm 管理 Node 或重配 prefix',
    ],
    verify: '重跑操作不再报 EACCES',
  },

  /* ---------------- 前端 / 部署 ---------------- */
  {
    id: 'chunk-load-error',
    title: 'ChunkLoadError / 动态模块加载失败',
    severity: 'warning',
    tags: ['前端', '部署'],
    patterns: [
      'ChunkLoadError',
      'Loading chunk .* failed',
      'Failed to fetch dynamically imported module',
      'Loading CSS chunk .* failed',
    ],
    cause:
      '发版后旧的文件被删，用户浏览器还持有旧版 index.html，去请求已不存在的 hash 文件 → 404。' +
      '根因通常是缓存策略：`index.html` 被缓存了。',
    fixes: [
      '`index.html` 必须不缓存：`Cache-Control: no-cache, must-revalidate`',
      '带 hash 的静态资源可以长缓存：`Cache-Control: public, immutable`',
      'SPA 配 fallback：`try_files $uri $uri/ /index.html`',
      '前端可选：动态 import 失败时提示刷新（或做一次 reload）',
    ],
    verify: '发版后强刷一切正常；`curl -I` 看 index.html 的 Cache-Control 是 no-cache',
  },
  {
    id: 'deploy-404-base',
    title: '部署后子路径 404（base 没配）',
    severity: 'blocking',
    tags: ['部署', '前端'],
    patterns: [
      'Failed to load resource: the server responded with a status of 404',
      'Cannot GET /assets',
      'ERR_ABORTED 404',
      'Uncaught SyntaxError: Unexpected token \'<\'',
    ],
    cause:
      'Vite/Webpack 默认按根路径 `/` 引用资源。部署到 `/tools/xxx/` 这种子路径时，' +
      '资源请求会跑到 `/assets/...` 而不是 `/tools/xxx/assets/...` → 404；' +
      '若 fallback 返回了 index.html，浏览器还会报 `Unexpected token <`（把 HTML 当 JS 解析）。',
    fixes: [
      '构建时设 base：`base: "/tools/<slug>/"`（Vite）',
      'nginx 配子路径 fallback：`try_files $uri $uri/ /tools/<slug>/index.html`',
      '确认产物里的资源路径前缀正确：`grep -o "/tools/[^"]*assets" dist/index.html | head`',
    ],
    verify: '子路径能打开且控制台无 404；`curl -I http://<host>/tools/<slug>/assets/xxx.js` 返回 200',
  },
  {
    id: 'ts-module-type',
    title: 'TypeScript 找不到模块或类型声明',
    severity: 'blocking',
    tags: ['TypeScript', '构建'],
    patterns: [
      "TS2307: Cannot find module",
      "Cannot find module '.*' or its corresponding type declarations",
      'Could not find a declaration file for module',
      "Cannot find type definition file for",
    ],
    cause:
      '类型层面找不到模块：依赖没装、`@types/xxx` 没装、tsconfig 的 paths/别名没配，' +
      '或 monorepo 里 workspace 链接没建好（`pnpm install` 没跑）。',
    fixes: [
      '先 `pnpm install`（workspace 链接靠它建立）',
      '需要类型的包：`pnpm add -D @types/<包>`；Node 内置模块需 `@types/node`',
      '自定义别名要在 tsconfig 的 `paths` 里同样声明（Vite alias 只管打包，不管类型）',
      '检查 import 路径大小写和扩展名',
    ],
    verify: '`tsc --noEmit` 无 TS2307',
  },
  {
    id: 'csv-bom',
    title: '导出文件在 Excel 里中文乱码（缺 UTF-8 BOM）',
    severity: 'warning',
    tags: ['导出', '编码', '前端'],
    patterns: [
      'CSV.*乱码',
      'Excel.*乱码',
      '中文.*问号',
      '\\?\\?\\?\\?\\?\\?',
    ],
    cause:
      'CSV 内容本身是 UTF-8 且完全正确，但没有 BOM。中文版 Excel 对无 BOM 文件默认按 ANSI(GBK) 解码，' +
      'UTF-8 的中文字节解不出来 → 全变成 `??????`，只有数字和英文标点正常。',
    fixes: [
      '导出内容开头加 BOM：`"\\uFEFF" + csv`',
      '行尾用 `\\r\\n`（Excel 兼容性更好）',
      '下载时 MIME 带 charset：`text/csv;charset=utf-8`',
      '验证：检查文件前 3 字节是不是 `EF BB BF`',
    ],
    verify: '`node -e "const b=require(\'fs\').readFileSync(\'x.csv\');console.log(b.subarray(0,3).toString(\'hex\'))"` 输出 efbbbf；Excel 打开中文正常',
  },
  {
    id: 'ssl-time',
    title: '系统时间不正确导致证书/签名失败',
    severity: 'warning',
    tags: ['系统', '证书'],
    patterns: ['certificate has expired', 'CERT_HAS_EXPIRED', 'not yet valid', 'date.*past'],
    cause: '系统时间偏差会让证书有效期校验失败（也影响 git commit 时间戳）。',
    fixes: [
      'Linux：`sudo timedatectl set-ntp true`；检查 `timedatectl`',
      'Windows：设置 → 时间与语言 → 立即同步',
      '服务器：`ntpdate pool.ntp.org` 或启用 systemd-timesyncd',
    ],
    verify: '`date` 显示正确时间；TLS 请求恢复正常',
  },
]

/* 记录的收集命令：用户复制执行后把输出贴回来 */
export const COLLECT_COMMANDS = {
  windows:
    '"node=$(node --version 2>&1)"; "npm=$(npm --version 2>&1)"; "pnpm=$(pnpm --version 2>&1)"; "git=$(git --version 2>&1)"; "python=$(python --version 2>&1)"; "os=$([System.Environment]::OSVersion.VersionString)"',
  linux:
    'echo "node=$(node --version 2>&1)"; echo "npm=$(npm --version 2>&1)"; echo "pnpm=$(pnpm --version 2>&1)"; echo "git=$(git --version 2>&1)"; echo "python=$(python3 --version 2>&1)"; echo "os=$(uname -sr)"',
} as const