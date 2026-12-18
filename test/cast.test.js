// The cast code, without a TV: the small parsers, and the Cast conversation against a pretend TV on this Mac.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { execFileSync } from 'node:child_process';
import { encodeCast, decodeCast, parseSsdp, xmlText, parseDialApp, parseBind, homeV4, playFile, control, CastError } from '../lib/cast.js';

test('a cast message survives being packed and unpacked', () => {
  const long = JSON.stringify({ type: 'LOAD', title: 'Peppa 🐷 '.repeat(40) });
  const packed = encodeCast({ destination: 'receiver-0', namespace: 'urn:x-cast:com.google.cast.media', payload: long });
  assert.equal(packed.readUInt32BE(0), packed.length - 4);
  assert.deepEqual(decodeCast(packed.subarray(4)), { source: 'sender-0', destination: 'receiver-0', namespace: 'urn:x-cast:com.google.cast.media', payload: long });
  assert.throws(() => decodeCast(packed.subarray(4, 20)));
});

test('what a TV says about itself is read plainly', () => {
  const a = parseSsdp('HTTP/1.1 200 OK\r\nLOCATION: http://10.0.0.36:7678/nservice/\r\nST: urn:dial-multiscreen-org:service:dial:1\r\nUSN: uuid:1::x\r\n\r\n');
  assert.equal(a.location, 'http://10.0.0.36:7678/nservice/');
  assert.equal(a.st, 'urn:dial-multiscreen-org:service:dial:1');
  assert.equal(xmlText('<root><friendlyName>77&quot; OLED &amp; more</friendlyName></root>', 'friendlyName'), '77" OLED & more');
  assert.equal(xmlText('<root><x>1</x></root>', 'friendlyName'), '');
  const stopped = parseDialApp('<service xmlns="urn:dial-multiscreen-org:schemas:dial"><name>YouTube</name><options allowStop="true"/><state>stopped</state><link rel="run" href="run"/></service>');
  assert.deepEqual(stopped, { state: 'stopped', screenId: '', run: 'run' });
  const running = parseDialApp('<service><name>YouTube</name><state>running</state><link rel="run" href="run"/><additionalData><screenId>abc123</screenId><theme>cl</theme></additionalData></service>');
  assert.equal(running.state, 'running');
  assert.equal(running.screenId, 'abc123');
  assert.deepEqual(parseBind('271\n[[0,["c","SID42","",8]]\n,[1,["S","gs-99"]]\n,[2,["loungeStatus",{}]]\n]\n'), { sid: 'SID42', gsession: 'gs-99' });
  assert.deepEqual(parseBind('<html>no</html>'), { sid: '', gsession: '' });
});

test('only home addresses count as TVs', () => {
  for (const ip of ['10.0.0.36', '192.168.1.20', '172.16.4.4', '172.31.255.1', '169.254.1.1']) assert.equal(homeV4(ip), true, ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '127.0.0.1', '10.0.0', 'tv.example.com', '::1']) assert.equal(homeV4(ip), false, ip);
});

// ---------- a pretend TV ----------

const NS = { beat: 'urn:x-cast:com.google.cast.tp.heartbeat', recv: 'urn:x-cast:com.google.cast.receiver', media: 'urn:x-cast:com.google.cast.media' };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'familytv-cast-'));
const seen = { loads: [], media: [], stops: 0, refuse: false };
let server;
let tv;

before(async () => {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(TMP, 'key.pem'), '-out', path.join(TMP, 'cert.pem'), '-days', '1', '-subj', '/CN=pretend-tv'], { stdio: 'ignore' });
  let app = null;
  server = tls.createServer({ key: fs.readFileSync(path.join(TMP, 'key.pem')), cert: fs.readFileSync(path.join(TMP, 'cert.pem')) }, sock => {
    let buf = Buffer.alloc(0);
    const say = (to, namespace, data, from = 'receiver-0') => sock.write(encodeCast({ source: from, destination: to, namespace, payload: JSON.stringify(data) }));
    const status = requestId => say('*', NS.recv, { type: 'RECEIVER_STATUS', requestId, status: { applications: app ? [app] : [], volume: { level: 0.2, muted: false } } });
    sock.on('error', () => {});
    sock.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
        const len = buf.readUInt32BE(0);
        const m = decodeCast(buf.subarray(4, 4 + len));
        buf = buf.subarray(4 + len);
        const d = JSON.parse(m.payload);
        if (m.namespace === NS.beat && d.type === 'PING') say(m.source, NS.beat, { type: 'PONG' });
        else if (m.namespace === NS.recv && d.type === 'GET_STATUS') status(d.requestId);
        else if (m.namespace === NS.recv && d.type === 'LAUNCH') {
          if (seen.refuse) { say(m.source, NS.recv, { type: 'LAUNCH_ERROR', requestId: d.requestId, reason: 'NOT_FOUND' }); continue; }
          app = { appId: d.appId, displayName: 'Default Media Receiver', sessionId: 'session-1', transportId: 'web-7' };
          setTimeout(() => status(d.requestId), 30);            // a real TV takes a moment
        } else if (m.namespace === NS.recv && d.type === 'STOP') { seen.stops += d.sessionId === 'session-1' ? 1 : 0; app = null; status(d.requestId); }
        else if (m.namespace === NS.media && m.destination === 'web-7') {
          if (d.type === 'LOAD') seen.loads.push(d);
          else seen.media.push(d.type + (d.type === 'GET_STATUS' || d.mediaSessionId === 7 ? '' : ' without its session'));
          say(m.source, NS.media, { type: 'MEDIA_STATUS', requestId: d.requestId, status: [{ mediaSessionId: 7, playerState: 'PLAYING' }] }, 'web-7');
        }
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  tv = { id: 'pretend', name: 'Pretend TV', host: '127.0.0.1', castPort: server.address().port, appUrl: '', dialYoutube: false };
});

after(() => { server.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('a saved video is sent to the TV\'s player, then paused, resumed and stopped', async () => {
  await playFile(tv, { url: 'http://192.168.1.20:15230/media/l-abc', type: 'video/mp4', title: 'Beach day', thumb: 'http://192.168.1.20:15230/thumb/l-abc', at: 42.7 });
  assert.equal(seen.loads.length, 1);
  const load = seen.loads[0];
  assert.equal(load.media.contentId, 'http://192.168.1.20:15230/media/l-abc');
  assert.equal(load.media.contentType, 'video/mp4');
  assert.equal(load.media.metadata.title, 'Beach day');
  assert.equal(load.currentTime, 42);
  assert.equal(load.autoplay, true);
  assert.equal(await control(tv, 'pause'), true);
  assert.equal(await control(tv, 'play'), true);
  assert.deepEqual(seen.media, ['GET_STATUS', 'PAUSE', 'GET_STATUS', 'PLAY']);
  assert.equal(await control(tv, 'stop'), true);
  assert.equal(seen.stops, 1);
  assert.equal(await control(tv, 'pause'), false, 'nothing of ours is on any more');
  assert.equal(await control(tv, 'stop'), false);
});

test('a TV that refuses, or is not there, gives a message a person can read', async () => {
  seen.refuse = true;
  await assert.rejects(playFile(tv, { url: 'http://192.168.1.20:15230/media/l-abc', type: 'video/mp4', title: 'x' }), e => e instanceof CastError && /could not open its video player/.test(e.message));
  seen.refuse = false;
  const off = { ...tv, id: 'off', name: 'Bedroom TV', castPort: 1 };
  await assert.rejects(playFile(off, { url: 'http://192.168.1.20:15230/media/l-abc', type: 'video/mp4', title: 'x' }), e => e instanceof CastError && /Bedroom TV did not answer/.test(e.message));
  await assert.rejects(playFile({ ...tv, id: 'dial-only', castPort: 0 }, { url: 'u', type: 'video/mp4', title: 'x' }), CastError);
});
