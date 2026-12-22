// Bilgisayar oda açar, telefondaki uygulama davet linkiyle katılır.
const { _android } = require('playwright-core');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHost } = require('../core/server');
const { Tunnel } = require('../core/tunnel');
const PKG = 'com.yasinemreturhan.ortakizle';
const adb = (...a) => execFileSync(path.join(process.env.LOCALAPPDATA, 'Android/Sdk/platform-tools/adb.exe'), a, { encoding: 'utf8' });
const bin = (n) => path.join(__dirname, '..', 'bin', 'win32-x64', `${n}.exe`);
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ortak-j-'));
  let tunnel;
  const host = createHost({ folder: tmp, cacheDir: tmp, ffmpeg: bin('ffmpeg'), ffprobe: bin('ffprobe'), beacon: false, tunnel: () => tunnel });
  tunnel = new Tunnel({ bin: bin('cloudflared'), port: await host.listen(0) });
  tunnel.start();
  while (tunnel.state !== 'ready') await new Promise((r) => setTimeout(r, 300));
  for (const [name, link] of [['internet', `${tunnel.url}/?k=${host.key}`], ['eski link', `${tunnel.url}/?k=yanlis`]]) {
    adb('shell', 'am', 'force-stop', PKG);
    adb('shell', `am start -W -a android.intent.action.VIEW -d 'ortakizle://katil?u=${encodeURIComponent(link)}' ${PKG}`);
    const [d] = await _android.devices();
    const page = await (await d.webView({ pkg: PKG })).page();
    const sel = name === 'internet' ? '#app:not(.hidden)' : '#lobbyError:not(.hidden)';
    await page.waitForSelector(sel, { timeout: 25000 });
    console.log(name, '->', new URL(page.url()).origin.replace(/\/\/(?!localhost)[^.]+/, '//…'), name === 'internet' ? JSON.stringify(host.rooms.summary()) : await page.textContent('#lobbyError'));
  }
  tunnel.stop();
  host.close();
})().then(() => process.exit(0), (e) => { console.error('HATA', e.message.slice(0, 400)); process.exit(1); });
