// Playing on a TV at home. The Mac does the casting, so any phone, tablet or computer can ask for it and none of
// them needs a cast-capable browser.
//
// How a TV is reached:
//   - Found with SSDP (the DIAL search every smart TV and Chromecast answers). Nothing is ever sent to an address
//     a page asked for: only to devices that answered the search from a home address.
//   - A YouTube video plays in the TV's own YouTube app, under whoever is signed in there. The app is opened with
//     Google Cast (port 8009) or DIAL, it tells us its "screen id", and YouTube's lounge service (what the YouTube
//     phone app uses to cast) is told what to play. Only the videos we name are queued, with autoplay off, so the
//     TV doesn't wander on to suggestions.
//   - A video saved on this Mac plays in the TV's plain cast player, which fetches the file from the Mac.

import dgram from 'node:dgram';
import tls from 'node:tls';
import net from 'node:net';
import crypto from 'node:crypto';

const NS = {
  conn: 'urn:x-cast:com.google.cast.tp.connection',
  beat: 'urn:x-cast:com.google.cast.tp.heartbeat',
  recv: 'urn:x-cast:com.google.cast.receiver',
  media: 'urn:x-cast:com.google.cast.media',
  yt: 'urn:x-cast:com.google.youtube.mdx',
};
const APP_YOUTUBE = '233637DE';
const APP_MEDIA = 'CC1AD845';            // the default media receiver
const YT = 'https://www.youtube.com';
const FORM = 'application/x-www-form-urlencoded';

/** An error whose message is fit to show on the family page. */
export class CastError extends Error {}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------- small parsers (tested in test/cast.test.js) ----------

export const homeV4 = ip => net.isIPv4(ip) && /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

/** The headers of one SSDP answer, lower-cased. */
export function parseSsdp(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/).slice(1)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

const ENTITIES = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'" };
const unescapeXml = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
  if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? all;
  const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
});
/** The text of the first <tag> in a small XML document. */
export function xmlText(xml, tag) {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`, 'i').exec(String(xml));
  return m ? unescapeXml(m[1]).replace(/[\u0000-\u001f]/g, ' ').trim() : '';
}

/** What a DIAL server says about one app: whether it runs, and (for YouTube) the screen id to cast to. */
export function parseDialApp(xml) {
  const run = /<link\b[^>]*\brel=["']run["'][^>]*\bhref=["']([^"']+)["']/i.exec(String(xml)) || /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["']run["']/i.exec(String(xml));
  return { state: xmlText(xml, 'state').toLowerCase(), screenId: xmlText(xml, 'screenId'), run: run ? unescapeXml(run[1]) : '' };
}

/** The two ids in the answer to a lounge "bind". */
export function parseBind(text) {
  const sid = /\["c","([^"]+)"/.exec(String(text));
  const gsession = /\["S","([^"]+)"/.exec(String(text));
  return { sid: sid ? sid[1] : '', gsession: gsession ? gsession[1] : '' };
}

// One Cast message: a four-byte length, then a protobuf with the sender, the receiver, a namespace and JSON text.
function varint(n) {
  const out = [];
  while (n > 127) { out.push((n % 128) | 128); n = Math.floor(n / 128); }
  out.push(n);
  return Buffer.from(out);
}
export function encodeCast({ source = 'sender-0', destination, namespace, payload }) {
  const text = (field, s) => { const b = Buffer.from(String(s), 'utf8'); return Buffer.concat([varint((field << 3) | 2), varint(b.length), b]); };
  const body = Buffer.concat([Buffer.from([0x08, 0x00]), text(2, source), text(3, destination), text(4, namespace), Buffer.from([0x28, 0x00]), text(6, payload)]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
}
/** The reverse, for a message body (without its length). */
export function decodeCast(buf) {
  const out = { source: '', destination: '', namespace: '', payload: '' };
  const names = { 2: 'source', 3: 'destination', 4: 'namespace', 6: 'payload' };
  let i = 0;
  const number = () => {
    let n = 0;
    for (let scale = 1; ; scale *= 128) {
      if (i >= buf.length) throw new Error('cut short');
      const b = buf[i++];
      n += (b & 127) * scale;
      if (!(b & 128)) return n;
    }
  };
  while (i < buf.length) {
    const tag = number();
    const kind = tag & 7;
    if (kind === 0) number();
    else if (kind === 2) {
      const len = number();
      if (i + len > buf.length) throw new Error('cut short');
      if (names[tag >>> 3]) out[names[tag >>> 3]] = buf.toString('utf8', i, i + len);
      i += len;
    } else throw new Error('not a cast message');
  }
  return out;
}

// ---------- talking to things ----------

async function http(url, { method = 'GET', headers = {}, body, ms = 4000 } = {}) {
  // A device at home is never followed anywhere else; YouTube may redirect as it likes.
  const r = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(ms), redirect: url.startsWith(YT) ? 'follow' : 'error' });
  return { status: r.status, headers: r.headers, text: await r.text() };
}

/** An open Cast connection to a TV. */
export function openCast(host, port = 8009, ms = 5000) {
  return new Promise((resolve, reject) => {
    // TVs sign their own certificates; this is a device on the home network that answered our search.
    const sock = tls.connect({ host, port, rejectUnauthorized: false });
    const waiting = new Set();
    let buf = Buffer.alloc(0);
    let nextId = 1;
    let beat = null;
    let open = false;
    const fail = err => {
      clearInterval(beat);
      sock.destroy();
      for (const w of waiting) w.reject(err);
      waiting.clear();
      if (!open) reject(err);
    };
    const ch = {
      send(namespace, destination, data) {
        if (!sock.destroyed) sock.write(encodeCast({ destination, namespace, payload: JSON.stringify(data) }));
      },
      // The first message that passes the test. Ask for it BEFORE sending what should cause it.
      wait(test, timeout = 8000) {
        return new Promise((res, rej) => {
          const w = { test, resolve: v => { clearTimeout(timer); waiting.delete(w); res(v); }, reject: e => { clearTimeout(timer); waiting.delete(w); rej(e); } };
          const timer = setTimeout(() => w.reject(new Error('the TV did not answer in time')), timeout);
          waiting.add(w);
        });
      },
      request(namespace, destination, data, timeout = 8000) {
        const requestId = nextId++;
        const answer = ch.wait(m => m.data.requestId === requestId, timeout);
        ch.send(namespace, destination, { ...data, requestId });
        return answer;
      },
      close() { clearInterval(beat); for (const w of waiting) w.reject(new Error('closed')); waiting.clear(); sock.destroy(); },
    };
    const timer = setTimeout(() => fail(new Error('the TV did not answer')), ms);
    sock.once('secureConnect', () => {
      clearTimeout(timer);
      open = true;
      ch.send(NS.conn, 'receiver-0', { type: 'CONNECT' });
      beat = setInterval(() => ch.send(NS.beat, 'receiver-0', { type: 'PING' }), 5000);
      resolve(ch);
    });
    sock.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0);
        if (len > 1 << 20) return fail(new Error('not a cast device'));
        if (buf.length < 4 + len) break;
        let m;
        try { m = decodeCast(buf.subarray(4, 4 + len)); m.data = JSON.parse(m.payload || '{}') || {}; } catch { m = null; }
        buf = buf.subarray(4 + len);
        if (!m || typeof m.data !== 'object') continue;
        if (m.namespace === NS.beat && m.data.type === 'PING') { ch.send(NS.beat, m.source || 'receiver-0', { type: 'PONG' }); continue; }
        for (const w of [...waiting]) { let hit = false; try { hit = w.test(m); } catch { /* not this one */ } if (hit) w.resolve(m); }
      }
    });
    sock.on('error', fail);
    sock.on('close', () => fail(new Error('the TV closed the connection')));
  });
}

async function withCast(tv, work) {
  let ch;
  try { ch = await openCast(tv.host, tv.castPort); } catch { throw new CastError(`${tv.name} did not answer. Check that it is on, then try again.`); }
  try { return await work(ch); } finally { ch.close(); }
}

const appsOf = m => (m && m.data && m.data.status && Array.isArray(m.data.status.applications) ? m.data.status.applications : []);
const receiverStatus = ch => ch.request(NS.recv, 'receiver-0', { type: 'GET_STATUS' }, 6000);

/** Opens an app on the TV (or finds it already open) and connects to it. */
async function launch(ch, appId, ms = 30000) {
  let app = appsOf(await receiverStatus(ch)).find(a => a.appId === appId);
  if (!app) {
    const started = ch.wait(m => m.namespace === NS.recv && (m.data.type === 'LAUNCH_ERROR' || appsOf(m).some(a => a.appId === appId)), ms);
    ch.send(NS.recv, 'receiver-0', { type: 'LAUNCH', appId, requestId: 900000 + Math.floor(Math.random() * 90000) });
    const m = await started;
    app = appsOf(m).find(a => a.appId === appId);
    if (!app) throw new CastError(appId === APP_YOUTUBE ? 'The TV could not open its YouTube app.' : 'The TV could not open its video player.');
  }
  ch.send(NS.conn, app.transportId, { type: 'CONNECT' });
  return app;
}

// The YouTube app's screen id, over Cast. Just after opening, the app may need a few seconds before it answers.
async function castScreenId(ch, app, tries = 10) {
  for (let i = 0; i < tries; i++) {
    const answer = ch.wait(m => m.namespace === NS.yt && m.data.type === 'mdxSessionStatus' && m.data.data && m.data.data.screenId, 2500).catch(() => null);
    ch.send(NS.yt, app.transportId, { type: 'getMdxSessionStatus' });
    const m = await answer;
    if (m) return String(m.data.data.screenId);
  }
  return '';
}

const dialHeaders = { Origin: YT };
async function dialApp(tv) {
  const r = await http(`${tv.appUrl}YouTube`, { headers: dialHeaders, ms: 4000 });
  if (r.status !== 200) throw new Error(`DIAL status ${r.status}`);
  return parseDialApp(r.text);
}

/** The screen id of the TV's YouTube app; `start` opens the app when it isn't running. '' when there is none. */
async function screenId(tv, start) {
  if (tv.dialYoutube) {
    let app;
    try { app = await dialApp(tv); } catch { throw new CastError(`${tv.name} did not answer. Check that it is on, then try again.`); }
    if (app.screenId || !start) return app.screenId;
    if (app.state !== 'running') {
      const r = await http(`${tv.appUrl}YouTube`, { method: 'POST', headers: { ...dialHeaders, 'Content-Type': 'text/plain; charset=utf-8' }, body: '', ms: 8000 }).catch(() => null);
      if (!r || r.status >= 400) throw new CastError(`${tv.name} would not open its YouTube app.`);
    }
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      app = await dialApp(tv).catch(() => ({ screenId: '' }));
      if (app.screenId) return app.screenId;
    }
    return '';
  }
  return withCast(tv, async ch => {
    if (start) return castScreenId(ch, await launch(ch, APP_YOUTUBE));
    const app = appsOf(await receiverStatus(ch)).find(a => a.appId === APP_YOUTUBE);
    if (!app) return '';
    ch.send(NS.conn, app.transportId, { type: 'CONNECT' });
    return castScreenId(ch, app, 3);
  });
}

// ---------- YouTube's lounge: telling the TV's YouTube app what to play ----------

const lounges = new Map();           // TV id -> the open remote-control session

async function loungeBind(s) {
  const q = new URLSearchParams({ RID: String(s.rid++), VER: '8', CVER: '1' });
  const body = new URLSearchParams({ device: 'REMOTE_CONTROL', id: s.device, name: 'Family TV', 'mdx-version': '3', pairing_type: 'cast', app: 'android-phone-13.14.55' });
  const r = await http(`${YT}/api/lounge/bc/bind?${q}`, { method: 'POST', headers: { 'Content-Type': FORM, Origin: YT, 'X-YouTube-LoungeId-Token': s.token }, body: body.toString(), ms: 10000 });
  const ids = parseBind(r.text);
  if (r.status !== 200 || !ids.sid || !ids.gsession) throw new Error(`lounge bind: ${r.status} ${r.text.slice(0, 120)}`);
  s.sid = ids.sid;
  s.gsession = ids.gsession;
  s.ofs = 0;
}

async function loungeOpen(tv, id) {
  const t = await http(`${YT}/api/lounge/pairing/get_lounge_token_batch`, { method: 'POST', headers: { 'Content-Type': FORM, Origin: YT }, body: new URLSearchParams({ screen_ids: id }).toString(), ms: 10000 });
  let token = '';
  try { token = JSON.parse(t.text).screens[0].loungeToken; } catch { /* said below */ }
  if (!token) throw new Error(`lounge token: ${t.status} ${t.text.slice(0, 120)}`);
  const s = { screenId: id, token, device: crypto.randomUUID(), rid: 10000 + Math.floor(Math.random() * 80000), ofs: 0, sid: '', gsession: '' };
  await loungeBind(s);
  lounges.set(tv.id, s);
  return s;
}

async function loungeSay(s, command, params = {}) {
  const q = new URLSearchParams({ SID: s.sid, gsessionid: s.gsession, RID: String(s.rid++), VER: '8', CVER: '1' });
  const body = new URLSearchParams({ count: '1', ofs: String(s.ofs++), req0__sc: command });
  for (const [k, v] of Object.entries(params)) body.set(`req0_${k}`, String(v));
  const r = await http(`${YT}/api/lounge/bc/bind?${q}`, { method: 'POST', headers: { 'Content-Type': FORM, Origin: YT, 'X-YouTube-LoungeId-Token': s.token }, body: body.toString(), ms: 10000 });
  if (r.status !== 200) throw new Error(`lounge ${command}: ${r.status} ${r.text.slice(0, 120)}`);
}

// Says something to the TV's YouTube app. A session that has gone stale is opened afresh, once.
async function youtubeSay(tv, id, commands) {
  let s = lounges.get(tv.id);
  const fresh = !s || s.screenId !== id;
  if (fresh) s = await loungeOpen(tv, id);
  try {
    for (const [command, params] of commands) await loungeSay(s, command, params);
  } catch (err) {
    lounges.delete(tv.id);
    if (fresh) throw err;
    s = await loungeOpen(tv, id);
    for (const [command, params] of commands) await loungeSay(s, command, params);
  }
}

// ---------- what the server calls ----------

/**
 * Looks for TVs on the home network for `ms` milliseconds.
 * Each: { id, name, model, host, appUrl, dialYoutube, castPort }. The list's `blocked` is set (to the system's
 * error code) when this Mac would not let the search out at all.
 */
export async function findTvs(ms = 2500) {
  let sendError = '';
  let sent = 0;
  const answers = await new Promise(resolve => {
    const seen = new Map();
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let over = false;
    const done = () => { if (over) return; over = true; try { sock.close(); } catch { /* already closed */ } resolve([...seen.values()]); };
    sock.on('error', err => { sendError ||= err.code || err.message; done(); });
    sock.on('message', (msg, from) => {
      const a = parseSsdp(msg.toString('latin1'));
      if (!a.location || !/dial/i.test(a.st || '')) return;
      let u;
      try { u = new URL(a.location); } catch { return; }
      // Only a description that lives on the device that answered, and only devices at a home address.
      if (u.protocol !== 'http:' || u.hostname !== from.address || !homeV4(from.address)) return;
      // A TV may answer more than once (its own DIAL server and its Chromecast one): every description is read.
      if (!seen.has(from.address)) seen.set(from.address, { host: from.address, locations: new Set() });
      if (seen.get(from.address).locations.size < 4) seen.get(from.address).locations.add(u.href);
    });
    sock.bind(() => {
      const ask = Buffer.from('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: urn:dial-multiscreen-org:service:dial:1\r\n\r\n');
      const shout = () => { if (!over) sock.send(ask, 1900, '239.255.255.250', err => { if (err) sendError ||= err.code || err.message; else sent++; }); };
      shout();
      setTimeout(shout, 400);
      setTimeout(shout, 1000);
      setTimeout(done, ms);
    });
  });
  const tvs = (await Promise.all(answers.map(a => describe(a).catch(() => null)))).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  if (!sent && sendError) tvs.blocked = sendError;
  return tvs;
}

async function describe({ host, locations }) {
  const tv = { id: crypto.createHash('sha1').update(host).digest('hex').slice(0, 12), name: '', model: '', host, appUrl: '', dialYoutube: false, castPort: 0 };
  for (const location of [...locations].sort()) {
    const r = await http(location, { ms: 3000 }).catch(() => null);
    if (!r || r.status !== 200) continue;
    tv.name ||= xmlText(r.text, 'friendlyName').slice(0, 60);
    tv.model ||= [xmlText(r.text, 'manufacturer'), xmlText(r.text, 'modelName')].filter(Boolean).join(' ').slice(0, 60);
    if (tv.dialYoutube) continue;
    let appUrl = '';
    try {
      const u = new URL((r.headers.get('application-url') || '').trim());
      if (u.protocol === 'http:' && u.hostname === host) appUrl = u.href.endsWith('/') ? u.href : `${u.href}/`;
    } catch { /* no DIAL apps here */ }
    if (!appUrl) continue;
    const a = await http(`${appUrl}YouTube`, { headers: dialHeaders, ms: 3000 }).catch(() => null);
    if (a && a.status === 200 && /<service[\s>]/i.test(a.text)) { tv.appUrl = appUrl; tv.dialYoutube = true; }
  }
  tv.name ||= host;
  // Does it speak Cast, and (when DIAL has no YouTube) does it have a YouTube app at all? A speaker doesn't.
  const youtubeByCast = await openCast(host, 8009, 2500).then(async ch => {
    try { const m = await ch.request(NS.recv, 'receiver-0', { type: 'GET_APP_AVAILABILITY', appId: [APP_YOUTUBE] }, 3000); return (m.data.availability || {})[APP_YOUTUBE] !== 'APP_UNAVAILABLE'; }
    catch { return true; } finally { ch.close(); }
  }, () => null);
  if (youtubeByCast !== null) tv.castPort = 8009;
  if (!tv.dialYoutube && !youtubeByCast) return null;
  return tv;
}

// One thing at a time per TV.
const queues = new Map();
function inTurn(tv, work) {
  const next = (queues.get(tv.id) || Promise.resolve()).then(work, work);
  queues.set(tv.id, next.catch(() => {}));
  return next;
}

/** Plays YouTube videos in the TV's YouTube app: the first now (from `at` seconds), the rest queued after it. */
export function playYouTube(tv, videoIds, at = 0) {
  return inTurn(tv, async () => {
    const id = await screenId(tv, true);
    if (!id) throw new CastError(`${tv.name} opened YouTube but did not say it was ready. Try again in a moment.`);
    await youtubeSay(tv, id, [
      ['setPlaylist', { videoId: videoIds[0], videoIds: videoIds.join(','), currentIndex: 0, currentTime: Math.max(0, Math.floor(at)), audioOnly: 'false', listId: '' }],
      ['setAutoplayMode', { autoplayMode: 'DISABLED' }],     // when our list ends, the TV stops; no suggestions
    ]);
  });
}

/** Plays a file this Mac serves, in the TV's plain cast player. */
export function playFile(tv, { url, type, title, thumb, at = 0 }) {
  return inTurn(tv, () => {
    if (!tv.castPort) throw new CastError(`${tv.name} can only play YouTube videos from here, not ones saved on the Mac.`);
    return withCast(tv, async ch => {
      const app = await launch(ch, APP_MEDIA);
      const m = await ch.request(NS.media, app.transportId, {
        type: 'LOAD', autoplay: true, currentTime: Math.max(0, Math.floor(at)),
        media: { contentId: url, contentType: type, streamType: 'BUFFERED', metadata: { metadataType: 0, title, ...(thumb ? { images: [{ url: thumb }] } : {}) } },
      }, 20000);
      if (m.data.type !== 'MEDIA_STATUS') throw new CastError(`${tv.name} could not play that video.`);
    });
  });
}

/** 'pause', 'play' or 'stop' for what we started on a TV. Answers false when nothing of ours is on. */
export function control(tv, action) {
  return inTurn(tv, async () => {
    let did = false;
    let youtubeId = '';
    if (tv.castPort) {
      await withCast(tv, async ch => {
        const apps = appsOf(await receiverStatus(ch));
        const media = apps.find(a => a.appId === APP_MEDIA);
        const youtube = apps.find(a => a.appId === APP_YOUTUBE);
        if (action === 'stop') {
          for (const app of [media, youtube]) if (app) { await ch.request(NS.recv, 'receiver-0', { type: 'STOP', sessionId: app.sessionId }, 6000).catch(() => {}); did = true; }
          return;
        }
        if (media) {
          ch.send(NS.conn, media.transportId, { type: 'CONNECT' });
          const status = await ch.request(NS.media, media.transportId, { type: 'GET_STATUS' }, 6000);
          const session = Array.isArray(status.data.status) && status.data.status[0] ? status.data.status[0].mediaSessionId : null;
          if (session != null) { await ch.request(NS.media, media.transportId, { type: action === 'pause' ? 'PAUSE' : 'PLAY', mediaSessionId: session }, 6000); did = true; }
        } else if (youtube && !tv.dialYoutube) {
          ch.send(NS.conn, youtube.transportId, { type: 'CONNECT' });
          youtubeId = await castScreenId(ch, youtube, 3);
        }
      });
    }
    if (did && action !== 'stop') return true;
    if (tv.dialYoutube) {
      const app = await dialApp(tv).catch(() => null);
      if (app && action === 'stop') {
        const run = new URL(app.run || 'run', `${tv.appUrl}YouTube/`);
        if (app.state === 'running' && run.hostname === tv.host) { await http(run.href, { method: 'DELETE', headers: dialHeaders, ms: 6000 }).catch(() => {}); did = true; }
      } else if (app) youtubeId = app.screenId;
    }
    if (action === 'stop') { lounges.delete(tv.id); return did; }
    if (!youtubeId) return false;
    await youtubeSay(tv, youtubeId, [[action === 'pause' ? 'pause' : 'play', {}]]);
    return true;
  });
}
