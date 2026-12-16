# Dex installer (Windows PowerShell)
# Usage:
#   irm https://framework.dexx.systems/install.ps1 | iex
#   $env:DEX_VERSION="v0.2.0"; irm https://framework.dexx.systems/install.ps1 | iex
#   $env:DEX_HOME="$HOME\.dex"; irm https://framework.dexx.systems/install.ps1 | iex

$ErrorActionPreference = "Stop"

$DEX_REPO = if ($env:DEX_REPO) { $env:DEX_REPO } else { "patrickaigbogun/dex" }
if ($DEX_REPO -notmatch '^[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+$' -or $DEX_REPO -like '*..*') {
  throw "Invalid DEX_REPO: $DEX_REPO"
}

$DEX_VERSION = if ($env:DEX_VERSION) { $env:DEX_VERSION } else { "latest" }
if ($DEX_VERSION -like '*..*') {
  throw "Invalid DEX_VERSION: $DEX_VERSION"
}
$DEX_HOME = if ($env:DEX_HOME) { $env:DEX_HOME } else { Join-Path $HOME ".dex" }
$DEX_BIN_DIR = Join-Path $DEX_HOME "bin"
$DEX_SITE_URL = if ($env:DEX_SITE_URL) { $env:DEX_SITE_URL.TrimEnd('/') } else { "https://framework.dexx.systems" }

$DEX_MIN_BUN_VERSION = "1.2.0"
$DEX_RECOMMENDED_BUN_VERSION = "1.4.4"
$DEX_SUPPORTED_BUN_MAJOR = "1"

$DEX_INSTALL_BUN = if ($env:DEX_INSTALL_BUN) { $env:DEX_INSTALL_BUN.Trim().ToLowerInvariant() } else { "" }
if ($DEX_INSTALL_BUN -and ($DEX_INSTALL_BUN -notin @("global", "isolated", "skip"))) {
  throw "Invalid DEX_INSTALL_BUN: $DEX_INSTALL_BUN (expected: global, isolated, or skip)"
}

$arch = $env:PROCESSOR_ARCHITECTURE
if ($arch -ne "AMD64") {
  throw "Unsupported architecture: $arch (only AMD64 is supported)"
}

$asset = "dex-windows-x64.exe"
$base = "https://github.com/$DEX_REPO/releases"

$resolvedTag = $DEX_VERSION
if ($DEX_VERSION -eq "latest") {
  try {
    $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$DEX_REPO/releases/latest"
    if ($rel.tag_name) { $resolvedTag = $rel.tag_name }
  } catch {}
}

if ($resolvedTag -notmatch '^[a-zA-Z0-9][a-zA-Z0-9._-]*$' -or $resolvedTag -like '*..*') {
  throw "Invalid resolved tag: $resolvedTag"
}

if ($resolvedTag -eq "latest") {
  $url = "$base/latest/download/$asset"
} else {
  $url = "$base/download/$resolvedTag/$asset"
}

$versionDir = Join-Path $DEX_HOME "versions\$resolvedTag"
New-Item -ItemType Directory -Force -Path $versionDir | Out-Null
New-Item -ItemType Directory -Force -Path $DEX_BIN_DIR | Out-Null

$out = Join-Path $versionDir "dex.exe"
$outTmp = "$out.tmp"

Write-Host "Installing Dex ($asset) from $DEX_REPO@$resolvedTag -> $out" -ForegroundColor Cyan

Invoke-WebRequest -Uri $url -OutFile $outTmp
Move-Item -Force $outTmp $out

# Set current junction
$currentLink = Join-Path $DEX_HOME "current"
if (Test-Path $currentLink) { Remove-Item -Force -Recurse $currentLink }
try {
  New-Item -ItemType Junction -Path $currentLink -Target $versionDir | Out-Null
} catch {}

# Create bin wrapper script
$cmdFile = Join-Path $DEX_BIN_DIR "dex.cmd"
"@echo off`r`n`"%~dp0\..\current\dex.exe`" %*`r`n" | Out-File -Encoding ascii -FilePath $cmdFile

Write-Host "Installed Dex $resolvedTag to $out" -ForegroundColor Green
Write-Host "Active executable: $cmdFile" -ForegroundColor Green

function Test-Interactive {
  if (-not [Environment]::UserInteractive) { return $false }
  if ([Environment]::GetCommandLineArgs() -contains "-NonInteractive") { return $false }
  try {
    if ([Console]::IsInputRedirected) { return $false }
  } catch {}
  return $true
}

function Invoke-BunVersion {
  param([string]$BunPath)
  $prevDoNotTrack = $env:DO_NOT_TRACK
  $env:DO_NOT_TRACK = "1"
  try {
    $raw = (& $BunPath --version 2>$null | Select-Object -First 1)
    if ($null -eq $raw) { return "" }
    return "$raw".Trim()
  } catch {
    return ""
  } finally {
    if ($null -eq $prevDoNotTrack) {
      Remove-Item Env:DO_NOT_TRACK -ErrorAction SilentlyContinue
    } else {
      $env:DO_NOT_TRACK = $prevDoNotTrack
    }
  }
}

function Install-BunGlobal {
  Write-Host "Installing Bun v$DEX_RECOMMENDED_BUN_VERSION globally..." -ForegroundColor Cyan
  $prevDoNotTrack = $env:DO_NOT_TRACK
  $env:DO_NOT_TRACK = "1"
  try {
    $bunInstallScript = Invoke-RestMethod -Uri "https://bun.sh/install.ps1"
    & ([scriptblock]::Create($bunInstallScript)) -Version "bun-v$DEX_RECOMMENDED_BUN_VERSION"
  } finally {
    if ($null -eq $prevDoNotTrack) {
      Remove-Item Env:DO_NOT_TRACK -ErrorAction SilentlyContinue
    } else {
      $env:DO_NOT_TRACK = $prevDoNotTrack
    }
  }
}

function Install-BunIsolated {
  $bunTarget = "windows-x64"
  $zipUrl = "https://github.com/oven-sh/bun/releases/download/bun-v$DEX_RECOMMENDED_BUN_VERSION/bun-$bunTarget.zip"
  $isolatedBinDir = Join-Path $DEX_HOME "runtime\bun\bin"
  $isolatedBun = Join-Path $isolatedBinDir "bun.exe"
  $tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("dex-bun-" + [System.Guid]::NewGuid().ToString("N"))

  Write-Host "Installing Dex-isolated Bun v$DEX_RECOMMENDED_BUN_VERSION ($bunTarget) to $isolatedBun..." -ForegroundColor Cyan

  New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
  try {
    $tmpZip = Join-Path $tmpDir "bun.zip"
    $extractDir = Join-Path $tmpDir "extract"
    Invoke-WebRequest -UseBasicParsing -Uri $zipUrl -OutFile $tmpZip
    Expand-Archive -Path $tmpZip -DestinationPath $extractDir -Force

    $extractedBin = Join-Path $extractDir "bun-$bunTarget\bun.exe"
    if (-not (Test-Path $extractedBin)) {
      throw "Extracted Bun binary not found in archive: $extractedBin"
    }

    New-Item -ItemType Directory -Force -Path $isolatedBinDir | Out-Null
    Move-Item -Force $extractedBin $isolatedBun
    $bunxShim = Join-Path $isolatedBinDir "bunx.cmd"
    "@echo off`r`n`"%~dp0bun.exe`" x %*`r`n" | Out-File -Encoding ascii -FilePath $bunxShim
  } finally {
    if (Test-Path $tmpDir) {
      Remove-Item -Force -Recurse $tmpDir -ErrorAction SilentlyContinue
    }
  }

  $installedVer = Invoke-BunVersion -BunPath $isolatedBun
  if (-not $installedVer) { $installedVer = $DEX_RECOMMENDED_BUN_VERSION }
  Write-Host "Installed Dex-isolated Bun v$installedVer to $isolatedBun (global PATH and Registry unchanged)." -ForegroundColor Green
}

function Resolve-ExistingBun {
  $isolatedBunPath = Join-Path $DEX_HOME "runtime\bun\bin\bun.exe"
  if (Test-Path $isolatedBunPath) { return $isolatedBunPath }

  $cmd = Get-Command bun -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source)) { return $cmd.Source }

  $homeBunPath = Join-Path $HOME ".bun\bin\bun.exe"
  if (Test-Path $homeBunPath) { return $homeBunPath }

  return $null
}

function Manage-BunRuntime {
  $bunBin = Resolve-ExistingBun
  $interactive = Test-Interactive

  # Case 1: Bun not installed
  if (-not $bunBin) {
    if ($DEX_INSTALL_BUN) {
      switch ($DEX_INSTALL_BUN) {
        "global" { Install-BunGlobal }
        "isolated" { Install-BunIsolated }
        "skip" { Write-Host "Skipping Bun installation (DEX_INSTALL_BUN=skip)." -ForegroundColor Yellow }
      }
      return
    }

    if ($interactive) {
      Write-Host ""
      Write-Host "Bun (>= $DEX_MIN_BUN_VERSION, $DEX_SUPPORTED_BUN_MAJOR.x) was not found. Dex requires Bun." -ForegroundColor Yellow
      Write-Host "Choose how to install Bun:"
      Write-Host "  [1] Install Bun globally"
      Write-Host "  [2] Install a Dex-isolated Bun in $DEX_HOME\runtime\bun"
      Write-Host "  [3] Skip"
      $choice = Read-Host "Enter choice [1-3] (default: 3)"
      switch ($choice) {
        "1" { Install-BunGlobal }
        "2" { Install-BunIsolated }
        "3" { Write-Host "Skipping Bun installation." -ForegroundColor Yellow }
        "" { Write-Host "Skipping Bun installation." -ForegroundColor Yellow }
        default { Write-Host "Unrecognized choice '$choice'; skipping Bun installation." -ForegroundColor Yellow }
      }
    } else {
      Write-Host ""
      Write-Host "Notice: Bun was not found. Dex requires Bun >= $DEX_MIN_BUN_VERSION ($DEX_SUPPORTED_BUN_MAJOR.x)." -ForegroundColor Yellow
      Write-Host "Install Bun globally:"
      Write-Host '  $env:DO_NOT_TRACK="1"; irm https://bun.sh/install.ps1 | iex'
      Write-Host "Or re-run this installer with DEX_INSTALL_BUN=isolated or DEX_INSTALL_BUN=global:"
      Write-Host "  `$env:DEX_INSTALL_BUN=`"isolated`"; irm $DEX_SITE_URL/install.ps1 | iex"
    }
    return
  }

  $bunVerRaw = Invoke-BunVersion -BunPath $bunBin
  $bunVersion = ""
  $isBunSupported = $false

  if ($bunVerRaw -match '^v?(\d+)\.(\d+)\.(\d+)') {
    $bunMajor = [int]$Matches[1]
    $bunMinor = [int]$Matches[2]
    $bunPatch = [int]$Matches[3]
    $bunVersion = "$bunMajor.$bunMinor.$bunPatch"
    if ($bunMajor -eq [int]$DEX_SUPPORTED_BUN_MAJOR -and ([version]$bunVersion -ge [version]$DEX_MIN_BUN_VERSION)) {
      $isBunSupported = $true
    }
  }

  # Case 2: Bun installed and within supported range
  if ($isBunSupported) {
    Write-Host "Bun v$bunVersion detected (supported by Dex)." -ForegroundColor Green
    return
  }

  # Case 3: Bun installed, older than 1.2.0 or different major
  Write-Host ""
  if ($bunVersion) {
    Write-Host "Warning: Bun v$bunVersion detected at $bunBin. Dex requires Bun >= $DEX_MIN_BUN_VERSION ($DEX_SUPPORTED_BUN_MAJOR.x)." -ForegroundColor Yellow
  } else {
    $displayRaw = if ($bunVerRaw) { $bunVerRaw } else { "unknown" }
    Write-Host "Warning: Bun at $bunBin returned unrecognized version '$displayRaw'. Dex requires Bun >= $DEX_MIN_BUN_VERSION ($DEX_SUPPORTED_BUN_MAJOR.x)." -ForegroundColor Yellow
  }
  Write-Host "Upgrading global Bun could introduce breaking changes in existing projects." -ForegroundColor Yellow

  if ($DEX_INSTALL_BUN) {
    switch ($DEX_INSTALL_BUN) {
      "isolated" { Install-BunIsolated }
      "global" { Install-BunGlobal }
      "skip" { Write-Host "Skipping Bun setup (DEX_INSTALL_BUN=skip)." -ForegroundColor Yellow }
    }
    return
  }

  if ($interactive) {
    Write-Host ""
    Write-Host "Choose an option:"
    Write-Host "  [1] Install a Dex-isolated Bun ($DEX_HOME\runtime\bun\bin\bun.exe) so existing projects using global Bun are unaffected"
    Write-Host "  [2] Upgrade global Bun"
    Write-Host "  [3] Skip for now"
    $choice = Read-Host "Enter choice [1-3] (default: 3)"
    switch ($choice) {
      "1" { Install-BunIsolated }
      "2" { Install-BunGlobal }
      "3" { Write-Host "Skipping Bun setup." -ForegroundColor Yellow }
      "" { Write-Host "Skipping Bun setup." -ForegroundColor Yellow }
      default { Write-Host "Unrecognized choice '$choice'; skipping Bun setup." -ForegroundColor Yellow }
    }
  } else {
    Write-Host "Non-interactive session: exiting without modifying global Bun." -ForegroundColor Yellow
    Write-Host "To install a Dex-isolated Bun, re-run with `$env:DEX_INSTALL_BUN='isolated'; to upgrade global Bun, use `$env:DEX_INSTALL_BUN='global'."
  }
}

Manage-BunRuntime

Write-Host "Ensure $DEX_BIN_DIR is on your PATH." -ForegroundColor Yellow
Write-Host "Next:" -ForegroundColor Yellow
Write-Host "  dex --help"
