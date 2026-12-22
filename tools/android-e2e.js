// Telefon oda açar, bilgisayardaki tarayıcı internet linkinden katılır. Önce debug APK emülatöre kurulmalı.
const { chromium, _android } = require('playwright-core');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ADB = path.join(process.env.LOCALAPPDATA, 'Android/Sdk/platform-tools/adb.exe');
const PKG = 'com.yasinemreturhan.ortakizle';
const adb = (...a) => execFileSync(ADB, a, { encoding: 'utf8' });
const t0 = Date.now();
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (n) => fs.writeFileSync(`dist/shots/${n}.png`, execFileSync(ADB, ['exec-out', 'screencap', '-p'], { maxBuffer: 3e7 }));
async function tapText(re, tries = 12) {
  for (let i = 0; i < tries; i++) {
    adb('shell', 'uiautomator', 'dump', '/sdcard/u.xml');
    const xml = adb('shell', 'cat', '/sdcard/u.xml');
    for (const n of xml.match(/<node [^>]*>/g) || []) {
      const label = (n.match(/ text="([^"]*)"/) || [])[1] + '|' + (n.match(/content-desc="([^"]*)"/) || [])[1];
      const b = n.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (re.test(label) && b) { adb('shell', 'input', 'tap', String((+b[1] + +b[3]) / 2 | 0), String((+b[2] + +b[4]) / 2 | 0)); return; }
    }
    await sleep(700);
  }
  shot('a-hata');
  throw new Error('ekranda yok: ' + re);
}
(async () => {
  fs.mkdirSync('dist/shots', { recursive: true });
  const film = 'dist/shots/Telefon.Filmi.mkv';
  execFileSync('bin/win32-x64/ffmpeg.exe', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=90', '-f', 'lavfi', '-i', 'sine=300:d=90', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'eac3', film]);
  adb('shell', 'mkdir', '-p', '/sdcard/Movies');
  adb('push', film, '/sdcard/Movies/Telefon.Filmi.mkv');
  adb('shell', 'content', 'call', '--uri', 'content://media', '--method', 'scan_volume', '--arg', 'external_primary');
  for (const p of ["com.google.android.apps.photos", "com.google.android.documentsui"]) adb("shell", "am", "force-stop", p);
  adb("shell", "settings", "put", "secure", "immersive_mode_confirmations", "confirmed");
  adb('shell', 'pm', 'clear', PKG);
  for (const p of ['CAMERA', 'RECORD_AUDIO', 'POST_NOTIFICATIONS']) adb('shell', 'pm', 'grant', PKG, `android.permission.${p}`);
  adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
  await sleep(2500);


  const [device] = await _android.devices();
  const host = await (await device.webView({ pkg: PKG })).page();
  host.on('console', (m) => { if (m.type() === 'error') log('telefon:', m.text().slice(0, 200)); });
  const browser = await chromium.launch({ channel: 'msedge', args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    await host.waitForSelector('#host');
    await host.fill('#name', 'Telefon');
    if (process.env.TURN) { await host.click('summary'); await host.fill('#turn', process.env.TURN); await host.click('#save'); await host.waitForFunction(() => document.getElementById('message').textContent.includes('kaydedildi')); await host.click('summary'); }
    shot('a1-ana');
    await host.uncheck('#cam'); // emülatör kamerayı ikinci kez açınca çöküyor; dosya seçiminden sonra açılır
    await host.click('#host');
    await host.waitForSelector('#app:not(.hidden)', { timeout: 20000 });
    log('telefonda oda açıldı');
    await host.click('#openLibraryBtn');
    await host.click('#addFilesBtn');
    await sleep(1500);
    await tapText(/^Telefon\.Filmi\.mkv\|/);
    await sleep(800);
    await tapText(/^(Select|Open|Seç|Aç)\|/i, 2).catch(() => {});
    await host.waitForSelector('.media-card', { timeout: 10000 });
    await sleep(1500);
    shot('a2-liste');
    await host.evaluate(() => document.getElementById('camBtn').click());
    await host.click('.media-card');
    await host.click('#inviteBtn');
    await host.waitForSelector('#inviteReady:not(.hidden)', { timeout: 45000 });
    const link = await host.inputValue('#inviteLink');
    log('link', link.replace(/k=.*/, 'k=…'));
    shot('a3-davet');
    await host.click('#closeInviteBtn');
    const guest = await browser.newPage({ viewport: { width: 1000, height: 640 } });
    guest.on('console', (m) => { if (m.type() === 'error') log('misafir:', m.text().slice(0, 200)); });
    for (let i = 0; ; i++) { try { await guest.goto(link, { timeout: 15000 }); break; } catch (e) { if (i > 3) throw e; log('link açılmadı, tekrar'); await sleep(3000); } }
    await guest.fill('#nameInput', 'Ayşe');
    await guest.click('#joinBtn');
    await guest.waitForSelector('#app:not(.hidden)', { timeout: 20000 });
    log('misafir girdi');
    const ready = () => document.getElementById('movieVideo').readyState >= 3;
    await Promise.all([host, guest].map((p) => p.waitForFunction(ready, null, { timeout: 40000 })));
    log('eac3 mkv iki tarafta hazır');
    await host.evaluate(() => { document.getElementById('movieVideo').play(); });
    await guest.waitForFunction(() => document.getElementById('movieVideo').currentTime > 3, null, { timeout: 15000 });
    const T = () => Promise.all([host, guest].map((p) => p.evaluate(() => { const v = document.getElementById('movieVideo'); return [v.paused, v.currentTime.toFixed(2), v.webkitAudioDecodedByteCount > 0]; })));
    log('oynuyor', JSON.stringify(await T()));
    await guest.evaluate(() => { document.getElementById('movieVideo').currentTime = 50; });
    await sleep(4000);
    log('sarma', JSON.stringify(await T()));
    const cam = (p) => p.evaluate(() => { const v = document.querySelector('.cam-tile:not(.local) video'); return v && [v.videoWidth, v.currentTime.toFixed(1), v.srcObject && v.srcObject.getAudioTracks().length]; });
    log('kamera telefonda', JSON.stringify(await cam(host)), 'misafirde', JSON.stringify(await cam(guest)));
    if (!(await cam(guest))[0]) log('telefon durumu', await host.evaluate(() => [document.hidden, document.getElementById('camBtn').textContent, document.getElementById('syncToast').textContent].join('|')));
    if (!(await cam(guest))[0]) throw new Error('telefonun kamerası misafire gitmiyor');
    shot('a4-oda');
    await guest.screenshot({ path: 'dist/shots/a5-misafir.png' });
    await host.click('#fullscreenBtn');
    await sleep(2500);
    shot('a6-tam');
    adb('shell', 'input', 'keyevent', 'BACK');
    await sleep(1500);
    adb('shell', 'input', 'keyevent', 'HOME');
    await sleep(3000);
    const r = await guest.evaluate(async () => { const s = document.getElementById('movieVideo').currentSrc; const x = await fetch(s, { headers: { Range: 'bytes=0-99' } }); return x.status; });
    log('telefon arka plandayken film isteği', r, JSON.stringify(await guest.evaluate(() => document.getElementById('movieVideo').paused)));
  } finally { await browser.close(); }
})().then(() => process.exit(0), (e) => { log('HATA', e.message.slice(0, 500)); shot('a-hata'); process.exit(1); });
