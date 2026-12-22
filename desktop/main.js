const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell, powerSaveBlocker } = require('electron');
const { createHost } = require('../core/server');
const { Tunnel } = require('../core/tunnel');
const { Discovery, startForwarder, resolveInvite } = require('../core/net');

const HOME = path.join(__dirname, '..', 'home', 'index.html');
const exe = process.platform === 'win32' ? '.exe' : '';
const binDir = app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(__dirname, '..', 'bin');
const bin = (n) => path.join(binDir, `${process.platform}-${process.arch}`, n + exe);

if (process.env.ORTAKIZLE_DATA) app.setPath('userData', process.env.ORTAKIZLE_DATA);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.setAsDefaultProtocolClient('ortakizle');

let win = null;
let host = null;
let tunnel = null;
let forwarder = null;
let discovery = null;
let fixedOk = false;
let blocker = null;
let pending = null;
let roomOrigin = null;
let quitting = false;

const settingsFile = () => path.join(app.getPath('userData'), 'ayarlar.json');
function loadSettings() {
  const defaults = {
    name: '', cam: true, mic: true, lanOpen: true, useTunnel: true, fixedUrl: '', turn: '',
    folder: path.join(app.getPath('videos'), 'Ortak İzle'),
  };
  try { return { ...defaults, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch { return defaults; }
}
let settings;
function save(changes) {
  settings = { ...settings, ...changes };
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}
function saveMe(a) { save({ name: String(a.name || '').slice(0, 28), cam: Boolean(a.cam), mic: Boolean(a.mic) }); }

function closeRoom() {
  if (tunnel) tunnel.stop();
  if (host) host.close();
  if (forwarder) forwarder.close();
  if (blocker != null) powerSaveBlocker.stop(blocker);
  tunnel = host = forwarder = blocker = roomOrigin = null;
  fixedOk = false;
}

async function goHome() {
  closeRoom();
  await win.loadFile(HOME);
}

async function enter(origin, params) {
  params.set('ad', settings.name);
  params.set('kamera', settings.cam ? '1' : '0');
  params.set('mikrofon', settings.mic ? '1' : '0');
  params.set('gir', '1');
  roomOrigin = origin;
  await session.defaultSession.clearStorageData({ storages: ['cookies'] });
  blocker = powerSaveBlocker.start('prevent-display-sleep');
  await win.loadURL(`${origin}/?${params}`);
}

async function checkFixedUrl(current) {
  const url = settings.fixedUrl.replace(/\/+$/, '');
  if (!/^https:\/\//i.test(url)) return false;
  for (let i = 0; i < 3 && host === current; i++) {
    try {
      const r = await fetch(`${url}/api/status`, { signal: AbortSignal.timeout(6000) });
      if ((await r.json()).id === current.id) return true;
    } catch {}
    await new Promise((ok) => setTimeout(ok, 1500));
  }
  return false;
}

async function openRoom() {
  closeRoom();
  fs.mkdirSync(settings.folder, { recursive: true });
  const current = createHost({
    folder: settings.folder,
    cacheDir: path.join(app.getPath('userData'), 'onbellek'),
    ffmpeg: bin('ffmpeg'),
    ffprobe: bin('ffprobe'),
    name: settings.name || os.hostname(),
    turn: settings.turn,
    beacon: settings.lanOpen,
    version: app.getVersion(),
    hostActions: ['open-folder'],
    tunnel: () => {
      if (fixedOk) return { state: 'ready', url: settings.fixedUrl.replace(/\/+$/, '') };
      return tunnel ? { state: tunnel.state, url: tunnel.url, limited: tunnel.limited } : { state: settings.useTunnel ? 'starting' : 'off', url: null };
    },
    onHostAction: async (action) => {
      if (action === 'open-folder') await shell.openPath(settings.folder);
      if (action === 'retry-tunnel' && tunnel) { tunnel.retries = 0; tunnel.start(); }
    },
  });
  host = current;
  const port = await current.listen(3080);
  if (settings.useTunnel) {
    checkFixedUrl(current).then((ok) => {
      if (host !== current) return;
      fixedOk = ok;
      if (ok) return;
      tunnel = new Tunnel({ bin: bin('cloudflared'), port });
      tunnel.start();
    });
  }
  await enter(`http://localhost:${port}`, new URLSearchParams({ h: current.hostToken, k: current.key }));
}

async function joinTarget(target) {
  closeRoom();
  if (target.origin) return enter(target.origin, target.params);
  forwarder = await startForwarder(target.address, target.port);
  return enter(`http://localhost:${forwarder.port}`, target.params);
}

const commands = {
  state: () => {
    const link = pending;
    pending = null;
    return { settings, folder: settings.folder, version: app.getVersion(), pending: link };
  },
  save: (a) => {
    if (a.fixedUrl && !/^https:\/\/[^/]+\/?$/i.test(a.fixedUrl)) throw new Error('Sabit adres https:// ile başlamalı.');
    if (a.turn && !/^(turn:)?[^\s|]+:\d+\|\S+$/.test(a.turn)) throw new Error('Kamera rölesi sunucu:port|anahtar biçiminde olmalı.');
    saveMe(a);
    save({ lanOpen: Boolean(a.lanOpen), useTunnel: Boolean(a.useTunnel), fixedUrl: String(a.fixedUrl || ''), turn: String(a.turn || '') });
  },
  host: (a) => { saveMe(a); return openRoom(); },
  join: async (a) => { saveMe(a); return joinTarget(await resolveInvite(a.link)); },
  joinNearby: (a) => {
    saveMe(a);
    const r = discovery.list().find((x) => x.id === a.id);
    if (!r) throw new Error('Bu oda artık açık değil.');
    return joinTarget({ address: r.address, port: r.port, params: new URLSearchParams({ k: r.key }) });
  },
  nearby: () => discovery.list(host && host.id).map(({ id, name, title }) => ({ id, name, title })),
  openFolder: () => { fs.mkdirSync(settings.folder, { recursive: true }); return shell.openPath(settings.folder); },
  pickFolder: async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Film klasörünü seç', defaultPath: settings.folder, properties: ['openDirectory', 'createDirectory'] });
    if (!r.canceled) save({ folder: r.filePaths[0] });
    return commands.state();
  },
};
ipcMain.handle('ortak', async (event, cmd, args) => {
  if (!event.senderFrame || !event.senderFrame.url.startsWith('file://') || !Object.hasOwn(commands, cmd)) throw new Error('İzin yok');
  return commands[cmd](args || {});
});

function openLink(link) {
  if (!link || !win) { pending = link || pending; return; }
  if (win.isMinimized()) win.restore();
  win.focus();
  if (win.webContents.getURL().startsWith('file://') && !win.webContents.isLoading()) {
    win.webContents.executeJavaScript(`window.ortakPending(${JSON.stringify(link)})`);
  } else {
    pending = link;
    goHome();
  }
}
const linkFrom = (argv) => argv.find((a) => a.startsWith('ortakizle://katil'));

function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 780, minWidth: 420, minHeight: 520, backgroundColor: '#0b0e14', title: 'Ortak İzle',
    icon: path.join(__dirname, '..', 'web', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  const wc = win.webContents;
  wc.setUserAgent(`${wc.getUserAgent().replace(/ (ortakizle|Electron|Ortak İzle)\/\S+/gi, '')} OrtakIzleApp/${app.getVersion()}`);
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e) => {
    if (e.url.startsWith('ortakizle://ev')) { e.preventDefault(); goHome(); return; }
    let origin = null;
    try { origin = new URL(e.url).origin; } catch {}
    if (origin !== roomOrigin) e.preventDefault();
  });
  win.on('closed', () => { win = null; });
  win.loadFile(HOME);
}

if (!process.env.ORTAKIZLE_DATA && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  pending = linkFrom(process.argv) || null;
  app.on('second-instance', (_, argv) => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
    const link = linkFrom(argv);
    if (link) openLink(link);
  });
  app.on('open-url', (e, url) => { e.preventDefault(); openLink(url); });
  app.whenReady().then(() => {
    settings = loadSettings();
    fs.mkdirSync(settings.folder, { recursive: true });
    discovery = new Discovery();
    const allowed = new Set(['media', 'fullscreen', 'clipboard-sanitized-write']);
    const trusted = (url) => { try { return roomOrigin && new URL(url).origin === roomOrigin; } catch { return false; } };
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
      cb(permission === 'fullscreen' || (allowed.has(permission) && trusted(details.requestingUrl || wc.getURL())));
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission, origin) => permission === 'fullscreen' || (allowed.has(permission) && trusted(origin)));
    if (process.platform === 'darwin') Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
    else Menu.setApplicationMenu(null);
    createWindow();
  });
  app.on('activate', () => { if (!win && app.isReady()) createWindow(); });
  app.on('window-all-closed', () => { closeRoom(); app.quit(); });
  app.on('before-quit', () => { if (!quitting) { quitting = true; closeRoom(); if (discovery) discovery.close(); } });
}
