const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const WebSocket = require('ws');
const { createHost, iceServers } = require('../core/server');
const { parseInvite, resolveInvite, startForwarder } = require('../core/net');
const { toVtt, decodeText } = require('../core/media');

const exe = process.platform === 'win32' ? '.exe' : '';
const bin = (n) => path.join(__dirname, '..', 'bin', `${process.platform}-${process.arch}`, n + exe);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ortak-'));
const folder = path.join(tmp, 'Filmler');
let host;
let base;
let cookie;

test.before(async () => {
  fs.mkdirSync(path.join(folder, 'Dizi'), { recursive: true });
  const src = ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=24:d=6', '-f', 'lavfi', '-i', 'sine=440:d=6', '-f', 'lavfi', '-i', 'sine=880:d=6'];
  fs.writeFileSync(path.join(tmp, 's.srt'), '1\n00:00:01,000 --> 00:00:02,000\nMerhaba\n');
  execFileSync(bin('ffmpeg'), [...src, '-map', '0', '-map', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(folder, 'düz.mp4')]);
  execFileSync(bin('ffmpeg'), [...src, '-i', path.join(tmp, 's.srt'), '-map', '0', '-map', '1', '-map', '2', '-map', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'eac3', '-c:s', 'srt', '-metadata:s:a:0', 'language=tur', '-metadata:s:a:1', 'language=eng', '-metadata:s:s:0', 'language=tur', path.join(folder, 'Dizi', 'Bölüm.1.mkv')]);
  fs.writeFileSync(path.join(folder, 'düz.tr.srt'), Buffer.from([...Buffer.from('1\n00:00:01,000 --> 00:00:02,000\n'), 0xde, 0x69, 0xfe]));
  host = createHost({ folder, cacheDir: path.join(tmp, 'c'), ffmpeg: bin('ffmpeg'), ffprobe: bin('ffprobe'), beacon: false, hostActions: ['x'], onHostAction: (a) => a });
  base = `http://localhost:${await host.listen(0)}`;
  cookie = (await fetch(`${base}/?k=${host.key}`)).headers.get('set-cookie').split(';')[0];
});
test.after(() => { host.close(); setTimeout(() => fs.rmSync(tmp, { recursive: true, force: true }), 500).unref(); });

const get = (p, headers = {}) => fetch(base + p, { headers: { cookie, ...headers } });

test('anahtarsız erişim reddedilir', async () => {
  for (const p of ['/api/media', '/api/invite', '/api/ice', '/api/session']) assert.equal((await fetch(base + p)).status, 401, p);
  const s = await (await fetch(`${base}/api/status`)).json();
  assert.equal(s.member, false);
  assert.equal(s.lan, undefined);
  assert.equal((await fetch(`${base}/api/host`, { method: 'POST', headers: { cookie }, body: '{"action":"x"}' })).status, 403);
  assert.equal((await fetch(`${base}/..%2fpackage.json`)).status, 404);
  assert.equal((await fetch(`${base}/api/login`, { method: 'POST', body: '{"key":"yanlis"}' })).status, 403);
});

test('davet linki üyelik, sahip linki sahiplik verir', async () => {
  const r = await fetch(`${base}/?k=${host.key}`);
  assert.match(r.headers.get('set-cookie'), /oi_k=.*HttpOnly/);
  assert.equal((await get('/api/session', { cookie: `oi_k=${host.key}` })).status, 401);
  const o = await fetch(`${base}/?h=${host.hostToken}&ad=A`, { redirect: 'manual' });
  assert.equal(o.headers.get('location'), '/?ad=A');
  const s = await (await get('/api/session', { cookie: `oi_h=${host.hostToken}` })).json();
  assert.equal(s.owner, true);
});

test('mp4 doğrudan, mkv/eac3 dönüştürülerek oynar', async () => {
  const { items } = await (await get('/api/media')).json();
  assert.deepEqual(items.map((i) => [i.title, i.subtitle]), [['düz', ''], ['Bölüm 1', 'Dizi']]);
  const [mp4, mkv] = items;
  assert.equal((await (await get(`/api/media/${mp4.id}/prepare`)).json()).state, 'ready');
  const part = await get(`/api/media/${mp4.id}/stream`, { range: 'bytes=10-19' });
  assert.equal(part.status, 206);
  assert.equal((await part.arrayBuffer()).byteLength, 10);
  assert.equal((await get(`/api/media/${mp4.id}/stream`, { range: 'bytes=999999999-' })).status, 416);

  const t = await (await get(`/api/media/${mkv.id}/tracks`)).json();
  assert.deepEqual(t.audio.map((a) => a.label), ['Türkçe', 'İngilizce']);
  assert.equal((await get(`/api/media/${mkv.id}/stream`)).status, 404);
  let r;
  do { r = await (await get(`/api/media/${mkv.id}/prepare?audio=${t.audio[1].index}`)).json(); await new Promise((ok) => setTimeout(ok, 100)); } while (r.state === 'working');
  assert.equal(r.state, 'ready', r.message);
  const f = path.join(tmp, 'o.mp4');
  fs.writeFileSync(f, Buffer.from(await (await get(`/api/media/${mkv.id}/stream?audio=${t.audio[1].index}`)).arrayBuffer()));
  assert.equal(execFileSync(bin('ffprobe'), ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', f]).toString().trim().split(/\s+/).join(), 'h264,aac');
  assert.match(await (await get(`/api/media/${mkv.id}/sub/0`)).text(), /WEBVTT[\s\S]*Merhaba/);
  assert.match(await (await get(`/api/media/${mp4.id}/sub/0`)).text(), /00:00:01\.000[\s\S]*Şiş/);
  assert.equal((await get(`/api/media/${mkv.id}/thumb`)).headers.get('content-type'), 'image/jpeg');
});

function client(name, c = cookie, origin = base) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { cookie: c, origin } });
    const got = [];
    const waits = [];
    ws.on('message', (d) => {
      const m = JSON.parse(d);
      const i = waits.findIndex((w) => w.type === m.type);
      if (i >= 0) waits.splice(i, 1)[0].ok(m); else got.push(m);
    });
    ws.next = (type) => {
      const i = got.findIndex((m) => m.type === type);
      return i >= 0 ? Promise.resolve(got.splice(i, 1)[0]) : new Promise((ok) => waits.push({ type, ok }));
    };
    ws.tell = (o) => ws.send(JSON.stringify(o));
    ws.on('open', () => { ws.tell({ type: 'room:join', name }); resolve(ws); });
    ws.on('error', reject);
  });
}

test('oda: eşitleme, yetki ve sahiplik', async () => {
  await assert.rejects(client('x', 'oi_k=yanlis'));
  await assert.rejects(client('x', cookie, 'https://kotu.example'));
  const a = await client('Misafir');
  const ja = await a.next('room:joined');
  assert.equal(ja.state.hostId, ja.selfId);
  const b = await client('Sahip', `oi_h=${host.hostToken}`);
  const jb = await b.next('room:joined');
  assert.equal(jb.state.hostId, jb.selfId);
  assert.equal(jb.state.roomId, ja.state.roomId);

  b.tell({ type: 'media:select', media: { source: 'file', id: 'yok' } });
  b.tell({ type: 'media:select', media: { source: 'url', id: 'javascript:alert(1)' } });
  b.tell({ type: 'media:select', media: { source: 'youtube', id: 'dQw4w9WgXcQ', title: 'T' } });
  assert.equal((await a.next('media:selected')).state.media.source, 'youtube');
  a.tell({ type: 'playback:update', action: 'play', playing: true, currentTime: 12 });
  const s = await b.next('playback:sync');
  assert.deepEqual([s.playing, s.currentTime, s.by], [true, 12, 'Misafir']);
  b.tell({ type: 'room:settings', allowEveryoneControl: false });
  await a.next('room:state');
  a.tell({ type: 'playback:update', action: 'pause', playing: false, currentTime: 1 });
  a.tell({ type: 'playback:request_sync' });
  assert.equal((await a.next('playback:sync')).playing, true);
  a.close();
  assert.equal((await b.next('peer:left')).name, 'Misafir');
  b.close();
});

test('davet linki çözümü ve yönlendirici', async () => {
  assert.equal(parseInvite('Gel izleyelim https://a-b.trycloudflare.com/?k=x1').key, 'x1');
  assert.equal(parseInvite('ortakizle://katil?u=' + encodeURIComponent('https://a.com/?k=z')).key, 'z');
  assert.equal(parseInvite('192.168.1.4:3080/?k=q').url.protocol, 'http:');
  assert.throws(() => parseInvite(''));
  const t = await resolveInvite(`${base}/?k=${host.key}`);
  assert.equal(t.port, host.port);
  const f = await startForwarder(t.address, t.port);
  assert.equal((await (await fetch(`http://127.0.0.1:${f.port}/api/status`)).json()).id, host.id);
  f.close();
});

test('altyazı ve röle yardımcıları', () => {
  assert.match(toVtt('1\r\n00:00:01,5 --> 00:00:02,000\r\nA'), /00:00:01\.5 --> 00:00:02\.000\nA/);
  assert.equal(decodeText(Buffer.from([0xfd])), 'ı');
  assert.equal(iceServers('').length, 1);
  const [, turn] = iceServers('1.2.3.4:3478|gizli', 0);
  assert.equal(turn.username, '43200:ortakizle');
  assert.ok(!JSON.stringify(turn).includes('gizli'));
});
