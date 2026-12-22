// Aynı ağdaki odayı bulma denemesi: iki ayrı uygulama, link kullanılmadan. node tools/nearby.js <paketlenmiş uygulama>
const { _electron } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');
const open = async (name) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ortak-yakin-'));
  fs.writeFileSync(path.join(data, 'ayarlar.json'), JSON.stringify({ name, folder: data, cam: false, mic: false, lanOpen: true, useTunnel: false }));
  const app = await _electron.launch({ executablePath: process.argv[2], env: { ...process.env, ORTAKIZLE_DATA: data } });
  const page = await app.firstWindow();
  await page.waitForFunction((n) => document.getElementById('name').value === n, name);
  return { app, page };
};
(async () => {
  const apps = [];
  try {
    const host = await open('Yasin'); apps.push(host.app);
    const guest = await open('Ayşe'); apps.push(guest.app);
    await host.page.click('#host');
    await host.page.waitForSelector('#app:not(.hidden)', { timeout: 20000 });
    await guest.page.click('#nearby button', { timeout: 15000 });
    await guest.page.waitForSelector('#app:not(.hidden)', { timeout: 20000 });
    const names = await guest.page.waitForFunction(async () => {
      const r = (await (await fetch('./api/rooms')).json()).rooms;
      return r.some((x) => x.peerCount === 2) && JSON.stringify(r);
    }, null, { timeout: 10000 });
    console.log('TAMAM: oda aynı ağda bulundu ve katılındı', await names.jsonValue(), guest.page.url().replace(/k=[^&]*/, 'k=…'));
  } finally { for (const a of apps) await a.close().catch(() => {}); }
})().then(() => process.exit(0), (e) => { console.error('HATA', e.message); process.exit(1); });
