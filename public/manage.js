// The grown-ups page: add and remove videos, arrange shelves, point at folders, settings. Needs the parent PIN.
'use strict';

const $ = sel => document.querySelector(sel);
function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid);
  return node;
}

function clock(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = n => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}
function bytes(n) {
  if (n == null) return '';
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

let S = null;            // the last state the Mac sent
let drawn = '';          // what the library looked like when it was last drawn
let poll = null;

async function api(method, route, body) {
  const r = await fetch(`/api/admin/${route}`, {
    method, cache: 'no-store',
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-Family-TV': '1' },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && route !== 'login') { boot(); throw new Error('Locked. Enter the PIN again.'); }
  if (!r.ok) throw new Error(j.error || `The Mac answered ${r.status}.`);
  return j;
}

function say(id, message, bad) {
  const box = $(id);
  box.hidden = !message;
  if (!message) return;
  box.className = bad ? 'msg bad' : 'msg';
  box.replaceChildren(...(Array.isArray(message) ? message : [message]));
}
/** Runs one change, shows why if the Mac refused, then redraws. */
async function act(run, where = '#lib-msg') {
  try { say(where, ''); await run(); } catch (e) { say(where, e.message, true); }
  await refresh();
}

// A small question box in the page's own style. Resolves the typed text, true for a plain yes, or null.
function ask({ title, note = '', value, ok = 'OK', danger = false, secret = false }) {
  const box = $('#ask');
  const input = $('#ask-input');
  $('#ask-title').textContent = title;
  $('#ask-note').textContent = note;
  $('#ask-note').hidden = !note;
  input.hidden = value === undefined;
  input.value = value || '';
  input.type = secret ? 'password' : 'text';
  if (secret) input.setAttribute('inputmode', 'numeric'); else input.removeAttribute('inputmode');
  $('#ask-ok').textContent = ok;
  $('#ask-ok').className = `btn ${danger ? 'danger' : 'primary'}`;
  return new Promise(resolve => {
    box.addEventListener('close', () => resolve(box.returnValue !== 'ok' ? null : value === undefined ? true : input.value.trim()), { once: true });
    box.returnValue = 'cancel';
    box.showModal();
    if (value !== undefined) { input.focus(); input.select(); }
  });
}

$('#ask-cancel').addEventListener('click', () => $('#ask').close('cancel'));   // a plain button, so Return in the box means OK

// ---------- the PIN gate ----------

let pinSet = true;
async function boot() {
  clearTimeout(poll);
  const st = await fetch('/api/admin/status', { cache: 'no-store' }).then(r => r.json()).catch(() => null);
  if (!st) { $('#gate').hidden = false; $('#main').hidden = true; $('#gate-title').textContent = 'Family TV is not answering'; $('#gate-note').textContent = 'Check that it is running on the Mac, then reload.'; $('#gate-form').hidden = true; return; }
  if (st.parent) return enter();
  pinSet = st.pinSet;
  $('#main').hidden = true;
  $('#lock').hidden = true;
  $('#gate').hidden = false;
  $('#gate-form').hidden = false;
  $('#gate-title').textContent = pinSet ? 'Parent PIN' : 'Choose a parent PIN';
  $('#gate-note').textContent = pinSet ? 'Adding and removing videos is for grown-ups.' : '4 to 12 digits. You need it to add or remove videos; watching never asks for it.';
  $('#gate-go').textContent = pinSet ? 'Open' : 'Set the PIN';
  $('#gate-pin').value = '';
  $('#gate-pin').focus();
}
$('#gate-form').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    say('#gate-msg', '');
    await api('POST', pinSet ? 'login' : 'setup', { pin: $('#gate-pin').value });
    enter();
  } catch (err) { say('#gate-msg', err.message, true); $('#gate-pin').select(); }
});
$('#lock').addEventListener('click', async () => { await api('POST', 'logout').catch(() => {}); boot(); });

async function enter() {
  $('#gate').hidden = true;
  $('#main').hidden = false;
  $('#lock').hidden = false;
  drawn = '';
  S = null;
  await refresh();
}

// ---------- drawing ----------

async function refresh() {
  clearTimeout(poll);
  let fresh;
  try { fresh = await api('GET', 'state'); } catch { return; }
  const first = !S;
  S = fresh;
  if (first) fillForms();
  drawShelfPicker();
  drawLibrary();
  drawFolders();
  drawFacts();
  if (!$('#main').hidden) poll = setTimeout(() => { if (document.hidden) poll = setTimeout(refresh, 4000); else refresh(); }, S.busy ? 1500 : 8000);
}

function fillForms() {
  const s = S.settings;
  $('#set-name').value = s.name;
  $('#set-quality').value = String(s.quality);
  $('#set-autoplay').checked = s.autoplayNext;
  $('#set-open').checked = s.openSearch;
  $('#set-lockpin').checked = s.lockPin;
  $('#set-pull').checked = s.autoPull;
  $('#set-cookies').value = s.cookiesFrom;
  for (const radio of document.querySelectorAll('input[name="mode"]')) radio.checked = radio.value === s.defaultMode;
}

function drawShelfPicker() {
  const pick = $('#add-shelf');
  const had = pick.value;
  pick.replaceChildren(...S.shelves.map(s => el('option', { value: s.id, text: s.name })), el('option', { value: '+', text: 'A new shelf…' }));
  pick.value = [...pick.options].some(o => o.value === had) ? had : pick.options[0].value;
  $('#add-newshelf').hidden = pick.value !== '+';
}
$('#add-shelf').addEventListener('change', () => { const fresh = $('#add-shelf').value === '+'; $('#add-newshelf').hidden = !fresh; if (fresh) $('#add-newshelf').focus(); });

function badges(item) {
  const chip = (text, tone) => el('span', { class: `badge ${tone}`, text });
  const out = [];
  const pct = item.progress == null ? '' : ` ${item.progress}%`;
  if (item.status === 'ready') {
    if (item.kind === 'local') out.push(chip(item.converted ? 'On this Mac · playable copy' : 'On this Mac', 'ok'));
    else if (item.mode === 'copy') out.push(chip(`Saved · ${bytes(item.size)}`, 'ok'));
    else out.push(chip('Streams from YouTube', 'info'), item.embeddable ? null : chip('Its maker blocks this: save a copy', 'bad'));
  } else if (item.status === 'resolving') out.push(chip('Looking it up…', 'busy'));
  else if (item.status === 'queued') out.push(chip(item.kind === 'local' ? 'Waiting to convert' : 'Waiting to save', 'busy'));
  else if (item.status === 'downloading') out.push(chip(`Saving${pct}`, 'busy'));
  else if (item.status === 'converting') out.push(chip(`Converting${pct}`, 'busy'));
  else if (item.status === 'needs-convert') out.push(chip('Browsers cannot play this file type', 'bad'));
  else if (item.status === 'missing') out.push(chip('Its disk is not connected', 'quiet'));
  else if (item.status === 'failed') out.push(chip('Did not work', 'bad'));
  if (item.hiddenBy) out.push(chip({ video: 'Hidden from the family', shelf: 'Hidden with its shelf', channel: 'Hidden with its channel' }[item.hiddenBy], 'quiet'));
  return out;
}

function row(item) {
  const patch = body => act(() => api('PATCH', `items/${item.id}`, body));
  const b = (text, onclick, extra = '') => el('button', { class: `btn xs ${extra}`, type: 'button', text, onclick });
  const acts = [];
  if (item.status === 'ready' && !item.hiddenBy) acts.push(el('a', { class: 'btn xs', href: `/#watch/${item.id}`, text: 'Play' }));
  if (item.status === 'failed') acts.push(b('Try again', () => act(() => api('POST', `items/${item.id}/retry`)), 'primary'));
  if (item.status === 'needs-convert') acts.push(b('Make a playable copy', () => act(() => api('POST', `items/${item.id}/convert`)), 'primary'));
  acts.push(b('Rename', async () => { const title = await ask({ title: 'Rename', value: item.title, ok: 'Save' }); if (title) patch({ title }); }));
  acts.push(b(item.hidden ? 'Show' : 'Hide', () => patch({ hidden: !item.hidden })));
  acts.push(el('button', { class: 'btn xs iconbtn', type: 'button', text: '↑', 'aria-label': 'Move up', onclick: () => patch({ move: 'up' }) }));
  acts.push(el('button', { class: 'btn xs iconbtn', type: 'button', text: '↓', 'aria-label': 'Move down', onclick: () => patch({ move: 'down' }) }));
  if (S.shelves.length > 1) {
    acts.push(el('select', { 'aria-label': 'Shelf', onchange: e => patch({ shelf: e.target.value }) },
      S.shelves.map(s => el('option', { value: s.id, text: s.name, selected: s.id === item.shelf }))));
  }
  if (item.kind === 'youtube') {
    if (item.mode === 'stream') acts.push(b('Save a copy', () => patch({ mode: 'copy' })));
    else if (item.status !== 'resolving') {
      acts.push(b('Stream instead', async () => {
        if (await ask({ title: 'Stream this one from YouTube?', note: 'Its saved copy is deleted from this Mac. Streaming can show ads on devices without YouTube Premium.', ok: 'Stream it' })) patch({ mode: 'stream' });
      }));
    }
    acts.push(b('Remove', async () => {
      if (await ask({ title: `Remove “${item.title}”?`, note: 'It leaves Family TV and its saved copy is deleted from this Mac.', ok: 'Remove', danger: true })) act(() => api('DELETE', `items/${item.id}`));
    }, 'danger'));
  }
  const sub = [item.channel, item.duration ? clock(item.duration) : '', item.kind === 'local' ? item.where : ''].filter(Boolean).join(' · ');
  return el('div', { class: `row${item.hiddenBy || item.status === 'missing' ? ' off' : ''}` },
    el('img', { class: 'pic', src: item.thumb, alt: '', loading: 'lazy' }),
    el('div', { class: 'info' },
      el('div', { class: 'name', text: item.title }),
      sub ? el('div', { class: 'sub', text: sub }) : null,
      el('div', { class: 'badges' }, badges(item)),
      item.progress != null ? el('div', { class: 'meter' }, el('i', { style: `width:${item.progress}%` })) : null,
      item.status === 'failed' && item.error ? el('div', { class: 'sub', text: item.error }) : null),
    el('div', { class: 'acts' }, acts));
}

function drawLibrary() {
  const shape = JSON.stringify([S.shelves, S.items]);
  const box = $('#library');
  const busyInside = box.contains(document.activeElement) && document.activeElement.tagName === 'SELECT';
  if (shape === drawn || busyInside || $('#ask').open) return;
  drawn = shape;
  if (!S.shelves.length) { box.replaceChildren(el('p', { class: 'note', text: 'Nothing here yet. Paste some YouTube links above, or put videos in the folder below.' })); return; }
  const out = [];
  S.shelves.forEach((shelf, n) => {
    const mine = S.items.filter(i => i.shelf === shelf.id);
    const patch = body => act(() => api('PATCH', `shelves/${shelf.id}`, body));
    const b = (text, onclick, props = {}) => el('button', { class: 'btn xs', type: 'button', text, onclick, ...props });
    out.push(el('div', { class: 'shelfhead' },
      el('h3', {}, shelf.name, el('small', { text: plural(mine.length, 'video') }), shelf.hidden ? el('span', { class: 'badge quiet', text: 'Hidden from the family' }) : null),
      b(shelf.hidden ? 'Show shelf' : 'Hide shelf', () => patch({ hidden: !shelf.hidden }), { 'aria-pressed': String(shelf.hidden) }),
      b('Rename', async () => { const name = await ask({ title: 'Rename this shelf', value: shelf.name, ok: 'Save' }); if (name) patch({ name }); }),
      n > 0 ? b('↑', () => patch({ move: 'up' }), { class: 'btn xs iconbtn', 'aria-label': 'Move shelf up' }) : null,
      n < S.shelves.length - 1 ? b('↓', () => patch({ move: 'down' }), { class: 'btn xs iconbtn', 'aria-label': 'Move shelf down' }) : null,
      mine.length ? null : b('Delete shelf', () => act(() => api('DELETE', `shelves/${shelf.id}`)))));
    // The channels this shelf's videos come from: one press follows or unfollows each.
    const followed = shelf.follows.map(f => f.id);
    const channels = [...shelf.follows.filter(f => !shelf.channels.some(c => c.id === f.id)), ...shelf.channels].slice(0, 5);
    if (channels.length) {
      out.push(el('div', { class: 'follows' },
        channels.map(c => {
          const on = followed.includes(c.id);
          return b(on ? `Following ${c.name}` : `Follow ${c.name}`, () => patch({ follows: on ? followed.filter(id => id !== c.id) : [...followed, c.id] }), { 'aria-pressed': String(on) });
        }),
        // Everything from one channel, on whatever shelf it sits, off the family page or back on it.
        shelf.channels.slice(0, 5).map(c => b(c.hidden ? `Show ${c.name}` : `Hide ${c.name}`, () => act(() => api('POST', 'channels', { id: c.id, hidden: !c.hidden })), { 'aria-pressed': String(c.hidden) })),
        followed.length ? b('Get latest', () => pull(shelf.id)) : null));
    }
    out.push(...mine.map(row));
  });
  box.replaceChildren(...out);
}

function drawFolders() {
  const s = S.settings;
  const line = (shown, problem, remove) => el('div', { class: 'row plain' },
    el('div', { class: 'line' },
      el('span', { class: 'name grow', text: shown }),
      remove ? el('button', { class: 'btn xs', type: 'button', text: 'Stop using', onclick: remove }) : el('span', { class: 'badge ok', text: 'Always on' })),
    problem ? el('div', { class: 'sub', text: problem }) : null);
  $('#folders').replaceChildren(
    line(s.builtinFolder.path, s.builtinFolder.problem, null),
    ...s.folders.map(f => line(f.shown, f.problem, async () => {
      if (await ask({ title: 'Stop using this folder?', note: `${f.shown} stays on the Mac untouched. Its videos leave Family TV.`, ok: 'Stop using' })) act(() => api('DELETE', 'folders', { path: f.path }), '#folder-msg');
    })));
  $('#folder-scan').textContent = S.scanning ? 'Looking…' : 'Look again now';
  $('#folder-scan').disabled = S.scanning;
}

function drawFacts() {
  const ready = S.items.filter(i => i.status === 'ready' && !i.hiddenBy).length;
  const working = S.items.filter(i => ['resolving', 'queued', 'downloading', 'converting'].includes(i.status)).length;
  $('#lib-sum').textContent = [
    `${plural(ready, 'video')} on the family page`,
    working ? `${working} on the way` : '',
    `saved copies use ${bytes(S.disk.used)}`,
    S.disk.free == null ? '' : `${bytes(S.disk.free)} free on this Mac`,
  ].filter(Boolean).join(' · ');
  const last = S.lastPull;
  $('#lib-last').textContent = !last ? (S.settings.autoPull ? 'The hourly check is on.' : '')
    : `${last.auto ? 'Hourly check' : 'Last "Get latest"'} at ${new Date(last.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}: ${last.added ? plural(last.added, 'new video') : 'nothing new'}${S.settings.autoPull ? '. The hourly check is on.' : '.'}`;
  $('#set-tool').textContent = S.tools.updating ? 'Updating the downloader…' : `Downloader: yt-dlp ${S.tools.ytDlp || 'not found'}`;
  $('#set-update').disabled = S.tools.updating;
  if (S.tools.updateMessage) say('#set-msg', S.tools.updateMessage);
  const recent = S.notices.filter(n => Date.now() - n.at < 10 * 60000 && n.at > addedAt);
  if (recent.length) say('#add-msg', recent.map(n => el('div', { text: n.error ? `A playlist could not be opened: ${n.error}` : `Playlist opened: ${plural(n.added, 'new video')}.` })), recent.some(n => n.error));
}

// ---------- doing things ----------

async function pull(shelf) {
  $('#lib-pull').disabled = true;
  say('#lib-msg', 'Looking for new videos…');
  try {
    const r = await api('POST', 'pull', shelf ? { shelf } : {});
    const parts = [];
    if (!r.channels) parts.push('No shelf follows a channel yet. Press "Follow …" under a shelf first.');
    else if (!r.added) parts.push(`Nothing new from the ${plural(r.channels, 'channel')} you follow.`);
    else parts.push(`Added ${plural(r.added, 'new video')}: ${r.shelves.map(s => `${s.added} on ${s.name}`).join(', ')}.`, r.mode === 'copy' ? 'They are being saved to this Mac.' : 'They stream from YouTube.');
    say('#lib-msg', [...parts, ...r.problems].join(' '), !r.added && r.problems.length > 0);
  } catch (e) { say('#lib-msg', e.message, true); }
  $('#lib-pull').disabled = false;
  await refresh();
}
$('#lib-pull').addEventListener('click', () => pull());

let addedAt = Date.now();
$('#add-go').addEventListener('click', async () => {
  const text = $('#add-text').value;
  if (!text.trim()) return say('#add-msg', 'Paste at least one YouTube link first.', true);
  const fresh = $('#add-shelf').value === '+';
  if (fresh && !$('#add-newshelf').value.trim()) { $('#add-newshelf').focus(); return say('#add-msg', 'Give the new shelf a name.', true); }
  const mode = document.querySelector('input[name="mode"]:checked')?.value || 'copy';
  $('#add-go').disabled = true;
  try {
    addedAt = Date.now() - 1;
    const r = await api('POST', 'add', { text, mode, ...(fresh ? { newShelf: $('#add-newshelf').value } : { shelf: $('#add-shelf').value }) });
    const parts = [];
    if (r.added) parts.push(`Added ${plural(r.added, 'video')}.`);
    if (r.already) parts.push(`${plural(r.already, 'video')} already in the library.`);
    if (r.playlists) parts.push(`Opening ${plural(r.playlists, 'playlist')}: their videos appear below in a moment.`);
    if (!parts.length && !r.rejected.length) parts.push('Nothing to add.');
    const message = [el('div', { text: parts.join(' ') })];
    if (r.rejected.length) message.push(el('div', { text: 'Skipped:' }), el('ul', {}, r.rejected.map(x => el('li', { text: `${x.line}: ${x.reason}` }))));
    say('#add-msg', message, !r.added && !r.playlists && !r.already);
    if (r.added || r.playlists || r.already) { $('#add-text').value = ''; $('#add-newshelf').value = ''; }
    await refresh();
    if (r.shelf) { $('#add-shelf').value = r.shelf; $('#add-newshelf').hidden = true; }
  } catch (e) { say('#add-msg', e.message, true); }
  $('#add-go').disabled = false;
});

$('#shelf-new').addEventListener('click', async () => {
  const name = await ask({ title: 'Name of the new shelf', value: '', ok: 'Add shelf' });
  if (name) act(() => api('POST', 'shelves', { name }));
});

$('#folder-add').addEventListener('click', () => act(async () => {
  const typed = $('#folder-path').value.trim();
  if (!typed) throw new Error('Type the folder, such as ~/Movies/Kids.');
  await api('POST', 'folders', { path: typed });
  $('#folder-path').value = '';
}, '#folder-msg'));
$('#folder-scan').addEventListener('click', () => act(() => api('POST', 'rescan'), '#folder-msg'));

const setting = body => act(() => api('PATCH', 'settings', body), '#set-msg');
$('#set-name').addEventListener('change', e => setting({ name: e.target.value }));
$('#set-quality').addEventListener('change', e => setting({ quality: Number(e.target.value) }));
$('#set-autoplay').addEventListener('change', e => setting({ autoplayNext: e.target.checked }));
$('#set-open').addEventListener('change', e => setting({ openSearch: e.target.checked }));
$('#set-lockpin').addEventListener('change', e => setting({ lockPin: e.target.checked }));
$('#set-pull').addEventListener('change', e => setting({ autoPull: e.target.checked }));
$('#set-cookies').addEventListener('change', e => setting({ cookiesFrom: e.target.value }));
$('#set-update').addEventListener('click', () => act(() => api('POST', 'update-downloader'), '#set-msg'));
$('#set-pin').addEventListener('click', async () => {
  const pin = await ask({ title: 'New parent PIN', note: '4 to 12 digits.', value: '', ok: 'Change it', secret: true });
  if (pin) act(async () => { await api('POST', 'pin', { pin }); say('#set-msg', 'The PIN is changed.'); }, '#set-msg');
});

document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#main').hidden) refresh(); });
boot();
