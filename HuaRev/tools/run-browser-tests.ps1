param(
  [int]$Port = 9223,
  [string]$ChromePath = '',
  [string]$NodePath = '',
  [string]$Url = 'http://127.0.0.1/HuaRev/',
  [int]$TestTimeoutSec = 900,
  [switch]$KeepOpen
)

$ErrorActionPreference = 'Stop'
# Windows PowerShell 5.1 resolves the typed catch below only when the HTTP
# assembly is loaded; PowerShell 7 ships it already. Loading it is harmless.
Add-Type -AssemblyName System.Net.Http -ErrorAction SilentlyContinue
$pidFile = Join-Path $env:TEMP 'huarev-test-chrome.pid'
$testProfile = Join-Path $env:TEMP ('huarev-browser-tests-' + [guid]::NewGuid().ToString('N'))

function Stop-TestProcessTree {
  param([int]$BrowserPid)

  if ($BrowserPid -le 0) { return }
  & taskkill.exe /PID $BrowserPid /T /F 2>$null | Out-Null
  Start-Sleep -Milliseconds 500
  if (Get-Process -Id $BrowserPid -ErrorAction SilentlyContinue) {
    Stop-Process -Id $BrowserPid -Force -ErrorAction SilentlyContinue
  }
}

function Remove-TestProfile {
  param([string]$Path)

  if (-not (Test-Path -LiteralPath $Path)) { return }
  for ($i = 0; $i -lt 5; $i++) {
    try {
      Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction Stop
      return
    } catch {
      Start-Sleep -Milliseconds 400
    }
  }
  Write-Warning "Could not remove temp profile: $Path"
}

if (-not $ChromePath) {
  $candidates = @(
    (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
    (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
  )
  $ChromePath = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $ChromePath -or -not (Test-Path -LiteralPath $ChromePath)) {
  throw 'chrome.exe was not found. Pass -ChromePath.'
}

if (-not $NodePath) {
  if ($env:DSH_NODE -and (Test-Path -LiteralPath $env:DSH_NODE)) {
    $NodePath = $env:DSH_NODE
  } else {
    $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
    if ($nodeCommand) {
      $NodePath = $nodeCommand.Source
    } else {
      $bundled = 'C:\Users\Professional\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
      if (Test-Path -LiteralPath $bundled) { $NodePath = $bundled }
    }
  }
}
if (-not $NodePath -or -not (Test-Path -LiteralPath $NodePath)) {
  throw 'node.exe was not found. Pass -NodePath.'
}

# A previous interrupted run may have left a test browser and profile behind.
if (Test-Path -LiteralPath $pidFile) {
  $oldPid = 0
  [void][int]::TryParse((Get-Content -LiteralPath $pidFile -Raw).Trim(), [ref]$oldPid)
  $oldProc = if ($oldPid -gt 0) { Get-Process -Id $oldPid -ErrorAction SilentlyContinue } else { $null }
  if ($oldProc -and $oldProc.ProcessName -eq 'chrome') {
    Write-Host "Stopping previous test Chrome PID=$oldPid"
    Stop-TestProcessTree -BrowserPid $oldPid
  }
  Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
}
Get-ChildItem -LiteralPath $env:TEMP -Directory -Filter 'huarev-browser-tests-*' -ErrorAction SilentlyContinue |
  ForEach-Object { Remove-TestProfile -Path $_.FullName }

# Do not silently attach to another Chrome instance on this port.
try {
  Invoke-WebRequest -Uri "http://127.0.0.1:$Port/json/version" -UseBasicParsing -TimeoutSec 1 | Out-Null
  throw "Port $Port is already in use. Run tools/stop-test-chrome.ps1 first."
} catch [System.Net.WebException] {
  # Expected when the port is free.
} catch [System.Net.Http.HttpRequestException] {
  # Expected when the port is free.
}

$browser = $null
$failed = New-Object System.Collections.Generic.List[string]
$endpoint = "http://127.0.0.1:$Port"
$chromeArgs = @(
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu-sandbox',
  '--disable-crash-reporter',
  '--disable-breakpad',
  '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader',
  "--remote-debugging-port=$Port",
  '--remote-allow-origins=*',
  "--user-data-dir=$testProfile",
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-extensions',
  '--disable-sync',
  '--metrics-recording-only',
  '--mute-audio',
  '--disable-http-cache',
  '--window-size=1280,720',
  'about:blank'
)

try {
  New-Item -ItemType Directory -Path $testProfile -Force | Out-Null
  Write-Host "Starting one test Chrome at $endpoint"
  $browser = Start-Process -FilePath $ChromePath -ArgumentList $chromeArgs -PassThru
  Set-Content -LiteralPath $pidFile -Value $browser.Id -Encoding ascii

  $ready = $false
  for ($i = 0; $i -lt 80; $i++) {
    if ($browser.HasExited) {
      throw "Chrome exited before readiness, code $($browser.ExitCode)"
    }
    try {
      Invoke-WebRequest -Uri "$endpoint/json/version" -UseBasicParsing -TimeoutSec 1 | Out-Null
      $ready = $true
      break
    } catch {
      Start-Sleep -Milliseconds 300
    }
  }
  if (-not $ready) { throw 'Chrome did not open the DevTools endpoint in time.' }

  $env:CDP_ENDPOINT = $endpoint
  $tests = @(
    @{ File = 'cdp-smoke-test.mjs'; Args = @($Url) },
    @{ File = 'cdp-level-menu-test.mjs'; Args = @() },
    @{ File = 'cdp-selection-test.mjs'; Args = @() },
    @{ File = 'cdp-stack-selection-test.mjs'; Args = @() },
    @{ File = 'cdp-features-test.mjs'; Args = @() },
    @{ File = 'cdp-solids-test.mjs'; Args = @() }
  )
  foreach ($test in $tests) {
    $path = Join-Path $PSScriptRoot $test.File
    Write-Host "=== $($test.File) ==="
    $arguments = @($path) + @($test.Args)
    $testProcess = Start-Process -FilePath $NodePath -ArgumentList $arguments -NoNewWindow -PassThru
    $testProcess | Wait-Process -Timeout $TestTimeoutSec -ErrorAction SilentlyContinue
    if (-not $testProcess.HasExited) {
      Stop-Process -Id $testProcess.Id -Force -ErrorAction SilentlyContinue
      $failed.Add("$($test.File) (timeout)")
      Write-Warning "$($test.File) timed out after $TestTimeoutSec seconds"
      continue
    }
    if ($testProcess.ExitCode -ne 0) {
      $failed.Add($test.File)
      Write-Warning "$($test.File) exited with code $($testProcess.ExitCode)"
    }
  }

  if ($KeepOpen) {
    Write-Host "Chrome kept running at $endpoint"
    Write-Host "Stop it with: pwsh -File tools/stop-test-chrome.ps1"
  }
  if ($failed.Count -gt 0) {
    throw "Failed tests: $($failed -join ', ')"
  }
} finally {
  if (-not $KeepOpen) {
    if ($browser -and -not $browser.HasExited) {
      Stop-TestProcessTree -BrowserPid $browser.Id
    }
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
    Remove-TestProfile -Path $testProfile
  }
}
