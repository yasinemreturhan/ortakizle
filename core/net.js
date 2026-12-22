const os = require('os');
const net = require('net');
const dgram = require('dgram');

const DISCOVERY_PORT = 47811;

function isPrivate(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

function lanAddresses() {
  const found = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/vethernet|virtualbox|vmware|docker|wsl/i.test(name)) continue;
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || !isPrivate(a.address)) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      found.push({
        address: a.address,
        broadcast: ip.map((x, i) => (x & mask[i]) | (~mask[i] & 255)).join('.'),
        tailscale: ip[0] === 100,
      });
    }
  }
  return found.sort((a, b) => a.tailscale - b.tailscale);
}

function startBeacon(info) {
  const sock = dgram.createSocket({ type: 'udp4' });
  sock.on('error', () => {});
  let timer = null;
  sock.bind(0, () => {
    sock.setBroadcast(true);
    const tick = () => {
      const packet = Buffer.from(JSON.stringify({ app: 'ortakizle', ...info() }));
      const targets = new Set(['255.255.255.255', ...lanAddresses().filter((l) => !l.tailscale).map((l) => l.broadcast)]);
      for (const t of targets) sock.send(packet, DISCOVERY_PORT, t, () => {});
    };
    tick();
    timer = setInterval(tick, 2000);
  });
  return () => { clearInterval(timer); try { sock.close(); } catch {} };
}

class Discovery {
  constructor() {
    this.found = new Map();
    this.sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.sock.on('error', () => {});
    this.sock.on('message', (buf, from) => {
      try {
        const m = JSON.parse(buf.toString());
        if (m.app !== 'ortakizle' || !m.id || !(m.port > 0 && m.port < 65536)) return;
        this.found.set(String(m.id), {
          id: String(m.id), name: String(m.name || 'Oda').slice(0, 40), title: String(m.title || '').slice(0, 120),
          address: from.address, port: m.port, key: String(m.key || ''), seen: Date.now(),
        });
      } catch {}
    });
    this.sock.bind(DISCOVERY_PORT);
  }

  list(exceptId) {
    const now = Date.now();
    for (const [id, r] of this.found) if (now - r.seen > 7000) this.found.delete(id);
    return [...this.found.values()].filter((r) => r.id !== exceptId);
  }

  close() { try { this.sock.close(); } catch {} }
}

// Odaya localhost üzerinden bağlanılır: tarayıcı kamera iznini yalnızca güvenli adreslerde verir.
function startForwarder(host, port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((local) => {
      const remote = net.connect(port, host);
      const end = () => { local.destroy(); remote.destroy(); };
      local.on('error', end).on('close', end);
      remote.on('error', end).on('close', end);
      local.setNoDelay(true);
      remote.setNoDelay(true);
      local.pipe(remote).pipe(local);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => server.close() }));
  });
}

function parseInvite(input) {
  let s = String(input || '').trim();
  const embedded = s.match(/(?:ortakizle|https?):\/\/\S+/i);
  if (embedded) s = embedded[0];
  if (/^ortakizle:\/\//i.test(s)) s = new URL(s).searchParams.get('u') || '';
  if (s && !/^https?:\/\//i.test(s)) s = `${/^\d+(\.\d+){3}(:\d+)?([/?]|$)/.test(s) ? 'http' : 'https'}://${s}`;
  let u;
  try { u = new URL(s); } catch { throw new Error('Bu bir davet linki değil.'); }
  return { url: u, key: u.searchParams.get('k') || '', room: u.searchParams.get('oda') || '' };
}

async function getStatus(origin, key, timeout) {
  const r = await fetch(`${origin}/api/status?k=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(timeout), redirect: 'error' });
  const data = await r.json();
  if (data.app !== 'ortakizle') throw new Error('not ortakizle');
  return data;
}

async function resolveInvite(input) {
  const { url, key, room } = parseInvite(input);
  let status;
  for (let i = 0; !status; i++) {
    try {
      status = await getStatus(url.origin, key, 10000);
    } catch {
      if (i === 2) throw new Error('Odaya ulaşılamadı. Oda kapanmış olabilir; yeni link iste.');
      await new Promise((ok) => setTimeout(ok, 2000));
    }
  }
  const params = new URLSearchParams();
  if (key) params.set('k', key);
  if (room) params.set('oda', room);
  const lan = (status.lan || []).filter((a) => net.isIPv4(a.address) && isPrivate(a.address) && a.port > 0 && a.port < 65536);
  const local = await Promise.any(lan.map(async (a) => {
    const s = await getStatus(`http://${a.address}:${a.port}`, key, 1500);
    if (s.id !== status.id) throw new Error('other');
    return a;
  })).catch(() => null);
  if (local) return { ...local, params };
  if (url.protocol === 'http:') return { address: url.hostname, port: Number(url.port) || 80, params };
  return { origin: url.origin, params };
}

module.exports = { lanAddresses, startBeacon, Discovery, startForwarder, parseInvite, resolveInvite, isPrivate, DISCOVERY_PORT };
