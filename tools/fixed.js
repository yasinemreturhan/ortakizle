// Paketlenmiş uygulama + sabit adres (ya da adres verilmezse sınır mesajı): node tools/fixed.js <uygulama> [https://adres]
const { _electron, chromium } = require('playwright-core');
const fs = require('fs'), os = require('os'), path = require('path');
const [, , exe, fixedUrl = ''] = process.argv;
(async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ortak-sabit-'));
  fs.writeFileSync(path.join(data, 'ayarlar.json'), JSON.stringify({ name: 'Yasin', folder: data, cam: false, mic: false, lanOpen: false, useTunnel: true, fixedUrl }));
  const app = await _electron.launch({ executablePath: exe, env: { ...process.env, ORTAKIZLE_DATA: data } });
  const browser = await chromium.launch({ channel: 'msedge' });
  try {
    const host = await app.firstWindow();
    await host.waitForFunction(() => document.getElementById('name').value === 'Yasin');
    await host.click('#host');
    await host.waitForSelector('#app:not(.hidden)', { timeout: 20000 });
    await host.click('#inviteBtn');
    if (!fixedUrl) {
      await host.waitForTimeout(12000);
      fs.mkdirSync('dist/shots', { recursive: true });
      await host.screenshot({ path: 'dist/shots/sinir.png' });
      return console.log('EKRAN:', (await host.innerText('#app')).slice(0, 700));
    }
    await host.waitForSelector('#inviteReady:not(.hidden)', { timeout: 30000 });
    const guest = await browser.newPage();
    await guest.goto(await host.inputValue('#inviteLink'));
    await guest.fill('#nameInput', 'Ayşe');
    await guest.click('#joinBtn');
    await guest.waitForSelector('#app:not(.hidden)', { timeout: 20000 });
    console.log('TAMAM: sabit adresle misafir girdi', new URL(guest.url()).host);
  } finally { await browser.close(); await app.close(); }
})().then(() => process.exit(0), (e) => { console.error('HATA', e.message); process.exit(1); });
