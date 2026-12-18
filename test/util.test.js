import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYouTube, parseRange, isHomeAddress, hostAllowed, titleFromFile, friendlyYtError } from '../lib/util.js';

test('parseYouTube finds the video in every usual kind of link', () => {
  const video = { kind: 'video', id: 'jNQXAC9IVRw' };
  for (const link of [
    'https://www.youtube.com/watch?v=jNQXAC9IVRw',
    'https://youtube.com/watch?v=jNQXAC9IVRw&t=12s',
    'https://m.youtube.com/watch?feature=share&v=jNQXAC9IVRw',
    'https://youtu.be/jNQXAC9IVRw?si=abc',
    'https://www.youtube.com/shorts/jNQXAC9IVRw',
    'https://www.youtube.com/embed/jNQXAC9IVRw',
    'https://www.youtube.com/live/jNQXAC9IVRw',
    'https://music.youtube.com/watch?v=jNQXAC9IVRw',
    'www.youtube.com/watch?v=jNQXAC9IVRw',
    '  jNQXAC9IVRw  ',
  ]) assert.deepEqual(parseYouTube(link), video, link);
});

test('parseYouTube: a watch link that carries a playlist is still one video', () => {
  assert.deepEqual(parseYouTube('https://www.youtube.com/watch?v=jNQXAC9IVRw&list=PLabc123456789'), { kind: 'video', id: 'jNQXAC9IVRw' });
});

test('parseYouTube reads playlist links', () => {
  assert.deepEqual(parseYouTube('https://www.youtube.com/playlist?list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf'), { kind: 'playlist', id: 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf' });
  assert.deepEqual(parseYouTube('https://www.youtube.com/playlist?list=WL'), { kind: 'playlist', id: 'WL' });
});

test('parseYouTube refuses everything else, with a reason', () => {
  assert.equal(parseYouTube(''), null);
  assert.equal(parseYouTube('   '), null);
  assert.match(parseYouTube('https://vimeo.com/12345').error, /Not a YouTube link/);
  assert.match(parseYouTube('https://www.youtube.com/@SomeChannel').error, /whole channel/);
  assert.match(parseYouTube('https://www.youtube.com/channel/UCabc').error, /whole channel/);
  assert.match(parseYouTube('https://www.youtube.com/watch?v=short').error, /Could not find/);
  assert.match(parseYouTube('https://evil.example/watch?v=jNQXAC9IVRw').error, /Not a YouTube link/);
  assert.match(parseYouTube('https://youtube.com.evil.example/watch?v=jNQXAC9IVRw').error, /Not a YouTube link/);
  // Nothing that could be read as a command-line option gets through.
  assert.ok(parseYouTube('--exec=rm').error);
});

test('parseRange', () => {
  assert.equal(parseRange(undefined, 100), null);
  assert.equal(parseRange('items=0-5', 100), null);
  assert.equal(parseRange('bytes=0-5,10-20', 100), null);
  assert.deepEqual(parseRange('bytes=0-', 100), { start: 0, end: 99 });
  assert.deepEqual(parseRange('bytes=10-19', 100), { start: 10, end: 19 });
  assert.deepEqual(parseRange('bytes=90-500', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-500', 100), { start: 0, end: 99 });
  assert.equal(parseRange('bytes=100-', 100), 'unsatisfiable');
  assert.equal(parseRange('bytes=50-40', 100), 'unsatisfiable');
  assert.equal(parseRange('bytes=-0', 100), 'unsatisfiable');
  assert.equal(parseRange('bytes=0-', 0), 'unsatisfiable');
});

test('isHomeAddress lets in this Mac and the home network only', () => {
  for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '10.0.0.7', '192.168.1.20', '172.16.4.4', '172.31.255.1', '169.254.3.3', 'fe80::1c2:3%en0', 'fd12:3456::1', '::ffff:192.168.0.9']) {
    assert.equal(isHomeAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '100.101.102.103', '192.169.1.1', '2607:f8b0::1', 'fd7a:115c:a1e0::5', '', undefined, '999.1.1.1']) {
    assert.equal(isHomeAddress(ip), false, String(ip));
  }
});

test('hostAllowed takes home names and refuses public ones', () => {
  for (const host of ['localhost:5230', '127.0.0.1:5230', '10.0.0.5:15230', 'home.local:15230', 'Study-Mac.local', '[::1]:5230', '[fe80::1%25en0]:5230']) {
    assert.equal(hostAllowed(host), true, host);
  }
  for (const host of ['evil.example', 'evil.example:5230', 'localhost.evil.example', 'home.local.evil.example:80', '', undefined, '10.0.0.5.evil.example']) {
    assert.equal(hostAllowed(host), false, String(host));
  }
  assert.equal(hostAllowed('tv.lan:5230', ['tv.lan']), true);
});

test('titleFromFile tidies a file name', () => {
  assert.equal(titleFromFile('/x/Bluey_S01E02.final.mp4'), 'Bluey S01E02 final');
  assert.equal(titleFromFile('/x/Trip to the zoo - 2024.mov'), 'Trip to the zoo - 2024');
});

test('friendlyYtError turns yt-dlp errors into advice', () => {
  assert.match(friendlyYtError('ERROR: [youtube] abcdefghijk: Sign in to confirm your age. This video may be inappropriate for some users.'), /Age-restricted/);
  assert.match(friendlyYtError('WARNING: x\nERROR: [youtube] abcdefghijk: Private video. Sign in if you have been granted access'), /private/i);
  assert.match(friendlyYtError('ERROR: unable to download video data: HTTP Error 403: Forbidden'), /Update downloader/);
  assert.match(friendlyYtError('ERROR: [youtube] abcdefghijk: Video unavailable'), /unavailable/);
  assert.match(friendlyYtError(''), /did not work/i);
});
