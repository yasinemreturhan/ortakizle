const os = require('os');
const { spawn } = require('child_process');

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Yeni adres DNS'te birkaç saniye sonra görünür. Erken sorgulanırsa "yok" cevabı önbelleğe alınır,
// bu yüzden link önce beklenip sonra doğrulanarak gösterilir.
async function waitForDns(hostname, active) {
  await sleep(6000);
  for (let i = 0; i < 12 && active(); i++) {
    try {
      const r = await fetch(`https://dns.google/resolve?name=${hostname}&type=A`, { signal: AbortSignal.timeout(4000) });
      if ((await r.json()).Answer) return;
    } catch {}
    await sleep(1500);
  }
}

class Tunnel {
  constructor({ bin, port }) {
    this.bin = bin;
    this.port = port;
    this.state = 'off';
    this.url = null;
    this.child = null;
    this.retries = 0;
    this.limited = false;
  }

  start() {
    this.stop();
    this.limited = false;
    this.state = 'starting';
    const child = spawn(this.bin, ['tunnel', '--no-autoupdate', '--config', os.devNull, '--url', `http://127.0.0.1:${this.port}`], { windowsHide: true });
    this.child = child;
    let url = null;
    let checking = false;
    let log = '';
    const onData = (d) => {
      log = (log + d).slice(-8000);
      if (this.child !== child) return;
      const m = log.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/);
      if (m) url = m[0];
      if (url && !checking && log.includes('Registered tunnel connection')) {
        checking = true;
        waitForDns(new URL(url).hostname, () => this.child === child).then(() => {
          if (this.child !== child) return;
          this.url = url;
          this.state = 'ready';
          this.retries = 0;
        });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const down = () => {
      if (this.child !== child) return;
      this.child = null;
      this.url = null;
      this.limited = /status 429|429 Too Many/.test(log);
      this.state = 'error';
      const delay = this.limited ? 60000 : 3000 * (this.retries + 1);
      if (this.retries++ < 6) this.timer = setTimeout(() => this.start(), delay);
    };
    child.on('error', down);
    child.on('exit', down);
  }

  stop() {
    clearTimeout(this.timer);
    const c = this.child;
    this.child = null;
    this.url = null;
    this.state = 'off';
    if (c) c.kill();
  }
}

module.exports = { Tunnel };
