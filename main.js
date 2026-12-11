// VIPREMIXESTOOLS DJ - app flotante SOLO PARA SOCIOS.
// Inicia sesión con la misma cuenta de la web, verifica la membresía en Supabase y deja buscar/descargar remixes.
const { app, BrowserWindow, ipcMain, shell, dialog, globalShortcut, nativeImage, safeStorage, Menu } = require('electron');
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
  if (t.source === 'dropbox') {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw new Error('Inicia sesión de nuevo.');
    const r = await fetch(CFG.SITE + '/.netlify/functions/dropbox-catalog', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token }, body: JSON.stringify({ action: 'link', path: t.path }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.url) throw new Error(j.error || ('Dropbox respondió ' + r.status));
    return j.url;
  }
  if (t.path.startsWith('b2/')) {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw new Error('Inicia sesión de nuevo.');
    const r = await fetch(CFG.SITE + '/.netlify/functions/audio', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token },
      body: JSON.stringify({ action: 'download', path: t.path, filename }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.url) throw new Error(j.error || ('Error ' + r.status));
    return j.url;
  }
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

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const dbxCacheDir = () => path.join(app.getPath('userData'), 'dropbox-catalog');
function readDropboxYear(media, year) {
  try {
    const file = path.join(dbxCacheDir(), media + '-' + year + '.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && Date.now() - saved.savedAt < 15 * 60 * 1000 && Array.isArray(saved.items)) return saved.items;
  } catch (_) {}
  return null;
}
function writeDropboxYear(media, year, items) {
  try {
    fs.mkdirSync(dbxCacheDir(), { recursive: true });
    fs.writeFileSync(path.join(dbxCacheDir(), media + '-' + year + '.json'), JSON.stringify({ savedAt: Date.now(), items }));
  } catch (_) {}
}
async function dropboxRequest(media, folder, cursor) {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) throw new Error('Inicia sesión de nuevo.');
  const params = new URLSearchParams({ media });
  if (cursor) params.set('cursor', cursor);
  else params.set('path', folder);
  let lastError;
  for (let attempt = 0; attempt < 6; attempt++) {
    await sleep(attempt ? Math.min(1200 * attempt, 6000) : 220);
    const r = await fetch(CFG.SITE + '/.netlify/functions/dropbox-catalog?' + params.toString(), {
      headers: { Authorization: 'Bearer ' + session.access_token }
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok) return j;
    lastError = new Error(j.error || ('Dropbox respondió ' + r.status));
    if (![429, 500, 502, 503, 504].includes(r.status)) throw lastError;
    const retry = Number(j.retry_after || r.headers.get('retry-after')) || 0;
    await sleep(Math.max(retry * 1000, Math.min(1500 * (attempt + 1), 9000)));
  }
  throw lastError || new Error('Dropbox no respondió después de varios intentos.');
}
async function scanDropboxYear(media, year, rootFolders) {
  const cached = readDropboxYear(media, year);
  // Descarta cachés antiguos que no guardaban el número de mes.
  if (cached && cached.every(x => Object.prototype.hasOwnProperty.call(x, 'month'))) return cached;
  const yearFolder = rootFolders.find(p => path.posix.basename(p).trim() === String(year));
  const queueFolders = [yearFolder || (media === 'video' ? '/vipremixestools.com/Video' : '/vipremixestools.com/Audio')];
  const visited = new Set(), found = new Map();
  while (queueFolders.length) {
    const folder = queueFolders.shift();
    if (!folder || visited.has(folder.toLowerCase())) continue;
    visited.add(folder.toLowerCase());
    let cursor = '';
    do {
      const pageData = await dropboxRequest(media, folder, cursor);
      for (const sub of pageData.folders || []) {
        const base = path.posix.basename(sub);
        const yearInPath = String(sub).match(/(?:^|\/)(20\d{2})(?:\/|$)/);
        if (!yearInPath || yearInPath[1] === String(year)) queueFolders.push(sub);
      }
      for (const x of pageData.items || []) {
        if (String(x.year) !== String(year)) continue;
        const item = {
          id: 'dbx:' + x.id, title: x.label || x.name, artist: '', genre: x.genre || '', month: Number(x.month) || 0,
          bpm: '', path: x.path, ext: x.ext, key: '', version: '', remix_type: '',
          edit_type: '', type: '', date: x.year || x.modified || '', source: 'dropbox',
          _s: norm([x.name, x.path, x.genre, x.year].join(' '))
        };
        found.set(String(item.id), item);
      }
      cursor = pageData.has_more ? pageData.cursor : '';
      if (cursor) await sleep(220);
    } while (cursor);
    if (visited.size % 25 === 0) send('catalog:progress', { media, year, folders: visited.size, count: found.size });
  }
  const items = [...found.values()];
  writeDropboxYear(media, year, items);
  return items;
}
async function performDropboxCatalogLoad(yearFilter, mode, media, loadKey) {
  const years = yearFilter ? [String(yearFilter)] : Array.from({ length: 13 }, (_, i) => String(2014 + i));
  const combined = [];
  // Primero consulta la raíz una sola vez para localizar las carpetas anuales.
  const root = media === 'video' ? '/vipremixestools.com/Video' : '/vipremixestools.com/Audio';
  const rootData = await dropboxRequest(media, root, '');
  const rootFolders = rootData.folders || [];
  let rootCursor = rootData.has_more ? rootData.cursor : '';
  while (rootCursor) {
    const next = await dropboxRequest(media, root, rootCursor);
    rootFolders.push(...(next.folders || []));
    rootCursor = next.has_more ? next.cursor : '';
  }
  for (const year of years) {
    if (Number(year) < 2014 || Number(year) > 2026) continue;
    const items = await scanDropboxYear(media, year, rootFolders);
    combined.push(...items);
    send('catalog:progress', { media, year, folders: 0, count: combined.length, complete: true });
  }
  dropboxCatalog = combined;
  dropboxById = new Map(combined.map(t => [String(t.id), t]));
  dropboxLoadedKey = loadKey;
  return combined;
}

async function loadDropboxCatalog(yearFilter = '', mode = 'audio') {
  const media = mode === 'video' ? 'video' : 'audio';
  const loadKey = media + ':' + (yearFilter || 'all');
  if (dropboxCatalog && dropboxLoadedKey === loadKey) return dropboxCatalog;
  if (dropboxPromise) {
    if (dropboxLoadedKey === 'loading:' + loadKey) return dropboxPromise;
    await dropboxPromise.catch(() => {});
    return loadDropboxCatalog(yearFilter, mode);
  }
  dropboxLoadedKey = 'loading:' + loadKey;
  dropboxPromise = performDropboxCatalogLoad(yearFilter, mode, media, loadKey);
  try { return await dropboxPromise; }
  finally { dropboxPromise = null; }
}

ipcMain.handle('catalog:play', async (_e, id) => {
  if (!(await isMember())) throw new Error('Tu membresía no está activa.');
  const key = String(id);
  const t = key.startsWith('dbx:') ? dropboxById.get(key) : byId.get(key);
  if (!t) throw new Error('Canción no encontrada. Vuelve a cargar el catálogo.');
  const url = await downloadUrl(t, '');
  return { url, title: t.title || t.label || 'VIPREMIXESTOOLS', genre: t.genre || '' };
});
ipcMain.handle('catalog:updates', async (_e, year) => {
  if (!(await isMember())) return { denied: true };
  const all = await loadDropboxCatalog('', 'audio');
  const selectedYear = String(year || '');
  const rows = all.filter(t => (!selectedYear || String(t.date || '').slice(0,4) === selectedYear) && Number(t.month) >= 1 && Number(t.month) <= 12);
  const years = [...new Set(all.filter(t => Number(t.month) >= 1 && Number(t.month) <= 12).map(t => String(t.date || '').slice(0,4)).filter(Boolean))].sort().reverse();
  const months = Array.from({length:12}, (_,i) => {
    const items = rows.filter(t => Number(t.month) === i + 1);
    return { month: i + 1, count: items.length, genres: [...new Set(items.map(t => t.genre).filter(Boolean))].sort() };
  }).filter(x => x.count);
  return { years, months };
});
ipcMain.handle('catalog:downloadMonthZip', async (_e, year, month) => {
  if (!(await isMember())) throw new Error('Tu membresía no está activa.');
  const all = await loadDropboxCatalog(String(year), 'audio');
  const list = all.filter(t => Number(t.month) === Number(month));
  if (!list.length) throw new Error('No hay canciones de Dropbox en ese mes.');
  const files = [], used = new Set();
  const safe = value => String(value || 'Track').replace(/[\\/:*?"<>|\\r\\n]/g, '_').replace(/\\s+/g, ' ').trim().slice(0,140) || 'Track';
  for (let i=0;i<list.length;i++) {
    const t=list[i], folder=safe(t.genre || 'Sin género');
    const ext=String(t.ext || 'mp3').toLowerCase().replace(/[^a-z0-9]/g,'') || 'mp3';
    const base=safe(t.title || 'Track'); let filename=base+'.'+ext, n=2;
    while(used.has((folder+'/'+filename).toLowerCase())) filename=base+' ('+(n++)+').'+ext;
    used.add((folder+'/'+filename).toLowerCase());
    send('updates:progress',{year,month,done:i+1,total:list.length,name:filename});
    const url=await downloadUrl(t, filename);
    const response=await fetch(url);
    if(!response.ok) throw new Error('Falló la descarga de '+filename+' ('+response.status+').');
    files.push({name:folder+'/'+filename,data:Buffer.from(await response.arrayBuffer())});
  }
  const zip=makeZip(files);
  return {name:'VIPREMIXESTOOLS_'+year+'_'+String(month).padStart(2,'0')+'.zip',data:zip.toString('base64'),count:files.length};
});
ipcMain.handle('catalog:search', async (_e, { q, offset, mode, type, genre, year, source }) => {
  if (!(await isMember())) return { denied: true };
  const all = source === 'dropbox' ? await loadDropboxCatalog(year, mode) : await loadCatalog();
  const tokens = norm(q).split(/\s+/).filter(Boolean);
  let list = all.filter(t =>
    (mode === 'video' ? isVideo(t.ext) : mode === 'audio' ? !isVideo(t.ext) : true) &&
    (!type || editTypeOf(t) === norm(type)) &&
    (!genre || norm(t.genre) === norm(genre)) &&
    (!year || String(t.date || '').slice(0,4) === String(year)) &&
    tokens.every(k => t._s.includes(k))
  );
  const genreModeRows = all.filter(t => (mode === 'video' ? isVideo(t.ext) : mode === 'audio' ? !isVideo(t.ext) : true) && (!year || String(t.date || '').slice(0,4) === String(year)));
  const genres = [...new Set(genreModeRows.map(t => String(t.genre || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const off = Math.max(0, offset | 0);
  const out = { total: list.length, items: list.slice(off, off + 80).map(t => source === 'dropbox' ? ({ id: t.id, label: t.title, sub: [t.genre, t.ext.toUpperCase(), 'Dropbox'].filter(Boolean).join(' · '), video: isVideo(t.ext), downloaded: fs.existsSync(targetFor(t)) }) : toItem(t)), offset: off, genres };
  return out;
});
ipcMain.on('dl:start', async (_e, id) => {
  try { if (String(id).startsWith('dbx:')) { if (!dropboxCatalog) await loadDropboxCatalog(); if (!(await isMember())) { send('auth:changed'); return; } enqueue(id); return; } if (!catalog) await loadCatalog(); if (!(await isMember())) { send('auth:changed'); return; } enqueue(id); }
  catch (e) { send('dl', { id, state: 'error', error: e.message }); }
});
ipcMain.on('file:drag', (e, id) => {
  const t = byId.get(String(id)); if (!t) return;
  const p = targetFor(t); if (!fs.existsSync(p)) return;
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
  // Revisa la membresía cada 10 min: si vence, la app se bloquea sola.
  setInterval(async () => { const m = await membership().catch(() => null); if (m && m.state !== lastState) { lastState = m.state; if (m.state !== 'member') catalog = null; send('auth:changed'); } }, 10 * 60 * 1000);
  globalShortcut.register('CommandOrControl+Shift+Space', () => { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); send('focus-search'); });
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
