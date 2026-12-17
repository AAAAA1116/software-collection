# git 网络操作重试包装器
# 星云等代理的 TLS 隧道偶发 unexpected eof / connection reset，重试即可恢复。
#
# 用法（把原本的 git 参数原样传给本脚本）：
#   .\git-retry.ps1 clone https://github.com/xxx/yyy.git
#   .\git-retry.ps1 pull
#   .\git-retry.ps1 ls-remote https://github.com/xxx/yyy.git HEAD
#   .\git-retry.ps1 fetch origin
#
# 可选环境变量：GIT_RETRY_TIMES（默认 5 次）、GIT_RETRY_DELAY_MS（默认 1200ms）

$ErrorActionPreference = 'Continue'
$GitArgs = @($args)
if ($GitArgs.Count -eq 0) {
    Write-Host "用法: .\git-retry.ps1 <git 参数...>" -ForegroundColor Yellow
    Write-Host "例:   .\git-retry.ps1 clone https://github.com/git/git.git" -ForegroundColor Yellow
    exit 1
}

$retries = if ($env:GIT_RETRY_TIMES) { [int]$env:GIT_RETRY_TIMES } else { 5 }
$delayMs = if ($env:GIT_RETRY_DELAY_MS) { [int]$env:GIT_RETRY_DELAY_MS } else { 1200 }
# 仅瞬时网络错误重试；认证失败等逻辑错误直接退出。
$transient = 'unexpected eof|connection was reset|connection reset|could not connect|timed out|Failed to connect|Recv failure|error:0A000|operation timed out'

for ($i = 1; $i -le $retries; $i++) {
    $output = & git @GitArgs 2>&1 | Out-String
    $code = $LASTEXITCODE
    if ($output.Trim()) { Write-Host $output -NoNewline }

    if ($code -eq 0) { exit 0 }
    if ($i -lt $retries -and $output -match $transient) {
        Write-Host "[git-retry] 第 $i 次瞬时失败，${delayMs}ms 后重试 ($($i+1)/$retries)..." -ForegroundColor Yellow
        Start-Sleep -Milliseconds $delayMs
        continue
    }
    exit $code
}
