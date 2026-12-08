// TV mode: the family page driven by a TV remote (arrows, OK, Back, play/pause).
// On when the page runs inside the Family TV app for Android TV (its user agent says "FamilyTV-AndroidTV"),
// or when opened with ?tv=1 in any browser, which is how it is tested on the Mac. Off everywhere else.
// It reuses app.js's own pieces (state, vid, yt, open, go, queue …), which share the page's global scope.
(() => {
  let on = /FamilyTV-AndroidTV/.test(navigator.userAgent);
  try {
    if (new URLSearchParams(location.search).has('tv')) sessionStorage.setItem('ftv.tv', '1');
    on ||= sessionStorage.getItem('ftv.tv') === '1';
  } catch { /* storage blocked: only the user agent counts */ }
  if (!on) return;
  document.documentElement.classList.add('tv');

  const app = window.FamilyTVApp || null;       // the Android app's bridge, when there is one
  const SEEK = 10;                              // seconds per left / right press while watching
  const watching = () => !!state.item && !$('#watch').hidden;

  // The remote drives the page, so the browser's own video buttons go.
  vid.controls = false;
  vid.removeAttribute('controls');

  // ---------- moving between things with the arrows ----------

  const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';
  function visible(node) {
    if (node.disabled || node.closest('[hidden]') || node.closest('[inert]')) return false;
    const r = node.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(node);
    return s.visibility !== 'hidden' && s.display !== 'none';
  }
  // Where the remote can go right now: an open dialog, the player while a video is on, else the whole page.
  function scope() {
    const dialog = [...document.querySelectorAll('dialog[open]')].pop();
    if (dialog) return dialog;
    if (watching()) return $('#player');
    if (document.body.classList.contains('guide-drawer')) return $('#guide');
    return document.body;
  }
  const candidates = () => [...scope().querySelectorAll(FOCUSABLE)].filter(visible);

  function first() {
    const list = candidates();
    return list.find(n => n.matches('.card')) || list[0] || null;
  }

  function place(node) {
    if (!node) return;
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
  }

  // The nearest thing in that direction: mostly straight ahead, a sideways step costs more.
  function nearest(from, dir) {
    const a = from.getBoundingClientRect();
    const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    let best = null, bestScore = Infinity;
    for (const node of candidates()) {
      if (node === from) continue;
      const b = node.getBoundingClientRect();
      const bx = b.left + b.width / 2, by = b.top + b.height / 2;
      let along, side;
      if (dir === 'left')  { if (b.right > a.left + 1 && bx >= ax) continue; along = ax - bx; side = Math.abs(by - ay); }
      if (dir === 'right') { if (b.left < a.right - 1 && bx <= ax) continue; along = bx - ax; side = Math.abs(by - ay); }
      if (dir === 'up')    { if (b.bottom > a.top + 1 && by >= ay) continue; along = ay - by; side = Math.abs(bx - ax); }
      if (dir === 'down')  { if (b.top < a.bottom - 1 && by <= ay) continue; along = by - ay; side = Math.abs(bx - ax); }
      if (along <= 0) continue;
      const score = along + side * 2.5;
      if (score < bestScore) { bestScore = score; best = node; }
    }
    return best;
  }

  function move(dir) {
    const here = document.activeElement;
    if (!here || here === document.body || !scope().contains(here) || !visible(here)) return place(first());
    const next = nearest(here, dir);
    if (next) place(next);
    else if (dir === 'up' && !watching()) window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------- the player ----------

  const isYT = () => state.item && state.item.play === 'youtube';
  function now() {
    if (isYT()) {
      const p = yt.player;
      // 3 is "buffering", which a press should treat as playing: right after a seek, OK still means pause.
      return p && p.getCurrentTime ? { t: p.getCurrentTime() || 0, d: p.getDuration() || state.item.duration || 0, playing: [1, 3].includes(p.getPlayerState()) } : { t: 0, d: 0, playing: false };
    }
    return { t: vid.currentTime || 0, d: vid.duration || state.item?.duration || 0, playing: !vid.paused && !vid.ended };
  }
  function toggle(want) {
    if (!state.item) return;
    const playing = now().playing;
    if (want === 'play' && playing) return;
    if (want === 'pause' && !playing) return;
    if (isYT()) { const p = yt.player; if (p && p.pauseVideo) { if (playing) p.pauseVideo(); else p.playVideo(); } }
    else if (playing) vid.pause();
    else play();
  }
  function seek(by) {
    if (!state.item) return;
    if (isYT()) { const p = yt.player; if (p && p.seekTo) p.seekTo(Math.max(0, (p.getCurrentTime() || 0) + by), true); }
    else if (vid.duration) vid.currentTime = Math.min(Math.max(0, vid.currentTime + by), vid.duration - 0.5);
  }
  function skip(step) {
    if (!state.item) return;
    if (step > 0) { const { next } = queue(state.item); if (next) replace(next.id); }
    else seek(-1e9);
  }

  // A strip along the bottom: title, where it is, how long. It shows after a press and stays while paused.
  const osd = el('div', { class: 'tv-osd', hidden: true },
    el('div', { class: 'tv-osd-top' }, el('span', { class: 'tv-osd-state' }), el('span', { class: 'tv-osd-title' })),
    el('div', { class: 'tv-osd-bar' }, el('i')),
    el('div', { class: 'tv-osd-times' }, el('span', { class: 'tv-osd-now' }), el('span', { class: 'tv-osd-hint', text: 'OK pause · ◀ ▶ 10 s · Back to the shelves' }), el('span', { class: 'tv-osd-len' })));
  $('#player .screen').append(osd);
  let osdUntil = 0;
  function drawOsd() {
    if (!watching()) { if (!osd.hidden) osd.hidden = true; return; }
    const { t, d, playing } = now();
    const show = !playing || Date.now() < osdUntil;
    const blocked = !$('#p-end').hidden || !$('#p-note').hidden;
    if (osd.hidden !== (!show || blocked)) osd.hidden = !show || blocked;
    if (osd.hidden) return;
    osd.querySelector('.tv-osd-state').textContent = playing ? '▶' : '❚❚';
    osd.querySelector('.tv-osd-title').textContent = state.item.title;
    osd.querySelector('.tv-osd-bar i').style.width = d ? `${Math.min(100, t / d * 100).toFixed(2)}%` : '0';
    osd.querySelector('.tv-osd-now').textContent = clock(t);
    osd.querySelector('.tv-osd-len').textContent = d ? clock(d) : '';
  }
  const poke = () => { osdUntil = Date.now() + 3500; drawOsd(); };

  // Tell the app whether something is playing, so the TV doesn't go to its screensaver in the middle of a film.
  let told = null;
  setInterval(() => {
    drawOsd();
    const playing = watching() && now().playing;
    if (app && playing !== told) { told = playing; try { app.setPlaying(playing); } catch { /* old app */ } }
  }, 500);

  // Something to press inside the player (the end screen, a "play" button): the arrows go between those instead.
  const playerButtons = () => [...$('#player').querySelectorAll(FOCUSABLE)].filter(visible);

  // ---------- keys ----------

  window.addEventListener('keydown', e => {
    if (lock.on || e.metaKey || e.ctrlKey || e.altKey) return;     // the screen lock takes every key first
    const dir = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }[e.key];
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') && document.activeElement.type !== 'range';

    if (watching() && !document.querySelector('dialog[open]')) {
      const buttons = playerButtons();
      if (buttons.length) {                                      // end screen, "play" button, a message
        if (dir) { e.preventDefault(); if (!buttons.includes(document.activeElement)) place(buttons.find(b => b.matches('.solid')) || buttons[0]); else move(dir); }
        return;                                                  // OK presses the focused button by itself
      }
      if (dir === 'left' || dir === 'right') { e.preventDefault(); seek(dir === 'left' ? -SEEK : SEEK); poke(); return; }
      if (dir) { e.preventDefault(); poke(); return; }
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); poke(); return; }
      return;
    }
    if (!dir) return;
    if (typing && (dir === 'left' || dir === 'right')) return;  // moving the cursor in the search box
    e.preventDefault();
    move(dir);
  }, true);

  // The remote's media keys arrive through the app (some TVs never hand them to the page).
  window.ftvRemote = cmd => {
    if (lock.on || !watching()) return false;
    if (cmd === 'playpause') toggle();
    else if (cmd === 'play' || cmd === 'pause') toggle(cmd);
    else if (cmd === 'ff') seek(SEEK * 3);
    else if (cmd === 'rw') seek(-SEEK * 3);
    else if (cmd === 'next') skip(1);
    else if (cmd === 'prev') skip(-1);
    poke();
    return true;
  };

  // Back on the remote: one step out at a time. false means "nothing left to close", and the app goes home.
  window.ftvBack = () => {
    if (lock.on) return true;                                   // a locked screen stays put
    const dialog = [...document.querySelectorAll('dialog[open]')].pop();
    if (dialog) { dialog.close(); return true; }
    if (document.body.classList.contains('guide-drawer')) { drawer(false); return true; }
    if (watching()) { if (state.pushed) history.back(); else goHome(); return true; }
    if (state.view === 'history') { goHome(); return true; }
    if (state.q.trim() || state.chip !== 'all') {
      state.q = ''; state.chip = 'all'; $('#q').value = ''; render(); window.scrollTo(0, 0); place(first());
      return true;
    }
    if (document.activeElement && document.activeElement !== document.body && window.scrollY > 0) {
      window.scrollTo({ top: 0, behavior: 'smooth' }); place(first()); return true;
    }
    return false;
  };

  // ---------- keeping the focus somewhere sensible ----------

  // Coming back from a video: on the card that was playing. A grid redrawn under the focus (the library
  // refreshes every minute): on the same video again, else the first card.
  let lastHref = null;
  document.addEventListener('focusin', e => {
    const href = e.target.getAttribute && e.target.getAttribute('href');
    if (href && href.startsWith('#watch/') && !$('#player').contains(e.target)) lastHref = href;
  });
  const again = () => lastHref && [...scope().querySelectorAll('a[href]')].find(a => a.getAttribute('href') === lastHref && visible(a));
  let queued = false;
  new MutationObserver(() => {
    if (watching()) {
      lastHref = `#watch/${state.item.id}`;
      const here = document.activeElement;
      if (here && here !== document.body && !$('#player').contains(here)) here.blur();
      return;
    }
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const here = document.activeElement;
      if (watching() || (here && here !== document.body && visible(here))) return;
      place(again() || first());
    });
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
})();
