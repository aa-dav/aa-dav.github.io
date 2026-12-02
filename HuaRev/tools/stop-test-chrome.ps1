$ErrorActionPreference = 'Continue'
$pidFile = Join-Path $env:TEMP 'huarev-test-chrome.pid'

function Stop-TestProcessTree {
  param([int]$BrowserPid)

  if ($BrowserPid -le 0) { return }
  & taskkill.exe /PID $BrowserPid /T /F 2>$null | Out-Null
  Start-Sleep -Milliseconds 500
  if (Get-Process -Id $BrowserPid -ErrorAction SilentlyContinue) {
    Stop-Process -Id $BrowserPid -Force -ErrorAction SilentlyContinue
  }
}

if (Test-Path -LiteralPath $pidFile) {
  $browserPid = 0
  [void][int]::TryParse((Get-Content -LiteralPath $pidFile -Raw).Trim(), [ref]$browserPid)
  if ($browserPid -gt 0) {
    $proc = Get-Process -Id $browserPid -ErrorAction SilentlyContinue
    if ($proc -and $proc.ProcessName -eq 'chrome') {
      Write-Host "Stopping test Chrome PID=$browserPid"
      Stop-TestProcessTree -BrowserPid $browserPid
    } else {
      Write-Host "PID=$browserPid is no longer Chrome."
    }
  }
  Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
} else {
  Write-Host 'No test Chrome PID file found.'
}

Get-ChildItem -LiteralPath $env:TEMP -Directory -Filter 'huarev-browser-tests-*' -ErrorAction SilentlyContinue |
  ForEach-Object {
    for ($i = 0; $i -lt 5; $i++) {
      try {
        Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction Stop
        break
      } catch {
        Start-Sleep -Milliseconds 400
      }
    }
  }
Write-Host 'Test Chrome cleanup finished.'
