<p align="center"><img src="src/Onyx/web/icon.png" width="96" alt="Onyx"></p>

<h1 align="center">Onyx</h1>
<p align="center">El launcher de los juegos de 1lence. Instalá, actualizá y jugá desde un solo lugar.</p>

## Descargar

**[Descargar Onyx (Onyx.zip)](https://github.com/1ilence/onyx/releases/latest/download/Onyx.zip)**

1. Descomprimí `Onyx.zip` en cualquier carpeta.
2. Abrí **`Onyx.exe`**. La primera vez se instala solo en tu usuario y crea un acceso directo en el escritorio.
   Si Windows muestra *"Windows protegió su PC"*: **Más información → Ejecutar de todas formas**.
3. Elegí un juego → **Instalar** → **Jugar**.

Cuando sale una versión nueva de un juego (o de Onyx), se actualiza sola al abrir Onyx.

## Requisitos

Windows 10/11 de 64 bits · Microsoft Edge WebView2 Runtime (viene con Windows 11) · conexión a internet.

## Cómo funciona

- La biblioteca sale de [`onyx-library/catalog.json`](https://github.com/1ilence/onyx-library).
- Cada juego se descarga desde los *Releases* de `onyx-library` y se verifica con **SHA-256** antes de instalarse.
- Datos locales: `%LOCALAPPDATA%\Onyx` (`App`, `Games`, `installed.json`, `onyx.log`).

## Publicar (autor)

- Launcher: `tools\Release-Onyx.ps1 -Version X.Y.Z -Notes "..."`
- Juego: desde el repo del juego, `Tools\Publish-Onyx.ps1 -Version X.Y.Z -Notes "..."`

## Licencia

**© 2026 1lence. Todos los derechos reservados.** Ver [LICENCIA.txt](LICENCIA.txt).
