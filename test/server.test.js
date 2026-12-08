// Starts a real server on a spare port with its own empty folders, and drives it over HTTP.
// Nothing here touches YouTube: the video is a two-second test pattern made with ffmpeg.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'familytv-test-'));
const dirs = { data: path.join(TMP, 'data'), media: path.join(TMP, 'media'), videos: path.join(TMP, 'videos') };
let port;
let child;
let base;
let cookie = '';

const freePort = () => new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const until = async (check, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await check(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 150)); } };

function admin(method, route, body, headers = {}) {
  return fetch(`${base}/api/admin/${route}`, {
    method,
    headers: { ...(method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-Family-TV': '1' }), ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
}

before(async () => {
  fs.mkdirSync(path.join(dirs.videos, 'Holidays'), { recursive: true });
  const clip = path.join(dirs.videos, 'Holidays', 'Beach_day.mp4');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x180:rate=15', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', clip]);
  const old = new Date(Date.now() - 60000);            // older than the "still being copied" wait
  fs.utimesSync(clip, old, old);
  port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn('node', [path.join(ROOT, 'server.js'), '--port', String(port), '--data', dirs.data, '--media', dirs.media, '--videos', dirs.videos], { stdio: 'ignore', env: { ...process.env, FAMILYTV_CAST: 'off' } });
  await until(() => fetch(`${base}/api/library`).then(r => r.ok, () => false));
});

after(async () => {
  if (child) {                                   // let it finish writing its files before the folder goes
    const gone = new Promise(resolve => child.once('exit', resolve));
    child.kill('SIGTERM');
    await gone;
  }
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 });
});

test('the family page and its files are served', async () => {
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<title>Family TV<\/title>/);
  assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  for (const file of ['/app.js', '/app.css', '/manage', '/manage.js', '/icon.svg']) assert.equal((await fetch(base + file)).status, 200, file);
  for (const file of ['/server.js', '/../server.js', '/data/settings.json', '/.gitignore', '/lib/util.js']) assert.equal((await fetch(base + file)).status, 404, file);
});

test('a name a public website could use is turned away', async () => {
  const status = await new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write('GET /api/library HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n'));
    let got = '';
    s.on('data', d => { got += d; });
    s.on('end', () => resolve(Number(got.split(' ')[1])));
    s.on('error', reject);
  });
  assert.equal(status, 421);
});

test('a video in the folder shows up on a shelf named after its folder, and plays in ranges', async () => {
  const lib = await until(async () => { const l = await (await fetch(`${base}/api/library`)).json(); return l.shelves.length ? l : null; });
  assert.equal(lib.shelves[0].name, 'Holidays');
  const item = lib.shelves[0].items[0];
  assert.equal(item.title, 'Beach day');
  assert.equal(item.play, 'file');
  assert.equal(item.duration, 2);
  assert.equal(JSON.stringify(lib).includes(TMP), false, 'no folder paths reach the family page');

  const size = fs.statSync(path.join(dirs.videos, 'Holidays', 'Beach_day.mp4')).size;
  const whole = await fetch(base + item.src);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('content-type'), 'video/mp4');
  assert.equal(whole.headers.get('accept-ranges'), 'bytes');
  assert.equal((await whole.arrayBuffer()).byteLength, size);

  const part = await fetch(base + item.src, { headers: { Range: 'bytes=10-19' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 10-19/${size}`);
  const want = fs.readFileSync(path.join(dirs.videos, 'Holidays', 'Beach_day.mp4')).subarray(10, 20);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), want);

  assert.equal((await fetch(base + item.src, { headers: { Range: `bytes=${size}-` } })).status, 416);
  const thumb = await fetch(base + item.thumb);
  assert.equal(thumb.headers.get('content-type'), 'image/jpeg');
});

test('watch history: any device adds to it and reads it, and it only takes real videos', async () => {
  const lib = await (await fetch(`${base}/api/library`)).json();
  const item = lib.shelves[0].items[0];
  const post = (body, headers = { 'Content-Type': 'application/json', 'X-Family-TV': '1' }) => fetch(`${base}/api/history`, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.deepEqual((await (await fetch(`${base}/api/history`)).json()).entries, []);
  assert.equal((await post({ id: item.id }, { 'Content-Type': 'application/json' })).status, 400, 'not without the header another website cannot send');
  assert.equal((await post({ id: 'l-0000000000000000' })).status, 404);
  assert.equal((await post({ id: 'y-jNQXAC9IVRw', title: 'Not ours' })).status, 404, 'a YouTube video outside the library is not taken from a locked device');
  assert.equal((await post({ id: item.id, device: 'iPad', title: 'a title the page made up' })).status, 200);
  assert.equal((await post({ id: item.id, device: 'iPad' })).status, 200);
  assert.equal((await post({ id: item.id, device: '<script>' })).status, 200);
  const { entries } = await (await fetch(`${base}/api/history`)).json();
  assert.equal(entries.length, 2, 'the same video on the same device moves up instead of repeating');
  assert.deepEqual(entries.map(e => e.device), ['', 'iPad']);
  assert.equal(entries[0].title, item.title, 'the title is ours, not what the page sent');
  assert.equal(entries[0].ours, true);
  assert.equal((await admin('DELETE', 'history')).status, 401, 'clearing it needs the PIN');
});

test('YouTube search is refused on a device that is not unlocked', async () => {
  const lib = await (await fetch(`${base}/api/library`)).json();
  assert.equal(lib.parent, false);
  assert.equal(lib.youtubeSearch, false);
  assert.equal((await fetch(`${base}/api/search?q=cartoons`)).status, 401);
});

test('nothing can be changed without the PIN', async () => {
  assert.deepEqual(await (await admin('GET', 'status')).json(), { pinSet: false, parent: false, name: 'Family TV' });
  assert.equal((await admin('GET', 'state')).status, 401);
  assert.equal((await admin('POST', 'add', { text: 'jNQXAC9IVRw' })).status, 401);
  assert.equal((await admin('PATCH', 'settings', { name: 'Hacked' })).status, 401);
  assert.equal((await admin('POST', 'reset-pin')).status, 401);
});

test('setting a PIN, signing in, and the guards around it', async () => {
  assert.equal((await admin('POST', 'setup', { pin: '12' })).status, 400);
  // Without the custom header (what another website's form could send) nothing is accepted.
  const bare = await fetch(`${base}/api/admin/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"pin":"4321"}' });
  assert.equal(bare.status, 400);
  const made = await admin('POST', 'setup', { pin: '4321' });
  assert.equal(made.status, 200);
  assert.match(made.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal((await admin('POST', 'setup', { pin: '9999' })).status, 409);
  assert.equal((await admin('POST', 'login', { pin: '0000' })).status, 401);
  const inn = await admin('POST', 'login', { pin: '4321' });
  assert.equal(inn.status, 200);
  cookie = inn.headers.get('set-cookie').split(';')[0];
  const state = await (await admin('GET', 'state')).json();
  assert.equal(state.items.length, 1);
  const mine = await (await fetch(`${base}/api/library`, { headers: { Cookie: cookie } })).json();
  assert.equal(mine.parent, true);
  assert.equal(mine.youtubeSearch, true);
  assert.equal((await fetch(`${base}/api/search?q=`, { headers: { Cookie: cookie } })).status, 400, 'an empty search is turned down before anything runs');
  assert.equal(JSON.stringify(state).includes('"pin"'), false, 'the PIN never leaves the Mac');
  assert.equal(fs.statSync(path.join(dirs.data, 'settings.json')).mode & 0o077, 0);
});

test('adding: only YouTube links are taken', async () => {
  const r = await (await admin('POST', 'add', { text: 'https://vimeo.com/1\nhttps://www.youtube.com/@channel\n--exec=id' })).json();
  assert.equal(r.added, 0);
  assert.equal(r.rejected.length, 3);
  assert.equal((await (await admin('GET', 'state')).json()).items.length, 1);
});

test('shelves and items can be renamed, hidden and moved', async () => {
  let state = await (await admin('GET', 'state')).json();
  const item = state.items[0];
  const made = await (await admin('POST', 'shelves', { name: 'Favourites' })).json();
  assert.equal((await admin('PATCH', `items/${item.id}`, { title: 'A day at the beach', shelf: made.shelf.id })).status, 200);
  let lib = await (await fetch(`${base}/api/library`)).json();
  assert.deepEqual(lib.shelves.map(s => s.name), ['Favourites']);
  assert.equal(lib.shelves[0].items[0].title, 'A day at the beach');

  assert.equal((await admin('PATCH', `items/${item.id}`, { hidden: true })).status, 200);
  lib = await (await fetch(`${base}/api/library`)).json();
  assert.equal(lib.shelves.length, 0);
  assert.equal((await fetch(`${base}/media/${item.id}`)).status, 404, 'a hidden video cannot be fetched by the family');
  assert.equal((await fetch(`${base}/media/${item.id}`, { headers: { Cookie: cookie } })).status, 200, 'but a parent can preview it');
  await admin('PATCH', `items/${item.id}`, { hidden: false });

  assert.equal((await admin('DELETE', `items/${item.id}`)).status, 409, 'a file in the parent\'s own folder is never deleted');
  assert.equal((await admin('DELETE', `shelves/${made.shelf.id}`)).status, 409, 'a shelf with videos is not deleted');
  state = await (await admin('GET', 'state')).json();
  const empty = state.shelves.find(s => s.name === 'Holidays');
  assert.equal((await admin('DELETE', `shelves/${empty.id}`)).status, 200);
});

test('get latest: nothing followed means nothing fetched, and only channels on the shelf can be followed', async () => {
  const before = await (await admin('GET', 'state')).json();
  const shelf = before.shelves[0];
  assert.deepEqual(shelf.follows, []);
  assert.deepEqual(shelf.channels, [], 'a shelf of local files has no channels');
  assert.equal((await admin('PATCH', `shelves/${shelf.id}`, { follows: ['UCu59yAFE8fM0sVNTipR4edw', 'not-a-channel', 42] })).status, 200);
  const after = await (await admin('GET', 'state')).json();
  assert.deepEqual(after.shelves[0].follows, [], 'a channel with no videos on the shelf is not taken');
  const pulled = await (await admin('POST', 'pull')).json();
  assert.equal(pulled.channels, 0);
  assert.equal(pulled.added, 0);
});

test('a whole shelf can be hidden from the family and shown again', async () => {
  const before = await (await fetch(`${base}/api/library`)).json();
  const shelf = before.shelves[0];
  const item = shelf.items[0];
  assert.equal((await admin('PATCH', `shelves/${shelf.id}`, { hidden: true })).status, 200);
  const during = await (await fetch(`${base}/api/library`)).json();
  assert.equal(during.shelves.some(s => s.id === shelf.id), false);
  assert.equal((await fetch(`${base}/media/${item.id}`)).status, 404, 'its videos cannot be fetched by the family either');
  const state = await (await admin('GET', 'state')).json();
  assert.equal(state.shelves.find(s => s.id === shelf.id).hidden, true);
  assert.equal(state.items.find(i => i.id === item.id).hiddenBy, 'shelf');
  assert.equal((await (await fetch(`${base}/api/library`, { headers: { Cookie: cookie } })).json()).hidden.shelves, 1);
  // It was watched before it was hidden: the history still says so, but marks it so no page offers it again.
  await fetch(`${base}/api/history`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Family-TV': '1', Cookie: cookie }, body: JSON.stringify({ id: item.id }) });
  const seen = (await (await fetch(`${base}/api/history`)).json()).entries.find(e => e.id === item.id);
  assert.equal(seen.hidden, true);
  assert.equal(seen.ours, false);
  assert.equal((await fetch(`${base}/api/history`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Family-TV': '1' }, body: JSON.stringify({ id: item.id }) })).status, 404, 'and the family cannot play it to add to the history');
  assert.equal((await admin('PATCH', `shelves/${shelf.id}`, { hidden: false })).status, 200);
  assert.equal((await (await fetch(`${base}/api/library`)).json()).shelves.some(s => s.id === shelf.id), true);
});

test('hiding a channel: only one that has videos in the library', async () => {
  assert.equal((await admin('POST', 'channels', { id: 'nope', hidden: true })).status, 400);
  assert.equal((await admin('POST', 'channels', { id: 'UCu59yAFE8fM0sVNTipR4edw', hidden: true })).status, 404);
  assert.deepEqual((await (await admin('GET', 'state')).json()).hiddenChannels, []);
});

test('folders: only real folders inside the home folder or on a disk', async () => {
  assert.equal((await admin('POST', 'folders', { path: '/etc' })).status, 400);
  assert.equal((await admin('POST', 'folders', { path: '~/.ssh' })).status >= 400, true);
  assert.equal((await admin('POST', 'folders', { path: '/no/such/folder' })).status, 404);
  assert.equal((await admin('POST', 'folders', { path: 'relative/path' })).status, 400);
});

test('settings are checked before they are kept', async () => {
  await admin('PATCH', 'settings', { name: '  Movie Night  ', quality: 999, cookiesFrom: 'netscape; rm -rf', autoplayNext: true, autoPull: 'yes' });
  const s = (await (await admin('GET', 'state')).json()).settings;
  assert.equal(s.name, 'Movie Night');
  assert.equal(s.quality, 1080);
  assert.equal(s.cookiesFrom, '');
  assert.equal(s.autoplayNext, true);
  assert.equal(s.autoPull, false);
  assert.equal((await (await fetch(`${base}/api/library`)).json()).name, 'Movie Night');
});

test('the command line on this Mac works without the PIN, through the token file', async () => {
  const rt = JSON.parse(fs.readFileSync(path.join(dirs.data, 'runtime.json'), 'utf8'));
  assert.equal(fs.statSync(path.join(dirs.data, 'runtime.json')).mode & 0o077, 0);
  const ok = await fetch(`${base}/api/admin/state`, { headers: { 'X-Family-TV-Token': rt.token } });
  assert.equal(ok.status, 200);
  const wrong = await fetch(`${base}/api/admin/state`, { headers: { 'X-Family-TV-Token': 'x'.repeat(rt.token.length) } });
  assert.equal(wrong.status, 401);
});

test('a parent can clear the watch history', async () => {
  assert.equal((await (await fetch(`${base}/api/history`)).json()).entries.length > 0, true);
  assert.equal((await admin('DELETE', 'history')).status, 200);
  assert.deepEqual((await (await fetch(`${base}/api/history`)).json()).entries, []);
});

test('signing out locks it again', async () => {
  assert.equal((await admin('POST', 'logout')).status, 200);
  assert.equal((await admin('GET', 'state')).status, 401);
});

test('casting: only to a TV the Mac found itself, and only with the header a page of ours sends', async () => {
  assert.deepEqual(await (await fetch(`${base}/api/tvs`)).json(), { tvs: [] });
  const cast = (route, body, headers = { 'X-Family-TV': '1' }) => fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const id = (await (await fetch(`${base}/api/library`)).json()).shelves[0].items[0].id;
  assert.equal((await cast('cast', { tv: 'x', id }, {})).status, 400);
  const gone = await cast('cast', { tv: '10.0.0.5', id });
  assert.equal(gone.status, 404, 'an address from the page is not a TV');
  assert.match((await gone.json()).error, /not around/);
  assert.equal((await cast('cast/control', { tv: 'x', action: 'stop' })).status, 404);
  assert.equal((await cast('cast/control', { tv: 'x', action: 'stop' }, {})).status, 400);
});

// Last, because it ends with the PIN locked for a minute.
test('the screen lock: the PIN is checked without making the device a grown-up one, and wrong tries are counted', async () => {
  const token = { 'X-Family-TV-Token': JSON.parse(fs.readFileSync(path.join(dirs.data, 'runtime.json'), 'utf8')).token };
  const unlock = (pin, headers = { 'X-Family-TV': '1' }) => fetch(`${base}/api/unlock`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ pin }) });
  const family = async () => (await fetch(`${base}/api/library`)).json();
  assert.equal((await family()).lockPin, false);
  await admin('PATCH', 'settings', { lockPin: 'yes' }, token);
  assert.equal((await family()).lockPin, false, 'only true or false is taken');
  assert.equal((await admin('PATCH', 'settings', { lockPin: true })).status, 401, 'not without the PIN');
  await admin('PATCH', 'settings', { lockPin: true }, token);
  assert.equal((await family()).lockPin, true);
  assert.equal((await (await admin('GET', 'state', null, token)).json()).settings.lockPin, true);

  assert.equal((await unlock('4321', {})).status, 400, 'another website cannot send the header');
  const right = await unlock('4321');
  assert.equal(right.status, 200);
  assert.equal(right.headers.get('set-cookie'), null);
  assert.equal((await family()).parent, false);
  assert.equal((await unlock(4321)).status, 200, 'a number is read as its digits');
  assert.equal((await unlock()).status, 401);
  for (let i = 0; i < 4; i++) assert.equal((await unlock('0000')).status, 401);
  const shut = await unlock('4321');
  assert.equal(shut.status, 429, 'five wrong tries in a row: nobody gets in for a minute');
  assert.match((await shut.json()).error, /Wait \d+ seconds/);
  assert.equal((await admin('POST', 'login', { pin: '4321' })).status, 429, 'and the grown-ups page shares that minute');
});
