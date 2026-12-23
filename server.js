// Penceresiz sunucu: kalıcı alan adıyla (config.json) kullanım için.
const fs = require('fs');
const path = require('path');
const { createHost } = require('./core/server');

const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
const exe = process.platform === 'win32' ? '.exe' : '';
const bin = (n) => path.join(__dirname, 'bin', `${process.platform}-${process.arch}`, n + exe);
if (!config.roomPassword) throw new Error('config.json içinde roomPassword gerekli.');

if (config.roomPassword.length < 8) console.warn('UYARI: roomPassword çok kısa. İnternete açık sunucuda en az 8 karakter kullan.');

const host = createHost({
  app: false,
  key: config.roomPassword,
  folder: config.mediaDir,
  cacheDir: config.cacheDir || path.join(config.mediaDir, '..', 'cache', 'ortakizle'),
  ffmpeg: config.ffmpeg || bin('ffmpeg'),
  ffprobe: config.ffprobe || bin('ffprobe'),
  turn: config.turn,
  version: require('./package.json').version,
});
host.listen(Number(process.env.PORT || config.port || 3080)).then((port) => {
  console.log(`Ortak İzle çalışıyor: http://localhost:${port}`);
});
