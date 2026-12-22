// Paketlenmiş uygulamayı açar, oda kurar ve bir videoyu oynatır: node tools/smoke.js <uygulama yolu>
const { _electron } = require('playwright-core');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const exe = process.platform === 'win32' ? '.exe' : '';
(async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ortak-smoke-'));
  const films = path.join(data, 'Filmler');
  fs.mkdirSync(films);
  execFileSync(path.join(__dirname, '..', 'bin', `${process.platform}-${process.arch}`, `ffmpeg${exe}`), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=20',
    '-f', 'lavfi', '-i', 'sine=300:d=20', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'eac3', path.join(films, 'Deneme.mkv')]);
  fs.writeFileSync(path.join(data, 'ayarlar.json'), JSON.stringify({ name: 'Deneme', folder: films, cam: false, mic: false, lanOpen: false, useTunnel: true }));
  const app = await _electron.launch({ executablePath: process.argv[2], env: { ...process.env, ORTAKIZLE_DATA: data } });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => document.getElementById('name').value === 'Deneme');
    await page.click('#host');
    await page.waitForSelector('#app:not(.hidden)', { timeout: 20000 });
    await page.click('#openLibraryBtn');
    await page.click('.media-card');
    await page.waitForFunction(() => document.getElementById('movieVideo').readyState >= 3, null, { timeout: 30000 });
    await page.evaluate(() => { document.getElementById('movieVideo').play(); });
    await page.waitForFunction(() => document.getElementById('movieVideo').currentTime > 1, null, { timeout: 10000 });
    await page.click('#inviteBtn');
    await page.waitForSelector('#inviteReady:not(.hidden)', { timeout: 45000 });
    fs.mkdirSync('dist/shots', { recursive: true });
    await page.screenshot({ path: 'dist/shots/smoke.png' });
    console.log('TAMAM: oda, mkv dönüştürme, oynatma ve internet linki çalışıyor');
  } finally { await app.close(); }
})().then(() => process.exit(0), (e) => { console.error('HATA', e.message); process.exit(1); });
