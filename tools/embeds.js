// Gömülü oynatıcı denemesi: node tools/embeds.js <proxy|-> <link>...
const { chromium } = require('playwright-core');
const { createHost } = require('../core/server');
const fs = require('fs');
const os = require('os');
const path = require('path');
const [proxy, ...links] = process.argv.slice(2);
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ortak-emb-'));
  const host = createHost({ folder: tmp, cacheDir: tmp, beacon: false });
  const port = await host.listen(0);
  const browser = await chromium.launch({ channel: 'msedge', args: ['--autoplay-policy=no-user-gesture-required'], ...(proxy === '-' ? {} : { proxy: { server: proxy, bypass: 'localhost' } }) });
  await Promise.all(links.map(async (link, i) => {
    const page = await browser.newPage({ viewport: { width: 900, height: 520 } });
    await page.goto(`http://localhost:${port}/`);
    const r = await Promise.race([page.evaluate(async (l) => {
      document.body.innerHTML = '<div id="b" class="yt-player-wrap"></div>';
      const errors = [];
      const media = window.Players.parseLink(l);
      if (!media) return 'link tanınmadı';
      let title = '';
      const p = await window.Players.mount(document.getElementById('b'), media, { title: (t) => { title = t; }, error: (e) => errors.push(e), blocked: () => errors.push('blocked') });
      const s = (ms) => new Promise((ok) => setTimeout(ok, ms));
      const out = [];
      p.play(); await s(9000); out.push(['oynat', p.playing(), p.time().toFixed(1)]);
      if (!p.live) { p.seek(60); await s(5000); out.push(['sar60', p.playing(), p.time().toFixed(1)]); }
      p.pause(); await s(1500); out.push(['dur', p.playing(), p.time().toFixed(1)]);
      p.play(); await s(2500);
      return JSON.stringify({ title, live: p.live, out, errors });
    }, link), new Promise((ok) => setTimeout(() => ok('zaman aşımı'), 40000))]).catch((e) => e.message.slice(0, 200));
    fs.mkdirSync('dist/shots', { recursive: true });
    await page.screenshot({ path: `dist/shots/embed-${new URL(link).hostname}-${i}.png` });
    console.log(link, r);
  }));
  await browser.close();
  host.close();
  process.exit(0);
})();
