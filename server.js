#!/usr/bin/env node
// Family TV: a home-only video library. A parent picks YouTube videos and folders on this Mac; the family
// page shows only those, with no ads, Shorts, comments or recommendations.
//
//   node server.js [--port 5230] [--host 127.0.0.1] [--data data] [--media media] [--videos videos] [--lan-port 15230]
//
// It listens on this Mac only. Home Toolbox passes home-network devices through to it (see tools.json there).
// Family pages need no sign-in. Everything under /api/admin needs the parent PIN (or, for the command line
// on this Mac, the token in data/runtime.json).

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYouTube, parseRange, isHomeAddress, hostAllowed, titleFromFile, friendlyYtError } from './lib/util.js';
import { findTvs, playYouTube, playFile, control as tvControl, CastError, homeV4 } from './lib/cast.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const PORT = Number(opt('port', process.env.FAMILYTV_PORT || 5230));
const HOST = opt('host', '127.0.0.1');
const DATA = path.resolve(opt('data', process.env.FAMILYTV_DATA || path.join(ROOT, 'data')));
const MEDIA = path.resolve(opt('media', process.env.FAMILYTV_MEDIA || path.join(ROOT, 'media')));
const VIDEOS = path.resolve(opt('videos', process.env.FAMILYTV_VIDEOS || path.join(ROOT, 'videos')));
const PUBLIC = path.join(ROOT, 'public');
const TRUSTED_HOSTS = (process.env.FAMILYTV_TRUSTED_HOSTS || '').split(',');
// The port home devices reach this server on (Home Toolbox's bridge). A TV needs it to fetch a saved video.
const LAN_PORT = Number(opt('lan-port', process.env.FAMILYTV_LAN_PORT || 0)) || (HOST === '127.0.0.1' ? 0 : PORT);
const CAST_ON = process.env.FAMILYTV_CAST !== 'off';

const YT_DIR = path.join(MEDIA, 'yt');
const THUMBS = path.join(MEDIA, 'thumbs');
const CONVERTED = path.join(MEDIA, 'converted');
const SETTINGS_FILE = path.join(DATA, 'settings.json');
const LIB_FILE = path.join(DATA, 'library.json');
const RUNTIME_FILE = path.join(DATA, 'runtime.json');
const HISTORY_FILE = path.join(DATA, 'history.json');
for (const dir of [DATA, MEDIA, YT_DIR, THUMBS, CONVERTED, VIDEOS]) fs.mkdirSync(dir, { recursive: true });

const VENV_BIN = path.join(ROOT, '.venv', 'bin');
const YTDLP = fs.existsSync(path.join(VENV_BIN, 'yt-dlp')) ? path.join(VENV_BIN, 'yt-dlp') : 'yt-dlp';
// yt-dlp needs ffmpeg (to join picture and sound) and deno (for YouTube's player script) on its PATH.
const TOOL_ENV = { ...process.env, PATH: ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.deno', 'bin'), process.env.PATH].filter(Boolean).join(':') };

const QUALITIES = [480, 720, 1080, 2160];
const COOKIE_BROWSERS = new Set(['chrome', 'safari', 'firefox', 'brave', 'edge']);
const PLAYABLE = new Set(['.mp4', '.m4v', '.mov', '.webm']);
const CONVERTIBLE = new Set(['.mkv', '.avi', '.wmv', '.flv', '.ts', '.mts', '.m2ts', '.mpg', '.mpeg', '.3gp', '.ogv', '.divx']);
const MEDIA_TYPES = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};
const MAX_BODY = 256 * 1024;
const PLAYLIST_LIMIT = 300;
const SESSION_DAYS = 30;

const log = (...parts) => console.log(new Date().toISOString().slice(0, 19).replace('T', ' '), ...parts);

// ---------- saved state ----------

function readJson(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return fallback; }
  try { return JSON.parse(text); } catch {
    // Never start from empty over a file that exists but can't be read: keep it aside for the parent to recover.
    const aside = file.replace(/\.json$/, `.broken-${Date.now()}.json`);
    fs.renameSync(file, aside);
    log(`could not read ${path.basename(file)}; kept it as ${path.basename(aside)}`);
    return fallback;
  }
}
function writeJson(file, value, mode) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1), mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}

const settings = {
  name: 'Family TV', quality: 1080, defaultMode: 'copy', autoplayNext: false, openSearch: false, autoPull: false, lockPin: false, folders: [], cookiesFrom: '', pin: null,
  ...readJson(SETTINGS_FILE, {}),
};
const saveSettings = () => writeJson(SETTINGS_FILE, settings, 0o600);

// skipped: YouTube videos a parent removed, so "Get latest" never brings them back.
// hiddenChannels: channels whose videos a parent keeps off the family page, wherever they sit.
const lib = { shelves: [], items: [], skipped: [], hiddenChannels: [], ...readJson(LIB_FILE, {}) };
if (fs.existsSync(LIB_FILE)) fs.copyFileSync(LIB_FILE, path.join(DATA, 'library.last-start.json'));
let saveTimer = null;
function saveLib() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; writeJson(LIB_FILE, lib); }, 150);
}
function flushLib() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  writeJson(LIB_FILE, lib);
}

const byId = id => lib.items.find(i => i.id === id);
const progress = new Map();   // item id -> 0..100 while it is being saved or converted (not written to disk)
const newId = prefix => `${prefix}-${crypto.randomBytes(5).toString('hex')}`;

function shelfByName(name) {
  const n = String(name).trim().toLowerCase();
  return lib.shelves.find(s => s.name.toLowerCase() === n);
}
function ensureShelf(name) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Videos';
  let shelf = shelfByName(clean);
  if (!shelf) { shelf = { id: newId('s'), name: clean }; lib.shelves.push(shelf); saveLib(); }
  return shelf;
}

// ---------- running other programs ----------

const children = new Map();   // item id -> the yt-dlp / ffmpeg process working on it

/** Runs a program without a shell. Never rejects: resolves { code, out, err }. */
function run(cmd, argv, { onLine, key, timeout } = {}) {
  return new Promise(resolve => {
    let child;
    try { child = spawn(cmd, argv, { env: TOOL_ENV, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { return resolve({ code: -1, out: '', err: String(e.message) }); }
    if (key) children.set(key, child);
    let out = '';
    let err = '';
    let buf = '';
    const timer = timeout ? setTimeout(() => child.kill('SIGKILL'), timeout) : null;
    const done = result => { clearTimeout(timer); if (key && children.get(key) === child) children.delete(key); resolve(result); };
    child.stdout.on('data', chunk => {
      const s = chunk.toString();
      if (!onLine) { if (out.length < 32e6) out += s; return; }
      buf += s;
      let i;
      while ((i = buf.search(/[\r\n]/)) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line) onLine(line); }
    });
    child.stderr.on('data', chunk => { if (err.length < 200000) err += chunk.toString(); });
    child.on('error', e => done({ code: -1, out, err: `${err}\n${e.message}` }));
    child.on('close', code => done({ code: code ?? -1, out, err }));
  });
}

/** Runs jobs a few at a time, in the order they were added. */
class Lane {
  constructor(width) { this.width = width; this.running = 0; this.waiting = []; }
  push(job) { this.waiting.push(job); this.pump(); }
  pump() {
    while (this.running < this.width && this.waiting.length) {
      const job = this.waiting.shift();
      this.running++;
      Promise.resolve().then(job).catch(e => log('job failed:', e.message)).finally(() => { this.running--; this.pump(); });
    }
  }
  get busy() { return this.running > 0 || this.waiting.length > 0; }
}
const lookups = new Lane(2);   // quick: titles, playlists, thumbnails
const heavy = new Lane(1);     // slow: saving a video, converting a file

const tools = { ytDlp: '', updating: false, updateMessage: '' };
async function readDownloaderVersion() {
  const r = await run(YTDLP, ['--version'], { timeout: 20000 });
  tools.ytDlp = r.code === 0 ? r.out.trim() : '';
}

// ---------- YouTube ----------

const watchUrl = ytId => `https://www.youtube.com/watch?v=${ytId}`;
const thumbFile = id => path.join(THUMBS, `${id}.jpg`);
const META = '%(.{id,title,channel,channel_id,uploader,duration,live_status,playable_in_embed})j';
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;

function ytArgs(extra) {
  const base = ['--ignore-config', '--no-warnings', '--color', 'never'];
  if (COOKIE_BROWSERS.has(settings.cookiesFrom)) base.push('--cookies-from-browser', settings.cookiesFrom);
  return base.concat(extra);
}

async function saveYtThumb(item) {
  for (const name of ['maxresdefault', 'hq720', 'mqdefault', 'hqdefault']) {
    try {
      const r = await fetch(`https://i.ytimg.com/vi/${item.ytId}/${name}.jpg`, { signal: AbortSignal.timeout(10000) });
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 2500) continue;                // YouTube's grey "no thumbnail" picture
      await fsp.writeFile(thumbFile(item.id), buf);
      item.thumbV = Date.now();
      return true;
    } catch { /* try the next size */ }
  }
  return false;
}

function fail(item, step, message) {
  item.status = 'failed';
  item.failedStep = step;
  item.error = message;
  progress.delete(item.id);
  saveLib();
  log(`failed (${step}) ${item.id}: ${message}`);
}

/** Adds one video as "looking up" and queues the lookup. Returns false when it is already in the library. */
function addVideo(ytId, shelfId, mode, known = {}, { front = false } = {}) {
  const id = `y-${ytId}`;
  if (byId(id)) return false;
  const item = {
    id, kind: 'youtube', ytId, title: known.title || 'Looking up…', channel: known.channel || '', duration: known.duration || 0,
    ...(CHANNEL_ID.test(known.channelId || '') ? { channelId: known.channelId } : {}),
    shelf: shelfId, mode, hidden: false, status: 'resolving', addedAt: Date.now(),
  };
  if (front) lib.items.unshift(item); else lib.items.push(item);       // front: first on its shelf
  if (lib.skipped.includes(ytId)) lib.skipped = lib.skipped.filter(x => x !== ytId);   // wanted again after all
  saveLib();
  // A playlist already told us the title and length, so its videos only need a thumbnail, not a lookup each.
  const light = !!(known.title && known.duration);
  lookups.push(() => resolveVideo(id, light));
  return true;
}

async function resolveVideo(id, light = false) {
  const item = byId(id);
  if (!item || item.status !== 'resolving') return;
  if (!light) {
    const r = await run(YTDLP, ytArgs(['--no-playlist', '--skip-download', '--print', META, '--', watchUrl(item.ytId)]), { timeout: 120000 });
    if (byId(id) !== item) return;                   // removed while we were asking
    let info = null;
    try { info = JSON.parse(r.out.trim().split('\n').pop()); } catch { /* handled below */ }
    if (r.code !== 0 || !info) return fail(item, 'resolve', friendlyYtError(r.err));
    if (info.live_status === 'is_live' || info.live_status === 'is_upcoming') return fail(item, 'resolve', 'This is a live stream. Add it after it has finished.');
    if (!item.renamed) item.title = String(info.title || item.title).slice(0, 200);
    item.channel = String(info.channel || info.uploader || '').slice(0, 100);
    item.duration = Math.round(Number(info.duration) || 0);
    if (CHANNEL_ID.test(info.channel_id || '')) item.channelId = info.channel_id;
    item.embeddable = info.playable_in_embed !== false;
  }
  await saveYtThumb(item);
  if (byId(id) !== item) return;
  delete item.error;
  delete item.failedStep;
  if (item.mode === 'copy') { item.status = 'queued'; heavy.push(() => download(id)); } else item.status = 'ready';
  saveLib();
}

async function expandPlaylist(listId, shelfId, mode) {
  const url = `https://www.youtube.com/playlist?list=${listId}`;
  const r = await run(YTDLP, ytArgs(['--flat-playlist', '--playlist-end', String(PLAYLIST_LIMIT), '--print', META, '--', url]), { timeout: 180000 });
  const note = { at: Date.now(), listId, added: 0, error: '' };
  if (r.code !== 0 && !r.out.trim()) note.error = friendlyYtError(r.err);
  for (const line of r.out.split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || !/^[A-Za-z0-9_-]{11}$/.test(e.id || '')) continue;
    if (/^\[(private|deleted) video\]$/i.test(e.title || '')) continue;
    if (e.live_status === 'is_live' || e.live_status === 'is_upcoming') continue;
    if (addVideo(e.id, shelfId, mode, { title: String(e.title || '').slice(0, 200), channel: String(e.channel || e.uploader || '').slice(0, 100), channelId: e.channel_id, duration: Math.round(Number(e.duration) || 0) })) note.added++;
  }
  notices.unshift(note);
  notices.length = Math.min(notices.length, 5);
  log(`playlist ${listId}: added ${note.added}${note.error ? ` (${note.error})` : ''}`);
}
const notices = [];   // what happened to recently pasted playlists, shown on the grown-ups page

// ---------- watch history ----------
// What was played, newest first, for the whole house: every device adds to it and every device can read it.
// Only a parent can clear it. Kept on this Mac in data/history.json.

let watched = readJson(HISTORY_FILE, []);
if (!Array.isArray(watched)) watched = [];
const DEVICES = new Set(['iPad', 'iPhone', 'Android phone', 'Android tablet', 'Mac', 'Windows PC', 'Chromebook', 'Computer', 'TV']);
let historyTimer = null;
function saveHistory() {
  if (historyTimer) return;
  historyTimer = setTimeout(() => { historyTimer = null; writeJson(HISTORY_FILE, watched); }, 300);
}
const tidy = (value, max) => String(value || '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function noteWatched(req, body) {
  const id = String(body.id || '');
  const item = byId(id);
  let entry;
  if (item && (visible(item) || isParent(req))) entry = { id, title: item.title, channel: item.channel || '', duration: item.duration || 0 };
  else if (/^y-[A-Za-z0-9_-]{11}$/.test(id) && (isParent(req) || settings.openSearch)) {
    // Played straight from a YouTube search without adding it: the page tells us what it was.
    entry = { id, title: tidy(body.title, 200) || 'A YouTube video', channel: tidy(body.channel, 100), duration: Math.max(0, Math.min(172800, Math.round(Number(body.duration) || 0))) };
  } else return false;
  entry.at = Date.now();
  entry.device = DEVICES.has(body.device) ? body.device : '';
  // The same video again on the same device within a few hours moves to the top instead of repeating.
  watched = watched.filter(w => !(w.id === id && w.device === entry.device && entry.at - w.at < 6 * 3600e3));
  watched.unshift(entry);
  watched.length = Math.min(watched.length, 1000);
  saveHistory();
  return true;
}

function historyView() {
  return watched.slice(0, 300).map(w => {
    const item = byId(w.id);
    const ours = !!item && visible(item);
    const ytId = /^y-[A-Za-z0-9_-]{11}$/.test(w.id) ? w.id.slice(2) : '';
    return {
      id: w.id, at: w.at, device: w.device, duration: w.duration, ours,
      hidden: item ? !!hiddenBy(item) : !!ytId && hiddenOutside(ytId, '', w.channel),
      title: ours ? item.title : w.title, channel: ours ? item.channel || '' : w.channel,
      ...(ytId ? { ytId } : {}),
      thumb: ours || !ytId ? `/thumb/${w.id}?v=${(item && item.thumbV) || 0}` : `https://i.ytimg.com/vi/${ytId}/mqdefault.jpg`,
    };
  });
}

// ---------- following channels ----------
// A shelf can follow YouTube channels. "Get latest" then adds, for each followed channel, the newest videos that
// are not in the library yet (a few per press), first on the shelf. Removed videos are remembered and stay away.

const PULL_EACH = 5;      // how many new videos one press takes from one channel
let pulling = false;
let lastPull = null;

/** The channels that the YouTube videos on a shelf come from, most videos first. */
function channelsOn(shelfId) {
  const seen = new Map();
  for (const i of lib.items) {
    if (i.shelf !== shelfId || i.kind !== 'youtube' || !i.channelId) continue;
    const c = seen.get(i.channelId) || { id: i.channelId, name: i.channel || 'A channel', count: 0 };
    c.count++;
    seen.set(i.channelId, c);
  }
  return [...seen.values()].sort((a, b) => b.count - a.count);
}

async function pullChannel(shelf, follow, report, onlyNew) {
  const r = await run(YTDLP, ytArgs(['--flat-playlist', '--playlist-end', '60', '--print', FOUND, '--', `https://www.youtube.com/channel/${follow.id}/videos`]), { timeout: 120000 });
  if (r.code !== 0 && !r.out.trim()) { report.problems.push(`${follow.name}: ${friendlyYtError(r.err)}`); return; }
  const fresh = [];
  for (const line of r.out.split('\n')) {                 // the channel's videos, newest first
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || !/^[A-Za-z0-9_-]{11}$/.test(e.id || '')) continue;
    const duration = Math.round(Number(e.duration) || 0);
    if (duration <= 60 || /\/shorts\//.test(e.url || '')) continue;
    if (e.live_status === 'is_live' || e.live_status === 'is_upcoming') continue;
    if (byId(`y-${e.id}`) || lib.skipped.includes(e.id)) {
      if (onlyNew) break;          // the hourly check stops at the first video it already knows
      continue;                    // the button keeps going, so each press reaches further back
    }
    fresh.push({ id: e.id, title: String(e.title || '').slice(0, 200), duration });
    if (fresh.length >= PULL_EACH) break;
  }
  if (!lib.shelves.includes(shelf)) return;                // the shelf was deleted while we asked
  let added = 0;
  for (const v of fresh.reverse()) {                       // oldest first, so the newest ends up on top
    if (addVideo(v.id, shelf.id, settings.defaultMode, { title: v.title, channel: follow.name, channelId: follow.id, duration: v.duration }, { front: true })) added++;
  }
  report.added += added;
  if (added) report.shelves.push({ name: shelf.name, channel: follow.name, added });
}

async function pullLatest(onlyShelf, { onlyNew = false } = {}) {
  if (pulling) refuse(409, 'Already looking for new videos. Give it a moment.');
  pulling = true;
  const report = { at: Date.now(), auto: onlyNew, channels: 0, added: 0, shelves: [], problems: [] };
  try {
    const jobs = [];
    for (const shelf of lib.shelves) {
      if (onlyShelf && shelf.id !== onlyShelf) continue;
      for (const follow of shelf.follows || []) jobs.push([shelf, follow]);
    }
    report.channels = jobs.length;
    let next = 0;
    const worker = async () => { while (next < jobs.length) { const [shelf, follow] = jobs[next++]; await pullChannel(shelf, follow, report, onlyNew); } };
    await Promise.all([worker(), worker()]);                // two channels at a time
  } finally { pulling = false; }
  lastPull = report;
  log(`get latest: ${report.channels} channels, ${report.added} new videos${report.problems.length ? `, ${report.problems.length} problems` : ''}`);
  return report;
}

// The hourly check ("Get new uploads by itself"): only what each channel has uploaded since the newest video we know.
function hourlyCheck() {
  if (!settings.autoPull || pulling) return;
  lib.lastAutoPull = Date.now();
  pullLatest(null, { onlyNew: true }).then(saveLib, e => log('hourly check failed:', e.message));
}

// Videos added before channels were recorded: ask YouTube once which channel each belongs to.
function backfillChannels() {
  for (const item of lib.items) {
    if (item.kind !== 'youtube' || item.channelId || item.channelAsked || item.status === 'resolving') continue;
    lookups.push(async () => {
      if (byId(item.id) !== item || item.channelId) return;
      const r = await run(YTDLP, ytArgs(['--no-playlist', '--skip-download', '--print', '%(channel_id)s', '--', watchUrl(item.ytId)]), { timeout: 120000 });
      const id = r.out.trim().split('\n').pop() || '';
      if (CHANNEL_ID.test(id)) item.channelId = id; else item.channelAsked = true;
      saveLib();
    });
  }
}

// ---------- searching YouTube ----------
// Only for a grown-up who has unlocked this device (or for everyone, if the parent turned that on in Settings).
// Shorts and live streams are left out of the results.

const FOUND = '%(.{id,title,channel,channel_id,uploader,duration,live_status,url})j';
const searches = new Map();   // what was asked -> { at, results }, kept ten minutes
let searching = 0;

async function searchYouTube(query) {
  const key = query.toLowerCase();
  const kept = searches.get(key);
  if (kept && Date.now() - kept.at < 10 * 60000) return kept.results;
  // A pasted link shows that video or playlist; anything else is a search.
  const ref = /youtu\.be|youtube\.com|youtube-nocookie\.com/i.test(query) ? parseYouTube(query) : null;
  const argv = ref && ref.kind === 'video' ? ['--no-playlist', '--skip-download', '--print', FOUND, '--', watchUrl(ref.id)]
    : ref && ref.kind === 'playlist' ? ['--flat-playlist', '--playlist-end', '60', '--print', FOUND, '--', `https://www.youtube.com/playlist?list=${ref.id}`]
    : ['--flat-playlist', '--print', FOUND, '--', `ytsearch30:${query}`];
  if (searching >= 3) refuse(429, 'Still working on the last search. Try again in a moment.');
  searching++;
  let r;
  try { r = await run(YTDLP, ytArgs(argv), { timeout: 60000 }); } finally { searching--; }
  const results = [];
  for (const line of r.out.split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || !/^[A-Za-z0-9_-]{11}$/.test(e.id || '')) continue;
    const duration = Math.round(Number(e.duration) || 0);
    if (duration <= 60 || /\/shorts\//.test(e.url || '')) continue;                    // Shorts
    if (e.live_status === 'is_live' || e.live_status === 'is_upcoming') continue;
    if (/^\[(private|deleted) video\]$/i.test(e.title || '')) continue;
    results.push({ ytId: e.id, title: String(e.title || '').slice(0, 200), channel: String(e.channel || e.uploader || '').slice(0, 100), channelId: CHANNEL_ID.test(e.channel_id || '') ? e.channel_id : '', duration });
  }
  if (!results.length && r.code !== 0) refuse(502, friendlyYtError(r.err));
  searches.set(key, { at: Date.now(), results });
  if (searches.size > 60) searches.delete(searches.keys().next().value);
  return results;
}

async function removeYtFiles(ytId) {
  for (const name of await fsp.readdir(YT_DIR).catch(() => [])) {
    if (name.startsWith(`${ytId}.`)) await fsp.rm(path.join(YT_DIR, name), { force: true });
  }
}

async function download(id) {
  const item = byId(id);
  if (!item || item.status !== 'queued' || item.kind !== 'youtube') return;
  item.status = 'downloading';
  progress.set(id, 0);
  saveLib();
  const h = QUALITIES.includes(settings.quality) ? settings.quality : 1080;
  let part = 0;        // picture first, then sound: two downloads, shown as one bar
  let last = 0;
  const r = await run(YTDLP, ytArgs([
    '--no-playlist', '--newline', '--progress', '--progress-template', 'download:FTV|%(progress._percent_str)s',
    '-f', `bv*[height<=${h}]+ba/b[height<=${h}]/bv*+ba/b`,
    '-S', 'vcodec:h264,res,acodec:m4a',           // H.264 + AAC plays on every iPad, phone and laptop
    '--merge-output-format', 'mp4', '--remux-video', 'mp4',
    '--ppa', 'Merger:-movflags +faststart', '--ppa', 'VideoRemuxer:-movflags +faststart',
    '--no-mtime', '-o', path.join(YT_DIR, `${item.ytId}.%(ext)s`), '--', watchUrl(item.ytId),
  ]), {
    key: id,
    onLine: line => {
      const m = /^FTV\|\s*([\d.]+)%/.exec(line);
      if (!m) return;
      const pct = Number(m[1]);
      if (pct < last - 20) part++;
      last = pct;
      progress.set(id, Math.min(99, Math.round(part === 0 ? pct * 0.9 : 90 + pct * 0.09)));
    },
  });
  progress.delete(id);
  if (byId(id) !== item) return removeYtFiles(item.ytId);          // removed while it was saving
  if (item.mode !== 'copy') { await removeYtFiles(item.ytId); return; }   // switched to streaming meanwhile
  const file = path.join(YT_DIR, `${item.ytId}.mp4`);
  const st = await fsp.stat(file).catch(() => null);
  if (r.code !== 0 || !st) return fail(item, 'download', friendlyYtError(r.err));
  item.file = `yt/${item.ytId}.mp4`;
  item.size = st.size;
  if (!item.duration) item.duration = Math.round((await probe(file))?.duration || 0);
  if (!fs.existsSync(thumbFile(id))) await saveYtThumb(item);
  item.status = 'ready';
  delete item.error;
  delete item.failedStep;
  saveLib();
  log(`saved ${id} "${item.title}" (${Math.round(st.size / 1e6)} MB)`);
}

async function updateDownloader() {
  if (!fs.existsSync(path.join(VENV_BIN, 'python'))) {
    tools.updateMessage = 'This copy uses the system yt-dlp. Run ./setup.sh in the Family TV folder to give it its own.';
    return;
  }
  tools.updating = true;
  tools.updateMessage = '';
  const before = tools.ytDlp;
  const r = await run(path.join(VENV_BIN, 'python'), ['-m', 'pip', 'install', '--quiet', '--upgrade', '--disable-pip-version-check', 'yt-dlp[default]'], { timeout: 300000 });
  await readDownloaderVersion();
  tools.updating = false;
  tools.updateMessage = r.code !== 0 ? 'The update did not work. Check the internet connection.'
    : tools.ytDlp === before ? 'Already the newest version.' : `Updated to ${tools.ytDlp}.`;
  log(`downloader update: ${tools.updateMessage}`);
}

// ---------- videos on this Mac ----------

async function probe(file) {
  const r = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { timeout: 60000 });
  if (r.code !== 0) return null;
  try {
    const j = JSON.parse(r.out);
    const v = (j.streams || []).find(s => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
    const a = (j.streams || []).find(s => s.codec_type === 'audio');
    if (!v) return null;
    return { duration: Number(j.format?.duration) || 0, vcodec: v.codec_name || '', pix: v.pix_fmt || '', acodec: a ? a.codec_name : '' };
  } catch { return null; }
}

function playsInBrowsers(file, p) {
  const ext = path.extname(file).toLowerCase();
  if (!PLAYABLE.has(ext)) return false;
  const videoOk = ext === '.webm' ? ['vp8', 'vp9', 'av1'].includes(p.vcodec) : ['h264', 'hevc'].includes(p.vcodec);
  const audioOk = !p.acodec || ['aac', 'mp3', 'opus', 'vorbis', 'alac'].includes(p.acodec);
  return videoOk && audioOk;
}

async function makeThumb(file, id, duration) {
  const at = Math.max(0, Math.min(duration * 0.12, 90));
  const r = await run('ffmpeg', ['-nostdin', '-y', '-ss', at.toFixed(2), '-i', file, '-frames:v', '1', '-vf', "scale='min(960,iw)':-2", '-q:v', '5', '-loglevel', 'error', thumbFile(id)], { timeout: 60000 });
  return r.code === 0;
}

const localId = file => `l-${crypto.createHash('sha1').update(file).digest('hex').slice(0, 16)}`;
const localRoots = () => [VIDEOS, ...settings.folders.filter(f => f !== VIDEOS)];
const folderProblems = new Map();   // folder -> why it couldn't be read

async function* walk(dir, depth = 0) {
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { if (depth === 0) throw e; return; }
  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < 5 && !/\.(app|photoslibrary|fcpbundle|imovielibrary)$/i.test(e.name)) yield* walk(full, depth + 1);
    } else if (e.isFile()) {
      const ext = path.extname(e.name).toLowerCase();
      if (PLAYABLE.has(ext) || CONVERTIBLE.has(ext)) yield full;
    }
  }
}

function shelfForLocal(root, file) {
  const parts = path.relative(root, file).split(path.sep);
  return ensureShelf(parts.length > 1 ? parts[0] : root === VIDEOS ? 'Our videos' : path.basename(root)).id;
}

let scanning = false;
let scanAgain = false;
async function scanLocal() {
  if (scanning) { scanAgain = true; return; }
  scanning = true;
  try {
    const roots = localRoots();
    const seen = new Set();
    const unreadable = new Set();
    for (const root of roots) {
      try {
        for await (const file of walk(root)) {
          const id = localId(file);
          seen.add(id);
          const st = await fsp.stat(file).catch(() => null);
          if (!st || Date.now() - st.mtimeMs < 8000) continue;        // still being copied in: next scan
          const mtime = Math.floor(st.mtimeMs);
          let item = byId(id);
          if (item && item.size === st.size && item.mtime === mtime) {
            if (item.status === 'missing') { item.status = item.wasStatus || 'ready'; delete item.wasStatus; saveLib(); }
            continue;
          }
          const p = await probe(file);
          if (!p) continue;                                            // not a video ffmpeg can read
          if (item && item.converted) { await fsp.rm(path.join(MEDIA, item.converted), { force: true }); delete item.converted; }
          if (!item) {
            item = { id, kind: 'local', path: file, root, title: titleFromFile(file), shelf: shelfForLocal(root, file), hidden: false, addedAt: Date.now() };
            lib.items.push(item);
          }
          Object.assign(item, { size: st.size, mtime, duration: Math.round(p.duration), vcodec: p.vcodec, acodec: p.acodec, pix: p.pix });
          item.status = playsInBrowsers(file, p) ? 'ready' : 'needs-convert';
          delete item.error;
          if (await makeThumb(file, id, p.duration)) item.thumbV = Date.now();
          saveLib();
        }
        folderProblems.delete(root);
      } catch (e) {
        unreadable.add(root);
        folderProblems.set(root, e.code === 'ENOENT' ? 'Not found. If it is on an external disk, plug the disk in.'
          : e.code === 'EPERM' || e.code === 'EACCES' ? 'macOS blocked access. Allow "node" under System Settings → Privacy & Security → Files and Folders (or Full Disk Access), then scan again.'
          : `Could not be read (${e.code || e.message}).`);
      }
    }
    for (const item of lib.items.filter(i => i.kind === 'local' && !seen.has(i.id))) {
      if (roots.includes(item.root) && unreadable.has(item.root)) {
        // The folder is away (an unplugged disk): keep the title, shelf and order for when it comes back.
        if (item.status !== 'missing') { item.wasStatus = item.status; item.status = 'missing'; saveLib(); }
        continue;
      }
      if (children.has(item.id)) children.get(item.id).kill('SIGTERM');
      await fsp.rm(thumbFile(item.id), { force: true });
      if (item.converted) await fsp.rm(path.join(MEDIA, item.converted), { force: true });
      lib.items.splice(lib.items.indexOf(item), 1);
      saveLib();
    }
  } finally {
    scanning = false;
    if (scanAgain) { scanAgain = false; scanLocal(); }
  }
}

async function convert(id) {
  const item = byId(id);
  if (!item || item.status !== 'queued' || item.kind !== 'local') return;
  item.status = 'converting';
  progress.set(id, 0);
  saveLib();
  const rel = `converted/${id}.mp4`;
  const tmp = path.join(CONVERTED, `${id}.part.mp4`);
  const videoCopy = item.vcodec === 'h264' && item.pix === 'yuv420p';
  const audioCopy = ['aac', 'mp3'].includes(item.acodec);
  const total = Math.max(1, item.duration || 1);
  const r = await run('ffmpeg', [
    '-nostdin', '-y', '-i', item.path, '-map', '0:v:0', '-map', '0:a:0?',
    '-c:v', ...(videoCopy ? ['copy'] : ['libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-vf', "scale='min(1920,iw)':-2"]),
    '-c:a', ...(audioCopy ? ['copy'] : ['aac', '-b:a', '160k', '-ac', '2']),
    '-sn', '-dn', '-map_metadata', '-1', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', '-loglevel', 'error', tmp,
  ], {
    key: id,
    onLine: line => {
      const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
      if (m) progress.set(id, Math.min(99, Math.round(Number(m[1]) / 1e6 / total * 100)));
    },
  });
  progress.delete(id);
  if (byId(id) !== item) return fsp.rm(tmp, { force: true });
  if (r.code !== 0) {
    await fsp.rm(tmp, { force: true });
    return fail(item, 'convert', (r.err.trim().split('\n').pop() || 'ffmpeg could not convert this file.').slice(0, 180));
  }
  await fsp.rename(tmp, path.join(MEDIA, rel));
  item.converted = rel;
  item.status = 'ready';
  delete item.error;
  delete item.failedStep;
  saveLib();
  log(`converted ${id} "${item.title}"`);
}

// ---------- playing on a TV ----------
// The Mac finds the TVs at home and tells one what to play (lib/cast.js), so a phone or tablet only has to ask.
// A device can send to a TV exactly what it could play itself.

let tvs = [];                 // TVs seen lately: { id, name, model, host, ..., seen }
let tvsAt = 0;
let tvScan = null;
let tvsBlocked = '';          // set when macOS won't let this program look at the home network
function listTvs(fresh) {
  if (!CAST_ON) return Promise.resolve([]);
  if (tvScan) return tvScan;
  if (!fresh && tvs.length && Date.now() - tvsAt < 60000) return Promise.resolve(tvs);
  tvScan = findTvs().then(found => {
    const now = Date.now();
    if (found.blocked !== tvsBlocked) log(found.blocked ? `looking for TVs: this Mac would not let the search out (${found.blocked})` : 'looking for TVs: allowed again');
    tvsBlocked = found.blocked || '';
    // One missed answer doesn't make a TV vanish: it stays listed for ten minutes after it was last seen.
    const kept = tvs.filter(t => !found.some(f => f.id === t.id) && now - t.seen < 600e3);
    tvs = [...found.map(f => ({ ...f, seen: now })), ...kept].sort((a, b) => a.name.localeCompare(b.name));
    tvsAt = now;
    return tvs;
  }, err => { log('looking for TVs failed:', err.message); return tvs; }).finally(() => { tvScan = null; });
  return tvScan;
}

// Where a TV finds this server: this Mac's address on the TV's own network, and the port home devices use.
function lanBase(tv, req) {
  const hostHeader = String(req.headers.host || '');
  const m = /^(\d+\.\d+\.\d+\.\d+):(\d+)$/.exec(hostHeader);
  const port = LAN_PORT || (m && homeV4(m[1]) ? Number(m[2]) : 0);
  if (!port) return '';
  const mine = Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal);
  const toInt = ip => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);
  const near = mine.find(a => { const mask = toInt(a.netmask); return Math.floor(toInt(a.address) / (2 ** 32 - mask)) === Math.floor(toInt(tv.host) / (2 ** 32 - mask)) && mask > 0 && mask < 2 ** 32 - 1; });
  const ip = (near || mine.find(a => homeV4(a.address)) || {}).address;
  return ip ? `http://${ip}:${port}` : '';
}

async function castTo(req, body) {
  const tv = tvs.find(t => t.id === body.tv);
  if (!tv) refuse(404, 'That TV is not around any more. Look for TVs again.');
  const id = String(body.id || '');
  const at = Math.max(0, Math.min(172800, Math.round(Number(body.at) || 0)));
  const item = byId(id);
  const parent = isParent(req);
  let how;
  if (item && item.kind === 'youtube' && item.mode === 'stream' && (visible(item) || parent)) {
    // With "start the next one" on, the rest of the shelf is queued after it, in shelf order.
    const rest = settings.autoplayNext ? lib.items.slice(lib.items.indexOf(item) + 1).filter(i => i.shelf === item.shelf && i.kind === 'youtube' && i.mode === 'stream' && visible(i)).slice(0, 40) : [];
    await playYouTube(tv, [item.ytId, ...rest.map(i => i.ytId)], at);
    how = 'youtube';
  } else if (item && visible(item)) {
    const file = mediaPath(item);
    const type = file ? MEDIA_TYPES[path.extname(file).toLowerCase()] : '';
    const base = lanBase(tv, req);
    if (!file || !type) refuse(409, 'This video is not ready to play yet.');
    if (!base) refuse(409, 'Open Family TV by its home address (not "localhost") to send a saved video to a TV.');
    await playFile(tv, { url: `${base}/media/${item.id}`, type, title: item.title, thumb: `${base}/thumb/${item.id}?v=${item.thumbV || 0}`, at });
    how = 'file';
  } else if (!item && /^y-[A-Za-z0-9_-]{11}$/.test(id) && (parent || settings.openSearch) && !hiddenOutside(id.slice(2), '', tidy(body.channel, 100))) {
    await playYouTube(tv, [id.slice(2)], at);          // straight from a YouTube search, where this device may search
    how = 'youtube';
  } else refuse(404, 'Not found.');
  noteWatched(req, { id, device: 'TV', title: body.title, channel: body.channel, duration: body.duration });
  log(`cast ${id} to ${tv.name} (${how})`);
  return { ok: true, tv: tv.name, how };
}

// ---------- what each page is told ----------

// Why a video is kept off the family page, if it is: hidden itself, with its whole shelf, or with its channel.
function hiddenBy(item) {
  if (item.hidden) return 'video';
  if (lib.shelves.some(s => s.id === item.shelf && s.hidden)) return 'shelf';
  if (item.channelId && lib.hiddenChannels.some(c => c.id === item.channelId)) return 'channel';
  return '';
}
const visible = item => item.status === 'ready' && !hiddenBy(item);
// The same question for a YouTube video met outside the shelves (a search result, a line of history).
function hiddenOutside(ytId, channelId, channelName) {
  const item = byId(`y-${ytId}`);
  if (item && hiddenBy(item)) return true;
  return lib.hiddenChannels.some(c => (channelId && c.id === channelId) || (!channelId && !!channelName && c.name === channelName));
}

function mediaPath(item) {
  if (item.kind === 'youtube') return item.mode === 'copy' && item.file ? path.join(MEDIA, item.file) : null;
  return item.converted ? path.join(MEDIA, item.converted) : item.path;
}

function familyItem(item) {
  const stream = item.kind === 'youtube' && item.mode === 'stream';
  return {
    id: item.id, title: item.title, channel: item.channel || '', duration: item.duration || 0,
    ...(item.channelId ? { channelId: item.channelId } : {}),
    thumb: `/thumb/${item.id}?v=${item.thumbV || 0}`,
    ...(stream ? { play: 'youtube', ytId: item.ytId } : { play: 'file', src: `/media/${item.id}` }),
  };
}

function familyView(req) {
  const parent = isParent(req);
  return {
    name: settings.name,
    autoplayNext: !!settings.autoplayNext,
    parent,                                             // this device is unlocked with the PIN: it may add videos
    youtubeSearch: parent || !!settings.openSearch,     // and may search YouTube
    lockPin: !!settings.lockPin && !!settings.pin,      // a locked screen opens with the PIN, not by holding a button
    ...(parent ? {
      allShelves: lib.shelves.map(s => ({ id: s.id, name: s.name })), defaultMode: settings.defaultMode,
      following: lib.shelves.reduce((n, s) => n + (s.follows || []).length, 0),
      hidden: { shelves: lib.shelves.filter(s => s.hidden).length, channels: lib.hiddenChannels.length },
    } : {}),
    shelves: lib.shelves
      .map(s => ({ id: s.id, name: s.name, items: lib.items.filter(i => i.shelf === s.id && visible(i)).map(familyItem) }))
      .filter(s => s.items.length),
  };
}

async function diskInfo() {
  let used = 0;
  for (const dir of [YT_DIR, CONVERTED, THUMBS]) {
    for (const name of await fsp.readdir(dir).catch(() => [])) used += (await fsp.stat(path.join(dir, name)).catch(() => null))?.size || 0;
  }
  let free = null;
  try { const s = await fsp.statfs(MEDIA); free = s.bavail * s.bsize; } catch { /* older Node */ }
  return { used, free };
}

const tilde = p => (p === os.homedir() || p.startsWith(os.homedir() + path.sep) ? `~${p.slice(os.homedir().length)}` : p);

async function adminView() {
  return {
    settings: {
      name: settings.name, quality: settings.quality, defaultMode: settings.defaultMode, autoplayNext: !!settings.autoplayNext,
      openSearch: !!settings.openSearch, autoPull: !!settings.autoPull, lockPin: !!settings.lockPin, cookiesFrom: settings.cookiesFrom,
      builtinFolder: { path: tilde(VIDEOS), problem: folderProblems.get(VIDEOS) || '' },
      folders: settings.folders.map(f => ({ path: f, shown: tilde(f), problem: folderProblems.get(f) || '' })),
    },
    shelves: lib.shelves.map(s => ({
      id: s.id, name: s.name, hidden: !!s.hidden, follows: s.follows || [],
      channels: channelsOn(s.id).map(c => ({ ...c, hidden: lib.hiddenChannels.some(h => h.id === c.id) })),
    })),
    hiddenChannels: lib.hiddenChannels,
    lastPull,
    pulling,
    items: lib.items.map(i => ({
      id: i.id, kind: i.kind, title: i.title, channel: i.channel || '', duration: i.duration || 0, shelf: i.shelf, hidden: !!i.hidden,
      hiddenBy: hiddenBy(i),
      status: i.status, error: i.error || '', progress: progress.get(i.id) ?? null, size: i.size || 0, thumb: `/thumb/${i.id}?v=${i.thumbV || 0}`,
      ...(i.kind === 'youtube' ? { mode: i.mode, ytId: i.ytId, embeddable: i.embeddable !== false } : { where: tilde(i.path), converted: !!i.converted }),
    })),
    busy: lookups.busy || heavy.busy || scanning || tools.updating,
    scanning,
    notices,
    disk: await diskInfo(),
    tools,
  };
}

// ---------- the parent PIN ----------

const sessions = new Map();   // session token -> when it stops working
const LOCAL_TOKEN = crypto.randomBytes(24).toString('hex');
let wrongPins = 0;
let lockedUntil = 0;

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: crypto.scryptSync(String(pin), salt, 32).toString('hex') };
}
function pinMatches(pin) {
  if (!settings.pin) return false;
  const got = crypto.scryptSync(String(pin), settings.pin.salt, 32);
  const want = Buffer.from(settings.pin.hash, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
const validPin = pin => typeof pin === 'string' && /^\d{4,12}$/.test(pin);
// Says no to a wrong PIN, and after five wrong ones in a row to every PIN for a minute.
function checkPin(pin) {
  if (Date.now() < lockedUntil) refuse(429, `Too many tries. Wait ${Math.ceil((lockedUntil - Date.now()) / 1000)} seconds.`);
  if (!pinMatches(pin)) {
    if (++wrongPins >= 5) { wrongPins = 0; lockedUntil = Date.now() + 60000; }
    refuse(401, 'That PIN is not right.');
  }
  wrongPins = 0;
}

function cookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}
function isParent(req) {
  const token = String(req.headers['x-family-tv-token'] || '');
  if (token.length === LOCAL_TOKEN.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(LOCAL_TOKEN))) return true;
  const until = sessions.get(cookie(req, 'ftv_session'));
  return !!until && until > Date.now();
}
function startSession(res) {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, Date.now() + SESSION_DAYS * 864e5);
  res.setHeader('Set-Cookie', `ftv_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}`);
}

// ---------- answering ----------

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  // YouTube's player refuses to load without a referrer, so this must not be "no-referrer".
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': [
    "default-src 'self'", "img-src 'self' data: https://i.ytimg.com", "media-src 'self'", "connect-src 'self'",
    "style-src 'self' 'unsafe-inline'", "font-src 'self'",
    "script-src 'self' https://www.youtube.com", 'frame-src https://www.youtube.com',
    "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'",
  ].join('; '),
};

function send(res, status, type, body, extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...extra });
  res.end(body);
}
const json = (res, status, value) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(value));
const text = (res, status, message) => send(res, status, 'text/plain; charset=utf-8', message);

class Refusal extends Error { constructor(status, message) { super(message); this.status = status; } }
const refuse = (status, message) => { throw new Refusal(status, message); };

function readBody(req) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return reject(new Refusal(415, 'Send JSON.'));
    let size = 0;
    const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(new Refusal(413, 'Too much at once.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(v && typeof v === 'object' ? v : {}); }
      catch { reject(new Refusal(400, 'That was not valid JSON.')); }
    });
    req.on('error', reject);
  });
}

async function serveFile(req, res, file, type, cache) {
  const st = await fsp.stat(file).catch(() => null);
  if (!st || !st.isFile()) return text(res, 404, 'Not found');
  const range = parseRange(req.headers.range, st.size);
  const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': cache, 'Last-Modified': st.mtime.toUTCString(), ...SECURITY_HEADERS };
  if (range === 'unsatisfiable') { res.writeHead(416, { ...head, 'Content-Range': `bytes */${st.size}` }); return res.end(); }
  const start = range ? range.start : 0;
  const end = range ? range.end : st.size - 1;
  res.writeHead(range ? 206 : 200, { ...head, 'Content-Length': Math.max(0, end - start + 1), ...(range ? { 'Content-Range': `bytes ${start}-${end}/${st.size}` } : {}) });
  if (req.method === 'HEAD' || st.size === 0) return res.end();
  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

const PLACEHOLDER = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#3f3f3f"/><path d="M138 62v56l48-28z" fill="#8a8a8a"/></svg>';

async function handle(req, res) {
  if (!isHomeAddress(req.socket.remoteAddress)) return text(res, 403, 'Family TV is only available on the home network.');
  if (!hostAllowed(req.headers.host, TRUSTED_HOSTS)) return text(res, 421, 'Open Family TV by its home address.');
  const url = new URL(req.url, 'http://family.tv');
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { return text(res, 400, 'Bad address'); }
  const read = req.method === 'GET' || req.method === 'HEAD';

  if (p.startsWith('/api/admin/')) return admin(req, res, p.slice('/api/admin/'.length));
  if (p === '/api/history' && req.method === 'POST') {
    // The custom header is the cross-site guard here too: another website's page can't send it.
    if (req.headers['x-family-tv'] !== '1') return json(res, 400, { error: 'Bad request.' });
    return noteWatched(req, await readBody(req)) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'Not found.' });
  }
  // Taking the screen lock off a device with the PIN. It checks the PIN and nothing more: the device does not
  // become a grown-up's device, so nothing can be added or changed from it afterwards.
  if (p === '/api/unlock' && req.method === 'POST') {
    if (req.headers['x-family-tv'] !== '1') return json(res, 400, { error: 'Bad request.' });
    const body = await readBody(req);
    if (!settings.pin) return json(res, 200, { ok: true });          // no PIN to ask for (it was cleared on the Mac)
    checkPin(body.pin);
    return json(res, 200, { ok: true });
  }
  // Playing on a TV. Any device at home may, with the same header guard as above.
  if ((p === '/api/cast' || p === '/api/cast/control') && req.method === 'POST') {
    if (req.headers['x-family-tv'] !== '1') return json(res, 400, { error: 'Bad request.' });
    const body = await readBody(req);
    try {
      if (p === '/api/cast') return json(res, 200, await castTo(req, body));
      const tv = tvs.find(t => t.id === body.tv);
      if (!tv) refuse(404, 'That TV is not around any more. Look for TVs again.');
      if (!['pause', 'play', 'stop'].includes(body.action)) refuse(400, 'Bad request.');
      const did = await tvControl(tv, body.action);
      if (body.action === 'stop') log(`cast stopped on ${tv.name}`);
      return json(res, 200, { ok: true, did });
    } catch (err) {
      if (err instanceof Refusal) throw err;
      if (!(err instanceof CastError)) log('cast error:', err.message);
      return json(res, 502, { error: err instanceof CastError ? err.message : 'The TV did not do it. Check that it is on, then try again.' });
    }
  }
  if (!read) return text(res, 405, 'Not allowed');
  if (p === '/api/tvs') {
    const found = await listTvs(url.searchParams.get('fresh') === '1');
    // blocked: macOS has not allowed this program to reach devices on the home network (Local Network privacy).
    return json(res, 200, { tvs: found.map(t => ({ id: t.id, name: t.name, model: t.model })), ...(tvsBlocked && !found.length ? { blocked: true } : {}) });
  }
  if (p === '/api/history') return json(res, 200, { entries: historyView() });

  if (p === '/api/library') return json(res, 200, familyView(req));

  if (p === '/api/search') {
    if (!isParent(req) && !settings.openSearch) return json(res, 401, { error: 'Searching YouTube is for grown-ups. Unlock with the lock button.' });
    const query = String(url.searchParams.get('q') || '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!query) return json(res, 400, { error: 'Type something to search for.' });
    // Nothing a parent has hidden is offered here either: not a hidden video, not anything from a hidden channel.
    const results = (await searchYouTube(query)).filter(x => !hiddenOutside(x.ytId, x.channelId, x.channel));
    return json(res, 200, { query, results: results.map(x => ({ ...x, inLibrary: !!byId(`y-${x.ytId}`) })) });
  }

  let m = /^\/media\/([a-z]-[A-Za-z0-9_-]+)$/.exec(p);
  if (m) {
    const item = byId(m[1]);
    const file = item && (visible(item) || isParent(req)) ? mediaPath(item) : null;
    if (!file) return text(res, 404, 'Not found');
    return serveFile(req, res, file, MEDIA_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'private, max-age=3600');
  }

  m = /^\/thumb\/([a-z]-[A-Za-z0-9_-]+)$/.exec(p);
  if (m) {
    if (byId(m[1]) && fs.existsSync(thumbFile(m[1]))) return serveFile(req, res, thumbFile(m[1]), 'image/jpeg', 'private, max-age=86400');
    return send(res, 200, 'image/svg+xml', PLACEHOLDER);
  }

  const page = p === '/' ? '/index.html' : p === '/manage' ? '/manage.html' : p;
  if (/^\/[a-z0-9-]+\.(html|js|css|svg|png|ico|webmanifest)$/.test(page)) {
    return serveFile(req, res, path.join(PUBLIC, page.slice(1)), STATIC_TYPES[path.extname(page)], 'no-cache');
  }
  return text(res, 404, 'Not found');
}

// Everything a parent can do. `route` is the part after /api/admin/.
async function admin(req, res, route) {
  const method = req.method;
  // A custom header can't be sent by another website's form or image tag, so this is the cross-site guard.
  if (method !== 'GET' && req.headers['x-family-tv'] !== '1') return json(res, 400, { error: 'Bad request.' });
  const body = method === 'GET' || method === 'DELETE' && !req.headers['content-type'] ? {} : await readBody(req);
  const ok = (extra = {}) => json(res, 200, { ok: true, ...extra });

  if (route === 'status' && method === 'GET') return json(res, 200, { pinSet: !!settings.pin, parent: isParent(req), name: settings.name });

  if (route === 'setup' && method === 'POST') {
    if (settings.pin) refuse(409, 'A PIN is already set.');
    if (!validPin(body.pin)) refuse(400, 'Use 4 to 12 digits.');
    settings.pin = hashPin(body.pin);
    saveSettings();
    startSession(res);
    log('parent PIN set');
    return ok();
  }

  if (route === 'login' && method === 'POST') {
    checkPin(body.pin);
    startSession(res);
    return ok();
  }

  if (!isParent(req)) return json(res, 401, { error: 'Locked.' });

  if (route === 'logout' && method === 'POST') {
    sessions.delete(cookie(req, 'ftv_session'));
    res.setHeader('Set-Cookie', 'ftv_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return ok();
  }

  if (route === 'state' && method === 'GET') return json(res, 200, await adminView());

  if (route === 'pin' && method === 'POST') {
    if (!validPin(body.pin)) refuse(400, 'Use 4 to 12 digits.');
    settings.pin = hashPin(body.pin);
    saveSettings();
    return ok();
  }

  if (route === 'reset-pin' && method === 'POST') {          // for `./familytv reset-pin` on this Mac
    settings.pin = null;
    sessions.clear();
    saveSettings();
    log('parent PIN cleared');
    return ok();
  }

  if (route === 'add' && method === 'POST') {
    const mode = body.mode === 'stream' ? 'stream' : body.mode === 'copy' ? 'copy' : settings.defaultMode;
    const lines = String(body.text || '').split(/[\n,\s]+/).map(s => s.trim()).filter(Boolean).slice(0, 500);
    const refs = [];
    const rejected = [];
    for (const line of lines) {
      const ref = parseYouTube(line);
      if (ref && ref.error) rejected.push({ line: line.slice(0, 120), reason: ref.error });
      else if (ref) refs.push(ref);
    }
    if (!refs.length) return json(res, 200, { ok: true, added: 0, already: 0, playlists: 0, rejected });
    const shelf = body.newShelf ? ensureShelf(body.newShelf) : lib.shelves.find(s => s.id === body.shelf) || ensureShelf('Videos');
    if (settings.defaultMode !== mode) { settings.defaultMode = mode; saveSettings(); }
    let added = 0;
    let already = 0;
    let playlists = 0;
    for (const ref of refs) {
      if (ref.kind === 'playlist') { playlists++; lookups.push(() => expandPlaylist(ref.id, shelf.id, mode)); }
      else if (addVideo(ref.id, shelf.id, mode)) added++;
      else already++;
    }
    return json(res, 200, { ok: true, added, already, playlists, rejected, shelf: shelf.id });
  }

  if (route === 'shelves' && method === 'POST') return ok({ shelf: ensureShelf(body.name) });

  let m = /^shelves\/(s-[a-f0-9]+)$/.exec(route);
  if (m) {
    const i = lib.shelves.findIndex(s => s.id === m[1]);
    if (i < 0) refuse(404, 'That shelf is gone.');
    if (method === 'PATCH') {
      if (typeof body.name === 'string') {
        const name = body.name.replace(/\s+/g, ' ').trim().slice(0, 60);
        if (!name) refuse(400, 'Give the shelf a name.');
        const other = shelfByName(name);
        if (other && other !== lib.shelves[i]) refuse(409, 'Another shelf already has that name.');
        lib.shelves[i].name = name;
      }
      if (typeof body.hidden === 'boolean') lib.shelves[i].hidden = body.hidden;       // the whole shelf, off the family page
      if (Array.isArray(body.follows)) {
        // Only channels whose videos are already on this shelf can be followed, so the name is always known.
        const here = channelsOn(m[1]);
        const had = lib.shelves[i].follows || [];
        lib.shelves[i].follows = [...new Set(body.follows.filter(id => typeof id === 'string' && CHANNEL_ID.test(id)))]
          .map(id => had.find(f => f.id === id) || (c => c && { id: c.id, name: c.name })(here.find(c => c.id === id)))
          .filter(Boolean).slice(0, 10);
      }
      if (body.move === 'up' && i > 0) lib.shelves.splice(i - 1, 0, lib.shelves.splice(i, 1)[0]);
      if (body.move === 'down' && i < lib.shelves.length - 1) lib.shelves.splice(i + 1, 0, lib.shelves.splice(i, 1)[0]);
      saveLib();
      return ok();
    }
    if (method === 'DELETE') {
      if (lib.items.some(it => it.shelf === m[1])) refuse(409, 'Move or remove its videos first.');
      lib.shelves.splice(i, 1);
      saveLib();
      return ok();
    }
  }

  m = /^items\/([a-z]-[A-Za-z0-9_-]+)(\/retry|\/convert)?$/.exec(route);
  if (m) {
    const item = byId(m[1]);
    if (!item) refuse(404, 'That video is gone.');

    if (m[2] === '/retry' && method === 'POST') {
      if (item.status !== 'failed') refuse(409, 'Nothing to retry.');
      delete item.error;
      if (item.kind === 'local') { item.status = 'queued'; heavy.push(() => convert(item.id)); }
      else if (item.failedStep === 'resolve') { item.status = 'resolving'; lookups.push(() => resolveVideo(item.id)); }
      else { item.status = 'queued'; heavy.push(() => download(item.id)); }
      saveLib();
      return ok();
    }

    if (m[2] === '/convert' && method === 'POST') {
      if (item.kind !== 'local' || item.status !== 'needs-convert') refuse(409, 'This one does not need converting.');
      item.status = 'queued';
      heavy.push(() => convert(item.id));
      saveLib();
      return ok();
    }

    if (!m[2] && method === 'PATCH') {
      if (typeof body.title === 'string') {
        const title = body.title.replace(/\s+/g, ' ').trim().slice(0, 200);
        if (!title) refuse(400, 'Give it a title.');
        item.title = title;
        item.renamed = true;
      }
      if (typeof body.hidden === 'boolean') item.hidden = body.hidden;
      if (typeof body.shelf === 'string') {
        if (!lib.shelves.some(s => s.id === body.shelf)) refuse(404, 'That shelf is gone.');
        if (item.shelf !== body.shelf) {                       // goes to the end of its new shelf
          item.shelf = body.shelf;
          lib.items.splice(lib.items.indexOf(item), 1);
          lib.items.push(item);
        }
      }
      if (body.move === 'up' || body.move === 'down') {
        const mates = lib.items.filter(i => i.shelf === item.shelf);
        const other = mates[mates.indexOf(item) + (body.move === 'up' ? -1 : 1)];
        if (other) {
          const a = lib.items.indexOf(item);
          const b = lib.items.indexOf(other);
          [lib.items[a], lib.items[b]] = [lib.items[b], lib.items[a]];
        }
      }
      if ((body.mode === 'copy' || body.mode === 'stream') && item.kind === 'youtube' && body.mode !== item.mode) {
        item.mode = body.mode;
        if (item.mode === 'copy') {
          if (item.status === 'ready') { item.status = 'queued'; heavy.push(() => download(item.id)); }
          else if (item.status === 'failed' && item.failedStep !== 'resolve') { delete item.error; item.status = 'queued'; heavy.push(() => download(item.id)); }
        } else {
          if (children.has(item.id)) children.get(item.id).kill('SIGTERM');
          await removeYtFiles(item.ytId);
          delete item.file;
          item.size = 0;
          if (['queued', 'downloading'].includes(item.status) || (item.status === 'failed' && item.failedStep !== 'resolve')) { delete item.error; item.status = 'ready'; }
        }
      }
      saveLib();
      return ok();
    }

    if (!m[2] && method === 'DELETE') {
      if (item.kind === 'local') refuse(409, 'This file lives in one of your folders. Hide it here, or delete the file in Finder.');
      if (children.has(item.id)) children.get(item.id).kill('SIGTERM');
      lib.items.splice(lib.items.indexOf(item), 1);
      lib.skipped = [...lib.skipped.filter(x => x !== item.ytId), item.ytId].slice(-5000);
      progress.delete(item.id);
      await removeYtFiles(item.ytId);
      await fsp.rm(thumbFile(item.id), { force: true });
      saveLib();
      return ok();
    }
  }

  if (route === 'settings' && method === 'PATCH') {
    if (typeof body.name === 'string') settings.name = body.name.replace(/\s+/g, ' ').trim().slice(0, 40) || 'Family TV';
    if (QUALITIES.includes(body.quality)) settings.quality = body.quality;
    if (typeof body.autoplayNext === 'boolean') settings.autoplayNext = body.autoplayNext;
    if (typeof body.openSearch === 'boolean') settings.openSearch = body.openSearch;
    if (typeof body.lockPin === 'boolean') settings.lockPin = body.lockPin;
    if (typeof body.autoPull === 'boolean') {
      const turnedOn = body.autoPull && !settings.autoPull;
      settings.autoPull = body.autoPull;
      if (turnedOn) setTimeout(hourlyCheck, 500);      // the first look happens right away
    }
    if (body.cookiesFrom === '' || COOKIE_BROWSERS.has(body.cookiesFrom)) settings.cookiesFrom = body.cookiesFrom;
    saveSettings();
    return ok();
  }

  if (route === 'folders' && (method === 'POST' || method === 'DELETE')) {
    const typed = String(body.path || '').trim();
    if (method === 'DELETE') {
      settings.folders = settings.folders.filter(f => f !== typed);
      folderProblems.delete(typed);
      saveSettings();
      scanLocal();
      return ok();
    }
    const expanded = typed === '~' || typed.startsWith('~/') ? path.join(os.homedir(), typed.slice(1)) : typed;
    if (!path.isAbsolute(expanded)) refuse(400, 'Type the whole path, such as ~/Movies/Kids.');
    const real = await fsp.realpath(expanded).catch(() => null);
    const st = real && await fsp.stat(real).catch(() => null);
    if (!st || !st.isDirectory()) refuse(404, 'That folder was not found on this Mac.');
    const home = await fsp.realpath(os.homedir());
    const inside = (real.startsWith(home + path.sep) && !path.relative(home, real).split(path.sep).some(part => part.startsWith('.'))) || real.startsWith('/Volumes/');
    if (!inside) refuse(400, 'Pick a folder inside your home folder or on an external disk.');
    if (real === VIDEOS || settings.folders.includes(real)) refuse(409, 'That folder is already on the list.');
    settings.folders.push(real);
    saveSettings();
    scanLocal();
    return ok();
  }

  if (route === 'rescan' && method === 'POST') { scanLocal(); return ok(); }

  if (route === 'channels' && method === 'POST') {             // hide or show everything from one channel
    const id = String(body.id || '');
    if (!CHANNEL_ID.test(id)) refuse(400, 'That is not a channel.');
    const was = lib.hiddenChannels.find(c => c.id === id);
    if (body.hidden === true && !was) {
      const one = lib.items.find(i => i.channelId === id);
      if (!one) refuse(404, 'No video from that channel is in the library.');
      lib.hiddenChannels.push({ id, name: one.channel || 'A channel' });
    } else if (body.hidden === false) lib.hiddenChannels = lib.hiddenChannels.filter(c => c.id !== id);
    saveLib();
    return ok();
  }

  if (route === 'history' && method === 'DELETE') {
    watched = [];
    saveHistory();
    log('watch history cleared');
    return ok();
  }

  if (route === 'pull' && method === 'POST') {
    const only = typeof body.shelf === 'string' && lib.shelves.some(s => s.id === body.shelf) ? body.shelf : null;
    const report = await pullLatest(only);
    saveLib();
    return json(res, 200, { ok: true, ...report, mode: settings.defaultMode });
  }

  if (route === 'update-downloader' && method === 'POST') {
    if (!tools.updating) heavy.push(updateDownloader);
    return ok();
  }

  return json(res, 404, { error: 'Not found.' });
}

// ---------- start ----------

function recover() {
  for (const item of lib.items) {
    if (item.status === 'resolving') lookups.push(() => resolveVideo(item.id));
    else if (item.status === 'downloading' || (item.status === 'queued' && item.kind === 'youtube')) { item.status = 'queued'; heavy.push(() => download(item.id)); }
    else if (item.status === 'converting' || (item.status === 'queued' && item.kind === 'local')) { item.status = 'queued'; heavy.push(() => convert(item.id)); }
  }
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(e => {
    if (res.headersSent) return res.destroy();
    if (e instanceof Refusal) return json(res, e.status, { error: e.message });
    log('error:', e.stack || e.message);
    json(res, 500, { error: 'Something went wrong on the Mac.' });
  });
});

function shutdown() {
  for (const child of children.values()) child.kill('SIGTERM');
  try { flushLib(); } catch { /* nothing more to do */ }
  try { if (historyTimer) writeJson(HISTORY_FILE, watched); } catch { /* nothing more to do */ }
  try { fs.rmSync(RUNTIME_FILE, { force: true }); } catch { /* nothing more to do */ }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use.` : e.message); process.exit(1); });
server.listen(PORT, HOST, () => {
  writeJson(RUNTIME_FILE, { port: PORT, pid: process.pid, token: LOCAL_TOKEN }, 0o600);
  log(`Family TV on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  (downloader: ${YTDLP === 'yt-dlp' ? 'system yt-dlp' : 'its own yt-dlp'})`);
  recover();
  backfillChannels();
  readDownloaderVersion();
  scanLocal();
  setInterval(scanLocal, 60000).unref();
  // With "get new uploads by itself" on: look at the followed channels once an hour.
  setInterval(() => { if (Date.now() - (lib.lastAutoPull || 0) >= 3600e3) hourlyCheck(); }, 5 * 60000).unref();
});
