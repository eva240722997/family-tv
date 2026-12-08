#!/usr/bin/env node
// Command line for Family TV, for use on this Mac. It talks to the running server with the token the server
// leaves in data/runtime.json (readable only by this Mac's user), so it needs no PIN.
//
//   ./familytv add [--shelf "Cartoons"] [--stream | --copy] [--file links.txt] [LINK ...]
//   ./familytv pull            (the newest videos from the channels your shelves follow)
//   ./familytv status
//   ./familytv reset-pin

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(process.env.FAMILYTV_DATA || path.join(ROOT, 'data'));
const [command, ...rest] = process.argv.slice(2);

function runtime() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, 'runtime.json'), 'utf8')); } catch { return null; }
}
async function call(method, route, body) {
  const rt = runtime();
  if (!rt) throw new Error('Family TV is not running. Start it from Home Toolbox, or with ./familytv start.');
  let r;
  try {
    r = await fetch(`http://127.0.0.1:${rt.port}/api/admin/${route}`, {
      method,
      headers: { 'X-Family-TV': '1', 'X-Family-TV-Token': rt.token, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
  } catch { throw new Error('Family TV is not answering. Start it from Home Toolbox, or with ./familytv start.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `The server answered ${r.status}.`);
  return j;
}

async function main() {
  if (command === 'add') {
    let shelf = '';
    let mode;
    const links = [];
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--shelf') shelf = rest[++i] || '';
      else if (rest[i] === '--stream') mode = 'stream';
      else if (rest[i] === '--copy') mode = 'copy';
      else if (rest[i] === '--file' || rest[i] === '-f') links.push(...fs.readFileSync(rest[++i], 'utf8').split('\n').filter(l => !l.trim().startsWith('#')));
      else links.push(rest[i]);
    }
    if (!links.join('').trim()) throw new Error('Give at least one YouTube link, or --file links.txt');
    const r = await call('POST', 'add', { text: links.join('\n'), mode, ...(shelf ? { newShelf: shelf } : {}) });
    console.log(`Added ${r.added}, already there ${r.already}, playlists being opened ${r.playlists}.`);
    for (const x of r.rejected) console.log(`  skipped ${x.line}: ${x.reason}`);
    return;
  }
  if (command === 'pull') {
    const r = await call('POST', 'pull');
    if (!r.channels) { console.log('No shelf follows a channel yet. Turn on "Follow" for a channel on the grown-ups page.'); return; }
    console.log(`Checked ${r.channels} channel${r.channels === 1 ? '' : 's'}: ${r.added} new video${r.added === 1 ? '' : 's'}.`);
    for (const s of r.shelves) console.log(`  ${s.name}: ${s.added} from ${s.channel}`);
    for (const p of r.problems) console.log(`  problem: ${p}`);
    return;
  }
  if (command === 'status') {
    const s = await call('GET', 'state');
    const count = status => s.items.filter(i => i.status === status).length;
    console.log(`${s.settings.name}: ${s.items.length} videos on ${s.shelves.length} shelves`);
    console.log(`  ready ${count('ready')} · looking up ${count('resolving')} · waiting ${count('queued')} · saving ${count('downloading')} · failed ${count('failed')}`);
    for (const i of s.items.filter(x => x.status === 'failed')) console.log(`  failed: ${i.title} — ${i.error}`);
    return;
  }
  if (command === 'reset-pin') {
    if (runtime()) {
      try { await call('POST', 'reset-pin'); console.log('The PIN is cleared. Open the grown-ups page to choose a new one.'); return; } catch { /* not running after all: fall through */ }
    }
    const file = path.join(DATA, 'settings.json');
    let settings = {};
    try { settings = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* no settings yet */ }
    settings.pin = null;
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(settings, null, 1), { mode: 0o600 });
    console.log('The PIN is cleared. Open the grown-ups page to choose a new one.');
    return;
  }
  console.log('Usage:\n  ./familytv start\n  ./familytv add [--shelf NAME] [--stream | --copy] [--file links.txt] [LINK ...]\n  ./familytv pull\n  ./familytv status\n  ./familytv reset-pin');
  process.exitCode = command ? 1 : 0;
}

main().catch(e => { console.error(e.message); process.exit(1); });
