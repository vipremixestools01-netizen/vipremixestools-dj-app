# VIPREMIXESTOOLS DJ — app flotante solo para socios

Lista compacta (BPM - artista - título, género · formato) para tener abierta junto a Serato, VirtualDJ o rekordbox.
Entras con la misma cuenta de la web. Si la membresía no está activa (o vence), la app se bloquea.

## Probar (instala Node.js desde nodejs.org)
    npm install
    npm start

## Instalador (.exe en Windows / .dmg en Mac)
    npm run dist      # sale en la carpeta dist/

## Uso
- Escribe en el buscador (artista, título, BPM, género); filtra por género y ordena por Recientes / BPM / A-Z.
- Filtra el catálogo por año y mes desde 2023; la opción Colección reúne el catálogo histórico 2012–2022 sin filtro mensual.
- "Descargar" baja el archivo a Música/VIPREMIXESTOOLS y pasa a verde "Descargado".
- Arrastra una canción descargada directamente al escritorio o a Serato, VirtualDJ, rekordbox o cualquier programa.
- 📌 = siempre encima. Ctrl/Cmd + Shift + Espacio = traer al frente y escribir en el buscador.
- "Files" abre la carpeta; ⚙ la cambia (puedes elegir una que tu software DJ ya vigile).
- "Log Out" cierra sesión.

## Instaladores automáticos con GitHub (sin instalar nada)
1. Sube esta carpeta completa (incluida `.github`) a un repositorio de GitHub.
2. Entra a la pestaña Actions > "Crear instaladores" > Run workflow.
3. Espera ~10 minutos. Abajo, en "Artifacts", descarga el .exe (Windows) y el .dmg (Mac).
   Si creas una etiqueta que empiece con "v" (por ejemplo v2.0.0), los instaladores quedan en Releases.
