# Migración de VIPREMIXESTOOLS DJ a API independiente

## Estado
Se creó la rama aislada `migration/independent-api-dropbox-central`. No se han cambiado archivos de producción ni la rama `main`.

## Dependencias actuales confirmadas
- `config.js` define `SITE: https://vipremixestools.com`.
- `main.js` usa Supabase directamente para login, perfil y membresía.
- El catálogo Dropbox consulta `SITE + /.netlify/functions/dropbox-shared-catalog`.
- Los enlaces de reproducción/descarga consultan `SITE + /.netlify/functions/dropbox-catalog`.
- La app ya consume el índice compartido publicado por el administrador; no debe escanear 205 mil rutas desde cada equipo.
- Las playlists antiguas pueden seguir usando Supabase Storage (`remixes`); no retirar esa compatibilidad sin una prueba separada.

## Objetivo
Reemplazar progresivamente las llamadas de catálogo y enlaces por `https://api.vipremixestools.com/v1`, manteniendo Supabase Auth y el diseño/flujo de la aplicación.

## Rutas objetivo
- `GET /catalog/years`
- `GET /catalog/songs` con paginación compatible con offset/limit actual.
- `POST /audio/link` con Bearer token de Supabase.
- `POST /audio/preview-link` con las mismas restricciones actuales.
- `GET /updates/months` o datos de meses derivados del mismo índice.

## Reglas de compatibilidad
- Conservar IDs con prefijo `dbx:`, rutas Dropbox normalizadas, etiquetas, géneros, BPM, tonalidad, tipo de remix, Clean/Dirty y mes.
- Mantener la paginación actual y los mensajes de error entendibles.
- No cambiar renderer/UI, filtros, descargas, playlists ni login en la primera fase.
- Mantener el endpoint Netlify actual como fallback hasta que la API nueva pase todas las pruebas.
- No almacenar secretos Dropbox en la app; solo el servidor tendrá credenciales.
- Backblaze B2 permanece como almacenamiento secundario para rutas heredadas `b2/`.

## Secuencia
1. Probar la API nueva con un cliente de diagnóstico, sin cambiar la app.
2. Añadir configuración de endpoint con fallback a Netlify.
3. Validar años, páginas, conteos, reproducción, preview, descarga y actualizaciones.
4. Cambiar la app a API independiente en una versión de prueba.
5. Retirar el fallback solo después de un periodo estable y de una confirmación explícita.

## Pendiente
La API todavía debe desplegarse en Cloudflare y conectarse a D1/Dropbox. No hay que distribuir una nueva app hasta completar pruebas reales.
