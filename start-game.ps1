# 启动情书服务器（由 启动游戏.bat 调用）
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Write-Host ''
    Write-Host '  [错误] 没有找到 Node.js。' -ForegroundColor Red
    Write-Host '  请先安装 Node.js 18 或更新版本： https://nodejs.org/'
    Write-Host ''
    Read-Host '按回车退出'
    exit 1
}

Write-Host ''
Write-Host '  ==================================================' -ForegroundColor DarkGray
Write-Host '   情书 Love Letter —— 正在启动服务器' -ForegroundColor Cyan
Write-Host '   浏览器会在 2 秒后自动打开。' -ForegroundColor DarkGray
Write-Host '   关闭本窗口（或按 Ctrl+C）即停止服务器。' -ForegroundColor DarkGray
Write-Host '  ==================================================' -ForegroundColor DarkGray
Write-Host ''

Start-Job -ScriptBlock {
    Start-Sleep -Seconds 2
    Start-Process 'http://127.0.0.1:8123'
} | Out-Null

& node (Join-Path $here 'server.js')

Write-Host ''
Read-Host '服务器已停止，按回车关闭窗口'
