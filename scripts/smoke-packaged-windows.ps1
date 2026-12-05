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

$env:APPDATA = $appDataDirectory
$env:LOCALAPPDATA = $appDataDirectory
$env:NUMISTA_STARTUP_LOG = $startupLog
$env:NUMISTA_PACKAGED_SMOKE_TEST = '1'
$process = Start-Process -FilePath $application -ArgumentList '--worldtycoon-network=testnet' -PassThru
if (-not $process.WaitForExit(120000)) {
  $process.Kill($true)
  throw 'Packaged L2 app did not complete its renderer smoke test within 120 seconds.'
}
$process.Refresh()
if ($process.ExitCode -ne 0) {
  $details = if (Test-Path $startupLog) {
    Get-Content $startupLog -Raw
  } else {
    $logs = Get-ChildItem -Path $smokeRoot -Filter 'allinone-startup.log' -File -Recurse |
      ForEach-Object { Get-Content $_.FullName -Raw }
    if ($logs) { $logs -join "`n" } else { 'No startup log was written.' }
  }
  throw "Packaged L2 app exited with code $($process.ExitCode).`n$details"
}

$log = if (Test-Path $startupLog) {
  Get-Content $startupLog -Raw
} else {
  $logs = Get-ChildItem -Path $smokeRoot -Filter 'allinone-startup.log' -File -Recurse |
    ForEach-Object { Get-Content $_.FullName -Raw }
  if ($logs) { $logs -join "`n" } else { '' }
}
if ($log -notmatch 'Packaged renderer smoke test passed: visible L2 UI rendered\.') {
  throw "Packaged L2 app exited without confirming visible renderer content.`n$log"
}
