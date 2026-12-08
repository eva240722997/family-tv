// Pure helpers, kept apart from the server so they can be tested on their own (test/util.test.js).

import os from 'node:os';
import path from 'node:path';

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const LIST_ID = /^[A-Za-z0-9_-]{2,64}$/;

/**
 * What one pasted line points at: { kind: 'video' | 'playlist', id }, { error } when it can't be used,
 * or null for a blank line. Only the id is kept, so nothing else from the pasted text reaches yt-dlp.
 */
export function parseYouTube(input) {
  const s = String(input ?? '').trim();
  if (!s) return null;
  if (VIDEO_ID.test(s)) return { kind: 'video', id: s };
  let u;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); } catch { return { error: 'Not a link' }; }
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  if (host === 'youtu.be') {
    const id = u.pathname.split('/').filter(Boolean)[0] || '';
    return VIDEO_ID.test(id) ? { kind: 'video', id } : { error: 'Could not find a video in that link' };
  }
  if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') return { error: 'Not a YouTube link' };
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts[0] === 'watch') {
    const id = u.searchParams.get('v') || '';
    if (VIDEO_ID.test(id)) return { kind: 'video', id };
  }
  if (['shorts', 'embed', 'live', 'v'].includes(parts[0]) && VIDEO_ID.test(parts[1] || '')) return { kind: 'video', id: parts[1] };
  if (parts[0] === 'playlist') {
    const id = u.searchParams.get('list') || '';
    if (LIST_ID.test(id)) return { kind: 'playlist', id };
  }
  if ((parts[0] || '').startsWith('@') || ['channel', 'c', 'user'].includes(parts[0])) {
    return { error: 'That is a whole channel. Paste video or playlist links instead.' };
  }
  return { error: 'Could not find a video in that link' };
}

/**
 * A Range header against a file of `size` bytes: { start, end } (inclusive), 'unsatisfiable',
 * or null when there is no usable single range and the whole file should be sent.
 */
export function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start;
  let end;
  if (m[1] === '') {
    const last = Number(m[2]);
    if (last === 0 || size === 0) return 'unsatisfiable';
    start = Math.max(0, size - last);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return 'unsatisfiable';
  return { start, end };
}

/** True for this Mac and for devices on a home network. Tailscale and the wider internet are not. */
export function isHomeAddress(address) {
  if (!address) return false;
  let ip = String(address).toLowerCase();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip.includes('.')) {
    const p = ip.split('.').map(Number);
    if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    return p[0] === 127 || p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31)
      || (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254);
  }
  if (ip.startsWith('fd7a:115c:a1e0:')) return false;            // tailnet, inside the unique-local range
  return ip === '::1' || /^fe[89ab]/.test(ip) || /^f[cd]/.test(ip);
}

/**
 * Whether the name the browser used to reach us is one a home device would use: an address, localhost,
 * a .local name or this Mac's own name. A public website can't point any of those at us, which is what
 * stops it from driving this server through a visitor's browser (DNS rebinding).
 */
export function hostAllowed(hostHeader, extra = []) {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw) return false;
  if (raw.startsWith('[')) return /^\[[0-9a-z:.%]+\](:\d+)?$/.test(raw);   // an IPv6 address, never a DNS name
  const name = raw.replace(/:\d+$/, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name)) return true;
  if (name === 'localhost' || name.endsWith('.local')) return true;
  const own = os.hostname().toLowerCase();
  if (name === own || name === own.split('.')[0]) return true;
  return extra.map(h => String(h).trim().toLowerCase()).filter(Boolean).includes(name);
}

/** "Bluey_S01E02.final.mp4" -> "Bluey S01E02 final" */
export function titleFromFile(file) {
  const base = path.basename(file, path.extname(file));
  return base.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim() || base;
}

/** yt-dlp's error output as one sentence a parent can act on. */
export function friendlyYtError(stderr) {
  const lines = String(stderr || '').split('\n').map(l => l.trim()).filter(Boolean);
  const raw = (lines.filter(l => l.startsWith('ERROR:')).pop() || lines.pop() || '').replace(/^ERROR:\s*/, '').replace(/^\[[^\]]+\]\s*[\w-]{11}:\s*/, '');
  const has = re => re.test(raw);
  if (has(/confirm your age|age[- ]restricted|inappropriate for some users/i)) return 'Age-restricted on YouTube. It needs your YouTube sign-in (Settings).';
  if (has(/private video/i)) return 'This video is private. It needs your YouTube sign-in (Settings).';
  if (has(/members-only|join this channel/i)) return 'Members-only video. It needs your YouTube sign-in (Settings).';
  if (has(/not a bot|sign in to confirm/i)) return 'YouTube asked for a sign-in. Turn on "Use my YouTube sign-in" in Settings, then retry.';
  if (has(/video unavailable|is unavailable|has been removed|does not exist/i)) return 'YouTube says this video is unavailable.';
  if (has(/not available in your country|geo/i)) return 'Not available in this country.';
  if (has(/HTTP Error 403|Forbidden|nsig|Signature extraction|player response/i)) return 'YouTube refused the download. Press "Update downloader" in Settings, then retry.';
  if (has(/could not (find|copy) .*cookies|cookie|keychain|decrypt/i)) return 'Could not read your YouTube sign-in from that browser. Check the Mac for a permission prompt, or pick another browser in Settings.';
  if (has(/timed out|Temporary failure|getaddrinfo|Network is unreachable|Connection (reset|refused)|Unable to download webpage/i)) return 'Could not reach YouTube. Check the internet connection, then retry.';
  if (has(/No space left/i)) return 'This Mac is out of disk space.';
  return raw ? raw.slice(0, 180) : 'It did not work. Retry, or press "Update downloader" in Settings.';
}
