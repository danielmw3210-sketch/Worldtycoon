param(
  [Parameter(Mandatory = $true)]
  [string]$InstallerPath
)

$ErrorActionPreference = 'Stop'
$resolvedInstaller = (Resolve-Path $InstallerPath).Path
$smokeRoot = Join-Path $env:RUNNER_TEMP "worldtycoon-smoke-$([guid]::NewGuid())"
$installDirectory = Join-Path $smokeRoot 'app'
$appDataDirectory = Join-Path $smokeRoot 'appdata'
$startupLog = Join-Path $smokeRoot 'allinone-startup.log'

New-Item -ItemType Directory -Path $installDirectory, $appDataDirectory -Force | Out-Null
$installer = Start-Process -FilePath $resolvedInstaller -ArgumentList @('/S', "/D=$installDirectory") -Wait -PassThru
if ($installer.ExitCode -ne 0) {
  throw "Silent installer exited with code $($installer.ExitCode)."
}

$application = Join-Path $installDirectory 'Worldtycoon All-in-One.exe'
if (-not (Test-Path $application -PathType Leaf)) {
  throw "Installed application was not found at $application."
}

$installerLaunchedApps = Get-CimInstance Win32_Process -Filter "Name='Worldtycoon All-in-One.exe'" |
  Where-Object { $_.ExecutablePath -eq $application }
foreach ($runningApp in $installerLaunchedApps) {
  Stop-Process -Id $runningApp.ProcessId -Force
}

function Read-SmokeLog {
  if (Test-Path $startupLog) { return Get-Content $startupLog -Raw }
  $logs = Get-ChildItem -Path $smokeRoot -Filter 'allinone-startup.log' -File -Recurse -ErrorAction SilentlyContinue |
    ForEach-Object { Get-Content $_.FullName -Raw }
  if ($logs) { return ($logs -join "`n") }
  return 'No startup log was written.'
}

function Read-OptionalFile($path) {
  if (Test-Path $path) { return Get-Content $path -Raw }
  return ''
}

$env:APPDATA = $appDataDirectory
$env:LOCALAPPDATA = $appDataDirectory
$env:NUMISTA_STARTUP_LOG = $startupLog
$env:NUMISTA_PACKAGED_SMOKE_TEST = '1'
$stdoutLog = Join-Path $smokeRoot 'stdout.log'
$stderrLog = Join-Path $smokeRoot 'stderr.log'
$process = Start-Process -FilePath $application `
  -ArgumentList @('--worldtycoon-network=testnet', '--disable-gpu', '--no-sandbox') `
  -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog -PassThru
if (-not $process.WaitForExit(120000)) {
  $process.Kill($true)
  $process.WaitForExit(10000) | Out-Null
  Write-Host "--- Installed files ---"
  Get-ChildItem -Path $installDirectory -Name | Select-Object -First 50 | Write-Host
  Write-Host "--- allinone-startup.log ---`n$(Read-SmokeLog)"
  Write-Host "--- stdout ---`n$(Read-OptionalFile $stdoutLog)"
  Write-Host "--- stderr ---`n$(Read-OptionalFile $stderrLog)"
  throw 'Packaged L2 app did not complete its renderer smoke test and shut down cleanly within 120 seconds.'
}
$process.WaitForExit()
$log = Read-SmokeLog
if ($process.ExitCode -ne 0) {
  throw "Packaged L2 app exited with code $($process.ExitCode).`n$log`n$(Read-OptionalFile $stderrLog)"
}
if ($log -notmatch 'Packaged renderer smoke test passed: visible L2 UI rendered\.') {
  throw "Packaged L2 app exited without confirming visible renderer content.`n$log"
}
Write-Host 'Packaged L2 renderer smoke test passed and the app shut down cleanly.'
