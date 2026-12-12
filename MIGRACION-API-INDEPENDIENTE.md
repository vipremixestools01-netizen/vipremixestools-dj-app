# Migración de VIPREMIXESTOOLS DJ a API independiente con Dropbox

## Estado
Rama aislada: `migration/independent-api-dropbox-central`. No se modifican `main`, el instalador distribuido ni la web en producción.

## Dependencias actuales confirmadas
- `config.js` define `SITE: https://vipremixestools.com`.
- `main.js` usa Supabase para login, perfil y membresía.
- El catálogo Dropbox consulta `SITE + /.netlify/functions/dropbox-shared-catalog`.
- Los enlaces de reproducción/descarga consultan `SITE + /.netlify/functions/dropbox-catalog`.
- La app ya consume el índice compartido publicado por el administrador; no debe escanear cientos de miles de rutas desde cada computadora.
- Playlists antiguas pueden seguir usando Supabase Storage; esa compatibilidad se conserva.

## Objetivo
Sustituir progresivamente las llamadas de catálogo y enlaces por `https://api.vipremixestools.com/v1`, conservando el login Supabase y la interfaz actual.

## Rutas objetivo
- `GET /catalog/years`
- `GET /catalog/songs` con paginación offset/limit.
- `POST /audio/link` con Bearer token de Supabase.
- `POST /audio/preview-link` con las restricciones actuales.
- `GET /updates/months`.

## Reglas de compatibilidad
- Dropbox es el único almacenamiento de música y video.
- Conservar IDs `dbx:`, rutas Dropbox normalizadas, etiquetas, géneros, BPM, tonalidad, tipo de remix, Clean/Dirty y mes.
- Mantener paginación, filtros, mensajes de error, descargas, playlists y login.
- No cambiar renderer/UI.
- Mantener Netlify como fallback hasta que la API independiente supere las pruebas.
- No incluir credenciales Dropbox en la app.

## Secuencia
1. Desplegar API y probarla sin cambiar la aplicación.
2. Añadir configuración de endpoint con fallback a Netlify en una rama de pruebas.
3. Comparar años, páginas, recuentos y muestras.
4. Validar reproducción, preview, descarga, actualizaciones y membresías.
5. Distribuir una versión de prueba y hacer el corte solo tras confirmación.

## Pendiente
El Worker y D1 deben desplegarse en una cuenta Cloudflare y conectarse a Dropbox/Supabase. No distribuir una nueva app ni cambiar producción antes de completar pruebas reales.
