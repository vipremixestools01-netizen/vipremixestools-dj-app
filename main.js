// VIPREMIXESTOOLS DJ - app flotante SOLO PARA SOCIOS.
// Inicia sesión con la misma cuenta de la web, verifica la membresía en Supabase y deja buscar/descargar remixes.
const { app, BrowserWindow, ipcMain, shell, dialog, globalShortcut, nativeImage, safeStorage, Menu, Notification } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { createClient } = require('@supabase/supabase-js');
const WebSocket = require('ws');
const CFG = require('./config');

let win, sb, settings = { downloadDir: null, alwaysOnTop: true }, settingsFile;
let catalog = null, catalogPromise = null, byId = new Map();
let dropboxCatalog = null, dropboxPromise = null, dropboxById = new Map(), dropboxLoadedKey = '';
let lastState = 'out';

// Tendencias de YouTube (mismo servicio seguro que usa la web).
let youtubeTrendIds = new Set();
let youtubeTrendYear = '';
let youtubeTrendPromise = null;
async function refreshYoutubeTrends(items, year, media) {
  if (String(year) !== '2026' || media !== 'audio' || !Array.isArray(items) || !items.length) return;
  if (youtubeTrendYear === '2026' && youtubeTrendIds.size) return;
  if (youtubeTrendPromise) return youtubeTrendPromise;
  youtubeTrendPromise = (async () => {
    const matches = [];
    for (let offset = 0; offset < items.length; offset += 1500) {
      const batch = items.slice(offset, offset + 1500).map(t => ({
        id: String(t.id || '').replace(/^dbx:/, ''),
        title: String(t.title || '')
      })).filter(t => t.id && t.title);
      if (!batch.length) continue;
      const response = await fetch(CFG.SITE + '/.netlify/functions/youtube-trends', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: batch })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !Array.isArray(data.matches)) throw new Error(data.error || ('YouTube respondió ' + response.status));
      matches.push(...data.matches);
    }
    // Segunda validación en la app: solo aceptar videos publicados dentro
    // de los últimos tres meses, aunque el servidor devolviera algún dato antiguo.
    const cutoff = new Date();
    cutoff.setUTCMonth(cutoff.getUTCMonth() - 3);
    const recentMatches = matches.filter(match => {
      const publishedAt = Date.parse(String(match.publishedAt || ''));
      return Number.isFinite(publishedAt) && publishedAt >= cutoff.getTime();
    });
    youtubeTrendIds = new Set(recentMatches.map(x => String(x.id)));
    youtubeTrendYear = '2026';
    send('catalog:trends', { year: '2026', ids: [...youtubeTrendIds] });
  })().catch(error => {
    console.warn('[YouTube TENDENCIA]', error && error.message || error);
  }).finally(() => { youtubeTrendPromise = null; });
  return youtubeTrendPromise;
}


// ---------- ajustes ----------
function loadSettings() {
  settingsFile = path.join(app.getPath('userData'), 'settings.json');
  try { Object.assign(settings, JSON.parse(fs.readFileSync(settingsFile, 'utf8'))); } catch (_) {}
  if (!settings.downloadDir) settings.downloadDir = path.join(app.getPath('music'), 'VIPREMIXESTOOLS');
  try { fs.mkdirSync(settings.downloadDir, { recursive: true }); } catch (_) {}
}
function saveSettings() { try { fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2)); } catch (_) {} }

// ---------- sesión guardada (cifrada con el llavero del sistema cuando está disponible) ----------
function makeStorage() {
  const file = path.join(app.getPath('userData'), 'session.bin');
  let cache = {};
  const enc = () => { try { return safeStorage.isEncryptionAvailable(); } catch (_) { return false; } };
  try { const raw = fs.readFileSync(file); cache = JSON.parse(enc() ? safeStorage.decryptString(raw) : raw.toString('utf8')); } catch (_) { cache = {}; }
  const save = () => { try { const t = JSON.stringify(cache); fs.writeFileSync(file, enc() ? safeStorage.encryptString(t) : Buffer.from(t)); } catch (_) {} };
  return { getItem: k => (k in cache ? cache[k] : null), setItem: (k, v) => { cache[k] = v; save(); }, removeItem: k => { delete cache[k]; save(); } };
}

// ---------- membresía ----------
async function membership() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return { state: 'out' };
  const { data, error } = await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
  if (error || !data) return { state: 'error', email: session.user.email };
  const active = !!data.is_admin || !!(data.membership_expires && new Date(data.membership_expires) > new Date());
  return { state: active ? 'member' : 'nomember', email: session.user.email, name: data.username || session.user.email,
           expires: data.membership_expires || null, admin: !!data.is_admin };
}
async function isMember() { try { return (await membership()).state === 'member'; } catch (_) { return false; } }

// ---------- catálogo ----------
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const COLS = '*';
async function page(from, cols) {
  return sb.from('tracks').select(cols).order('created_at', { ascending: false }).order('id', { ascending: true }).range(from, from + 999);
}
async function loadCatalog() {
  if (catalog) return catalog;
  if (catalogPromise) return catalogPromise;
  catalogPromise = (async () => {
    let cols = COLS, rows = [];
    for (let from = 0; ; from += 1000) {
      let r = await page(from, cols);
      if (r.error && cols !== '*') { cols = '*'; r = await page(from, cols); }
      if (r.error) throw new Error(r.error.message);
      const d = Array.isArray(r.data) ? r.data : [];
      rows = rows.concat(d);
      if (d.length < 1000) break;
    }
    catalog = rows.map(t => ({
      id: t.id, title: t.title || 'Sin título', artist: /anthonymejia/i.test(t.artist || '') ? '' : (t.artist || ''),
      genre: t.genre || '', bpm: t.bpm ? Math.round(Number(t.bpm)) || '' : '', path: t.storage_path || '',
      ext: String(t.ext || 'mp3').toLowerCase().replace(/^\./,''), key: t.camelot_key || '', version: [t.version,t.remix_type,t.edit_type,t.type].filter(Boolean).join(' '), remix_type:t.remix_type||'', edit_type:t.edit_type||'', type:t.type||'', date: t.created_at || '',
      _s: norm([t.title, t.artist, t.remixer, t.genre, t.bpm, t.musical_key, t.camelot_key, t.version].join(' '))
    })).filter(t => t.path);
    byId = new Map(catalog.map(t => [String(t.id), t]));
    return catalog;
  })();
  try { return await catalogPromise; } finally { catalogPromise = null; }
}

// ---------- archivos ----------
const safeName = n => String(n).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 180) || 'remix';
const fileNameFor = t => safeName(`${t.title}${t.artist ? ' - ' + t.artist : ''}`) + '.' + t.ext;
const targetFor = t => path.join(settings.downloadDir, fileNameFor(t));
const isVideo = e => ['mp4','mov','m4v','webm','avi','mkv','mpeg','mpg','m2v','3gp','ts','mts','m2ts','vob','wmv','flv','ogv'].includes(String(e || '').toLowerCase().replace(/^\./,''));

function editTypeOf(t) {
  // Clasifica usando todos los campos donde el catálogo/web puede guardar la etiqueta.
  const fields = [t.version,t.remix_type,t.edit_type,t.type,t.title,t.remixer,t.portal,t.storage_path,t.filename,t.file_name,t.tags];
  const v = norm(fields.filter(Boolean).map(x => Array.isArray(x) ? x.join(' ') : String(x)).join(' '));
  if (/(^|[^a-z])dirty([^a-z]|$)/.test(v)) return 'dirty';
  if (/(^|[^a-z])clean([^a-z]|$)/.test(v)) return 'clean';
  return '';
}
function labelOf(t) { return [t.bpm, t.artist, t.title].filter(Boolean).join(' - '); }
function subOf(t) { return [t.genre, t.ext.toUpperCase(), t.key, t.version].filter(Boolean).join(' · '); }
function toItem(t) { return { id: t.id, label: labelOf(t), sub: subOf(t), video: isVideo(t.ext), downloaded: fs.existsSync(targetFor(t)) }; }

// ---------- descargas (máx. 2 a la vez) ----------
const queue = []; let running = 0;
function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }
function enqueue(id) { queue.push(id); pump(); }
function pump() {
  while (running < 2 && queue.length) {
    const id = queue.shift(); running++;
    downloadOne(id).catch(e => send('dl', { id, state: 'error', error: e.message })).finally(() => { running--; pump(); });
  }
}
async function downloadUrl(t, filename) {
  if (!(await isMember())) throw new Error('Tu membresía no está activa.');
  if (t && t.source === 'dropbox') {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw new Error('Inicia sesión de nuevo.');
    const dropboxPath = String(t.path || '').trim().replace(/\\/g, '/');
    if (!dropboxPath) throw new Error('Dropbox no recibió la ruta del archivo.');
    const normalizedPath = dropboxPath.startsWith('/') ? dropboxPath : '/' + dropboxPath;
    const r = await fetch(CFG.SITE + '/.netlify/functions/dropbox-catalog', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token },
      body: JSON.stringify({ action: 'link', path: normalizedPath, filename: filename || undefined })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.url) throw new Error(j.error || ('Dropbox respondió ' + r.status));
    return j.url;
  }
  // Compatibilidad de playlists antiguas guardadas en Supabase; el catálogo principal usa Dropbox.
  const { data, error } = await sb.storage.from(CFG.BUCKET).createSignedUrl(t.path, 120, { download: filename });
  if (error) throw new Error(error.message);
  return data.signedUrl;
}
async function downloadOne(id) {
  const t = String(id).startsWith('dbx:') ? dropboxById.get(String(id)) : byId.get(String(id)); if (!t) throw new Error('Canción no encontrada.');
  const target = targetFor(t);
  if (fs.existsSync(target)) { send('dl', { id, state: 'done' }); return; }
  send('dl', { id, state: 'start' });
  const url = await downloadUrl(t, path.basename(target));
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error('El servidor respondió ' + res.status);
  const total = Number(res.headers.get('content-length')) || 0;
  let got = 0, last = 0;
  const tmp = target + '.part';
  const src = Readable.fromWeb(res.body);
  src.on('data', c => { got += c.length; const n = Date.now(); if (total && n - last > 150) { last = n; send('dl', { id, state: 'progress', pct: Math.round(got / total * 100) }); } });
  try { await pipeline(src, fs.createWriteStream(tmp)); fs.renameSync(tmp, target); }
  catch (e) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; }
  send('dl', { id, state: 'done' });
}


// Shared member playlists + ZIP export
const zlib = require('zlib');
function crc32(buf){let c=0xffffffff;for(const b of buf){c^=b;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}
function makeZip(files){let locals=[],centrals=[],off=0;for(const f of files){const name=Buffer.from(f.name),data=f.data,crc=crc32(data),lh=Buffer.alloc(30);lh.writeUInt32LE(0x04034b50,0);lh.writeUInt16LE(20,4);lh.writeUInt16LE(0,6);lh.writeUInt16LE(0,8);lh.writeUInt32LE(crc,14);lh.writeUInt32LE(data.length,18);lh.writeUInt32LE(data.length,22);lh.writeUInt16LE(name.length,26);locals.push(lh,name,data);const ch=Buffer.alloc(46);ch.writeUInt32LE(0x02014b50,0);ch.writeUInt16LE(20,4);ch.writeUInt16LE(20,6);ch.writeUInt16LE(0,8);ch.writeUInt16LE(0,10);ch.writeUInt32LE(crc,16);ch.writeUInt32LE(data.length,20);ch.writeUInt32LE(data.length,24);ch.writeUInt16LE(name.length,28);ch.writeUInt32LE(off,42);centrals.push(ch,name);off+=lh.length+name.length+data.length;}const central=Buffer.concat(centrals),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);end.writeUInt32LE(central.length,12);end.writeUInt32LE(off,16);return Buffer.concat([...locals,central,end]);}
ipcMain.handle('playlist:list', async()=>{let {data:{session}}=await sb.auth.getSession();if(!session)return {denied:true,reason:'no-session'};if(session.expires_at&&session.expires_at*1000<Date.now()+300000){const refreshed=await sb.auth.refreshSession();if(refreshed.error)throw new Error('No se pudo renovar la sesión: '+refreshed.error.message);session=refreshed.data.session||session;}if(!(await isMember()))return {denied:true};const {data,error,count}=await sb.from('playlists').select('id,name,description,genre,updated_at',{count:'exact'}).order('updated_at',{ascending:false}).range(0,999);if(error)throw new Error(error.message);return {items:data||[],count:count??(data||[]).length,account:session.user.email||'',uid:session.user.id,refreshedAt:new Date().toISOString()};});
ipcMain.handle('playlist:zip',async(_e,pid)=>{if(!(await isMember()))throw new Error('Tu membresía no está activa.');const {data:rows,error}=await sb.from('playlist_tracks').select('track_id,position,tracks(id,title,artist,genre,storage_path,ext)').eq('playlist_id',pid).order('position');if(error)throw new Error(error.message);const files=[];for(const row of rows||[]){const t=byId.get(String(row.track_id));if(!t)continue;const url=await downloadUrl(t,fileNameFor(t));const res=await fetch(url);if(!res.ok)throw new Error('Falló descarga de '+t.title+' ('+res.status+')');const genre=safeName(t.genre||'Sin género');files.push({name:genre+'/'+fileNameFor(t),data:Buffer.from(await res.arrayBuffer())});}if(!files.length)throw new Error('La playlist no contiene archivos descargables.');return {name:safeName((await sb.from('playlists').select('name').eq('id',pid).single()).data?.name||'Playlist')+'.zip',data:makeZip(files).toString('base64'),count:files.length};});

// ---------- IPC ----------
ipcMain.handle('init', () => ({ dir: settings.downloadDir, onTop: win.isAlwaysOnTop(), site: CFG.SITE }));
ipcMain.handle('auth:status', async () => { const m = await membership().catch(() => ({ state: 'error' })); lastState = m.state; return m; });
ipcMain.handle('auth:login', async (_e, email, password) => {
  const { error } = await sb.auth.signInWithPassword({ email: String(email || '').trim().toLowerCase(), password: String(password || '') });
  if (error) return { error: /invalid|credentials/i.test(error.message) ? 'Correo o contraseña incorrectos.' : error.message };
  const m = await membership(); lastState = m.state; return m;
});
ipcMain.handle('auth:logout', async () => { await sb.auth.signOut(); catalog = null; byId = new Map(); dropboxCatalog = null; dropboxById = new Map(); lastState = 'out'; return { state: 'out' }; });

// ---------- catálogo Dropbox compartido ----------
// La app lee el mismo índice publicado por el administrador en el servidor.
// No escanea las 205 mil rutas de Dropbox desde cada computadora.
const GENRES = ['Latino','Bachata','Cubatón','Cumbia','Dancehall','Dembow','Reggaeton','Electro','Guaracha','Merengue','Típico','Moombahton','Hip Hop','Reggae','Techno','Transición','SEGWAY','Trap','Rock','Salsa','Afro House','Tech House','Amapiano','Mashup','House','Latin House','Open Show'];
const REMIX_TYPES = ['Intro Verse & Outro','Intro Chorus & Outro','Intro Outro','Intro Outro Break','Intro Break','Starter Acapella','Acapella','Transición','Mashup','OLDSCHOOL'];
function detectRemixTypes(track) {
  const value = norm([track.title,track.path,track.version,track.remix_type,track.type].filter(Boolean).join(' ').replace(/[_-]+/g,' '));
  const rules = [
    ['Intro Verse & Outro',/\bintro\s+verse\s+(?:and|&)\s+outro\b|\bintro\s+verse\s+outro\b/],
    ['Intro Chorus & Outro',/\bintro\s+chorus\s+(?:and|&)\s+outro\b|\bintro\s+chorus\s+outro\b/],
    ['Starter Acapella',/\bstarter\s+acapel+a\b/],
    ['Intro Outro Break',/\bintro\s+outro\s+break\b/],
    ['Intro Break',/\bintro\s+break\b/],
    ['Intro Outro',/\bintro\s+outro\b/],
    ['Acapella',/\bacapel+a\b/],
    ['Transición',/\btransici(?:on|ones)\b|\btransitions?\b/],
    ['Mashup',/\bmash\s?ups?\b/],
    ['OLDSCHOOL',/\bold\s?school\b|\boldschool\b/]
  ];
  const found = new Set();
  for (const [label, pattern] of rules) if (pattern.test(value)) found.add(label);
  if (found.has('Intro Outro Break')) found.delete('Intro Outro');
  if (found.has('Starter Acapella')) found.delete('Acapella');
  return REMIX_TYPES.filter(label => found.has(label));
}
// Detecta el mes por el nombre real de la carpeta en Dropbox. Los números de Update
// (por ejemplo, "Update 02") no deben confundirse con el mes febrero.
function monthFromPath(value) {
  const raw = norm(String(value || '').replace(/[_-]+/g, ' '));
  const names = [
    [/\\b(?:enero|ene|january|jan)\\b/,1], [/\\b(?:febrero|february|feb)\\b/,2],
    [/\\b(?:marzo|march|mar)\\b/,3], [/\\b(?:abril|abr|april|apr)\\b/,4],
    [/\\b(?:mayo|may)\\b/,5], [/\\b(?:junio|june|jun)\\b/,6],
    [/\\b(?:julio|july|jul)\\b/,7], [/\\b(?:agosto|ago|august|aug)\\b/,8],
    [/\\b(?:septiembre|setiembre|sept|sep|september)\\b/,9], [/\\b(?:octubre|oct|october)\\b/,10],
    [/\\b(?:noviembre|nov|november)\\b/,11], [/\\b(?:diciembre|dic|december|dec)\\b/,12]
  ];
  for (const [pattern, month] of names) if (pattern.test(raw)) return month;
  const folders = String(value || '').replace(/\\\\/g, '/').split('/').filter(Boolean);
  for (const folder of folders) {
    const part = norm(folder).trim();
    if (/^(?:update|updates|actualizacion|actualizaciones)\\b/.test(part)) continue;
    if (/^(0?[1-9]|1[0-2])$/.test(part)) return Number(part);
  }
  return 0;
}
const genreKey = value => norm(value).replace(/[^a-z0-9]/g, '');
const genreMap = new Map(GENRES.map(value => [genreKey(value), value]));
function canonicalGenre(value) { return genreMap.get(genreKey(value)) || ''; }

async function sharedDropboxYears(media) {
  const response = await fetch(CFG.SITE + '/.netlify/functions/dropbox-shared-catalog?action=years&media=' + encodeURIComponent(media), { headers: { 'Cache-Control': 'no-cache' } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !Array.isArray(data.years)) throw new Error(data.error || 'No se pudieron consultar los años publicados.');
  return data.years.map(x => String(x.year || '')).filter(Boolean);
}

async function sharedDropboxYear(media, year) {
  const base = CFG.SITE + '/.netlify/functions/dropbox-shared-catalog?media=' +
    encodeURIComponent(media) + '&year=' + encodeURIComponent(year) + '&limit=1000';
  const fetchPage = async offset => {
    const response = await fetch(base + '&offset=' + offset, { headers: { 'Cache-Control': 'no-cache' } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || ('Catálogo compartido respondió ' + response.status + ' para ' + year));
    if (!Array.isArray(data.items)) throw new Error('El índice compartido de ' + year + ' no está publicado o todavía no está completo.');
    return data;
  };

  // La primera página revela el total; las siguientes se descargan en paralelo
  // para no dejar la aplicación congelada esperando cientos de peticiones secuenciales.
  const first = await fetchPage(0);
  const total = Math.max(0, Number(first.total) || 0);
  const items = first.items.slice();
  if (items.length < total) {
    const offsets = [];
    for (let offset = items.length; offset < total; offset += 1000) offsets.push(offset);
    const concurrency = 6;
    for (let i = 0; i < offsets.length; i += concurrency) {
      const batch = offsets.slice(i, i + concurrency);
      const pages = await Promise.all(batch.map(fetchPage));
      pages.forEach((page, index) => {
        const expectedOffset = batch[index];
        if (!Array.isArray(page.items) || page.items.length === 0 || (page.nextOffset !== null && page.nextOffset !== undefined && Number(page.nextOffset) <= expectedOffset)) {
          throw new Error('La paginación del catálogo ' + year + ' está incompleta. Vuelve a sincronizar ese año desde el administrador.');
        }
      });
      pages.forEach(page => items.push(...page.items));
      send('catalog:progress', { media, year: String(year), folders: 0, count: items.length, total, complete: items.length >= total, shared: true });
    }
  }
  if (items.length !== total) throw new Error('El catálogo de ' + year + ' llegó incompleto (' + items.length + ' de ' + total + ').');

  return items.map(x => {
    const rawPath = String(x.path || '').trim().replace(/\\\\/g, '/');
    const filePath = rawPath ? (rawPath.startsWith('/') ? rawPath : '/' + rawPath) : '';
    const extFromPath = filePath.includes('.') ? filePath.split('.').pop().toLowerCase() : 'mp3';
    const ext = String(x.ext || extFromPath || 'mp3').toLowerCase().replace(/^\\./, '');
    const itemYear = String(x.year || year);
    const id = String(x.id || filePath || (itemYear + ':' + (x.name || x.label || '')));
    return {
      id: 'dbx:' + id,
      title: x.label || x.name || 'Sin título',
      artist: x.artist || '',
      genre: canonicalGenre(x.genre || ''),
      month: monthFromPath(filePath) || (Number(x.month) || 0),
      bpm: x.bpm || '',
      path: filePath,
      ext,
      key: x.key || x.musical_key || '',
      version: x.version || x.remix_type || '',
      remix_type: x.remix_type || '',
      edit_type: x.edit_type || '',
      type: x.type || '',
      date: itemYear,
      added: (() => {
        // La app debe respetar la fecha "added" que ya entrega el catálogo compartido de la web.
        // No usar server_modified/client_modified de Dropbox como fecha visible: pueden ser fechas antiguas.
        const modified = x.added || '';
        const match = String(modified).match(/^([0-9]{4}-[0-9]{2}-[0-9]{2})/);
        return match ? match[1] : '';
      })(),
      source: 'dropbox',
      _s: norm([x.label, x.name, x.artist, x.remixer, x.genre, x.bpm, x.key, x.musical_key, x.version, filePath, itemYear, x.month].filter(Boolean).join(' '))
    };
  }).filter(item => item.path);
}

async function performDropboxCatalogLoad(yearFilter, mode, media, loadKey) {
  const year = String(yearFilter);
  let combined = [];
  if (year === 'COLECCION') {
    const historicalYears = (await sharedDropboxYears(media))
      .filter(value => Number(value) >= 2012 && Number(value) <= 2022)
      .sort((a,b) => Number(b) - Number(a));
    // La colección histórica se carga por lotes para no saturar Dropbox ni congelar la app.
    for (let i = 0; i < historicalYears.length; i += 3) {
      const batch = historicalYears.slice(i, i + 3);
      const pages = await Promise.all(batch.map(value => sharedDropboxYear(media, value)));
      pages.forEach((items, index) => {
        combined.push(...items);
        send('catalog:progress', { media, year: 'COLECCION', folders: 0, count: combined.length, complete: i + index + 1 >= historicalYears.length, shared: true });
      });
    }
  } else {
    if (Number(year) < 2023 || Number(year) > 2030) return [];
    combined = await sharedDropboxYear(media, year);
    send('catalog:progress', { media, year, folders: 0, count: combined.length, complete: true, shared: true });
  }
  dropboxCatalog = combined;
  for (const item of combined) dropboxById.set(String(item.id), item);
  dropboxLoadedKey = loadKey;
  // La consulta se ejecuta en segundo plano: no retrasa la apertura del catálogo.
  if (media === 'audio' && year === '2026') refreshYoutubeTrends(combined, year, media);
  return combined;
}

async function loadDropboxCatalog(yearFilter = '', mode = 'audio') {
  const media = mode === 'video' ? 'video' : 'audio';
  if (!yearFilter) {
    const years = (await sharedDropboxYears(media)).filter(value => Number(value) >= 2023 && Number(value) <= 2030);
    yearFilter = years[0] || '';
    if (!yearFilter) throw new Error('Todavía no hay años publicados para este catálogo.');
  }
  const loadKey = media + ':' + String(yearFilter);
  if (dropboxCatalog && dropboxLoadedKey === loadKey) return dropboxCatalog;
  if (dropboxPromise) {
    if (dropboxLoadedKey === 'loading:' + loadKey) return dropboxPromise;
    await dropboxPromise.catch(() => {});
    return loadDropboxCatalog(yearFilter, mode);
  }
  dropboxLoadedKey = 'loading:' + loadKey;
  dropboxPromise = performDropboxCatalogLoad(yearFilter, mode, media, loadKey);
  try { return await dropboxPromise; }
  catch (error) {
    dropboxLoadedKey = '';
    dropboxCatalog = null;
    throw error;
  } finally {
    dropboxPromise = null;
  }
}

async function previewUrl(t) {
  if (!t || t.source !== 'dropbox') throw new Error('La vista previa solo está disponible para el catálogo de Dropbox.');
  const p=String(t.path||'').trim().replace(/\\/g,'/');
  if (!p.toLowerCase().startsWith('/vipremixestools.com/audio/') || !/\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(p)) throw new Error('Archivo no permitido para vista previa.');
  const r=await fetch(CFG.SITE+'/.netlify/functions/dropbox-catalog',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'preview-link',path:p})
  });
  const j=await r.json().catch(()=>({}));
  if(!r.ok||!j.url)throw new Error(j.error||('Dropbox respondió '+r.status));
  return j.url;
}
ipcMain.handle('catalog:preview', async (_e,id) => {
  const key=String(id),t=key.startsWith('dbx:')?dropboxById.get(key):byId.get(key);
  if(!t)throw new Error('Canción no encontrada. Vuelve a cargar el catálogo.');
  const url=await previewUrl(t);
  return {url,title:t.title||t.label||'VIPREMIXESTOOLS',genre:t.genre||''};
});
ipcMain.handle('catalog:play', async (_e, id) => {
  if (!(await isMember())) throw new Error('Tu membresía no está activa.');
  const key = String(id);
  const t = key.startsWith('dbx:') ? dropboxById.get(key) : byId.get(key);
  if (!t) throw new Error('Canción no encontrada. Vuelve a cargar el catálogo.');
  const url = await downloadUrl(t, '');
  return { url, title: t.title || t.label || 'VIPREMIXESTOOLS', genre: t.genre || '' };
});
ipcMain.handle('catalog:years', async (_e, mode) => {
  const media = mode === 'video' ? 'video' : 'audio';
  const publishedYears = (await sharedDropboxYears(media))
    .filter(value => Number(value) >= 2023 && Number(value) <= 2030)
    .sort((a,b) => Number(b) - Number(a));
  // Mostrar también los años futuros para que queden disponibles al publicar contenido.
  const years = Array.from({ length: 8 }, (_, i) => String(2030 - i));
  return { years, collection: true, defaultYear: publishedYears[0] || '' };
});
ipcMain.handle('catalog:updates', async (_e, year) => {
  if (!(await isMember())) return { denied: true };
  const years = (await sharedDropboxYears('audio')).filter(value => Number(value) >= 2023 && Number(value) <= 2030).sort((a,b)=>Number(b)-Number(a));
  const selectedYear = String(year || years[0] || '');
  if (!selectedYear) return { years, months: [] };
  // Sesión independiente: consulta el índice compartido sin modificar el catálogo principal.
  const all = await sharedDropboxYear('audio', selectedYear);
  const months = Array.from({length:12}, (_,i) => {
    const month = i + 1;
    const items = all.filter(t => Number(t.month) === month);
    return { month, count: items.length, genres: [...new Set(items.map(t => t.genre).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'es')) };
  }).filter(x => x.count > 0);
  return { years, months };
});
ipcMain.handle('catalog:downloadMonthZip', async (_e, year, month) => {
  if (!(await isMember())) throw new Error('Tu membresía no está activa.');
  const selectedYear = String(year || '');
  const selectedMonth = Number(month);
  if (!/^20\d{2}$/.test(selectedYear) || Number(selectedYear) < 2023 || Number(selectedYear) > 2030 || !Number.isInteger(selectedMonth) || selectedMonth < 1 || selectedMonth > 12) throw new Error('Selecciona un año y un mes válidos entre 2023 y 2030.');
  // No usa ni reemplaza la selección/año que está abierto en el catálogo principal.
  const all = await sharedDropboxYear('audio', selectedYear);
  const list = all.filter(t => Number(t.month) === selectedMonth && !isVideo(t.ext));
  if (!list.length) throw new Error('No hay canciones publicadas para ese mes.');
  const files = [], used = new Set();
  const safe = value => String(value || 'Track').replace(/[\\\\/:*?"<>|\\r\\n]/g, '_').replace(/\\s+/g, ' ').trim().slice(0,140) || 'Track';
  let nextIndex = 0, completed = 0;
  async function downloadWorker() {
    while (true) {
      const i = nextIndex++;
      if (i >= list.length) return;
      const t=list[i], folder=safe(t.genre || 'Sin género');
      const ext=String(t.ext || 'mp3').toLowerCase().replace(/[^a-z0-9]/g,'') || 'mp3';
      const base=safe(t.title || 'Track'); let filename=base+'.'+ext, n=2;
      while(used.has((folder+'/'+filename).toLowerCase())) filename=base+' ('+(n++)+').'+ext;
      used.add((folder+'/'+filename).toLowerCase());
      const url=await downloadUrl(t, filename);
      const response=await fetch(url);
      if(!response.ok) throw new Error('Falló la descarga de '+filename+' ('+response.status+').');
      files[i]={name:folder+'/'+filename,data:Buffer.from(await response.arrayBuffer())};
      completed++;
      send('updates:progress',{year:selectedYear,month:selectedMonth,done:completed,total:list.length,name:filename});
    }
  }
  await Promise.all(Array.from({length:Math.min(6,list.length)},()=>downloadWorker()));
  const zip=makeZip(files);
  return {name:'VIPREMIXESTOOLS_UPDATES_'+selectedYear+'_'+String(selectedMonth).padStart(2,'0')+'.zip',data:zip.toString('base64'),count:files.length};
});
ipcMain.handle('catalog:search', async (_e, { q, offset, mode, type, genre, remixType, year, month, source, trendOnly }) => {
  const all = await loadDropboxCatalog(year, mode);
  const tokens = norm(q).split(/\s+/).filter(Boolean);
  let list = all.filter(t =>
    (mode === 'video' ? isVideo(t.ext) : mode === 'audio' ? !isVideo(t.ext) : true) &&
    (!type || editTypeOf(t) === norm(type)) &&
    (!genre || norm(t.genre) === norm(genre)) &&
    (!remixType || detectRemixTypes(t).includes(remixType)) &&
    (year === 'COLECCION' ? (Number(String(t.date || '').slice(0,4)) >= 2012 && Number(String(t.date || '').slice(0,4)) <= 2022) : (!year || String(t.date || '').slice(0,4) === String(year))) &&
    (!month || (String(month) === 'NONE' ? !Number(t.month) : Number(t.month) === Number(month))) &&
    (!trendOnly || (String(year) === '2026' && !isVideo(t.ext) && youtubeTrendIds.has(String(t.id).replace(/^dbx:/, '')))) &&
    tokens.every(k => t._s.includes(k))
  );
  // Los remixes más recientes aparecen primero; los que no tienen fecha quedan al final.
  list = list.map((track, index) => ({ track, index })).sort((a, b) => {
    const dateA = /^\d{4}-\d{2}-\d{2}$/.test(String(a.track.added || '')) ? String(a.track.added) : '';
    const dateB = /^\d{4}-\d{2}-\d{2}$/.test(String(b.track.added || '')) ? String(b.track.added) : '';
    if (dateA !== dateB) return dateB.localeCompare(dateA);
    return a.index - b.index;
  }).map(entry => entry.track);
  const genreModeRows = all.filter(t =>
    (mode === 'video' ? isVideo(t.ext) : mode === 'audio' ? !isVideo(t.ext) : true) &&
    (year === 'COLECCION' ? (Number(String(t.date || '').slice(0,4)) >= 2012 && Number(String(t.date || '').slice(0,4)) <= 2022) : (!year || String(t.date || '').slice(0,4) === String(year))) &&
    (!month || (String(month) === 'NONE' ? !Number(t.month) : Number(t.month) === Number(month)))
  );
  const genres = GENRES.slice();
  const remixTypes = REMIX_TYPES.filter(label => genreModeRows.some(t => detectRemixTypes(t).includes(label)));
  const off = Math.max(0, offset | 0);
  const out = { total: list.length, items: list.slice(off, off + 80).map(t => ({ id: t.id, label: t.title, sub: [t.genre, t.ext.toUpperCase(), 'Dropbox'].filter(Boolean).join(' · '), added: t.added || '', video: isVideo(t.ext), downloaded: fs.existsSync(targetFor(t)), trending: !isVideo(t.ext) && String(t.date || '').slice(0,4) === '2026' && youtubeTrendIds.has(String(t.id).replace(/^dbx:/, '')) })), offset: off, genres, remixTypes };
  return out;
});
ipcMain.on('dl:start', async (_e, id) => {
  try { if (String(id).startsWith('dbx:')) { if (!dropboxCatalog) await loadDropboxCatalog(); if (!(await isMember())) { send('auth:changed'); return; } enqueue(id); return; } if (!catalog) await loadCatalog(); if (!(await isMember())) { send('auth:changed'); return; } enqueue(id); }
  catch (e) { send('dl', { id, state: 'error', error: e.message }); }
});
ipcMain.on('file:drag', (e, id) => {
  // El catálogo principal viene de Dropbox: buscar primero en su índice local.
  // byId queda como compatibilidad para playlists antiguas de Supabase.
  const key = String(id);
  const t = dropboxById.get(key) || byId.get(key);
  if (!t) return;
  const p = targetFor(t);
  if (!fs.existsSync(p)) return;
  e.sender.startDrag({ file: p, icon: nativeImage.createFromPath(path.join(__dirname, 'assets', 'drag.png')) });
});
ipcMain.on('app:openFolder', () => shell.openPath(settings.downloadDir));
ipcMain.handle('app:chooseFolder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: settings.downloadDir });
  if (!r.canceled && r.filePaths[0]) { settings.downloadDir = r.filePaths[0]; saveSettings(); }
  return settings.downloadDir;
});
ipcMain.handle('app:toggleTop', () => { settings.alwaysOnTop = !win.isAlwaysOnTop(); win.setAlwaysOnTop(settings.alwaysOnTop, 'floating'); saveSettings(); return settings.alwaysOnTop; });
ipcMain.on('app:openSite', () => shell.openExternal(CFG.SITE));

// ---------- ventana ----------
function createWindow() {
  win = new BrowserWindow({
    width: 430, height: 932, minWidth: 390, minHeight: 700, title: 'VIPREMIXESTOOLS DJ', backgroundColor: '#0b1220',
    alwaysOnTop: settings.alwaysOnTop, autoHideMenuBar: true,
    ...(process.platform === 'win32' ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#0b1220', symbolColor: '#ffffff', height: 36 } } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true }
  });
  if (settings.alwaysOnTop) win.setAlwaysOnTop(true, 'floating');
  win.loadFile(path.join(__dirname, 'renderer.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('closed', () => { win = null; });
}

app.whenReady().then(() => {
  loadSettings();
  Menu.setApplicationMenu(null);
  sb = createClient(CFG.SUPABASE_URL, CFG.SUPABASE_KEY, { auth: { storage: makeStorage(), persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }, realtime: { transport: WebSocket } });
  createWindow();
  // Actualizaciones automáticas publicadas en GitHub Releases.
  if (app.isPackaged) {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('update-available', info => send('app:update', { state: 'available', version: info.version }));
    autoUpdater.on('update-downloaded', info => {
      send('app:update', { state: 'downloaded', version: info.version });
      if (Notification.isSupported()) new Notification({ title: 'VIPREMIXESTOOLS DJ', body: 'La versión ' + info.version + ' está lista. Se instalará al cerrar la aplicación.' }).show();
    });
    autoUpdater.on('error', error => console.error('[auto-updater]', error && error.message || error));
    const checkUpdates = () => autoUpdater.checkForUpdatesAndNotify().catch(error => console.error('[auto-updater]', error.message || error));
    setTimeout(checkUpdates, 8000);
    setInterval(checkUpdates, 6 * 60 * 60 * 1000);
  }
  // Revisa la membresía cada 10 min: si vence, la app se bloquea sola.
  setInterval(async () => { const m = await membership().catch(() => null); if (m && m.state !== lastState) { lastState = m.state; if (m.state !== 'member') catalog = null; send('auth:changed'); } }, 10 * 60 * 1000);
  globalShortcut.register('CommandOrControl+Shift+Space', () => { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); send('focus-search'); });
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
