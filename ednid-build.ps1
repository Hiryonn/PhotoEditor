# Construit PhotoDraw.exe dans dist/win-unpacked (appelé par .github/workflows/release.yml).
# Équivalent de desktop/build.bat, sans la pause finale.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Push-Location (Join-Path $root 'desktop')
try {
  if (Test-Path app) { Remove-Item app -Recurse -Force }
  Copy-Item (Join-Path $root 'app') app -Recurse
  $out = Join-Path $root 'dist/win-unpacked'
  New-Item -ItemType Directory -Force $out | Out-Null
  $env:GOOS = 'windows'; $env:GOARCH = 'amd64'; $env:CGO_ENABLED = '0'
  go build -trimpath -ldflags '-s -w -H windowsgui' -o (Join-Path $out 'PhotoDraw.exe') .
  if ($LASTEXITCODE) { throw 'go build a échoué' }
} finally {
  Pop-Location
}
