param([switch]$Update)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$release = 'https://github.com/GreatV/oar-ocr/releases/download/v0.3.0'
$destDir = Join-Path $PSScriptRoot '..\src-tauri\resources\ocr'
$assets = @{
    'pp-ocrv5_mobile_det.onnx' = @{ Size = 4826518; Hash = '1eb7b4f7ab657ebd1c66d5f79bca7497f29768a2e3c15e52daecbba1a8e4a039' }
    'pp-ocrv5_mobile_rec.onnx' = @{ Size = 16562373; Hash = '243a0f06d826761323e9045e9b113ab2c191c3aa50565585e628300b8eda0224' }
    'ppocrv5_dict.txt' = @{ Size = 74012; Hash = 'd1979e9f794c464c0d2e0b70a7fe14dd978e9dc644c0e71f14158cdf8342af1b' }
}

if (-not (Test-Path $destDir)) {
    New-Item -ItemType Directory -Path $destDir -Force | Out-Null
}

foreach ($name in $assets.Keys) {
    $expected = $assets[$name]
    $dest = Join-Path $destDir $name
    $valid = $false
    if ((Test-Path $dest) -and -not $Update) {
        $item = Get-Item $dest
        if ($item.Length -eq $expected.Size -and
            (Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash -eq $expected.Hash) {
            $valid = $true
        }
    }
    if ($valid) {
        Write-Host "[ocr] $name verified, skip download."
        continue
    }

    $temp = "$dest.download"
    try {
        Write-Host "[ocr] Downloading $name..."
        Invoke-WebRequest -Uri "$release/$name" -OutFile $temp -UseBasicParsing
        if ((Get-Item $temp).Length -ne $expected.Size) {
            throw "$name size mismatch."
        }
        $actual = (Get-FileHash -LiteralPath $temp -Algorithm SHA256).Hash
        if ($actual -ne $expected.Hash) {
            throw "$name SHA256 checksum mismatch."
        }
        Move-Item -LiteralPath $temp -Destination $dest -Force
        Write-Host "[ocr] $name verified."
    } finally {
        if (Test-Path $temp) { Remove-Item $temp -Force }
    }
}
