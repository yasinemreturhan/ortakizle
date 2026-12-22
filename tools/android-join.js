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
  // Sabit adres verilirse (3080'e bağlı) hızlı tünel açılmaz.
  const fixed = process.argv[2];
  let tunnel = fixed ? { state: 'ready', url: fixed, stop() {} } : null;
  const host = createHost({ folder: tmp, cacheDir: tmp, ffmpeg: bin('ffmpeg'), ffprobe: bin('ffprobe'), beacon: false, tunnel: () => tunnel });
  const port = await host.listen(fixed ? 3080 : 0);
  if (!tunnel) { tunnel = new Tunnel({ bin: bin('cloudflared'), port }); tunnel.start(); }
  while (tunnel.state !== 'ready') { if (tunnel.limited) throw new Error('Cloudflare 429'); await new Promise((r) => setTimeout(r, 300)); }
  // Emülatör ikinci kamera/mikrofon açılışında çöktüğü için ikisi de kapatılır.
  adb('shell', 'am', 'start', '-S', '-W', '-n', `${PKG}/.MainActivity`);
  await new Promise((r) => setTimeout(r, 2500));
  const [d0] = await _android.devices();
  const home = await (await d0.webView({ pkg: PKG })).page();
  await home.waitForSelector('#host');
  await home.evaluate(() => { document.querySelector('details').open = true; document.getElementById('name').value = 'Telefon'; document.getElementById('cam').checked = false; document.getElementById('mic').checked = false; document.getElementById('save').click(); });
  await home.waitForFunction(() => document.getElementById('message').textContent.includes('kaydedildi'));
  await d0.close();
  for (const [name, link] of [['internet', `${tunnel.url}/?k=${host.key}`], ['internet', `${tunnel.url}/?k=${host.key}`], ['eski link', `${tunnel.url}/?k=yanlis`]]) {
    adb('shell', 'am', 'force-stop', PKG);
    adb('shell', `am start -W -a android.intent.action.VIEW -d 'ortakizle://katil?u=${encodeURIComponent(link)}' ${PKG}`);
    await new Promise((r) => setTimeout(r, 2500));
    console.log(name, 'açıldı');
    const [d] = await _android.devices();
    console.log('cihaz');
    const page = await (await d.webView({ pkg: PKG })).page();
    const sel = name === 'internet' ? '#app:not(.hidden)' : '#lobbyError:not(.hidden)';
    await page.waitForSelector(sel, { timeout: 25000 }).catch(async (e) => { console.log(page.url().slice(0, 60), await page.evaluate(() => document.body.innerText.slice(0, 500))); throw e; });
    const origin = new URL(page.url()).origin;
    const result = name === 'internet' ? JSON.stringify(host.rooms.summary()) : await page.textContent('#lobbyError');
    await d.close();
    console.log(name, '->', origin.replace(/\/\/(?!localhost)[^.]+/, '//…'), result);
  }
  tunnel.stop();
  host.close();
})().then(() => process.exit(0), (e) => { console.error('HATA', e.message.slice(0, 400)); process.exit(1); });
