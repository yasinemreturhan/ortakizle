// ffmpeg, ffprobe ve cloudflared'i paketlenecek platform için bin/ altına indirir.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const CLOUDFLARED = '2026.12.2';
const FFMPEG = 'b6.1.1';
const targets = process.platform === 'darwin' ? ['darwin-arm64', 'darwin-x64'] : [`${process.platform}-${process.arch}`];
const cf = {
  'win32-x64': 'cloudflared-windows-amd64.exe', 'linux-x64': 'cloudflared-linux-amd64',
  'darwin-arm64': 'cloudflared-darwin-arm64.tgz', 'darwin-x64': 'cloudflared-darwin-amd64.tgz',
};

async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return Buffer.from(await r.arrayBuffer());
}

async function one(target) {
  const dir = path.join(__dirname, '..', 'bin', target);
  const exe = target.startsWith('win32') ? '.exe' : '';
  fs.mkdirSync(dir, { recursive: true });
  await Promise.all([
    ...['ffmpeg', 'ffprobe'].map(async (n) => {
      const out = path.join(dir, n + exe);
      if (fs.existsSync(out)) return;
      const gz = await get(`https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG}/${n}-${target}.gz`);
      fs.writeFileSync(out, zlib.gunzipSync(gz), { mode: 0o755 });
    }),
    (async () => {
      const out = path.join(dir, `cloudflared${exe}`);
      if (fs.existsSync(out)) return;
      const data = await get(`https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED}/${cf[target]}`);
      if (cf[target].endsWith('.tgz')) {
        const tgz = path.join(dir, 'cf.tgz');
        fs.writeFileSync(tgz, data);
        execFileSync('tar', ['-xzf', tgz, '-C', dir, 'cloudflared']);
        fs.rmSync(tgz);
      } else fs.writeFileSync(out, data, { mode: 0o755 });
    })(),
  ]);
  console.log(target, fs.readdirSync(dir).join(' '));
}

Promise.all(targets.map(one)).catch((e) => { console.error(e.message); process.exit(1); });
