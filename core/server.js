const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Library, MIME } = require('./media');
const { Rooms, randomCode } = require('./rooms');
const { lanAddresses, startBeacon } = require('./net');

const WEB_DIR = path.join(__dirname, '..', 'web');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
};

function same(a, b) {
  const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return Boolean(a) && Boolean(b) && crypto.timingSafeEqual(h(a), h(b));
}

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch {}
  }
  return out;
}

function iceServers(turn, now = Date.now()) {
  const list = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  const m = String(turn || '').trim().match(/^(?:turn:)?([^\s|]+:\d+)\|(\S+)$/);
  if (m) {
    const username = `${Math.floor(now / 1000) + 12 * 3600}:ortakizle`;
    const credential = crypto.createHmac('sha1', m[2]).update(username).digest('base64');
    list.push({ urls: [`turn:${m[1]}?transport=udp`, `turn:${m[1]}?transport=tcp`], username, credential });
  }
  return list;
}

function sendFile(req, res, file, type) {
  const { size } = fs.statSync(file);
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let start = 0;
  let end = size - 1;
  let code = 200;
  if (m && (m[1] || m[2])) {
    start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    if (m[1] && m[2]) end = Math.min(end, Number(m[2]));
    if (start >= size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    code = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(code, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(file, { start, end, highWaterMark: 256 * 1024 });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

/**
 * key: davet anahtarı. app: tek odalı uygulama modu; kapalıysa oda kodlu, şifreli sunucu modu.
 */
function createHost(options) {
  const { folder, cacheDir, ffmpeg, ffprobe, app = true, name = 'Oda', turn = '', beacon = true, version = '' } = options;
  const id = crypto.randomBytes(8).toString('hex');
  const key = options.key || crypto.randomBytes(9).toString('base64url');
  // Çerezde şifre değil rastgele değer durur; yoksa kısa şifre çerez üzerinden sınırsız denenebilirdi.
  const memberToken = crypto.randomBytes(18).toString('base64url');
  const hostToken = crypto.randomBytes(18).toString('base64url');
  const library = new Library({ folder, cacheDir, ffmpeg, ffprobe });
  const rooms = new Rooms({ singleRoom: app ? randomCode() : null, describeFile: (fid) => library.describe(fid) });
  let port = 0;
  let stopBeacon = null;
  let failures = [];

  const isOwner = (req) => same(cookies(req).oi_h, hostToken);
  const isMember = (req) => isOwner(req) || same(cookies(req).oi_k, memberToken);
  const json = (res, data, code = 200, headers = {}) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(data));
  };
  const setCookie = (n, v) => `${n}=${encodeURIComponent(v)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`;
  const lan = () => lanAddresses().map((l) => ({ address: l.address, port, tailscale: l.tailscale }));

  function checkKey(value) {
    const now = Date.now();
    failures = failures.filter((t) => now - t < 60000);
    if (failures.length >= 30) return false;
    if (same(value, key)) return true;
    failures.push(now);
    return false;
  }

  async function readJson(req) {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 10000) throw new Error('too large');
    }
    return JSON.parse(body || '{}');
  }

  async function api(req, res, url) {
    const p = url.pathname;
    if (p === '/api/status') {
      const k = url.searchParams.get('k');
      const member = isMember(req) || (k ? checkKey(k) : false);
      return json(res, { app: 'ortakizle', version, id, name, member, single: app, ...(member ? { lan: lan() } : {}) });
    }
    if (p === '/api/login' && req.method === 'POST') {
      const { key: given } = await readJson(req);
      if (!checkKey(given)) return json(res, { error: 'Şifre yanlış.' }, 403);
      return json(res, { ok: true }, 200, { 'Set-Cookie': setCookie('oi_k', memberToken) });
    }
    if (!isMember(req)) return json(res, { error: 'Bu odaya girmek için davet linki gerekiyor.' }, 401);

    if (p === '/api/session') return json(res, { owner: isOwner(req), single: app, actions: isOwner(req) ? options.hostActions || [] : [] });
    if (p === '/api/rooms') return json(res, { rooms: rooms.summary() });
    if (p === '/api/ice') return json(res, { iceServers: iceServers(turn) });
    if (p === '/api/media') return json(res, { items: await library.list(), ...(isOwner(req) ? { folder } : {}) });
    if (p === '/api/invite') {
      const t = options.tunnel ? options.tunnel() : { state: 'off', url: null };
      const q = `/?k=${encodeURIComponent(key)}`;
      return json(res, {
        state: t.state,
        limited: Boolean(t.limited),
        url: t.url ? t.url + q : null,
        lan: app ? lan().map((l) => ({ url: `http://${l.address}:${l.port}${q}`, tailscale: l.tailscale })) : [],
      });
    }
    if (p === '/api/host' && req.method === 'POST') {
      if (!isOwner(req)) return json(res, { error: 'Yalnızca oda sahibi yapabilir.' }, 403);
      const { action } = await readJson(req);
      const result = options.onHostAction ? await options.onHostAction(String(action)) : null;
      return json(res, { ok: true, result: result || null });
    }

    const m = /^\/api\/media\/([a-f0-9]{16})\/(thumb|tracks|prepare|stream|sub)(?:\/(\d+))?$/.exec(p);
    if (!m) return json(res, { error: 'Bulunamadı' }, 404);
    const [, mid, what, n] = m;
    const audio = url.searchParams.get('audio');
    if (what === 'thumb') {
      const f = await library.thumb(mid).catch(() => null);
      if (!f) return json(res, {}, 404);
      return sendFile(req, res, f, 'image/jpeg');
    }
    if (what === 'sub') {
      const vtt = await library.subtitleVtt(mid, Number(n));
      if (vtt == null) return json(res, {}, 404);
      res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(vtt);
    }
    if (what === 'stream') {
      const plan = await library.plan(mid, audio);
      if (!plan || !fs.existsSync(plan.out)) return json(res, { error: 'Hazır değil' }, 404);
      return sendFile(req, res, plan.out, plan.direct ? MIME[path.extname(plan.out).toLowerCase()] : 'video/mp4');
    }
    const data = what === 'tracks' ? await library.tracks(mid) : await library.prepare(mid, audio);
    return data ? json(res, data) : json(res, { error: 'Dosya bulunamadı' }, 404);
  }

  function page(req, res, url) {
    if (url.pathname === '/') {
      const set = [];
      const k = url.searchParams.get('k');
      const h = url.searchParams.get('h');
      if (k && checkKey(k)) set.push(setCookie('oi_k', memberToken));
      if (h && same(h, hostToken)) set.push(setCookie('oi_h', h));
      if (h) {
        url.searchParams.delete('h');
        res.writeHead(302, { Location: `/${url.search}`, ...(set.length ? { 'Set-Cookie': set } : {}), 'Cache-Control': 'no-store' });
        return res.end();
      }
      if (set.length) res.setHeader('Set-Cookie', set);
    }
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).slice(1);
    const file = path.join(WEB_DIR, rel);
    const type = TYPES[path.extname(file)];
    if (!file.startsWith(WEB_DIR + path.sep) || !type || !fs.existsSync(file)) {
      res.writeHead(404);
      return res.end('Bulunamadı');
    }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' });
    res.end(fs.readFileSync(file));
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) await api(req, res, url);
      else page(req, res, url);
    } catch (e) {
      console.error('[http]', req.url.split('?')[0], e.message);
      if (!res.headersSent) json(res, { error: 'Sunucu hatası' }, 500); else res.destroy();
    }
  });
  server.on('upgrade', (req, socket, head) => {
    let sameOrigin = false;
    try { sameOrigin = new URL(req.headers.origin).host === req.headers.host; } catch {}
    if (new URL(req.url, 'http://x').pathname !== '/ws' || !sameOrigin || !isMember(req)) {
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
    rooms.wss.handleUpgrade(req, socket, head, (ws) => rooms.wss.emit('connection', ws, req, isOwner(req)));
  });

  return {
    id, key, hostToken, rooms, library,
    get port() { return port; },
    async listen(wanted) {
      const tryPort = (n) => new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(n, '0.0.0.0', () => { server.removeListener('error', reject); resolve(); });
      });
      try { await tryPort(wanted); } catch (e) {
        if (!app || e.code !== 'EADDRINUSE') throw e;
        await tryPort(0);
      }
      port = server.address().port;
      if (app && beacon) {
        stopBeacon = startBeacon(() => ({ id, name, port, key, title: (rooms.summary()[0] || {}).mediaTitle || '' }));
      }
      return port;
    },
    close() {
      if (stopBeacon) stopBeacon();
      rooms.close();
      library.close();
      server.close();
      setTimeout(() => server.closeAllConnections(), 300);
    },
  };
}

module.exports = { createHost, iceServers };
