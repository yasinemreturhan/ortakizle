// Uçtan uca deneme: masaüstü uygulaması oda açar, ayrı bir tarayıcı davet linkinden katılır.
const { _electron, chromium } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const shots = path.join(root, 'dist', 'shots');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ortak-e2e-'));
const films = path.join(data, 'Filmler');
const fake = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];
const viaTunnel = !process.argv.includes('--lan');
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', ...a);
const t0 = Date.now();
const wait = (page, fn, arg, timeout = 20000) => page.waitForFunction(fn, arg, { timeout, polling: 200 });

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  fs.mkdirSync(films);
  execFileSync(path.join(root, 'bin', 'win32-x64', 'ffmpeg.exe'), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=90', '-f', 'lavfi', '-i', 'sine=300:d=90',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'eac3', path.join(films, 'Deneme Filmi.mkv')]);
  fs.writeFileSync(path.join(data, 'ayarlar.json'), JSON.stringify({ name: 'Yasin', folder: films, lanOpen: false, useTunnel: viaTunnel }));
  const app = await _electron.launch({ args: [root, ...fake], env: { ...process.env, ORTAKIZLE_DATA: data } });
  const browser = await chromium.launch({ channel: 'msedge', args: fake });
  try {
    const host = await app.firstWindow();
    host.on('console', (m) => { if (m.type() === 'error') log('host:', m.text().slice(0, 200)); });
    await host.waitForSelector('#host');
    await host.waitForFunction(() => document.getElementById('name').value === 'Yasin');
    await host.screenshot({ path: path.join(shots, '1-ana.png') });
    await host.click('#host');
    await host.waitForSelector('#app:not(.hidden)', { timeout: 20000 });
    log('oda açıldı');
    await host.click('#inviteBtn');
    let link;
    if (viaTunnel) {
      await host.waitForSelector('#inviteReady:not(.hidden)', { timeout: 40000 });
      link = await host.inputValue('#inviteLink');
    } else {
      link = await host.evaluate(async () => (await (await fetch('./api/invite')).json()).lan[0].url.replace(/\/\/[^:/]+/, '//localhost'));
    }
    log('link', link.replace(/k=.*/, 'k=…'));
    await host.screenshot({ path: path.join(shots, '2-davet.png') });
    await host.click('#closeInviteBtn');

    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const guest = await ctx.newPage();
    guest.on('console', (m) => { if (m.type() === 'error') log('guest:', m.text().slice(0, 200)); });
    for (let i = 0; ; i++) {
      try { await guest.goto(link, { timeout: 15000 }); break; } catch (e) { if (i > 5) throw e; await new Promise((r) => setTimeout(r, 2500)); }
    }
    await guest.fill('#nameInput', 'Ayşe');
    await guest.screenshot({ path: path.join(shots, '3-giris.png') });
    await guest.click('#joinBtn');
    await guest.waitForSelector('#app:not(.hidden)', { timeout: 20000 });
    log('misafir girdi');
    const live = () => { const v = document.querySelector('.cam-tile:not(.local) video'); return v && v.videoWidth > 0 && v.currentTime > 0.5 && v.srcObject.getAudioTracks().length === 1; };
    await Promise.all([wait(host, live), wait(guest, live)]);
    log('kamera+ses iki yönde çalışıyor');

    await host.click('#openLibraryBtn');
    await host.waitForSelector('.media-card');
    await new Promise((r) => setTimeout(r, 1500));
    await host.screenshot({ path: path.join(shots, '4-liste.png') });
    await host.click('.media-card');
    const ready = () => document.getElementById('movieVideo').readyState >= 3;
    await Promise.all([wait(host, ready, null, 40000), wait(guest, ready, null, 40000)]);
    log('mkv iki tarafta hazır');
    const V = (page, fn) => page.evaluate(`(${fn})(document.getElementById('movieVideo'))`);
    const diff = async () => { const [a, b] = await Promise.all([V(host, (v) => v.currentTime), V(guest, (v) => v.currentTime)]); return [a, b].map((x) => x.toFixed(2)); };
    await V(host, (v) => { v.play(); });
    await wait(guest, () => { const v = document.getElementById('movieVideo'); return !v.paused && v.currentTime > 1; });
    log('oynat eşit', await diff());
    await V(guest, (v) => { v.currentTime = 45; });
    await wait(host, () => document.getElementById('movieVideo').currentTime > 44);
    await new Promise((r) => setTimeout(r, 3000));
    log('sarma eşit', await diff());
    await V(guest, (v) => { v.pause(); });
    await wait(host, () => document.getElementById('movieVideo').paused);
    log('duraklat eşit', await diff());
    await host.screenshot({ path: path.join(shots, '5-oda.png') });
    await guest.screenshot({ path: path.join(shots, '6-oda-mobil.png') });

    await guest.click('#camBtn');
    await wait(host, () => !document.querySelector('.cam-tile:not(.local) .cam-placeholder').classList.contains('hidden'));
    await guest.click('#camBtn');
    await wait(host, () => document.querySelector('.cam-tile:not(.local) .cam-placeholder').classList.contains('hidden'));
    log('kamera kapat/aç çalışıyor');
    const before = await guest.evaluate(() => { const t = document.getElementById('localVideo').srcObject.getVideoTracks()[0]; t.stop(); t.dispatchEvent(new Event('ended')); return t.id; });
    await wait(guest, (id) => { const o = document.getElementById('localVideo').srcObject; return o && o.getVideoTracks()[0].id !== id && document.getElementById('camBtn').textContent.includes('açık'); }, before);
    const at = await host.evaluate(() => document.querySelector('.cam-tile:not(.local) video').currentTime);
    await wait(host, (t) => document.querySelector('.cam-tile:not(.local) video').currentTime > t + 0.5, at);
    log('kesilen kamera kendiliğinden geri geldi');
    if (process.argv.includes('--quick')) return;

    for (const [name, url, sel] of [['youtube', 'https://www.youtube.com/watch?v=aqz-KE-bpKQ'], ['vimeo', 'https://vimeo.com/76979871'], ['twitch', 'https://www.twitch.tv/twitch'], ['kick', 'https://kick.com/xqc']]) {
      await host.click('#openLibraryBtn');
      await host.fill('#linkInput', url);
      await host.click('#linkForm button');
      await Promise.all([host, guest].map((p) => p.waitForSelector('#embedWrap iframe', { timeout: 20000 }))).catch(() => log(name, 'iframe yok'));
      await new Promise((r) => setTimeout(r, 5000));
      if (name === 'youtube' || name === 'vimeo') {
        await host.keyboard.press('Space');
        await new Promise((r) => setTimeout(r, 5000));
      }
      log(name, 'başlık:', await host.textContent('#nowPlayingTitle'), '| bildirim:', await host.textContent('#syncToast'));
      await host.screenshot({ path: path.join(shots, `7-${name}.png`) });
      await guest.screenshot({ path: path.join(shots, `7-${name}-misafir.png`) });
    }
    await host.click('#leaveBtn');
    await host.waitForSelector('#joinForm', { timeout: 8000 });
    log('ana ekrana dönüş çalışıyor');
  } finally {
    await browser.close().catch(() => {});
    await app.close().catch(() => {});
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch((e) => { log('HATA', e.message.slice(0, 600)); process.exit(1); });
