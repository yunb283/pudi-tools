# Auto-download yt-dlp.exe to src-tauri/resources/
# Skips if a valid yt-dlp.exe already exists; pass -Update to fetch the latest stable release.
param([switch]$Update)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$destDir = Join-Path $PSScriptRoot '..\src-tauri\resources'
$destFile = Join-Path $destDir 'yt-dlp.exe'

if (Test-Path $destFile) {
    $size = (Get-Item $destFile).Length
    if ($size -gt 1MB -and -not $Update) {
        Write-Host "[yt-dlp] Already exists ($([math]::Round($size/1MB,1)) MB), skip download."
        exit 0
    }
    Write-Host "[yt-dlp] Fetching a fresh release..."
}

if (-not (Test-Path $destDir)) {
    New-Item -ItemType Directory -Path $destDir -Force | Out-Null
}

$tempFile = Join-Path $destDir 'yt-dlp.download.exe'
try {
    $release = Invoke-RestMethod -Uri 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest' -Headers @{ 'User-Agent' = 'pudi-tools-build' }
    $asset = $release.assets | Where-Object { $_.name -eq 'yt-dlp.exe' } | Select-Object -First 1
    if (-not $asset) { throw 'Latest release has no yt-dlp.exe asset.' }
    Write-Host "[yt-dlp] Downloading stable $($release.tag_name)..."
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $tempFile -UseBasicParsing
    $sumsUrl = "https://github.com/yt-dlp/yt-dlp/releases/download/$($release.tag_name)/SHA2-256SUMS"
    $sums = (Invoke-WebRequest -Uri $sumsUrl -UseBasicParsing).Content
    if ($sums -is [byte[]]) { $sums = [System.Text.Encoding]::UTF8.GetString($sums) }
    $match = [regex]::Match($sums, '(?m)^([a-fA-F0-9]{64})\s+\*?yt-dlp\.exe\s*$')
    if (-not $match.Success) { throw 'Release checksum for yt-dlp.exe was not found.' }
    $actual = (Get-FileHash -LiteralPath $tempFile -Algorithm SHA256).Hash
    if ($actual -ne $match.Groups[1].Value) { throw 'yt-dlp.exe SHA256 checksum mismatch.' }
    # Run only after checksum verification, and keep the old executable until validation succeeds.
    $downloadedVersion = & $tempFile --version
    if ($LASTEXITCODE -ne 0 -or "$downloadedVersion".Trim() -ne $release.tag_name) {
        throw "yt-dlp.exe version validation failed: $downloadedVersion"
    }
    Move-Item -LiteralPath $tempFile -Destination $destFile -Force
    Write-Host "[yt-dlp] Verified version $downloadedVersion and SHA256 $actual"
} finally {
    if (Test-Path -LiteralPath $tempFile) { Remove-Item -LiteralPath $tempFile -Force }
}

$finalSize = (Get-Item $destFile).Length
Write-Host "[yt-dlp] Done. Saved to $destFile ($([math]::Round($finalSize/1MB,1)) MB)"
