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
  /**
   * 负例：命中其中任一正则 → 整条规则作废（FALSEPOS-1）。
   * 用于拦住「一句正常英文恰好含关键词」的误诊。
   * 例如 oom 的 `Killed` 不该匹配 "killed by the user"。
   */
  excludes?: string[]
  /**
   * 上下文要求：命中 pattern 后还要满足其一才出结论（FALSEPOS-1）。
   * 用于把「Killed」这种通用词收窄到真正的 OOM 语境。
   */
  requires?: string[]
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
    // FALSEPOS-1：`Killed` 单独出现时太容易误伤（"killed the feature"）。
    // 下面这些是真正的 OOM 语境标志。
    requires: [
      'Out of memory',
      'out of memory',
      'OOMKilled',
      'exit code 137',
      'Cannot allocate memory',
      'std::bad_alloc',
      'heap out of memory',
      'Killed process',
      'signal 9',
      'SIGKILL',
      'OOM killer',
    ],
    excludes: [
      'killed by the user',
      'killed the ',
      'killed in ',
      'killed off',
      'killed it',
      'was killed by',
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
    // FALSEPOS-1：裸 "permission denied" 会命中「permission denied message was
    // expected in the test」这种说明文字。要求带错误码或跟随典型的错误标点
    //（": Permission denied" / "Permission denied (" / "permission denied)"）。
    patterns: [
      'EACCES',
      'EPERM',
      'operation not permitted',
      'permission denied\\s*[:（(]',
      'permission denied\\s*\\)',
      ':\\s*permission denied',
    ],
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
    // FALSEPOS-1：裸 `??????` 会命中任意含连续问号的文本（"Frequency: 6 ?????? marks"）。
    // 必须依靠 CSV/Excel/乱码 语境，而不是靠问号本身。
    patterns: [
      'CSV.{0,10}乱码',
      'Excel.{0,10}乱码',
      '中文.{0,6}(乱码|问号)',
      '导出.{0,10}(乱码|问号)',
    ],
    requires: ['CSV', 'Excel', '乱码', '问号', '导出', 'BOM', 'GBK'],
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
    // FALSEPOS-1：`date.*past` 会把 "the date ... is in the past" 这种普通句子算进来。
    // 只保留证书/签名语境里真正的时间问题措辞。
    patterns: ['certificate has expired', 'CERT_HAS_EXPIRED', 'not yet valid', 'certificate.*not yet valid'],
    excludes: ['date of the release', 'release is in the past', 'in the past, no action'],
    cause: '系统时间偏差会让证书有效期校验失败（也影响 git commit 时间戳）。',
    fixes: [
      'Linux：`sudo timedatectl set-ntp true`；检查 `timedatectl`',
      'Windows：设置 → 时间与语言 → 立即同步',
      '服务器：`ntpdate pool.ntp.org` 或启用 systemd-timesyncd',
    ],
    verify: '`date` 显示正确时间；TLS 请求恢复正常',
  },

  /* ---------------- 协作与版本控制 ---------------- */
  {
    id: 'git-push-rejected',
    title: 'Git push 被拒（non-fast-forward / fetch first）',
    severity: 'warning',
    tags: ['Git', '协作'],
    patterns: [
      'failed to push some refs',
      '\\[rejected\\].*\\(fetch first\\)',
      '\\[rejected\\].*\\(non-fast-forward\\)',
      'Updates were rejected because the remote contains work',
      'Updates were rejected because the tip of your current branch is behind',
      'non-fast-forward',
    ],
    cause:
      '远端分支上有你本地没有的提交（别人先推了，或你在另一台机器上推过），' +
      '而你这次的 push 不是快进（fast-forward）。Git 不会替你合并远端历史，' +
      '所以直接拒绝，避免覆盖别人的提交。**这是历史分叉，不是网络问题**——重试多少次结果都一样。',
    fixes: [
      '先拉再推（推荐，保留两边历史并生成一次合并提交）：`git pull --rebase origin <分支名>`，有冲突就解决掉，再 `git push`',
      '看清远端多了什么：`git log --oneline HEAD..origin/<分支名>`，确认没有不该覆盖的提交',
      '确认远端内容可以丢弃（例如只有你自己推过、推错了）：`git push --force-with-lease`；**不要用 `git push --force`**，它会静默删掉别人新推的提交',
      '长期习惯：开工先 `git pull --rebase`，小步提交，缩短分叉窗口',
      '如果推的是受保护分支：改推特性分支，走 PR/MR 合并',
    ],
    verify:
      '`git push` 输出 `... -> <分支>` 且不再出现 `[rejected]`；`git status -sb` 首行不再带 `[behind N]`',
    note:
      '同样是 `rejected` 要分清后缀：`non-fast-forward` 是历史分叉；`fetch first` 是远端有新提交；`pre-receive hook declined` 是服务端分支保护策略拒绝，改配置或走 PR，跟本地历史无关。`--force-with-lease` 比 `--force` 安全：远端若在你拉取后又被更新，它会拒绝覆盖。',
  },
  {
    id: 'git-merge-conflict',
    title: 'Git 合并冲突（CONFLICT / 冲突标记）',
    severity: 'warning',
    tags: ['Git', '合并'],
    patterns: [
      'CONFLICT \\(content\\): Merge conflict in',
      'CONFLICT \\(add/add\\)',
      'CONFLICT \\(modify/delete\\)',
      'Automatic merge failed; fix conflicts and then commit',
      '<<<<<<< ',
      'both modified:',
    ],
    cause:
      '两个分支从同一个祖先分叉后改了同一文件的同一段，Git 无法自动判断该留哪一边，' +
      '只能把两边内容都写进文件，用 `<<<<<<<` / `=======` / `>>>>>>>` 标出边界，' +
      '并把文件标成未合并（`git status` 里是 `UU` / `both modified`）。' +
      '**冲突不是工具坏了，是 Git 在等你做决定**；不解决就 `git commit` 会被拒。',
    fixes: [
      '看冲突文件：`git status`，找 `both modified:` / `UU` 开头的行',
      '打开文件，删掉 `<<<<<<<`、`=======`、`>>>>>>>` 标记行，保留正确内容或手动合并两边',
      '标记已解决：`git add <文件>`；全部解决后 `git commit`（`rebase` 场景改用 `git rebase --continue`）',
      '想放弃这次合并回到干净状态：`git merge --abort`（rebase 用 `git rebase --abort`）',
      '图形工具：`git mergetool`，或 VS Code 的冲突编辑器（Accept Current / Incoming / Both）',
      '防再犯：小步提交、频繁 `git pull --rebase`；锁文件/构建产物别进版本库，或给生成物配 `.gitattributes` 合并策略',
    ],
    verify:
      '`git status` 不再出现 `both modified` / `UU`；`grep -n "<<<<<<<" <冲突文件>` 无输出；`git commit` 或 `git rebase --continue` 成功走完',
    note:
      '解决完一定重跑测试/构建：Git 只保证文本层面合上了，语义冲突（两边各改一半逻辑）它发现不了。',
  },

  /* ---------------- Python / 数据库 ---------------- */
  {
    id: 'pip-externally-managed',
    title: 'pip 安装被 PEP 668 拦下（externally-managed-environment）',
    severity: 'blocking',
    tags: ['Python', 'pip', 'Linux'],
    patterns: [
      'externally-managed-environment',
      'This environment is externally managed',
      'externally managed',
      'PEP 668',
    ],
    cause:
      'Debian 12 / Ubuntu 23.04 之后的系统 Python 里放了 `/usr/lib/python3.*/EXTERNALLY-MANAGED` 标记文件，' +
      'pip 看到它就拒绝往系统 site-packages 装包。目的是隔离两个包管理器：pip 装的包 apt 不认识，' +
      'apt 升级时可能覆盖它；而 apt 自己依赖系统 Python，装乱了会连系统工具一起坏。' +
      '**所以这不是权限问题，加 `sudo` 只会更糟。**',
    fixes: [
      '首选：给项目建虚拟环境 `python3 -m venv .venv`，激活后 pip 装进 venv：Linux/mac `source .venv/bin/activate`，Windows `.venv\\Scripts\\activate`',
      '在 venv 里安装：`pip install -r requirements.txt`；装完用 `python -c "import sys; print(sys.prefix)"` 确认前缀是项目里的 `.venv`',
      '只装命令行工具（如 `ruff`、`httpie`）：用 `pipx install <工具>`，它会自动建独立 venv 并暴露命令',
      '要装系统级 Python 库：用系统包管理器 `sudo apt install python3-<包名>`',
      '万不得已（仅限一次性容器 / CI）：`pip install --break-system-packages <包>`，更该做的是把虚拟环境写进 Dockerfile',
    ],
    verify:
      '`python3 -m pip --version` 的路径在 `.venv` 里；`pip install -r requirements.txt` 不再报 `externally-managed-environment`；`python3 -c "import <包>"` 能导入',
    note:
      '`--break-system-packages` 是给容器/临时环境留的逃生口，不是修复方案——名字本身就在提醒它会绕过系统对包完整性的保护。',
  },
  {
    id: 'sqlite-database-locked',
    title: 'SQLite 数据库被锁（database is locked / SQLITE_BUSY）',
    severity: 'blocking',
    tags: ['数据库', 'SQLite', '并发'],
    patterns: [
      'database is locked',
      'database table is locked',
      'SQLITE_BUSY',
      'ERR_SQLITE_ERROR.*locked',
    ],
    cause:
      'SQLite 同一时刻只允许一个写事务（读可以并发，写不行）。' +
      '默认 `busy_timeout` 是 0：A 连接开了写事务还没提交，B 连接来写不会排队等，直接抛 `SQLITE_BUSY`。' +
      '常见触发：某个连接 `BEGIN` 后忘了 `COMMIT`/`ROLLBACK`；一个请求里同时开两个连接写同一个库；' +
      '或事务里夹了慢操作（网络请求、大循环）把锁持太久。**这是事务锁，不是文件系统权限锁。**',
    fixes: [
      '先把写连接收敛成 1 个（单进程单连接写），确认是不是自己代码里两个 `DatabaseSync` 同时写同一文件',
      '给连接设等待时间，而不是立刻失败：`db.exec("PRAGMA busy_timeout = 5000")`；node:sqlite 也可 `new DatabaseSync(file, { timeout: 5000 })`',
      '开 WAL 让读写不互相挡：`PRAGMA journal_mode = WAL`（持久生效，设一次即可）',
      '检查事务成对：每个 `BEGIN` 必须有 `COMMIT` 或 `ROLLBACK`，异常分支用 `try/finally` 兜底；别让事务跨 `await` 长时间持有',
      '把事务拆短：先查完数据再开写事务，事务里不做慢计算/网络 IO',
      '多进程/多实例部署就别把 SQLite 当写库：单文件库适配单写者，横向扩展需要外部数据库',
    ],
    verify:
      '两个连接并发写不再抛 `database is locked`；`PRAGMA journal_mode` 返回 `wal`、`PRAGMA busy_timeout` 返回 5000；接口压测无 SQLITE_BUSY',
    note:
      '实测（node:sqlite）：默认 `busy_timeout=0`、`journal_mode=delete`，第二个连接写入 0ms 内就报 `ERR_SQLITE_ERROR: database is locked`；加 `timeout: 5000` 后会等锁释放，超时约 5 秒才失败。',
  },

  /* ---------------- 容器与依赖完整性 ---------------- */
  {
    id: 'docker-build-copy-failed',
    title: 'docker build 找不到 COPY 的文件（构建上下文不对）',
    severity: 'blocking',
    tags: ['Docker', '构建', '部署'],
    patterns: [
      'COPY failed:',
      'file not found in build context',
      'failed to compute cache key',
      'failed to calculate checksum of ref',
      'excluded by \\.dockerignore',
      'Forbidden path outside the build context',
    ],
    cause:
      'Dockerfile 里 `COPY` 的源路径**相对于构建上下文**（`docker build` 最后那个参数，通常是 `.`），' +
      '不是相对于 Dockerfile 所在目录。三种常见原因：① 在错误目录执行 build，上下文里没有那个文件；' +
      '② `.dockerignore` 把 `node_modules`/`dist` 之类排掉了，Dockerfile 却正好 COPY 了它；' +
      '③ 想 COPY 上下文之外的文件（`COPY ../shared`）——上下文之外的文件根本不会发给 daemon，`..` 在 COPY 里非法。',
    fixes: [
      '确认上下文目录：在仓库根目录执行 `docker build -f tools/<slug>/Dockerfile .`，让要 COPY 的目录都在上下文中',
      '逐个核对 `COPY <src> <dest>` 的 `<src>` 相对上下文真实存在：`ls <上下文>/<src>`',
      '检查 `.dockerignore`：`cat .dockerignore`；被排掉的目录要么别 COPY（依赖在容器里 `RUN pnpm install` 生成），要么从 ignore 里移除',
      'monorepo 共享包用上下文根路径：`COPY packages/ui ./packages/ui`，不要写 `../packages/ui`',
      '需要用另一个构建阶段产出的文件：用多阶段构建 + `COPY --from=<stage> <src> <dest>`',
    ],
    verify:
      '`docker build -f <Dockerfile> .` 全流程通过；`docker build --progress=plain -f <Dockerfile> .` 里每个 COPY 步骤都成功',
    note:
      '`failed to compute cache key` 是 BuildKit 计算 COPY 源文件校验和时失败，真实含义就是「源文件不在上下文里」；它和网络、daemon 没关系。',
  },
  {
    id: 'integrity-mismatch',
    title: '包校验和不匹配（EINTEGRITY / 缓存或镜像内容不对）',
    severity: 'blocking',
    tags: ['依赖', '安全', 'pnpm/npm'],
    patterns: [
      'EINTEGRITY',
      'ERR_PNPM_TARBALL_INTEGRITY',
      'Unexpected tarball checksum',
      'integrity checksum failed',
      'Integrity check failed for',
      'shasum check failed',
    ],
    cause:
      'lockfile / 缓存里记录的哈希（sha512）和实际拿到的 tarball 内容对不上。' +
      '高频原因不是被黑：① 上次下载中断，缓存里留下损坏的 tarball；' +
      '② 镜像源/代理缓存返回了旧内容或错误内容；③ lockfile 与 registry 上的版本真的不一致；' +
      '④ 私有源重新发布了同版本包。**哈希是供应链完整性的最后一道门，校验失败说明「这不是你锁定的那个文件」。**',
    fixes: [
      '清掉对应包的缓存再装：npm 用 `npm cache verify`（必要时 `npm cache clean --force`），pnpm 用 `pnpm store prune`，再删掉 `node_modules/<包>` 重装',
      '确认源没被换过：`npm config get registry` / `pnpm config get registry`；别在 npmjs 和国内镜像之间来回切',
      '缓存无关时删掉 `node_modules` 重装；若确认是 lockfile 记录错了（例如私有源重发过同版本），只删该包的 entry 重新解析，并 review diff 确认版本没漂移，不要整个删 lockfile 了事',
      '怀疑包被改：`npm view <包>@<版本> dist.integrity` 与 lockfile 里记录的 integrity 逐字比对',
      'CI 上固定源 + 保留 lockfile，用 `npm ci` / `pnpm install --frozen-lockfile`，别在 CI 里装 `latest`',
    ],
    verify:
      '`pnpm install --frozen-lockfile`（或 `npm ci`）不再报 EINTEGRITY；`npm view <包>@<版本> dist.integrity` 与 lockfile 一致；构建通过',
    note:
      '不要靠删 lockfile 里的 integrity 字段、删 `pnpm-lock.yaml` 或换一个不校验的源来「绕过」：那等于接受「服务器返回什么就用什么」，正是供应链攻击想要的。',
  },
]

/* 记录的收集命令：用户复制执行后把输出贴回来 */
export const COLLECT_COMMANDS = {
  windows:
    '"node=$(node --version 2>&1)"; "npm=$(npm --version 2>&1)"; "pnpm=$(pnpm --version 2>&1)"; "git=$(git --version 2>&1)"; "python=$(python --version 2>&1)"; "os=$([System.Environment]::OSVersion.VersionString)"',
  linux:
    'echo "node=$(node --version 2>&1)"; echo "npm=$(npm --version 2>&1)"; echo "pnpm=$(pnpm --version 2>&1)"; echo "git=$(git --version 2>&1)"; echo "python=$(python3 --version 2>&1)"; echo "os=$(uname -sr)"',
} as const