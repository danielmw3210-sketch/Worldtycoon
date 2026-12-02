$ErrorActionPreference = 'Stop'
Import-Module Microsoft.PowerShell.Management
Import-Module Microsoft.PowerShell.Utility

$releaseBase = 'https://github.com/danielmw3210-sketch/numstacoin/releases/latest/download'
$archiveName = 'numista-windows-x64.zip'
$stageRoot = Join-Path ([System.IO.Path]::GetTempPath()) "worldtycoon-numista-$([guid]::NewGuid())"
$archivePath = Join-Path $stageRoot $archiveName
$sumsPath = Join-Path $stageRoot 'SHA256SUMS.txt'
$extractPath = Join-Path $stageRoot 'extracted'
$outputPath = Join-Path (Get-Location) 'resources/bin/win'

New-Item -ItemType Directory -Path $stageRoot -Force | Out-Null
try {
  Invoke-WebRequest -Uri "$releaseBase/$archiveName" -OutFile $archivePath -UseBasicParsing
  Invoke-WebRequest -Uri "$releaseBase/SHA256SUMS.txt" -OutFile $sumsPath -UseBasicParsing
  $checksumLine = Get-Content $sumsPath |
    Where-Object { $_ -match '^\s*[a-fA-F0-9]{64}\s+\*?numista-windows-x64\.zip\s*$' } |
    Select-Object -First 1
  if (-not $checksumLine) {
    throw "SHA256SUMS.txt does not contain a checksum for $archiveName."
  }
  $checksumMatch = [regex]::Match(
    $checksumLine,
    '^\s*(?<hash>[a-fA-F0-9]{64})\s+\*?numista-windows-x64\.zip\s*$'
  )
  if (-not $checksumMatch.Success) {
    throw "SHA256SUMS.txt contains an invalid checksum entry for $archiveName."
  }

  $expectedHash = $checksumMatch.Groups['hash'].Value.ToUpperInvariant()
  $actualHash = [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash([System.IO.File]::ReadAllBytes($archivePath))).Replace('-', '').ToUpperInvariant()
  if ($actualHash -ne $expectedHash) {
    throw "SHA-256 verification failed for $archiveName."
  }
  Write-Host "Verified SHA-256 for $archiveName."

  if (Test-Path $extractPath) { Remove-Item -Recurse -Force $extractPath }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($archivePath, $extractPath)
  $requiredExecutables = @(
    'monerod.exe',
    'monero-wallet-cli.exe',
    'monero-wallet-rpc.exe'
  )
  New-Item -ItemType Directory -Path $outputPath -Force | Out-Null

  foreach ($name in $requiredExecutables) {
    $binary = Get-ChildItem -Path $extractPath -Filter $name -File -Recurse | Select-Object -First 1
    if (-not $binary) { throw "Release archive does not contain $name." }
    Copy-Item -Path $binary.FullName -Destination (Join-Path $outputPath $name) -Force
  }

  $dlls = @(Get-ChildItem -Path $extractPath -Filter '*.dll' -File -Recurse)
  if ($dlls.Count -eq 0) { throw 'Release archive does not contain any runtime DLLs.' }
  $releaseDllHashes = @{}
  foreach ($dll in $dlls) {
    $destination = Join-Path $outputPath $dll.Name
    $releaseHash = [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash([System.IO.File]::ReadAllBytes($dll.FullName))).Replace('-', '')
    if ($releaseDllHashes.ContainsKey($dll.Name) -and $releaseDllHashes[$dll.Name] -ne $releaseHash) {
      throw "Conflicting runtime DLL names in release archive: $($dll.Name)."
    }
    $releaseDllHashes[$dll.Name] = $releaseHash
    Copy-Item -Path $dll.FullName -Destination $destination -Force
  }

  $daemonHelp = (& (Join-Path $outputPath 'monerod.exe') --help 2>&1 | Out-String)
  if ($LASTEXITCODE -ne 0 -or $daemonHelp -notmatch '--numista-mainnet') {
    throw 'Numista release daemon does not support --numista-mainnet.'
  }
  $walletHelp = (& (Join-Path $outputPath 'monero-wallet-cli.exe') --help 2>&1 | Out-String)
  if ($LASTEXITCODE -ne 0 -or $walletHelp -notmatch '--numista-mainnet') {
    throw 'Numista release wallet does not support --numista-mainnet.'
  }
} finally {
  Remove-Item -Path $stageRoot -Recurse -Force
}
