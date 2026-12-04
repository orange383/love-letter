# 放行 Windows 防火墙的 TCP 8123（由 放行防火墙.bat 调用；需要管理员权限）
$ErrorActionPreference = 'Stop'

function Test-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $p = New-Object Security.Principal.WindowsPrincipal($id)
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not (Test-Admin)) {
    Write-Host ''
    Write-Host '  需要管理员权限：正在请求授权，请在弹出的窗口点击「是」。' -ForegroundColor Yellow
    $argLine = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"'
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argLine
    exit
}

Write-Host ''
Write-Host '  ==================================================' -ForegroundColor DarkGray
Write-Host '   情书 Love Letter —— 放行局域网端口 8123' -ForegroundColor Cyan
Write-Host '  ==================================================' -ForegroundColor DarkGray
Write-Host ''

Write-Host '  本机 IPv4 地址（手机连同一 WiFi 时用这些地址访问）：'
try {
    Get-NetIPAddress -AddressFamily IPv4 |
        Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
        ForEach-Object { Write-Host ('    ' + $_.IPAddress + '    (' + $_.InterfaceAlias + ')') }
} catch {
    Write-Host '    （读取网卡地址失败，可用 ipconfig 查看）'
}

Write-Host ''
Write-Host '  正在添加防火墙规则：TCP 8123 入站放行...'
try {
    Remove-NetFirewallRule -DisplayName 'Love Letter 8123' -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName 'Love Letter 8123' -Direction Inbound -Protocol TCP -LocalPort 8123 -Action Allow -Profile Any | Out-Null
    Write-Host '  [完成] 已放行 TCP 8123，手机现在应该可以打开了。' -ForegroundColor Green
} catch {
    Write-Host ('  [失败] ' + $_.Exception.Message) -ForegroundColor Red
    Write-Host ''
    Write-Host '  手动放行方法：'
    Write-Host '    Windows 安全中心 -> 防火墙和网络保护 -> 高级设置 -> 入站规则 -> 新建规则'
    Write-Host '    选择「端口」-> TCP -> 特定本地端口 8123 -> 允许连接'
}

Write-Host ''
Write-Host '  如果手机还是打不开，按顺序检查：'
Write-Host '    1. 手机和电脑要连同一个 WiFi / 热点（手机别用流量）'
Write-Host '    2. 手机浏览器打开  http://电脑IP:8123/check  看是否显示「网络已连通」'
Write-Host '    3. 校园网 / 公司 WiFi 可能禁止设备互访，改用电脑开「移动热点」'
Write-Host '    4. 看服务器窗口有没有「外部设备」访问记录'
Write-Host ''
Read-Host '按回车关闭'
