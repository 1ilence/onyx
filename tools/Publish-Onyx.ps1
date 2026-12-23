<#
.SYNOPSIS
  Publica una version de un juego en Onyx (1ilence/onyx-library). Script general de Onyx: sirve para cualquier
  juego que tenga onyx.game.json en su raiz. Se corre desde la raiz del juego (o con -ProjectRoot).

.EXAMPLE
  cd F:\KnockoutLegends
  powershell -ExecutionPolicy Bypass -File C:\ByfallGame\Onyx\tools\Publish-Onyx.ps1 -Version 1.0.1 -Notes "Arreglo de la sala"

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\ByfallGame\Onyx\tools\Publish-Onyx.ps1 -Version 0.2.0 -Stage "Etapa 1 – Prototipo" `
    -News "Ring con cuerdas|Boton Iniciar pelea" -Fixes "KL-4: el bot atravesaba las cuerdas" -BreaksOnline

  -News y -Fixes aceptan una lista de PowerShell (-News "a","b" llamando con &) o textos separados por | ("a|b",
  que funciona tambien con powershell -File). Cada arreglo puede empezar con su codigo ("KL-4: ...").
  -BreaksOnline: esta version no es compatible online con la anterior (Onyx muestra un aviso).
  La version tiene que ser mayor (SemVer) que la ultima publicada; si no, el script frena antes de compilar.

  1. Compila la build de Windows con Unity (batchmode), salvo -SkipBuild.
  2. Arma <id>-<version>.zip y calcula SHA-256.
  3. Crea el release "<id>-v<version>" en 1ilence/onyx-library y sube el zip.
  4. Actualiza catalog.json (Onyx lo detecta y actualiza solo a los jugadores). La version nueva se agrega
     arriba de "changelog" (historial de versiones); las anteriores nunca se borran.
  Requiere: gh CLI logueado con la cuenta 1ilence.
#>
param(
  [Parameter(Mandatory = $true)][string]$Version,
  # Raiz del juego (carpeta con onyx.game.json). Por defecto, la carpeta desde donde se corre el script.
  [string]$ProjectRoot = "",
  [string]$Notes = "",
  [string]$Stage = "",
  [string[]]$News = @(),
  [string[]]$Fixes = @(),
  [switch]$BreaksOnline,
  [switch]$SkipBuild,
  # Solo para probar este script: lee y escribe un catalog.json LOCAL; no compila, no zipea, no sube nada.
  [string]$TestCatalog = ""
)

$ErrorActionPreference = "Stop"
$Repo = "1ilence/onyx-library"
$Root = if ($ProjectRoot) { (Resolve-Path $ProjectRoot).Path } else { (Get-Location).Path }
if (-not (Test-Path (Join-Path $Root "onyx.game.json"))) {
  throw "No hay onyx.game.json en $Root. Corre el script desde la raiz del juego o pasa -ProjectRoot."
}
$Cfg = Get-Content (Join-Path $Root "onyx.game.json") -Raw -Encoding UTF8 | ConvertFrom-Json

# Windows PowerShell 5.1 serializa algunos arreglos como {"value":[...],"Count":n}: se desactiva ese agregado.
Remove-TypeData System.Array -ErrorAction SilentlyContinue

if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version debe ser X.Y.Z" }

function Split-List([string[]]$items) {
  $out = New-Object System.Collections.Generic.List[string]
  foreach ($i in $items) { foreach ($t in ("$i" -split '\|')) { if ($t.Trim()) { $out.Add($t.Trim()) } } }
  return , $out.ToArray()
}
function Compare-SemVer([string]$a, [string]$b) {
  $pa = @("$a".Split('.') | ForEach-Object { [int]$_ }); $pb = @("$b".Split('.') | ForEach-Object { [int]$_ })
  for ($i = 0; $i -lt 3; $i++) { if ($pa[$i] -ne $pb[$i]) { return [Math]::Sign($pa[$i] - $pb[$i]) } }
  return 0
}
function Read-Catalog {
  if ($TestCatalog) { return @{ catalog = (Get-Content $TestCatalog -Raw -Encoding UTF8 | ConvertFrom-Json); sha = $null } }
  $meta = & gh api "repos/$Repo/contents/catalog.json" | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0) { throw "No se pudo leer catalog.json de $Repo" }
  $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($meta.content -replace '\s', '')))
  return @{ catalog = ($text | ConvertFrom-Json); sha = $meta.sha }
}
# Frena si la version no es mayor que la ultima publicada del juego (la del catalogo o la mas nueva del changelog).
function Assert-NewVersion($catalog) {
  $old = @($catalog.games) | Where-Object { $_.id -eq $Cfg.id } | Select-Object -First 1
  if (-not $old) { return }
  $last = "$($old.version)"
  foreach ($e in @($old.changelog)) { if ($e -and $e.version -and (Compare-SemVer $e.version $last) -gt 0) { $last = "$($e.version)" } }
  if ($last -match '^\d+\.\d+\.\d+$' -and (Compare-SemVer $Version $last) -le 0) {
    throw "La version $Version no es mayor que la ultima publicada de $($Cfg.id) ($last). Usa una version mas alta (Semantic Versioning)."
  }
}

$NewsList = Split-List $News
$FixesList = Split-List $Fixes

if (-not $TestCatalog) {
  $env:GH_TOKEN = (& gh auth token -u 1ilence)
  if (-not $env:GH_TOKEN) { throw "gh no tiene la cuenta 1ilence logueada (gh auth login)." }
}
Assert-NewVersion (Read-Catalog).catalog   # antes de compilar: no se pierde tiempo con una version invalida

# ---------- 1. Build ----------
if (-not $SkipBuild -and -not $TestCatalog) {
  $unityVer = ((Get-Content (Join-Path $Root "ProjectSettings\ProjectVersion.txt"))[0] -split ' ')[1]
  $unity = "C:\Program Files\Unity\Hub\Editor\$unityVer\Editor\Unity.exe"
  if (-not (Test-Path $unity)) { throw "No se encontro Unity $unityVer en $unity" }
  $log = Join-Path $Root "Logs_publish.log"
  Write-Host "Compilando con Unity $unityVer..."
  # Proceso separado: si se ejecuta en la misma consola, Unity puede recibir Ctrl+C del shell.
  $p = Start-Process -FilePath $unity -PassThru -WindowStyle Hidden -ArgumentList @(
    '-batchmode', '-nographics', '-projectPath', "`"$Root`"", '-logFile', "`"$log`"", '-executeMethod', $Cfg.buildMethod)
  $p.WaitForExit()
  if ($p.ExitCode -ne 0) { throw "La build de Unity fallo (exit $($p.ExitCode)). Ver $log" }
}

# ---------- 2. Zip + hash ----------
if ($TestCatalog) {
  $zipName = "$($Cfg.id)-$Version.zip"; $sha = "0" * 64; $size = 0
} else {
$buildDir = Join-Path $Root $Cfg.buildDir
if (-not (Test-Path (Join-Path $buildDir $Cfg.exe))) { throw "No existe $($Cfg.exe) en $buildDir" }
$outDir = Join-Path $Root "Publish"
New-Item -ItemType Directory -Force $outDir | Out-Null
$zipName = "$($Cfg.id)-$Version.zip"
$zip = Join-Path $outDir $zipName
$zipStage = Join-Path $outDir "stage"
if (Test-Path $zipStage) { Remove-Item $zipStage -Recurse -Force }
if (Test-Path $zip) { Remove-Item $zip -Force }
Copy-Item $buildDir $zipStage -Recurse
foreach ($pattern in $Cfg.exclude) { Get-ChildItem $zipStage -Filter $pattern | Remove-Item -Recurse -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($zipStage, $zip, [IO.Compression.CompressionLevel]::Optimal, $false)
Remove-Item $zipStage -Recurse -Force
$sha = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
$size = (Get-Item $zip).Length
Write-Host ("Paquete: {0} ({1:N1} MB) sha256={2}" -f $zipName, ($size / 1MB), $sha)
}

# ---------- 3. Release ----------
$tag = "$($Cfg.id)-v$Version"
$title = "$($Cfg.title) v$Version"
# "notes" (resumen de la ultima version) lo siguen leyendo los launchers viejos: si no se paso -Notes, se arma
# con las novedades y arreglos.
$summary = @()
if ($Notes) { $summary += $Notes }
if ($NewsList.Count) { $summary += ($NewsList | ForEach-Object { "• $_" }) }
if ($FixesList.Count) { $summary += ($FixesList | ForEach-Object { "• Arreglo: $_" }) }
$notesText = if ($summary.Count) { $summary -join "`n" } else { "$($Cfg.title) v$Version" }

$md = @()
if ($Stage) { $md += "**$Stage**", "" }
if ($BreaksOnline) { $md += "> No es compatible online con la version anterior.", "" }
if ($NewsList.Count) { $md += "### Novedades"; $md += ($NewsList | ForEach-Object { "- $_" }); $md += "" }
if ($FixesList.Count) { $md += "### Arreglos"; $md += ($FixesList | ForEach-Object { "- $_" }); $md += "" }
if ($Notes) { $md += $Notes }
$releaseNotes = if ($md.Count) { ($md -join "`n").Trim() } else { "$($Cfg.title) v$Version" }

if (-not $TestCatalog) {
  & gh release create $tag $zip -R $Repo --title $title --notes $releaseNotes --latest=false
  if ($LASTEXITCODE -ne 0) { throw "No se pudo crear el release $tag" }
}
$url = "https://github.com/$Repo/releases/download/$tag/$zipName"

# ---------- 4. Catalogo ----------
$api = "repos/$Repo/contents/catalog.json"
$read = Read-Catalog          # se vuelve a leer: puede haber cambiado mientras compilaba
$catalog = $read.catalog
Assert-NewVersion $catalog
$released = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")

# Historial: se copia el de la entrada anterior y la version nueva va arriba. Nunca se borra una entrada.
$old = @($catalog.games) | Where-Object { $_.id -eq $Cfg.id } | Select-Object -First 1
$history = New-Object System.Collections.Generic.List[object]
$history.Add([pscustomobject][ordered]@{
  version      = $Version
  released     = $released
  stage        = $Stage
  news         = [object[]]$NewsList
  fixes        = [object[]]$FixesList
  breaksOnline = [bool]$BreaksOnline
  notes        = $Notes
})
if ($old) {
  $prev = @($old.changelog | Where-Object { $_ })
  if ($prev.Count) { foreach ($e in $prev) { $history.Add($e) } }
  elseif ($old.version) {
    # Juego publicado antes del historial: su version actual pasa a ser la primera entrada.
    $history.Add([pscustomobject][ordered]@{
      version = "$($old.version)"; released = "$($old.released)"; stage = ""
      news = [object[]]@(); fixes = [object[]]@(); breaksOnline = $false; notes = "$($old.notes)"
    })
  }
}
# news y fixes siempre como lista (tambien con 0 o 1 elemento, y en entradas viejas que no los tengan).
foreach ($e in $history) {
  foreach ($k in "news", "fixes") {
    $v = [object[]]@($e.$k | Where-Object { $_ -ne $null })
    $e | Add-Member -NotePropertyName $k -NotePropertyValue $v -Force
  }
}

$entry = [ordered]@{
  id          = $Cfg.id
  title       = $Cfg.title
  subtitle    = $Cfg.subtitle
  genre       = $Cfg.genre
  tags        = @($Cfg.tags)
  description = $Cfg.description
  version     = $Version
  released    = $released
  url         = $url
  sha256      = $sha
  size        = $size
  exe         = $Cfg.exe
  notes       = $notesText
  changelog   = [object[]]$history.ToArray()
  art         = $Cfg.art
}
if ($Cfg.cover) { $entry.cover = $Cfg.cover }
if ($Cfg.kind) { $entry.kind = $Cfg.kind }   # "tool": Onyx la muestra en Herramientas (desde 1.4.0)

$games = @($catalog.games | Where-Object { $_.id -ne $Cfg.id })
$games += [pscustomobject]$entry
$catalog.games = @($games)
$catalog.updated = $entry.released

$json = $catalog | ConvertTo-Json -Depth 12
if ($TestCatalog) {
  [IO.File]::WriteAllText($TestCatalog, $json, (New-Object Text.UTF8Encoding $false))
  Write-Host "Prueba: catalogo local actualizado ($TestCatalog). No se subio nada." -ForegroundColor Yellow
  return
}
$body = @{
  message = "$($Cfg.id) v$Version"
  content = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))
  sha     = $read.sha
} | ConvertTo-Json
$tmp = [IO.Path]::GetTempFileName()
[IO.File]::WriteAllText($tmp, $body)
& gh api -X PUT $api --input $tmp | Out-Null
Remove-Item $tmp
if ($LASTEXITCODE -ne 0) { throw "No se pudo actualizar catalog.json" }

Write-Host "Publicado $title. Onyx lo va a ofrecer/actualizar en unos minutos." -ForegroundColor Green
