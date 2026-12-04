# 情书 Love Letter —— 远程联机（公网隧道）
# 由 远程联机.bat 调用。作用：
#   1. 如果本地游戏服务器没在运行，先在后台启动它
#   2. 用 Windows 自带的 ssh 连接 serveo.net，建立一条公网隧道
#   3. 解析出公网地址，写入 .tunnel-url（游戏大厅会显示远程地址）
#   4. 关掉本窗口 / 按回车 = 断开隧道

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

$port = 8123
$tunnelFile = Join-Path $here '.tunnel-url'
$serverProc = $null
$tunnelProc = $null
$outLog = $null
$errLog = $null

function Test-PortOpen([int]$p) {
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $ar = $client.BeginConnect('127.0.0.1', $p, $null, $null)
        if (-not $ar.AsyncWaitHandle.WaitOne(800)) { $client.Close(); return $false }
        $client.EndConnect($ar)
        $client.Close()
        return $true
    } catch {
        return $false
    }
}

function Pause-Exit([int]$code) {
    Write-Host ''
    Read-Host '按回车关闭窗口'
    exit $code
}

Write-Host ''
Write-Host '  ==================================================' -ForegroundColor DarkGray
Write-Host '   情书 Love Letter —— 远程联机（公网隧道）' -ForegroundColor Cyan
Write-Host '  ==================================================' -ForegroundColor DarkGray
Write-Host ''

try {
    # 1) 游戏服务器
    if (-not (Test-PortOpen $port)) {
        $node = Get-Command node -ErrorAction SilentlyContinue
        if (-not $node) {
            Write-Host '  [错误] 没有找到 Node.js，请先安装 Node.js 18 或更新版本。' -ForegroundColor Red
            Pause-Exit 1
        }
        Write-Host '  游戏服务器没在运行，正在后台启动...'
        $serverProc = Start-Process -FilePath 'node' -ArgumentList 'server.js' -WorkingDirectory $here -PassThru -WindowStyle Minimized
    } else {
        Write-Host '  检测到游戏服务器已在运行，直接建立隧道。'
    }

    # 2) ssh 客户端
    $ssh = Get-Command ssh -ErrorAction SilentlyContinue
    if (-not $ssh) {
        Write-Host '  [错误] 没有找到 ssh 客户端（Windows 10/11 一般自带 OpenSSH 客户端）。' -ForegroundColor Red
        Write-Host '  可以在「设置 -> 应用 -> 可选功能」里添加 OpenSSH 客户端后重试。'
        Pause-Exit 1
    }

    # 3) 建立隧道
    Write-Host '  正在连接 serveo.net 建立隧道（首次可能需要几秒）...' -ForegroundColor DarkGray
    $tmpBase = Join-Path $env:TEMP ('love-letter-tunnel-' + [guid]::NewGuid().ToString('N'))
    $outLog = $tmpBase + '.out'
    $errLog = $tmpBase + '.err'
    $knownHosts = Join-Path $env:TEMP 'love-letter_ssh_known_hosts'
    if (-not (Test-Path $knownHosts)) { New-Item -ItemType File -Path $knownHosts -Force | Out-Null }

    $sshArgs = @(
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', ('UserKnownHostsFile=' + $knownHosts),
        '-o', 'ConnectTimeout=15',
        '-o', 'ExitOnForwardFailure=yes',
        '-o', 'ServerAliveInterval=15',
        '-o', 'ServerAliveCountMax=3',
        '-T',
        '-R', ('80:127.0.0.1:' + $port),
        'serveo.net'
    )
    $tunnelProc = Start-Process -FilePath 'ssh' -ArgumentList $sshArgs -RedirectStandardOutput $outLog -RedirectStandardError $errLog -NoNewWindow -PassThru

    $url = $null
    for ($i = 0; $i -lt 80 -and -not $url; $i++) {
        Start-Sleep -Milliseconds 500
        foreach ($f in @($errLog, $outLog)) {
            if (Test-Path $f) {
                $txt = $null
                try { $txt = Get-Content -Raw $f -ErrorAction SilentlyContinue } catch { $txt = $null }
                if ($txt) {
                    $m = [regex]::Match($txt, 'https://[a-zA-Z0-9._-]+\.serveousercontent\.com')
                    if ($m.Success) { $url = $m.Value; break }
                }
            }
        }
        if ($tunnelProc.HasExited) { break }
    }

    if (-not $url) {
        Write-Host ''
        Write-Host '  [失败] 没能建立隧道。可能原因：网络限制了 SSH，或 serveo.net 暂时不可用。' -ForegroundColor Red
        Write-Host '  可以稍后再试；或者改用同一 WiFi 的局域网联机。'
        Write-Host ''
        foreach ($f in @($errLog, $outLog)) {
            if (Test-Path $f) {
                $tail = $null
                try { $tail = (Get-Content $f -Tail 6 -ErrorAction SilentlyContinue) -join "`n" } catch { $tail = $null }
                if ($tail) { Write-Host '  --- 隧道日志 ---' -ForegroundColor DarkGray; Write-Host $tail }
            }
        }
        Pause-Exit 1
    }

    # 4) 写入给游戏服务器读取（每 20 秒刷新一次修改时间，服务器会忽略过期文件）
    Set-Content -Path $tunnelFile -Value $url -Encoding ASCII
    $lastWrite = Get-Date
    try { Set-Clipboard -Value $url } catch { }

    Write-Host ''
    Write-Host '  ==================================================' -ForegroundColor Green
    Write-Host '   远程联机已开启，地址已复制到剪贴板' -ForegroundColor Green
    Write-Host '  ==================================================' -ForegroundColor Green
    Write-Host ''
    Write-Host ('   远程地址： ' + $url) -ForegroundColor Yellow
    Write-Host ''
    Write-Host '   把这个地址发给朋友（不在同一 WiFi 也能加入）。'
    Write-Host '   朋友第一次打开会看到 Serveo 警告页，点「Continue to Site」即可。'
    Write-Host '   游戏大厅里也会显示这个地址，并带「复制远程邀请链接」按钮。'
    Write-Host ''
    Write-Host '   ⚠ 隧道暴露在公网：只发给认识的朋友，玩完请按回车关闭。' -ForegroundColor DarkYellow
    Write-Host ''
    Write-Host '   按回车停止远程联机（地址会立即失效）...' -ForegroundColor DarkGray
    Write-Host ''

    # 5) 保持隧道，直到回车或 ssh 退出
    $interactive = $true
    try { $null = [Console]::KeyAvailable } catch { $interactive = $false }
    while ($true) {
        if ($tunnelProc.HasExited) {
            Write-Host '  隧道连接已断开。' -ForegroundColor Red
            break
        }
        if (((Get-Date) - $lastWrite).TotalSeconds -ge 20) {
            Set-Content -Path $tunnelFile -Value $url -Encoding ASCII
            $lastWrite = Get-Date
        }
        if ($interactive) {
            try {
                if ([Console]::KeyAvailable) {
                    $key = [Console]::ReadKey($true)
                    if ($key.Key -eq 'Enter') { break }
                }
            } catch { $interactive = $false }
        }
        Start-Sleep -Milliseconds 300
    }
} finally {
    if ($tunnelProc -and -not $tunnelProc.HasExited) { try { $tunnelProc.Kill() } catch { } }
    if ($tunnelFile) { Remove-Item $tunnelFile -Force -ErrorAction SilentlyContinue }
    if ($serverProc -and -not $serverProc.HasExited) { try { $serverProc.Kill() } catch { } }
    foreach ($f in @($outLog, $errLog)) {
        if ($f) { Remove-Item $f -Force -ErrorAction SilentlyContinue }
    }
}

Write-Host ''
Write-Host '  远程联机已关闭。' -ForegroundColor DarkGray
Write-Host ''
Read-Host '按回车关闭窗口'
