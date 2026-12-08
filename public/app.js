// The family page: a searchable grid of the videos a parent picked, and a watch page. Nothing here links out of
// the library: the "Up next" list is the parent's own shelves, never anyone's suggestions.
'use strict';

const $ = sel => document.querySelector(sel);
function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v;              // only ever our own icon markup
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid);
  return node;
}
const svg = d => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const ICON = {
  play: svg('M7 4.600v14.800a1 1 0 0 0 1.500.9l12.300-7.400a1 1 0 0 0 0-1.800L8.500 3.700A1 1 0 0 0 7 4.600z'),
  pause: svg('M6.500 4h3A1.500 1.500 0 0 1 11 5.500v13A1.500 1.500 0 0 1 9.500 20h-3A1.500 1.500 0 0 1 5 18.500v-13A1.500 1.500 0 0 1 6.500 4zm8 0h3A1.500 1.500 0 0 1 19 5.500v13a1.500 1.500 0 0 1-1.500 1.500h-3a1.500 1.500 0 0 1-1.500-1.500v-13A1.500 1.500 0 0 1 14.500 4z'),
  again: svg('M12 4a8 8 0 1 1-7.700 10.200 1.400 1.400 0 0 1 2.700-.8A5.200 5.200 0 1 0 8.300 8.300l1.500 1.500a.8.8 0 0 1-.6 1.400H4.300a.8.8 0 0 1-.8-.8V5.500a.8.8 0 0 1 1.400-.6l1.400 1.400A8 8 0 0 1 12 4z'),
  sound: svg('M4 9.500h3.200l4.500-3.800a.8.8 0 0 1 1.300.6v11.400a.8.8 0 0 1-1.300.6l-4.500-3.800H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1zm12.300-1.300a1.200 1.200 0 0 1 1.700 0 5.400 5.400 0 0 1 0 7.600 1.200 1.200 0 1 1-1.700-1.700 3 3 0 0 0 0-4.200 1.200 1.200 0 0 1 0-1.700z'),
  quiet: svg('M4 9.500h3.200l4.500-3.800a.8.8 0 0 1 1.300.6v11.400a.8.8 0 0 1-1.300.6l-4.500-3.800H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1zm11.400-.1a1.200 1.200 0 0 1 1.700 0l1.400 1.400 1.400-1.400a1.200 1.200 0 1 1 1.700 1.700L20.200 12.500l1.400 1.400a1.200 1.200 0 1 1-1.700 1.700l-1.400-1.400-1.400 1.400a1.200 1.200 0 1 1-1.700-1.700l1.400-1.400-1.400-1.400a1.200 1.200 0 0 1 0-1.700z'),
  full: svg('M5.500 4h4a1.300 1.300 0 0 1 0 2.600H6.600v2.900a1.300 1.300 0 0 1-2.600 0v-4A1.500 1.500 0 0 1 5.500 4zm9 0h4A1.500 1.500 0 0 1 20 5.500v4a1.300 1.300 0 0 1-2.600 0V6.600h-2.900a1.300 1.300 0 0 1 0-2.600zM5.300 13.200a1.300 1.300 0 0 1 1.300 1.300v2.900h2.900a1.300 1.300 0 0 1 0 2.600h-4A1.500 1.500 0 0 1 4 18.500v-4a1.300 1.300 0 0 1 1.300-1.300zm13.400 0a1.300 1.300 0 0 1 1.300 1.300v4a1.500 1.500 0 0 1-1.500 1.500h-4a1.300 1.300 0 0 1 0-2.600h2.900v-2.900a1.300 1.300 0 0 1 1.300-1.300z'),
  cast: svg('M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-7v-2h6V7H4v2.500H2V6a1 1 0 0 1 1-1zM2 17a2 2 0 0 1 2 2H2zm0-3.500a5.500 5.500 0 0 1 5.500 5.500h-2A3.500 3.500 0 0 0 2 15.500zm0-3.500a9 9 0 0 1 9 9H9a7 7 0 0 0-7-7z'),
  tv: svg('M4 5h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-5v1.500h2a.750.750 0 0 1 0 1.500H7a.750.750 0 0 1 0-1.500h2V18H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm0 2v9h16V7z'),
  lock: svg('M12 2a5 5 0 0 1 5 5v2h1a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2h1V7a5 5 0 0 1 5-5zm6 9H6v9h12zm-6 2.500a1.500 1.500 0 0 1 1 2.620V18h-2v-1.880a1.500 1.500 0 0 1 1-2.620zM12 4a3 3 0 0 0-3 3v2h6V7a3 3 0 0 0-3-3z'),
  screen: '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M11 3.500l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"/><rect x="3" y="8" width="26" height="18" rx="5"/></svg>',
};

function clock(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = n => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

// Where each video was left off, kept on this device.
const places = {
  all() { try { return JSON.parse(localStorage.getItem('ftv.places') || '{}') || {}; } catch { return {}; } },
  get(id) { return this.all()[id] || null; },
  write(all) { try { localStorage.setItem('ftv.places', JSON.stringify(all)); } catch { /* private window: play on without it */ } },
  set(id, t, d) {
    const all = this.all();
    all[id] = { t: Math.floor(t), d: Math.floor(d || 0), at: Date.now() };
    const ids = Object.keys(all);
    if (ids.length > 300) ids.sort((a, b) => all[a].at - all[b].at).slice(0, ids.length - 300).forEach(k => delete all[k]);
    this.write(all);
  },
  clear(id) { const all = this.all(); delete all[id]; this.write(all); },
  // Worth going back to: past the opening, and not just the credits left.
  unfinished(id) { const p = this.get(id); return p && p.t > 15 && (!p.d || p.t < p.d - 20) ? p : null; },
};

const state = {
  lib: null, chip: 'all', q: '', item: null, pushed: false, timer: null,
  found: { q: '', busy: false, error: '', results: [] },    // the last YouTube search
  added: new Set(), adding: null,
  view: 'home', noted: false,
  extra: new Map(),                                         // videos from the history that are not on a shelf
};
const items = () => (state.lib ? state.lib.shelves.flatMap(s => s.items) : []);
const mine = id => items().find(i => i.id === id);
// A video of ours, or one that a YouTube search just turned up.
const find = id => mine(id) || state.found.results.find(i => i.id === id) || state.extra.get(id);
const shelfOf = id => state.lib.shelves.find(s => s.items.some(i => i.id === id));
// The grey line under a title: the channel, or for the Mac's own videos the shelf they sit on.
const byline = item => item.channel || shelfOf(item.id)?.name || '';

// ---------- pieces ----------

function avatar(name) {
  const s = (name || '?').trim() || '?';
  let hue = 0;
  for (const ch of s) hue = (hue * 31 + ch.codePointAt(0)) % 360;
  return el('span', { class: 'avatar', style: `background:hsl(${hue} 46% 42%)`, 'aria-hidden': 'true', text: [...s][0].toUpperCase() });
}

function thumb(item) {
  const place = places.unfinished(item.id);
  return el('div', { class: 'thumb' },
    el('img', { src: item.thumb, alt: '', loading: 'lazy', decoding: 'async' }),
    item.duration ? el('span', { class: 'dur', text: clock(item.duration) }) : null,
    place && place.d ? el('div', { class: 'seen' }, el('i', { style: `width:${Math.min(100, place.t / place.d * 100).toFixed(1)}%` })) : null);
}

// A link, so it can be opened in a new tab; a plain click plays it right here, which lets the sound start.
function link(cls, item, pick, ...kids) {
  return el('a', {
    class: cls, href: `#watch/${item.id}`,
    onclick: e => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); pick(item); },
  }, kids);
}
function words(item) {
  const by = byline(item);
  return el('div', { class: 'words' }, el('h3', { class: 't', text: item.title, title: item.title }), by ? el('div', { class: 'c', text: by }) : null);
}
const card = item => link('card', item, i => open(i.id, true), thumb(item), el('div', { class: 'meta' }, avatar(byline(item) || item.title), words(item)));
const mini = item => link('mini', item, i => replace(i.id), thumb(item), words(item));

// A titled grid. A grown-up's device gets a "Hide" button beside a shelf's name.
function section(title, list, shelf) {
  const hide = shelf && state.lib.parent ? el('button', { class: 'btn xs', type: 'button', text: 'Hide shelf', onclick: () => setHidden('shelf', shelf.id, shelf.name, true) }) : null;
  const head = title && hide ? el('div', { class: 's-head' }, el('h2', { text: title }), hide) : title ? el('h2', { text: title }) : null;
  return el('section', {}, head, el('div', { class: 'grid' }, list.map(card)));
}

// Hide or show a whole shelf or a whole channel on the family page. Only a grown-up's device can.
async function setHidden(kind, id, name, hidden) {
  const r = await fetch(kind === 'shelf' ? `/api/admin/shelves/${id}` : '/api/admin/channels', {
    method: kind === 'shelf' ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json', 'X-Family-TV': '1' },
    body: JSON.stringify(kind === 'shelf' ? { hidden } : { id, hidden }),
  }).catch(() => null);
  if (!r || !r.ok) { toast(r && r.status === 401 ? 'This device is locked again. Unlock it with the lock button.' : 'It did not work. Try again.'); return; }
  if (hidden) toast(`“${name}” is hidden from the family page.`, 10000, 'Undo', () => setHidden(kind, id, name, false));
  else toast(`“${name}” is showing again.`);
  if (hidden && state.item) go('');                   // the video on screen may be one of the hidden ones
  await load();
}
// A video YouTube search found. A grown-up's device gets a button to put it on a shelf.
function resultCard(found) {
  const item = mine(found.id) || found;
  const pick = i => open(i.id, true);
  const by = byline(item);
  const tag = mine(found.id) || state.added.has(found.id) ? el('span', { class: 'badge ok', text: 'In your library' })
    : state.lib.parent ? el('button', { class: 'btn xs', type: 'button', text: '+ Add', onclick: () => askAdd(found) }) : null;
  return el('div', { class: 'card' },
    link('', item, pick, thumb(item)),
    el('div', { class: 'meta' }, avatar(by || item.title),
      el('div', { class: 'words' }, link('t', item, pick, item.title), by ? el('div', { class: 'c', text: by }) : null, tag ? el('div', { class: 'tagline' }, tag) : null)));
}

function foundSection() {
  const f = state.found;
  const q = state.q.trim();
  const body = f.q !== q ? el('button', { class: 'btn', type: 'button', text: `Search YouTube for “${q}”`, onclick: searchYouTube })
    : f.busy ? el('p', { class: 'found-note', text: 'Searching YouTube…' })
    : f.error ? el('p', { class: 'found-note', text: f.error })
    : !f.results.length ? el('p', { class: 'found-note', text: 'YouTube has nothing for that.' })
    : el('div', { class: 'grid' }, f.results.map(resultCard));
  return el('section', {}, el('h2', { text: 'From YouTube' }), body);
}

async function searchYouTube() {
  const q = state.q.trim();
  if (!q || !state.lib || !state.lib.youtubeSearch) return;
  const f = state.found = { q, busy: true, error: '', results: [] };
  if (!state.item) render();
  try {
    const r = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { cache: 'no-store' });
    const j = await r.json().catch(() => ({}));
    if (state.found !== f) return;                      // a newer search took over
    if (r.status === 401) { state.lib.youtubeSearch = state.lib.parent = false; }
    else if (!r.ok) f.error = j.error || 'YouTube search did not work. Try again.';
    else {
      f.results = j.results.map(x => ({
        id: `y-${x.ytId}`, ytId: x.ytId, title: x.title, channel: x.channel, duration: x.duration,
        thumb: `https://i.ytimg.com/vi/${x.ytId}/mqdefault.jpg`, play: 'youtube', outside: true,
      }));
    }
  } catch { if (state.found === f) f.error = 'The Mac did not answer. Try again.'; }
  f.busy = false;
  if (!state.item && state.found === f) render();
}

// The "add to a shelf" box.
function askAdd(found) {
  const pick = $('#add-shelf');
  state.adding = found;
  $('#add-title').textContent = found.title;
  pick.replaceChildren(...(state.lib.allShelves || []).map(s => el('option', { value: s.id, text: s.name })), el('option', { value: '+', text: 'A new shelf…' }));
  let last = '';
  try { last = localStorage.getItem('ftv.shelf') || ''; } catch { /* no storage: start at the first shelf */ }
  if ([...pick.options].some(o => o.value === last)) pick.value = last;
  $('#add-new').value = '';
  $('#add-new').hidden = pick.value !== '+';
  $('#add-how').textContent = state.lib.defaultMode === 'copy' ? 'It will be saved to this Mac. You can change that on the grown-ups page.' : 'It will stream from YouTube. You can change that on the grown-ups page.';
  $('#add-msg').hidden = true;
  $('#addbox').showModal();
  if (pick.value === '+') $('#add-new').focus();
}
$('#add-shelf').addEventListener('change', () => { const fresh = $('#add-shelf').value === '+'; $('#add-new').hidden = !fresh; if (fresh) $('#add-new').focus(); });
$('#add-cancel').addEventListener('click', () => $('#addbox').close());
$('#add-form').addEventListener('submit', async e => {
  e.preventDefault();
  const found = state.adding;
  const shelf = $('#add-shelf').value;
  const name = $('#add-new').value.trim();
  if (!found) return;
  if (shelf === '+' && !name) { $('#add-new').focus(); return; }
  $('#add-ok').disabled = true;
  try {
    const r = await fetch('/api/admin/add', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Family-TV': '1' },
      body: JSON.stringify({ text: found.ytId, ...(shelf === '+' ? { newShelf: name } : { shelf }) }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(r.status === 401 ? 'This device is locked again. Unlock it with the lock button.' : j.error || 'It did not work. Try again.');
    try { localStorage.setItem('ftv.shelf', j.shelf || ''); } catch { /* fine without */ }
    state.added.add(found.id);
    $('#addbox').close();
    if (state.item) drawActs(state.item); else render();
    await load();
    setTimeout(load, 6000);                             // by then the Mac has looked the video up
  } catch (err) {
    $('#add-msg').textContent = err.message;
    $('#add-msg').hidden = false;
  }
  $('#add-ok').disabled = false;
});

// "Get latest": the newest videos from the channels the shelves follow. Only on a grown-up's device.
function toast(text, ms = 7000, label = '', action = null) {
  const box = $('#toast');
  box.replaceChildren(text, ...(label ? [el('button', { type: 'button', text: label, onclick: () => { box.hidden = true; action(); } })] : []));
  box.hidden = false;
  clearTimeout(toast.timer);
  if (ms) toast.timer = setTimeout(() => { box.hidden = true; }, ms);
}
$('#pull').addEventListener('click', async () => {
  const button = $('#pull');
  button.disabled = true;
  toast('Looking for new videos…', 0);
  try {
    const r = await fetch('/api/admin/pull', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Family-TV': '1' }, body: '{}' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(r.status === 401 ? 'This device is locked again. Unlock it with the lock button.' : j.error || 'It did not work. Try again.');
    toast(!j.channels ? 'No shelf follows a channel yet. Press "Follow" under a shelf on the grown-ups page first.'
      : j.added ? `Added ${j.added} new video${j.added === 1 ? '' : 's'}: ${j.shelves.map(s => `${s.added} on ${s.name}`).join(', ')}.`
      : 'Nothing new from the channels you follow.');
    await load();
    if (j.added) setTimeout(() => { if (!state.item) load(); }, 5000);   // by then their thumbnails are in
  } catch (err) { toast(err.message); }
  button.disabled = false;
});

function empty(title, text) {
  return el('div', { class: 'empty' }, el('div', { html: ICON.screen }), el('h2', { text: title }), el('p', { text }));
}

// ---------- home ----------

function render() {
  const lib = state.lib;
  $('#brand-name').textContent = lib.name;
  document.title = state.item ? `${state.item.title} - ${lib.name}` : lib.name;
  $('#lock-shut').toggleAttribute('hidden', !!lib.parent);
  $('#lock-open').toggleAttribute('hidden', !lib.parent);
  $('#lock').title = lib.parent ? 'Grown-ups (this device is unlocked)' : 'Grown-ups';
  $('#q').placeholder = lib.youtubeSearch ? 'Search YouTube' : 'Search';
  $('#pull').hidden = !lib.parent;
  drawGuide();
  const feed = $('#feed');
  const chips = $('#chips');
  if (!lib.shelves.length && !(state.q.trim() && lib.youtubeSearch)) {
    chips.hidden = true;
    feed.replaceChildren(empty('Nothing to watch yet', 'A grown-up can add videos with the lock button at the top.'));
    return;
  }
  if (state.chip !== 'all' && !lib.shelves.some(s => s.id === state.chip)) state.chip = 'all';
  const chip = (id, name) => el('button', {
    type: 'button', 'aria-pressed': String(!state.q && state.chip === id), text: name,
    onclick: () => { state.chip = id; state.q = ''; $('#q').value = ''; render(); window.scrollTo(0, 0); },
  });
  chips.hidden = lib.shelves.length < 2;
  chips.replaceChildren(chip('all', 'All'), ...lib.shelves.map(s => chip(s.id, s.name)));

  const q = state.q.trim().toLowerCase();
  if (q) {
    const wanted = q.split(/\s+/);
    const hits = items().filter(i => { const hay = `${i.title} ${i.channel} ${shelfOf(i.id).name}`.toLowerCase(); return wanted.every(w => hay.includes(w)); });
    // An unlocked device also gets YouTube itself; any other device searches only what a parent picked.
    if (lib.youtubeSearch) feed.replaceChildren(...(hits.length ? [section('In your library', hits)] : []), foundSection());
    else feed.replaceChildren(hits.length ? section(`Results for “${state.q.trim()}”`, hits) : empty('No videos match', 'These are the videos a grown-up picked. A grown-up can search all of YouTube after unlocking with the lock button.'));
    return;
  }
  if (state.chip !== 'all') { const one = lib.shelves.find(s => s.id === state.chip); feed.replaceChildren(section(lib.parent ? one.name : '', one.items, one)); return; }
  const going = items().map(i => ({ i, p: places.unfinished(i.id) })).filter(x => x.p).sort((a, b) => b.p.at - a.p.at).slice(0, 4);
  feed.replaceChildren(...(going.length ? [section('Continue watching', going.map(x => x.i))] : []), ...lib.shelves.map(s => section(s.name, s.items, s)));
}

async function load() {
  try {
    const r = await fetch('/api/library', { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    state.lib = await r.json();
  } catch {
    if (!state.lib) $('#feed').replaceChildren(empty('Family TV is not answering', 'Ask a grown-up to check that it is running on the Mac.'));
    return;
  }
  render();
  if (!lock.checked) { lock.checked = true; lockResume(); }
}

$('#search').addEventListener('submit', e => {
  e.preventDefault();
  state.q = $('#q').value;
  $('#q').blur();
  if (state.item) goHome(); else render();
  searchYouTube();
});
$('#q').addEventListener('input', () => { state.q = $('#q').value; if (!state.item && state.lib) render(); });
$('#logo').addEventListener('click', e => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
  e.preventDefault();
  state.q = '';
  state.chip = 'all';
  $('#q').value = '';
  if (state.item) goHome(); else { render(); window.scrollTo(0, 0); }
});

// ---------- watch ----------

const vid = $('#vid');
const yt = { box: $('#yt'), frame: $('#yt-frame'), shield: $('#yt-shield'), hint: $('#yt-hint'), curtain: $('#yt-curtain'), bar: $('#yt-bar'), player: null, api: null, tick: null, gate: null, seeking: false };

// The screen lock (further down): on, and what it is waiting for.
const lock = { on: false, full: false, checked: false, hide: null, hold: null, idle: null, pin: '', busy: false };
const lockpane = $('#lockpane');

function note(message) {
  $('#p-note-text').textContent = message;
  $('#p-note').hidden = false;
  $('#p-play').hidden = true;
}

// What follows this video: the rest of its shelf in order, then the shelves after it.
function queue(item) {
  const shelves = state.lib.shelves;
  const at = shelves.findIndex(s => s.items.some(i => i.id === item.id));
  // Not one of ours (opened from a YouTube search): the only things offered next are the rest of that search.
  if (at < 0) return { next: null, head: 'More results', list: state.found.results.filter(i => i.id !== item.id).map(i => mine(i.id) || i).slice(0, 40) };
  const mates = shelves[at].items;
  const here = mates.findIndex(i => i.id === item.id);
  const others = [...shelves.slice(at + 1), ...shelves.slice(0, at)].flatMap(s => s.items);
  return { next: mates[here + 1] || null, head: 'Up next', list: [...mates.slice(here + 1), ...mates.slice(0, here), ...others].slice(0, 60) };
}

function open(id, tapped) {
  const item = find(id);
  if (!item) { history.replaceState(null, '', location.pathname); return close(); }
  stop();
  state.item = item;
  if (tapped) { history.pushState({ watch: id }, '', `#watch/${id}`); state.pushed = true; }
  if (lock.on) lockSave(id);                           // a locked screen that moved on to the next video
  state.noted = false;
  setView('watch');
  $('#p-title').textContent = item.title;
  const by = byline(item);
  $('#p-owner').replaceChildren(avatar(by || item.title), el('span', { text: by }));
  const q = queue(item);
  $('#next-head').textContent = q.list.length ? q.head : '';
  drawActs(item);
  $('#next').replaceChildren(...q.list.map(mini));
  document.title = `${item.title} - ${state.lib.name}`;
  window.scrollTo(0, 0);
  if (item.play === 'youtube') return startYouTube(item);
  yt.bar.hidden = true;
  vid.hidden = false;
  vid.poster = item.thumb;
  vid.src = item.src;
  const place = places.unfinished(item.id);
  if (place) vid.addEventListener('loadedmetadata', () => { if (state.item === item) vid.currentTime = place.t; }, { once: true });
  // Sound can only start from a tap. Opened by a tap: play now. Opened another way (a reload): wait for one.
  if (tapped) vid.play().catch(() => { $('#p-play').hidden = false; });
  else $('#p-play').hidden = false;
}

// Under the title of a video that isn't ours yet: the button that adds it (on a grown-up's device).
function drawActs(item) {
  const box = $('#p-acts');
  const parent = state.lib.parent;
  const ours = mine(item.id);
  const kids = [];
  if (item.outside) {
    if (ours || state.added.has(item.id)) kids.push(el('span', { class: 'badge ok', text: 'In your library' }));
    else if (parent) kids.push(el('button', { class: 'btn', type: 'button', text: '+ Add to a shelf', onclick: () => askAdd(item) }));
  }
  // One of ours, on a grown-up's device: hide everything from its channel, or its whole shelf.
  if (ours && parent) {
    const shelf = shelfOf(item.id);
    if (ours.channelId) kids.push(el('button', { class: 'btn', type: 'button', text: `Hide all from ${ours.channel || 'this channel'}`, onclick: () => setHidden('channel', ours.channelId, ours.channel || 'This channel', true) }));
    if (shelf) kids.push(el('button', { class: 'btn', type: 'button', text: `Hide the shelf “${shelf.name}”`, onclick: () => setHidden('shelf', shelf.id, shelf.name, true) }));
  }
  box.replaceChildren(...kids);
  box.hidden = !kids.length;
}

function stop() {
  clearInterval(state.timer);
  clearInterval(yt.tick);
  clearTimeout(yt.gate);
  state.timer = yt.tick = yt.gate = null;
  vid.pause();
  vid.removeAttribute('src');
  vid.removeAttribute('poster');
  vid.load();
  vid.hidden = true;
  if (yt.player) { try { yt.player.destroy(); } catch { /* already gone */ } yt.player = null; }
  yt.frame.replaceChildren();
  yt.box.hidden = true;
  yt.bar.hidden = true;
  setGate(false);
  for (const id of ['#p-end', '#p-note', '#p-play']) $(id).hidden = true;
}

function leaveFullScreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else if (document.webkitFullscreenElement) document.webkitExitFullscreen();
  if (vid.webkitDisplayingFullscreen && vid.webkitExitFullscreen) vid.webkitExitFullscreen();   // iPhone's own video screen
}

function close() {
  lockEnd();
  leaveFullScreen();
  stop();
  state.item = null;
  state.pushed = false;
  // What is behind the player: the history page or the grid.
  if (location.hash === '#history') { setView('history'); document.title = `History - ${state.lib ? state.lib.name : 'Family TV'}`; loadHistory(); }
  else { setView('home'); if (state.lib) render(); }
}

// To the grid ('') or the history page ('#history'), as a step the Back button can undo.
function go(hash) {
  if (location.hash !== hash) history.pushState(null, '', hash || location.pathname);
  drawer(false);
  close();
  window.scrollTo(0, 0);
}
const goHome = () => go('');

function finished() {
  const item = state.item;
  if (!item) return;
  places.clear(item.id);
  if (!lock.on) leaveFullScreen();                     // a locked screen stays as it is for the next video
  const { next } = queue(item);
  const count = el('div', { class: 'e-count' });
  const acts = el('div', { class: 'e-acts' },
    el('button', { class: 'ebtn', type: 'button', html: `${ICON.again}<span>Replay</span>`, onclick: () => replace(item.id) }),
    next ? el('button', { class: 'ebtn solid', type: 'button', html: `${ICON.play}<span>Play next</span>`, onclick: () => replace(next.id) }) : null);
  const end = $('#p-end');
  end.replaceChildren(...(next ? [el('div', { class: 'e-label', text: 'Up next' }), el('div', { class: 'e-next' }, thumb(next), el('div', { class: 't', text: next.title })), count] : []), acts);
  end.hidden = false;
  if (state.lib.autoplayNext && next) {
    let left = 8;
    const cancel = el('button', { class: 'ebtn', type: 'button', text: 'Cancel', onclick: () => { clearInterval(state.timer); count.textContent = ''; cancel.remove(); } });
    acts.prepend(cancel);
    const show = () => { count.textContent = `Starts in ${left}`; };
    show();
    state.timer = setInterval(() => { if (--left <= 0) { clearInterval(state.timer); replace(next.id); } else show(); }, 1000);
  }
}

// Moves to another video without adding a step to the Back button.
function replace(id) {
  history.replaceState({ watch: id }, '', `#watch/${id}`);
  open(id, false);
  play();
}
function play() {
  $('#p-play').hidden = true;
  if (state.item && state.item.play === 'file') vid.play().catch(() => { $('#p-play').hidden = false; });
}

vid.addEventListener('timeupdate', () => {
  const item = state.item;
  if (!item || item.play !== 'file' || vid.seeking) return;
  if (Math.abs((places.get(item.id)?.t || 0) - vid.currentTime) >= 5) places.set(item.id, vid.currentTime, vid.duration);
});
vid.addEventListener('playing', () => { $('#p-play').hidden = true; noteWatched(); });
vid.addEventListener('ended', finished);
vid.addEventListener('error', () => { if (state.item && vid.getAttribute('src')) note('This video would not play on this device. Ask a grown-up to take a look.'); });
$('#p-play').addEventListener('click', play);

// ---------- YouTube's own player, kept behind glass ----------
// Used only for videos a parent chose to stream instead of saving. The shield covers the picture so the
// title, the logo, the end cards and "more videos" can't be tapped; our own buttons drive it instead.

function loadYouTube() {
  yt.api ||= new Promise((resolve, reject) => {
    window.onYouTubeIframeAPIReady = () => resolve(window.YT);
    const s = el('script', { src: 'https://www.youtube.com/iframe_api' });
    s.onerror = () => { yt.api = null; s.remove(); reject(new Error('offline')); };
    document.head.append(s);
  });
  return yt.api;
}

// Phones refuse to start a video unless the tap lands on the player itself: the gate opens a window in the shield
// (and in the lock pane, when the screen is locked) over the middle, where YouTube's play button is.
function setGate(on) {
  const was = yt.shield.classList.contains('gate');
  yt.shield.classList.toggle('gate', on);
  yt.hint.hidden = !on;
  lockpane.classList.toggle('gate', on);
  if (on !== was && lock.on && $('#lk-pad').hidden) lockHint();
}

function curtain(on, item = state.item) {
  yt.curtain.hidden = !on;
  if (on && item) yt.curtain.style.backgroundImage = `url("${item.thumb}")`;
  $('#p-play').hidden = !on;
}

async function startYouTube(item) {
  vid.hidden = true;
  yt.box.hidden = false;
  yt.bar.hidden = false;
  setGate(false);
  curtain(true, item);
  $('#p-play').hidden = true;
  $('#yt-play').innerHTML = ICON.play;
  $('#yt-mute').innerHTML = ICON.sound;
  $('#yt-full').innerHTML = ICON.full;
  $('#yt-lock').innerHTML = ICON.lock;
  $('#yt-cast').innerHTML = ICON.cast;
  $('#yt-full').hidden = !(document.fullscreenEnabled || document.webkitFullscreenEnabled);
  $('#yt-seek').value = 0;
  $('#yt-now').textContent = '0:00';
  $('#yt-len').textContent = clock(item.duration);
  let YT;
  try { YT = await loadYouTube(); } catch { if (state.item === item) note('YouTube could not be reached. Check the internet and try again.'); return; }
  if (state.item !== item) return;
  const holder = el('div');
  yt.frame.replaceChildren(holder);
  const place = places.unfinished(item.id);
  yt.player = new YT.Player(holder, {
    width: '100%', height: '100%', videoId: item.ytId,
    playerVars: { autoplay: 1, controls: 0, disablekb: 1, fs: 0, rel: 0, iv_load_policy: 3, playsinline: 1, origin: location.origin, ...(place ? { start: place.t } : {}) },
    events: {
      onReady: () => {
        if (state.item !== item) return;
        yt.player.playVideo();
        // If it hasn't started by itself, let one tap through to YouTube's play button (see setGate).
        yt.gate = setTimeout(() => {
          const s = yt.player && yt.player.getPlayerState ? yt.player.getPlayerState() : -1;
          if (s === 1 || s === 3) return;
          curtain(false);
          setGate(true);
        }, 2500);
      },
      onStateChange: e => {
        if (state.item !== item) return;
        const playing = e.data === 1;
        $('#yt-play').innerHTML = playing ? ICON.pause : ICON.play;
        if (playing) noteWatched();
        if (playing || e.data === 3) {
          clearTimeout(yt.gate);
          setGate(false);
          curtain(false);
        } else if (e.data === 2) curtain(true);       // paused: cover YouTube's "more videos" strip
        else if (e.data === 0) { curtain(true); $('#p-play').hidden = true; finished(); }
      },
      onError: e => {
        if (state.item !== item) return;
        clearTimeout(yt.gate);
        note([101, 150, 153].includes(e.data) ? 'This video can only play on YouTube itself. Ask a grown-up to save a copy instead.' : 'YouTube could not play this video. Ask a grown-up to take a look.');
      },
    },
  });
  yt.tick = setInterval(() => {
    const p = yt.player;
    if (!p || !p.getCurrentTime || state.item !== item) return;
    const t = p.getCurrentTime() || 0;
    const d = p.getDuration() || item.duration || 0;
    $('#yt-now').textContent = clock(t);
    $('#yt-len').textContent = clock(d);
    if (!yt.seeking && d) $('#yt-seek').value = Math.round(t / d * 1000);
    if (p.getPlayerState() === 1 && Math.abs((places.get(item.id)?.t || 0) - t) >= 5) places.set(item.id, t, d);
  }, 500);
}

function ytToggle() {
  const p = yt.player;
  if (!p || !p.getPlayerState) return;
  if (p.getPlayerState() === 1) p.pauseVideo(); else p.playVideo();
}
yt.shield.addEventListener('click', ytToggle);
yt.curtain.addEventListener('click', ytToggle);
$('#yt-play').addEventListener('click', ytToggle);
$('#p-play').addEventListener('click', () => { if (state.item && state.item.play === 'youtube') ytToggle(); });
$('#yt-mute').addEventListener('click', () => {
  const p = yt.player;
  if (!p || !p.isMuted) return;
  if (p.isMuted()) { p.unMute(); $('#yt-mute').innerHTML = ICON.sound; } else { p.mute(); $('#yt-mute').innerHTML = ICON.quiet; }
});
$('#yt-seek').addEventListener('input', () => { yt.seeking = true; });
$('#yt-seek').addEventListener('change', e => {
  yt.seeking = false;
  const p = yt.player;
  if (p && p.getDuration) p.seekTo((Number(e.target.value) / 1000) * (p.getDuration() || 0), true);
});
$('#yt-full').addEventListener('click', () => {
  const box = $('#player');         // the picture and our buttons together
  if (document.fullscreenElement || document.webkitFullscreenElement) leaveFullScreen();
  else (box.requestFullscreen || box.webkitRequestFullscreen).call(box);
});

// ---------- playing on a TV ----------
// "Cast" asks the Mac which TVs are at home and tells it to play this video on one. The Mac does the casting,
// so this works the same from a phone, a tablet or a computer. A strip along the bottom then shows what is on
// the TV, with Pause and Stop.

const cast = { busy: false, tvs: null, blocked: false, on: null };       // on: { tv, name, title, paused }
const send = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Family-TV': '1' }, body: JSON.stringify(body) });

function drawTvs(message) {
  const list = $('#cast-list');
  if (message) { list.replaceChildren(el('p', { class: 'note', text: message })); return; }
  list.replaceChildren(...cast.tvs.map(tv => el('button', { class: 'tvpick', type: 'button', disabled: cast.busy, onclick: () => castStart(tv) },
    el('span', { html: ICON.tv }), el('span', {}, el('b', { text: tv.name }), tv.model ? el('small', { text: tv.model }) : null))));
}

async function castMenu(fresh) {
  const box = $('#castbox');
  if (!state.item || cast.busy) return;
  if (!box.open) { leaveFullScreen(); box.showModal(); }
  $('#cast-title').textContent = state.item.title;
  $('#cast-msg').hidden = true;
  $('#cast-again').disabled = true;
  drawTvs('Looking for TVs…');
  try {
    const r = await fetch(`/api/tvs${fresh ? '?fresh=1' : ''}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    const j = await r.json();
    cast.tvs = j.tvs;
    cast.blocked = !!j.blocked;
  } catch { cast.tvs = null; }
  $('#cast-again').disabled = false;
  if (!cast.tvs) drawTvs('Family TV is not answering. Try again in a moment.');
  else if (cast.blocked) drawTvs('The Mac is not letting Family TV look for TVs yet. On the Mac, open System Settings, then Privacy & Security, then Local Network, and switch on "node". Then press "Look again".');
  else if (!cast.tvs.length) drawTvs('No TV found. Check that the TV is on and on the home Wi-Fi, then look again.');
  else drawTvs();
}

// Where this device is in the video, so the TV carries on from there.
function playhead() {
  const item = state.item;
  let t = 0;
  let d = item.duration || 0;
  if (item.play === 'file') { t = vid.currentTime || 0; d = vid.duration || d; }
  else if (yt.player && yt.player.getCurrentTime) { t = yt.player.getCurrentTime() || 0; d = yt.player.getDuration() || d; }
  return t > 5 && (!d || t < d - 20) ? Math.floor(t) : 0;
}

async function castStart(tv) {
  const item = state.item;
  if (!item || cast.busy) return;
  const at = playhead();
  if (item.play === 'file') vid.pause(); else if (yt.player && yt.player.pauseVideo) yt.player.pauseVideo();
  cast.busy = true;
  $('#cast-msg').hidden = true;
  $('#cast-again').disabled = true;
  drawTvs(`Starting on ${tv.name}… This can take half a minute when the TV has to open its player.`);
  let r = null;
  let j = {};
  try {
    r = await send('/api/cast', { tv: tv.id, id: item.id, at, ...(item.outside ? { title: item.title, channel: item.channel, duration: item.duration } : {}) });
    j = await r.json().catch(() => ({}));
  } catch { /* said below */ }
  cast.busy = false;
  $('#cast-again').disabled = false;
  if (r && r.ok) {
    cast.on = { tv: tv.id, name: j.tv || tv.name, title: item.title, paused: false };
    $('#castbox').close();
    drawCast();
    toast(`Playing on ${cast.on.name}.`);
    return;
  }
  drawTvs();
  $('#cast-msg').textContent = r ? j.error || 'It did not work. Try again.' : 'Family TV is not answering. Try again in a moment.';
  $('#cast-msg').hidden = false;
}

function drawCast() {
  const on = cast.on;
  $('#castbar').hidden = !on;
  document.body.classList.toggle('casting', !!on);
  if (!on) return;
  $('#cb-where').textContent = `${on.paused ? 'Paused on' : 'Playing on'} ${on.name}`;
  $('#cb-title').textContent = on.title;
  $('#cb-pause').textContent = on.paused ? 'Resume' : 'Pause';
  $('#cb-pause').disabled = $('#cb-stop').disabled = cast.busy;
}

async function castControl(action) {
  const on = cast.on;
  if (!on || cast.busy) return;
  cast.busy = true;
  drawCast();
  let r = null;
  let j = {};
  try { r = await send('/api/cast/control', { tv: on.tv, action }); j = await r.json().catch(() => ({})); } catch { /* said below */ }
  cast.busy = false;
  if (!r || !r.ok) toast(r ? j.error || 'It did not work. Try again.' : 'Family TV is not answering. Try again in a moment.');
  else if (action === 'stop') cast.on = null;
  else if (j.did) on.paused = action === 'pause';
  else { cast.on = null; toast(`Nothing from here is playing on ${on.name} any more.`); }
  drawCast();
}

$('#castbtn').addEventListener('click', () => castMenu(false));
$('#yt-cast').addEventListener('click', () => castMenu(false));
$('#cast-again').addEventListener('click', () => castMenu(true));
$('#cast-close').addEventListener('click', () => $('#castbox').close());
$('#cb-pause').addEventListener('click', () => castControl(cast.on && cast.on.paused ? 'play' : 'pause'));
$('#cb-stop').addEventListener('click', () => castControl('stop'));

// ---------- the screen lock ----------
// "Lock screen" fills the window with the video and lays a pane over it that swallows every tap and key, so small
// hands can't stop it, leave it or pick something else. A tap only shows the unlock button (and starts a video
// that is waiting to start; it never stops one). Opening it again: hold that button for two seconds, or, with the
// setting on the grown-ups page, type the PIN. The lock is remembered on the device, so a reload doesn't lift it.

const pinMode = () => !!(state.lib && state.lib.lockPin);
function lockSave(id) {
  try { if (id) localStorage.setItem('ftv.lock', JSON.stringify({ id })); else localStorage.removeItem('ftv.lock'); } catch { /* private window: locked until the page is closed */ }
}

function lockStart(byHand) {
  if (lock.on) return;
  lock.on = true;
  document.body.classList.add('locked');
  drawer(false);
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  lockpane.hidden = false;
  vid.controls = false;
  lockPad(false);
  if (byHand) {
    lockSave(state.item ? state.item.id : '');
    // Full screen too, where the device has it: that takes the browser's own bars away. Leaving full screen
    // (Esc, a swipe) doesn't unlock anything: the video still covers the whole page.
    const box = $('#player');
    const ask = box.requestFullscreen || box.webkitRequestFullscreen;
    if (ask && !(document.fullscreenElement || document.webkitFullscreenElement)) {
      // lock.full: we went full screen ourselves, so unlocking leaves it again.
      try { const asked = ask.call(box); if (asked && asked.then) asked.then(() => { lock.full = lock.on; }, () => {}); else lock.full = true; } catch { /* stays in the window */ }
    }
  }
  $('#lk-cap').hidden = false;
  lockHint(6000);
}

function lockEnd() {
  if (!lock.on) return;
  lock.on = false;
  clearTimeout(lock.hide);
  clearTimeout(lock.hold);
  clearTimeout(lock.idle);
  lock.hold = null;
  $('#lk-open').classList.remove('holding');
  document.body.classList.remove('locked');
  lockpane.hidden = true;
  vid.controls = true;
  lockSave('');
  if (lock.full) leaveFullScreen();
  lock.full = false;
}

// Unlocked by a person. If the locked video had gone in the meantime, there is only the grid to go back to.
function unlocked() {
  const blank = !state.item;
  lockEnd();
  if (blank) { history.replaceState(null, '', location.pathname); close(); }
}

// Shows the unlock button for a few seconds.
function lockHint(ms = 4000) {
  $('#lk-text').textContent = pinMode() ? 'Unlock' : 'Hold to unlock';
  $('#lk-pill').hidden = false;
  clearTimeout(lock.hide);
  if (lockpane.classList.contains('gate')) return;       // waiting for a tap on the player: the button stays
  lock.hide = setTimeout(() => { if (lock.hold) return; $('#lk-pill').hidden = true; $('#lk-cap').hidden = true; }, ms);
}

// A tap on a locked screen may start a video that is waiting; it never pauses or changes one.
function lockNudge() {
  const item = state.item;
  if (!item || !$('#p-end').hidden || !$('#p-note').hidden) return;
  if (item.play === 'file') { if (vid.paused && !vid.ended) play(); return; }
  const p = yt.player;
  const s = p && p.getPlayerState ? p.getPlayerState() : null;
  if (s === -1 || s === 2 || s === 5) p.playVideo();
}

function holdStart() {
  if (lock.hold || !lock.on) return;
  clearTimeout(lock.hide);
  $('#lk-pill').hidden = false;
  $('#lk-open').classList.add('holding');
  lock.hold = setTimeout(() => { lock.hold = null; unlocked(); }, 2000);
}
function holdStop() {
  if (!lock.hold) return;
  clearTimeout(lock.hold);
  lock.hold = null;
  $('#lk-open').classList.remove('holding');
  if (lock.on) lockHint();
}

// The number pad for the PIN. Our own buttons, so no on-screen keyboard has to come up over the video.
function lockPad(on) {
  lock.pin = '';
  clearTimeout(lock.idle);
  $('#lk-pad').hidden = !on;
  $('#lk-msg').textContent = '';
  $('#lk-dots').textContent = '';
  if (on) { clearTimeout(lock.hide); $('#lk-pill').hidden = true; lock.idle = setTimeout(() => lockPad(false), 30000); }
}
async function padKey(key) {
  if (lock.busy || $('#lk-pad').hidden) return;
  clearTimeout(lock.idle);
  lock.idle = setTimeout(() => lockPad(false), 30000);   // left alone, the pad goes away again
  if (key === 'ok') {
    if (lock.pin.length < 4) { $('#lk-msg').textContent = 'The PIN has at least 4 digits.'; return; }
    lock.busy = true;
    let r = null;
    let j = {};
    try {
      r = await fetch('/api/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Family-TV': '1' }, body: JSON.stringify({ pin: lock.pin }) });
      j = await r.json().catch(() => ({}));
    } catch { /* said below */ }
    lock.busy = false;
    if (r && r.ok) { lockPad(false); unlocked(); return; }
    lock.pin = '';
    $('#lk-dots').textContent = '';
    $('#lk-msg').textContent = r ? j.error || 'It did not work. Try again.' : 'The Mac is not answering. Try again.';
    return;
  }
  if (key === 'del') lock.pin = lock.pin.slice(0, -1);
  else if (lock.pin.length < 12) lock.pin += key;
  $('#lk-msg').textContent = '';
  $('#lk-dots').textContent = '•'.repeat(lock.pin.length);
}
$('#lk-keys').replaceChildren(...['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'ok'].map(key => el('button', {
  type: 'button', class: key === 'ok' ? 'ok' : null, 'aria-label': key === 'del' ? 'Delete the last digit' : null,
  text: key === 'del' ? '⌫' : key === 'ok' ? 'OK' : key, onclick: () => padKey(key),
})));
$('#lk-cancel').addEventListener('click', () => { lockPad(false); lockHint(); });

$('#lockscreen').addEventListener('click', () => lockStart(true));
$('#yt-lock').addEventListener('click', () => lockStart(true));
lockpane.addEventListener('click', e => {
  if (e.target.closest('#lk-pad, #lk-open')) return;
  lockHint();
  lockNudge();
});
lockpane.addEventListener('contextmenu', e => e.preventDefault());
$('#lk-open').addEventListener('pointerdown', e => { if (!pinMode()) { e.preventDefault(); holdStart(); } });
for (const name of ['pointerup', 'pointerleave', 'pointercancel']) $('#lk-open').addEventListener(name, holdStop);
$('#lk-open').addEventListener('click', () => { if (pinMode()) lockPad(true); });

// The keyboard is locked too. Space or Enter stands in for pressing the unlock button; the number pad takes digits.
// Shortcuts with Cmd, Ctrl or Alt are the browser's own and are left alone.
window.addEventListener('keydown', e => {
  if (!lock.on || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (!$('#lk-pad').hidden) {
    if (/^[0-9]$/.test(e.key)) padKey(e.key);
    else if (e.key === 'Backspace') padKey('del');
    else if (e.key === 'Enter') padKey('ok');
    else if (e.key === 'Escape') { lockPad(false); lockHint(); }
    return;
  }
  if (e.key !== ' ' && e.key !== 'Enter') { if (!lock.hold) lockHint(); return; }
  if (pinMode()) lockPad(true);
  else if (!e.repeat) holdStart();
}, true);
window.addEventListener('keyup', e => {
  if (!lock.on) return;
  e.stopImmediatePropagation();
  if (e.key === ' ' || e.key === 'Enter') holdStop();
}, true);
// Unlocked in another tab on this device: this one opens too.
window.addEventListener('storage', e => { if (e.key === 'ftv.lock' && !e.newValue && lock.on) unlocked(); });

// Once, when the page has its library: was this device left locked? Then it still is, on the same video.
function lockResume() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('ftv.lock') || 'null'); } catch { /* not locked, then */ }
  if (!saved || typeof saved.id !== 'string') return false;
  if (find(saved.id)) {
    history.replaceState({ watch: saved.id }, '', `#watch/${saved.id}`);
    open(saved.id, false);
  } else {
    // The video was removed or hidden since. Still locked: only a grown-up decides what comes next.
    stop();
    state.item = null;
    setView('watch');
    $('#p-title').textContent = '';
    $('#p-owner').replaceChildren();
    $('#next').replaceChildren();
    $('#next-head').textContent = '';
    $('#p-acts').hidden = true;
    note('This video is not here any more. Ask a grown-up to unlock the screen.');
  }
  lockStart(false);
  return true;
}

// ---------- the left menu ----------

const wide = matchMedia('(min-width: 1200px)');
let guideShut = false;                       // wide screens: the person closed the menu
try { guideShut = localStorage.getItem('ftv.guide') === 'shut'; } catch { /* stays open */ }

function drawer(on) {
  document.body.classList.toggle('guide-drawer', on);
  $('#scrim').hidden = !on;
}
// Wide screens keep the menu beside the grid; the watch page and narrow screens open it over the page instead.
function layout() {
  const beside = wide.matches && state.view !== 'watch';
  document.body.classList.toggle('guide-pinned', beside && !guideShut);
  if (beside) drawer(false);
}
function setView(name) {
  state.view = name;
  $('#home').hidden = name !== 'home';
  $('#watch').hidden = name !== 'watch';
  $('#historyview').hidden = name !== 'history';
  layout();
  drawGuide();
}
function drawGuide() {
  const shelves = state.lib ? state.lib.shelves : [];
  const at = state.view === 'history' ? 'history' : state.view === 'home' && !state.q.trim() ? state.chip : '';
  $('#g-home').classList.toggle('on', at === 'all');
  $('#g-history').classList.toggle('on', at === 'history');
  $('#g-shelves').replaceChildren(...shelves.map(s => {
    let hue = 0;
    for (const ch of s.name) hue = (hue * 31 + ch.codePointAt(0)) % 360;
    return el('button', { class: `g-item${at === s.id ? ' on' : ''}`, type: 'button', onclick: () => { state.chip = s.id; state.q = ''; $('#q').value = ''; go(''); } },
      el('span', { class: 'dot', style: `background:hsl(${hue} 46% 42%)`, 'aria-hidden': 'true', text: [...s.name][0].toUpperCase() }), el('span', { text: s.name }));
  }), ...hiddenNote());
}
// On a grown-up's device: a line saying how much is hidden, leading to where it can be shown again.
function hiddenNote() {
  const h = state.lib && state.lib.parent ? state.lib.hidden : null;
  if (!h || !(h.shelves + h.channels)) return [];
  const parts = [h.shelves ? `${h.shelves} shelf${h.shelves === 1 ? '' : 's'}`.replace('shelfs', 'shelves') : '', h.channels ? `${h.channels} channel${h.channels === 1 ? '' : 's'}` : ''].filter(Boolean);
  return [el('div', { class: 'g-sep' }), el('a', { class: 'g-item', href: '/manage' }, el('span', { text: `Hidden: ${parts.join(', ')}` }))];
}
$('#menu').addEventListener('click', () => {
  if (wide.matches && state.view !== 'watch') {
    guideShut = !guideShut;
    try { localStorage.setItem('ftv.guide', guideShut ? 'shut' : 'open'); } catch { /* just for now, then */ }
    layout();
  } else drawer(!document.body.classList.contains('guide-drawer'));
});
$('#scrim').addEventListener('click', () => drawer(false));
wide.addEventListener('change', layout);
const plain = e => !(e.metaKey || e.ctrlKey || e.shiftKey || e.button);
$('#g-home').addEventListener('click', e => { if (!plain(e)) return; e.preventDefault(); state.chip = 'all'; state.q = ''; $('#q').value = ''; go(''); });
$('#g-history').addEventListener('click', e => { if (!plain(e)) return; e.preventDefault(); go('#history'); });

// ---------- watch history ----------
// Kept on the Mac for the whole house, so it shows what was watched on every device.

function deviceName() {
  const ua = navigator.userAgent;
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows PC';
  if (/CrOS/.test(ua)) return 'Chromebook';
  return 'Computer';
}

// Once per opened video, when it really starts playing.
function noteWatched() {
  const item = state.item;
  if (!item || state.noted) return;
  state.noted = true;
  fetch('/api/history', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Family-TV': '1' },
    body: JSON.stringify({ id: item.id, device: deviceName(), ...(item.outside ? { title: item.title, channel: item.channel, duration: item.duration } : {}) }),
  }).catch(() => { /* the video plays on either way */ });
}

function dayName(at) {
  const d = new Date(at);
  const now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}

function historyRow(e) {
  let item = mine(e.id);
  // Watched but not on a shelf (played from a search, or removed since): playable again only where YouTube search is.
  if (!item && e.ytId && !e.hidden && state.lib && state.lib.youtubeSearch) {
    item = { id: e.id, ytId: e.ytId, title: e.title, channel: e.channel, duration: e.duration, thumb: e.thumb, play: 'youtube', outside: true };
    state.extra.set(item.id, item);
  }
  const when = new Date(e.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const picture = el('div', { class: 'thumb' }, el('img', { src: e.thumb, alt: '', loading: 'lazy', decoding: 'async' }), e.duration ? el('span', { class: 'dur', text: clock(e.duration) }) : null);
  const text = el('div', { class: 'words' },
    el('h3', { class: 't', text: e.title }),
    e.channel ? el('div', { class: 'c', text: e.channel }) : null,
    el('div', { class: 'c', text: [when, e.device].filter(Boolean).join(' · ') }),
    item ? null : el('div', { class: 'c', text: e.hidden ? 'Hidden by a grown-up' : 'Not on a shelf any more' }));
  return item ? link('h-row', item, i => open(i.id, true), picture, text) : el('div', { class: 'h-row gone' }, picture, text);
}

async function loadHistory() {
  const list = $('#h-list');
  const clear = $('#h-clear');
  clear.hidden = true;
  clear.textContent = 'Clear all watch history';
  let entries;
  try {
    const r = await fetch('/api/history', { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    entries = (await r.json()).entries;
  } catch { list.replaceChildren(empty('The history did not load', 'Try again in a moment.')); return; }
  if (state.view !== 'history') return;
  if (!entries.length) { list.replaceChildren(empty('Nothing watched yet', 'Videos played on any device at home show up here.')); return; }
  clear.hidden = !(state.lib && state.lib.parent);
  const out = [];
  let day = '';
  for (const e of entries) {
    const name = dayName(e.at);
    if (name !== day) { day = name; out.push(el('h2', { text: name })); }
    out.push(historyRow(e));
  }
  list.replaceChildren(...out);
}

// Clearing takes two presses, so one stray tap can't do it. Only on a grown-up's device.
$('#h-clear').addEventListener('click', async () => {
  const button = $('#h-clear');
  if (button.textContent !== 'Press again to clear everything') {
    button.textContent = 'Press again to clear everything';
    setTimeout(() => { button.textContent = 'Clear all watch history'; }, 4000);
    return;
  }
  const r = await fetch('/api/admin/history', { method: 'DELETE', headers: { 'Content-Type': 'application/json', 'X-Family-TV': '1' }, body: '{}' }).catch(() => null);
  if (!r || !r.ok) toast(r && r.status === 401 ? 'This device is locked again. Unlock it with the lock button.' : 'It did not work. Try again.');
  loadHistory();
});

// ---------- getting around ----------

function route() {
  const m = /^#watch\/([a-z]-[A-Za-z0-9_-]+)$/.exec(location.hash);
  if (!m) return close();
  if (state.item && state.item.id === m[1]) return;
  state.pushed = false;
  open(m[1], false);
}
window.addEventListener('popstate', () => {
  // A locked screen stays on its video: Back, or a swipe from the edge, is put back where it was.
  if (lock.on) { if (state.item) history.pushState({ watch: state.item.id }, '', `#watch/${state.item.id}`); return; }
  route();
});
document.addEventListener('keydown', e => {
  if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) return;
  e.preventDefault();
  $('#q').focus();
});
// Pick up what a parent just added, without anyone having to reload. Never while something is playing.
document.addEventListener('visibilitychange', () => { if (!document.hidden && !state.item) load().then(() => { if (state.view === 'history') loadHistory(); }); });
setInterval(() => { if (!document.hidden && !state.item) load(); }, 60000);

load().then(() => { if (!lock.on) route(); });
