#Requires -PSEdition Desktop
<#
.SYNOPSIS
  Instala una version de prueba de un juego, sin publicar, solo en el Onyx de esta PC. Script general de Onyx: sirve
  para cualquier juego que tenga onyx.game.json en su raiz. Se corre desde la raiz del juego (o con -ProjectRoot).

.EXAMPLE
  cd F:\KnockoutLegends
  powershell -ExecutionPolicy Bypass -File C:\ByfallGame\Onyx\tools\Install-Test.ps1 -Version 0.2.0 -Stage "Etapa 1 – Prototipo" `
    -News "Ring con cuerdas|Boton Iniciar pelea" -Fixes "KL-4: el bot atravesaba las cuerdas" -BreaksOnline

  Los datos de la version (-Stage, -News, -Fixes, -BreaksOnline, -Notes) van igual que en Publish-Onyx.ps1: -News y
  -Fixes aceptan una lista de PowerShell (-News "a","b" llamando con &) o textos separados por | ("a|b").

  1. Comprueba todo antes de tocar nada: si algo no esta bien, frena con un mensaje y no cambia nada.
  2. Copia la build (sin lo de "exclude") a Games\<id>.new y le agrega onyx.version.json (los datos de la version, con
     los mismos campos que una entrada del "changelog"): Onyx la muestra como "De prueba, sin publicar".
  3. Reemplaza Games\<id> y actualiza solo la entrada de ese juego en installed.json (respaldo: installed.json.bak).
     Si algo falla, deja todo como estaba.

  Nunca compila, abre ni cierra nada, ni sube nada a internet. Onyx y el juego tienen que estar cerrados.
  La misma version de prueba se puede reinstalar las veces que haga falta.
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
  # Solo para probar este script: usa esta carpeta en lugar de %LOCALAPPDATA%\Onyx. En ese caso solo se fija si estan
  # abiertos el Onyx y el juego de ESA carpeta.
  [string]$DataRoot = ""
)

$ErrorActionPreference = "Stop"
# Windows PowerShell 5.1 serializa algunos arreglos como {"value":[...],"Count":n}: se desactiva ese agregado.
Remove-TypeData System.Array -ErrorAction SilentlyContinue
$Utf8 = New-Object Text.UTF8Encoding $false

function Split-List([string[]]$items) {
  $out = New-Object System.Collections.Generic.List[string]
  foreach ($i in $items) { foreach ($t in ("$i" -split '\|')) { if ($t.Trim()) { $out.Add($t.Trim()) } } }
  return , $out.ToArray()
}
function Read-Json([string]$file) {
  try { return , ([IO.File]::ReadAllText($file, $Utf8) | ConvertFrom-Json) }
  catch { throw "No se pudo leer $file : $($_.Exception.Message)" }
}
function Remove-Dir([string]$dir) { if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force } }

# ---------- 1. Comprobaciones (no cambian nada) ----------
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version debe ser X.Y.Z" }
$NewsList = Split-List $News
$FixesList = Split-List $Fixes
if (-not $NewsList.Count -and -not $FixesList.Count) { throw "Falta al menos una novedad (-News) o un arreglo (-Fixes)." }

$Root = if ($ProjectRoot) { (Resolve-Path -LiteralPath $ProjectRoot).ProviderPath } else { (Get-Location).ProviderPath }
$cfgFile = Join-Path $Root "onyx.game.json"
if (-not (Test-Path -LiteralPath $cfgFile)) {
  throw "No hay onyx.game.json en $Root. Corre el script desde la raiz del juego o pasa -ProjectRoot."
}
$Cfg = Read-Json $cfgFile
if ("$($Cfg.id)" -notmatch '^[A-Za-z0-9_-]{1,64}$') { throw "El id de onyx.game.json no es valido: '$($Cfg.id)'" }
if ("$($Cfg.exe)" -notmatch '^[^\\/:*?"<>|]+\.exe$') { throw "El exe de onyx.game.json no es valido: '$($Cfg.exe)'" }
if (-not $Cfg.buildDir) { throw "Falta buildDir en onyx.game.json" }
$buildDir = Join-Path $Root $Cfg.buildDir
if (-not (Test-Path -LiteralPath (Join-Path $buildDir $Cfg.exe) -PathType Leaf)) {
  throw "Falta la build: no existe $($Cfg.exe) en $buildDir"
}

$Data = if ($DataRoot) { (Resolve-Path -LiteralPath $DataRoot).ProviderPath.TrimEnd('\') } else { Join-Path $env:LOCALAPPDATA "Onyx" }
$cacheFile = Join-Path $Data "catalog.cache.json"
$stateFile = Join-Path $Data "installed.json"
$gameDir = Join-Path $Data "Games\$($Cfg.id)"
$newDir = "$gameDir.new"
$oldDir = "$gameDir.old"

function Assert-Closed {
  foreach ($exe in "Onyx.exe", $Cfg.exe) {
    $open = @(Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($exe)) -ErrorAction SilentlyContinue)
    if ($DataRoot) { $open = @($open | Where-Object { "$($_.Path)".StartsWith("$Data\", [StringComparison]::OrdinalIgnoreCase) }) }
    if ($open.Count) { throw "$exe esta abierto. Cerralo y volve a correr el script (no se cambio nada)." }
  }
}
Assert-Closed

if (-not (Test-Path -LiteralPath $cacheFile)) { throw "No esta $cacheFile : abri Onyx una vez con internet y cerralo." }
$published = @((Read-Json $cacheFile).games) | Where-Object { $_.id -ceq $Cfg.id } | Select-Object -First 1
if (-not $published) { throw "$($Cfg.id) no esta en el catalogo de Onyx ($cacheFile): un juego sin publicar no aparece en Onyx." }
$last = @(@($published.version) + @($published.changelog | ForEach-Object { $_.version }) |
  Where-Object { "$_" -match '^\d+\.\d+\.\d+$' } | ForEach-Object { [version]"$_" } | Sort-Object -Descending)
if ($last.Count -and [version]$Version -le $last[0]) {
  throw "La version $Version no es mayor que la ultima publicada de $($Cfg.id) ($($last[0])). Usa una version mas alta (Semantic Versioning)."
}

$stateBytes = $null
$installed = @()
if (Test-Path -LiteralPath $stateFile) {
  $stateBytes = [IO.File]::ReadAllBytes($stateFile)
  if (-not $Utf8.GetString($stateBytes).TrimStart([char]0xFEFF, ' ', "`r", "`n", "`t").StartsWith("[")) { throw "$stateFile no es una lista de juegos." }
  $installed = @((Read-Json $stateFile) | Where-Object { $_ })
}

$now = (Get-Date).ToUniversalTime()
$versionJson = ConvertTo-Json -Depth 5 -InputObject ([pscustomobject][ordered]@{
  version      = $Version
  released     = $now.ToString("yyyy-MM-ddTHH:mm:ssZ")
  stage        = $Stage
  news         = [object[]]$NewsList
  fixes        = [object[]]$FixesList
  breaksOnline = [bool]$BreaksOnline
  notes        = $Notes
})
if ($Utf8.GetByteCount($versionJson) -ge 64KB) { throw "Los textos de la version son demasiado largos (Onyx lee hasta 64 KB)." }

# ---------- 2. Copia aparte ----------
$oldMoved = $false; $newMoved = $false
try {
  New-Item -ItemType Directory -Force (Split-Path -Parent $gameDir) | Out-Null
  # Una instalacion anterior cortada a la mitad pudo dejar la unica copia del juego en .old: vuelve a su lugar.
  if ((Test-Path -LiteralPath $oldDir) -and -not (Test-Path -LiteralPath $gameDir)) { [IO.Directory]::Move($oldDir, $gameDir) }
  Remove-Dir $newDir
  Copy-Item -LiteralPath $buildDir $newDir -Recurse -Force
  foreach ($pattern in $Cfg.exclude) { Get-ChildItem -LiteralPath $newDir -Filter $pattern -Force | Remove-Item -Recurse -Force }
  if (-not (Test-Path -LiteralPath (Join-Path $newDir $Cfg.exe))) { throw "La copia quedo sin $($Cfg.exe): revisa exclude en onyx.game.json" }
  [IO.File]::WriteAllText((Join-Path $newDir "onyx.version.json"), $versionJson, $Utf8)
  $size = [long](Get-ChildItem -LiteralPath $newDir -Recurse -File -Force | Measure-Object Length -Sum).Sum

  $entry = $installed | Where-Object { $_.id -ceq $Cfg.id } | Select-Object -First 1
  if (-not $entry) { $entry = [pscustomobject]@{ id = $Cfg.id }; $installed += $entry }
  $values = [ordered]@{ version = $Version; exe = $Cfg.exe; installedAt = $now.ToString("o"); sizeOnDisk = $size }
  foreach ($k in $values.Keys) { $entry | Add-Member -NotePropertyName $k -NotePropertyValue $values[$k] -Force }
  $stateJson = ConvertTo-Json -InputObject ([object[]]$installed) -Depth 5 -Compress

  # ---------- 3. Reemplazo ----------
  Assert-Closed   # la copia tarda: pudieron abrirlo mientras tanto
  Remove-Dir $oldDir
  if (Test-Path -LiteralPath $gameDir) { [IO.Directory]::Move($gameDir, $oldDir); $oldMoved = $true }
  [IO.Directory]::Move($newDir, $gameDir); $newMoved = $true
  # installed.json va ultimo y de una sola vez: si falla, sigue siendo el de antes. El anterior queda en .bak.
  [IO.File]::WriteAllText("$stateFile.tmp", $stateJson, $Utf8)
  if ($stateBytes) { [IO.File]::Replace("$stateFile.tmp", $stateFile, "$stateFile.bak") }
  else { [IO.File]::Move("$stateFile.tmp", $stateFile) }
} catch {
  $why = $_.Exception.Message
  try {
    if ($newMoved) { Remove-Dir $gameDir }
    if ($oldMoved) { [IO.Directory]::Move($oldDir, $gameDir) }
    Remove-Dir $newDir
    if (Test-Path -LiteralPath "$stateFile.tmp") { Remove-Item -LiteralPath "$stateFile.tmp" -Force }
    if ($stateBytes -and -not (Test-Path -LiteralPath $stateFile)) { [IO.File]::WriteAllBytes($stateFile, $stateBytes) }
  } catch {
    throw "Fallo la instalacion ($why) y no se pudo dejar todo como estaba: $($_.Exception.Message). La version anterior esta en $oldDir y el respaldo en $stateFile.bak"
  }
  throw "No se instalo nada, quedo todo como estaba: $why"
}
try { Remove-Dir $oldDir } catch { Write-Warning "Quedo la version anterior en $oldDir ; se puede borrar." }

Write-Host "$($Cfg.title) v$Version instalado en $gameDir. Es una version de prueba, sin publicar: Onyx la muestra al abrirlo." -ForegroundColor Green
