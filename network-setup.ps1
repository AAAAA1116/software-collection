# 网络稳定／加速设置（在当前用户级别生效，不改系统全局）
# 用法：
#   .\network-setup.ps1                 应用 git/npm 加速配置
#   .\network-setup.ps1 -UseProxy       强制 git 走本机代理（默认跟随环境代理）
#   .\network-setup.ps1 -ProxyPort 7890 指定代理端口（自动走代理）
#   .\network-setup.ps1 -Revert         全部撤销
#
# 重要：星云代理的 TLS 隧道偶发 "unexpected eof"（约 1/8 概率），客户端配置只能
#       降低、无法完全消除。故额外提供 git-retry.ps1 包装器，失败自动重试。

param([switch]$Revert, [switch]$UseProxy, [int]$ProxyPort = 7897)

function Write-OK   ($m) { Write-Host "[OK]   $m" -ForegroundColor Green }
function Write-Skip ($m) { Write-Host "[=]    $m" -ForegroundColor DarkGray }
function Write-Warn ($m) { Write-Host "[WARN] $m" -ForegroundColor Yellow }

# 端口自动探测：传进来的端口不通时，按优先级扫描本机常见代理端口。
# 星云 -> Clash Verge -> Clash Verge 旧端口 -> Watt/Steam++ -> 本机直连
function Test-ProxyPort([int]$p) {
    $c = New-Object Net.Sockets.TcpClient
    try { $iar = $c.BeginConnect('127.0.0.1', $p, $null, $null); $ok = $iar.AsyncWaitHandle.WaitOne(400); if ($ok) { $c.EndConnect($iar); return $true } }
    catch { return $false } finally { $c.Close() }
    return $false
}
function Resolve-ProxyAddr {
    if (Test-ProxyPort $ProxyPort) { return "http://127.0.0.1:$ProxyPort" }
    foreach ($p in @(7897, 7890, 7891, 7892, 10809, 1080, 26561, 8080)) {
        if (Test-ProxyPort $p) { Write-Warn "指定端口 $ProxyPort 不通，改用探测到的 127.0.0.1:$p"; return "http://127.0.0.1:$p" }
    }
    Write-Warn "没有发现本机代理端口，使用直连（国外源可能慢，但 npm 走国内镜像不受影响）"
    return ''
}

# 当前机器：7897 = 星云 helper；Clash Verge 主程序没开(7890/7891/7892 全关)；
# UU 只监听游戏加速端口、不是通用代理；Watt/Steam++ 没运行。
# 系统环境变量 HTTP_PROXY/HTTPS_PROXY 已指向 127.0.0.1:7897，git 默认会跟随它。
# 默认不写 git http.proxy（跟随环境代理）；-UseProxy/-ProxyPort 可强制指定。
$proxyAddr = if ($Revert) { '' } elseif ($UseProxy -or ($ProxyPort -ne 7897)) { Resolve-ProxyAddr } else { '' }

# ---------- 1) git: OpenSSL 后端 + 固定 CA 包 + 稳定三件套 ----------
# 原因：
#  - Windows Schannel 报 SEC_E_NO_CREDENTIALS，HTTPS 直接失败 -> 换 OpenSSL；
#  - OpenSSL 默认找不到 CA 包 -> 显式指定 Git 自带 CA；
#  - 星云代理(7897)的 CONNECT 隧道偶发 unexpected eof -> TLS1.2 + HTTP/1.1 + 关吊销检查降低概率；
#  - 残余的偶发失败无法用配置根除，用 git-retry.ps1 包装器自动重试。
$caBundle = 'D:\Program Files\Git\mingw64\etc\ssl\certs\ca-bundle.crt'
if (-not (Test-Path $caBundle)) { $caBundle = 'C:\Program Files\Git\mingw64\etc\ssl\certs\ca-bundle.crt' }
$gitKeys  = @('http.sslBackend','http.proxy','http.sslCAInfo','http.lowSpeedLimit','http.lowSpeedTime','http.sslVersion','http.version','http.sslNoRevoke','http.sslVerify')
if ($Revert) {
    foreach ($k in $gitKeys) { git config --global --unset-all $k 2>$null }
    Write-OK "已撤销 git 用户级配置（恢复 Git 自带默认）"
} else {
    if (-not (Test-Path $caBundle)) { Write-Warn "CA 包不存在：$caBundle（git 校验可能失败）" }
    $current = git config --global --get http.sslBackend 2>$null
    if ($current -eq 'openssl') { Write-Skip "git sslBackend 已是 openssl" }
    else { git config --global http.sslBackend openssl; Write-OK "git sslBackend = openssl" }

    if ($proxyAddr) {
        git config --global http.proxy $proxyAddr
        Write-OK "git proxy = $proxyAddr"
    } else {
        git config --global --unset-all http.proxy 2>$null
        Write-Skip "git 不显式设代理（跟随环境 HTTP_PROXY=$env:HTTP_PROXY）"
    }
    git config --global http.sslCAInfo $caBundle
    Write-OK "git sslCAInfo = 固定 CA 包"

    # 关键三件套（绕开星云代理握手不稳定，实测 10/10）：
    #  - TLS1.2：代理对 TLS1.3 握手约 50% unexpected eof
    #  - HTTP/1.1：代理对 HTTP/2 多路复用同样不稳定
    #  - sslNoRevoke：跳过 CRL 吊销检查，避免代理环境下偶发 eof
    git config --global http.sslVersion tlsv1.2
    git config --global http.version HTTP/1.1
    git config --global http.sslNoRevoke true
    Write-OK "git TLS1.2 + HTTP/1.1 + sslNoRevoke（代理稳定三件套）"

    # 保留证书校验；清掉历史上关闭校验的实验性配置
    git config --global --unset-all http.sslVerify 2>$null
    git config --global --unset-all http.schannelCheckRevoke 2>$null

    # 防止慢连接长时间挂起
    git config --global http.lowSpeedLimit 1000
    git config --global http.lowSpeedTime 20
    Write-OK "git 低速超时：低于 1KB/s 持续 20s 则中断"
}

# ---------- 2) npm: 保留国内镜像 + 超时设置 ----------
$npmrc = Join-Path $PSScriptRoot '.npmrc'
if ($Revert) {
    if (Test-Path $npmrc) {
        (Get-Content $npmrc) | Where-Object { $_ -notmatch '^(fetch-timeout|fetch-retries|registry)' } |
            Set-Content $npmrc -Encoding UTF8
        Write-OK "已撤销项目 .npmrc 中的加速项"
    }
} else {
    $lines = if (Test-Path $npmrc) { Get-Content $npmrc } else { @() }
    $wanted = @{
        'registry'       = 'https://registry.npmmirror.com'
        'fetch-timeout'  = '120000'
        'fetch-retries'  = '2'
    }
    $out = @()
    foreach ($line in $lines) {
        if ($line -match '^\s*([^=]+?)\s*=' -and $wanted.ContainsKey($matches[1])) {
            $k = $matches[1]
            $out += "$k=$($wanted[$k])"
            $wanted.Remove($k)
        } else { $out += $line }
    }
    foreach ($k in $wanted.Keys) { $out += "$k=$($wanted[$k])" }
    $out | Set-Content $npmrc -Encoding UTF8
    Write-OK "npm registry = 国内镜像；超时 120s / 重试 2 次"
}

# ---------- 3) 校验 ----------
Write-Host "`n--- 校验 ---" -ForegroundColor Cyan
$env:GIT_TERMINAL_PROMPT = '0'
# 星云代理的 TLS 握手偶发 "unexpected eof"，重试 3 次再判定，避免误报。
$r = ''
for ($i = 1; $i -le 3; $i++) {
    $r = git ls-remote https://github.com/git/git.git HEAD 2>&1 | Out-String
    if ($r -match '(?m)^[0-9a-f]{40}') { break }
    Start-Sleep -Milliseconds 500
}
if ($r -match '(?m)^[0-9a-f]{40}') { Write-OK "git HTTPS 可用：$((($r -split "`n" | Where-Object { $_ -match '[0-9a-f]{40}' } | Select-Object -First 1).Trim() -split "`t")[0])（第 $i 次尝试）" }
else { Write-Warn "git HTTPS 仍失败：$($r.Trim())" }
Write-OK "npm registry = $(npm config get registry 2>$null)"
