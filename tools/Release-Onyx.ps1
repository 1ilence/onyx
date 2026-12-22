<#
.SYNOPSIS
  Compila y publica una version del launcher Onyx.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\Release-Onyx.ps1 -Version 1.0.1 -Notes "Mejoras"

  1. Compila src\Onyx en Release con la version indicada.
  2. Arma dist\Onyx.zip y calcula SHA-256.
  3. Crea el release v<version> en 1ilence/onyx (marcado como latest).
  4. Actualiza "launcher" en 1ilence/onyx-library/catalog.json:
     los Onyx instalados se actualizan solos al abrirse.
#>
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [string]$Notes = ""
)

$ErrorActionPreference = "Stop"
# Windows PowerShell 5.1 serializa algunos arreglos como {"value":[...],"Count":n}: se desactiva ese agregado
# para no romper listas del catalogo (por ejemplo el "changelog" de cada juego).
Remove-TypeData System.Array -ErrorAction SilentlyContinue
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version debe ser X.Y.Z" }
# Ninguna version sale sin historial: tiene que estar en src\Onyx\web\historial-launcher.js.
$history = Join-Path (Split-Path -Parent $PSScriptRoot) "src\Onyx\web\historial-launcher.js"
if (-not (Test-Path $history) -or
    ([IO.File]::ReadAllText($history) -notmatch ('"version"\s*:\s*"' + [regex]::Escape($Version) + '"'))) {
  throw "La version $Version no esta en src\Onyx\web\historial-launcher.js. Agrega su entrada (version, released, news, fixes) antes de publicar."
}
$Root = Split-Path -Parent $PSScriptRoot
$env:GH_TOKEN = (& gh auth token -u 1ilence)
if (-not $env:GH_TOKEN) { throw "gh no tiene la cuenta 1ilence logueada." }

# ---------- 1. Build ----------
$out = Join-Path $Root "out\Onyx"
if (Test-Path $out) { Remove-Item $out -Recurse -Force }
& dotnet build (Join-Path $Root "src\Onyx\Onyx.csproj") -c Release -o $out `
  "-p:Version=$Version" "-p:AssemblyVersion=$Version.0" "-p:FileVersion=$Version.0" -nologo -v q
if ($LASTEXITCODE -ne 0) { throw "dotnet build fallo" }
Remove-Item (Join-Path $out "Microsoft.Web.WebView2.Wpf.dll") -ErrorAction SilentlyContinue

# ---------- 2. Zip + hash ----------
$dist = Join-Path $Root "dist"
New-Item -ItemType Directory -Force $dist | Out-Null
$zip = Join-Path $dist "Onyx.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($out, $zip, [IO.Compression.CompressionLevel]::Optimal, $false)
$sha = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
Write-Host ("Onyx.zip ({0:N1} MB) sha256={1}" -f ((Get-Item $zip).Length / 1MB), $sha)

# ---------- 3. Release ----------
$tag = "v$Version"
$notesText = if ($Notes) { $Notes } else { "Onyx v$Version" }
& gh release create $tag $zip -R "1ilence/onyx" --title "Onyx v$Version" --notes $notesText --latest
if ($LASTEXITCODE -ne 0) { throw "No se pudo crear el release $tag" }

# ---------- 4. Catalogo ----------
$api = "repos/1ilence/onyx-library/contents/catalog.json"
$meta = & gh api $api | ConvertFrom-Json
$catalog = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($meta.content -replace '\s', ''))) | ConvertFrom-Json
$catalog.launcher = [pscustomobject][ordered]@{
  version  = $Version
  url      = "https://github.com/1ilence/onyx/releases/download/$tag/Onyx.zip"
  sha256   = $sha
  released = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
}
$catalog.games = @($catalog.games)
$json = $catalog | ConvertTo-Json -Depth 12
$body = @{ message = "Onyx launcher v$Version"; content = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)); sha = $meta.sha } | ConvertTo-Json
$tmp = [IO.Path]::GetTempFileName()
[IO.File]::WriteAllText($tmp, $body)
& gh api -X PUT $api --input $tmp | Out-Null
Remove-Item $tmp
if ($LASTEXITCODE -ne 0) { throw "No se pudo actualizar catalog.json" }

Write-Host "Onyx v$Version publicado: https://github.com/1ilence/onyx/releases/latest/download/Onyx.zip" -ForegroundColor Green
