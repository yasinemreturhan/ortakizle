const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.webm', '.mov', '.avi', '.m4v', '.ts', '.m2ts', '.wmv', '.mpg', '.mpeg', '.flv']);
const DIRECT_EXTS = new Set(['.mp4', '.webm', '.m4v']);
const DIRECT_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1']);
const COPY_VIDEO = new Set(['h264', 'hevc', 'vp9', 'av1']);
const SAFE_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);
const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text']);
const SUB_EXTS = new Set(['.srt', '.vtt']);
const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime', '.avi': 'video/x-msvideo',
};
const LANGS = {
  tur: 'Türkçe', tr: 'Türkçe', eng: 'İngilizce', en: 'İngilizce', jpn: 'Japonca', ja: 'Japonca',
  ger: 'Almanca', deu: 'Almanca', de: 'Almanca', fre: 'Fransızca', fra: 'Fransızca', fr: 'Fransızca',
  spa: 'İspanyolca', es: 'İspanyolca', ita: 'İtalyanca', it: 'İtalyanca', rus: 'Rusça', ru: 'Rusça',
  ara: 'Arapça', ar: 'Arapça', kor: 'Korece', ko: 'Korece', ind: 'Endonezce', id: 'Endonezce',
};

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

function trackLabel(tags = {}, fallback, num) {
  const lang = LANGS[String(tags.language || tags.LANGUAGE || '').toLowerCase()];
  const title = String(tags.title || tags.TITLE || '').trim();
  if (lang && title && !title.toLowerCase().includes(lang.toLowerCase())) return `${lang} (${title})`;
  return title || lang || `${fallback} ${num}`;
}

function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1254').decode(buf);
  }
}

function toVtt(text) {
  const body = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (body.startsWith('WEBVTT')) return body;
  return 'WEBVTT\n\n' + body.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{1,3})/g, '$1.$2');
}

class Library {
  constructor({ folder, cacheDir, ffmpeg, ffprobe, maxCacheBytes = 30 * 1024 ** 3 }) {
    Object.assign(this, { folder, cacheDir, ffmpeg, ffprobe, maxCacheBytes });
    this.files = new Map();
    this.probes = new Map();
    this.jobs = new Map();
    this.children = new Set();
    this.thumbQueue = Promise.resolve();
    fs.mkdirSync(cacheDir, { recursive: true });
    for (const f of fs.readdirSync(cacheDir)) {
      if (f.endsWith('.part')) fs.rmSync(path.join(cacheDir, f), { force: true });
    }
  }

  async list() {
    const files = new Map();
    const items = [];
    const walk = async (dir, depth) => {
      let entries;
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth < 6 && !entry.name.startsWith('.')) await walk(full, depth + 1);
          continue;
        }
        const ext = path.extname(entry.name).toLowerCase();
        if (!entry.isFile() || !VIDEO_EXTS.has(ext) || entry.name.startsWith('._')) continue;
        const rel = path.relative(this.folder, full).replace(/\\/g, '/');
        const id = sha(rel);
        files.set(id, full);
        const parent = path.dirname(rel);
        items.push({
          id,
          source: 'file',
          title: path.basename(entry.name, path.extname(entry.name)).replace(/[._]+/g, ' ').trim(),
          subtitle: parent === '.' ? '' : parent,
          thumb: `api/media/${id}/thumb`,
        });
      }
    };
    await walk(this.folder, 0);
    this.files = files;
    const cmp = new Intl.Collator('tr', { numeric: true }).compare;
    return items.sort((a, b) => cmp(a.subtitle, b.subtitle) || cmp(a.title, b.title));
  }

  async find(id) {
    if (!this.files.has(id)) await this.list();
    const file = this.files.get(id);
    return file && fs.existsSync(file) ? file : null;
  }

  async describe(id) {
    const items = await this.list();
    return items.find((i) => i.id === id) || null;
  }

  run(bin, args, opts = {}) {
    return new Promise((resolve, reject) => {
      const child = execFile(bin, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024, ...opts }, (err, out) => {
        this.children.delete(child);
        if (err) reject(err); else resolve(out);
      });
      this.children.add(child);
    });
  }

  async probe(file) {
    const stat = await fs.promises.stat(file);
    const key = `${file}|${stat.mtimeMs}|${stat.size}`;
    if (this.probes.has(key)) return this.probes.get(key);
    const out = await this.run(this.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
    const data = JSON.parse(out);
    const audio = [];
    const subs = [];
    let video = null;
    for (const s of data.streams || []) {
      const codec = String(s.codec_name || '').toLowerCase();
      if (s.codec_type === 'video' && !video && !(s.disposition && s.disposition.attached_pic)) video = { index: s.index, codec };
      if (s.codec_type === 'audio') audio.push({ index: s.index, codec, label: trackLabel(s.tags, 'Ses', audio.length + 1) });
      if (s.codec_type === 'subtitle' && TEXT_SUBS.has(codec)) {
        subs.push({ index: s.index, lang: (s.tags && s.tags.language) || 'und', label: trackLabel(s.tags, 'Altyazı', subs.length + 1) });
      }
    }
    const info = { key: sha(key), duration: Number(data.format && data.format.duration) || 0, video, audio, subs };
    this.probes.set(key, info);
    return info;
  }

  async subtitles(file) {
    const info = await this.probe(file);
    const dir = path.dirname(file);
    const base = path.basename(file, path.extname(file)).toLowerCase();
    const external = [];
    for (const f of await fs.promises.readdir(dir)) {
      if (!SUB_EXTS.has(path.extname(f).toLowerCase()) || !f.toLowerCase().startsWith(base)) continue;
      const tag = f.slice(base.length, -4).replace(/^[._ -]+/, '');
      external.push({ file: path.join(dir, f), lang: 'und', label: LANGS[tag.toLowerCase()] || tag || 'Altyazı dosyası' });
    }
    return [...external, ...info.subs];
  }

  async tracks(id) {
    const file = await this.find(id);
    if (!file) return null;
    const info = await this.probe(file);
    const subs = await this.subtitles(file);
    return {
      duration: info.duration,
      audio: info.audio.map((a) => ({ index: a.index, label: a.label })),
      subs: subs.map((s, n) => ({ n, label: s.label, lang: s.lang })),
    };
  }

  async subtitleVtt(id, n) {
    const file = await this.find(id);
    if (!file) return null;
    const sub = (await this.subtitles(file))[n];
    if (!sub) return null;
    if (sub.file) return toVtt(decodeText(await fs.promises.readFile(sub.file)));
    const info = await this.probe(file);
    const out = path.join(this.cacheDir, `${info.key}-s${sub.index}.vtt`);
    if (!fs.existsSync(out)) {
      const tmp = `${out}.${crypto.randomBytes(3).toString('hex')}.part`;
      await this.run(this.ffmpeg, ['-y', '-v', 'error', '-i', file, '-map', `0:${sub.index}`, '-f', 'webvtt', tmp]);
      await fs.promises.rename(tmp, out);
    }
    return fs.promises.readFile(out, 'utf8');
  }

  async thumb(id) {
    const file = await this.find(id);
    if (!file) return null;
    const task = this.thumbQueue.then(async () => {
      const info = await this.probe(file);
      const out = path.join(this.cacheDir, `${info.key}.jpg`);
      if (!fs.existsSync(out)) {
        const at = Math.min(info.duration * 0.2, 240);
        await this.run(this.ffmpeg, ['-y', '-v', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'scale=400:-2', '-q:v', '5', out], { timeout: 20000 });
      }
      return fs.existsSync(out) ? out : null;
    });
    this.thumbQueue = task.catch(() => {});
    return task;
  }

  async plan(id, audioParam) {
    const file = await this.find(id);
    if (!file) return null;
    const info = await this.probe(file);
    const wanted = audioParam == null || audioParam === '' ? null : Number(audioParam);
    const audio = info.audio.find((a) => a.index === wanted) || info.audio[0] || null;
    const direct = DIRECT_EXTS.has(path.extname(file).toLowerCase())
      && (!info.video || DIRECT_VIDEO.has(info.video.codec))
      && (!audio || (SAFE_AUDIO.has(audio.codec) && audio === info.audio[0]));
    const out = direct ? file : path.join(this.cacheDir, `${info.key}-a${audio ? audio.index : 'x'}.mp4`);
    return { file, info, audio, direct, out };
  }

  async prepare(id, audioParam) {
    const plan = await this.plan(id, audioParam);
    if (!plan) return null;
    if (plan.direct || fs.existsSync(plan.out)) return { state: 'ready' };
    let job = this.jobs.get(plan.out);
    if (!job) {
      job = { state: 'working', progress: 0 };
      this.jobs.set(plan.out, job);
      this.convert(plan, job);
    }
    if (job.state === 'error') this.jobs.delete(plan.out);
    return { state: job.state, progress: job.progress, message: job.message };
  }

  convert({ file, info, audio, out }, job) {
    const tmp = `${out}.part`;
    const args = ['-y', '-v', 'error', '-progress', 'pipe:1', '-nostats', '-i', file];
    if (info.video) {
      args.push('-map', `0:${info.video.index}`);
      if (COPY_VIDEO.has(info.video.codec)) args.push('-c:v', 'copy');
      else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p');
      if (info.video.codec === 'hevc') args.push('-tag:v', 'hvc1');
    }
    if (audio) {
      args.push('-map', `0:${audio.index}`);
      if (audio.codec === 'aac') args.push('-c:a', 'copy');
      else args.push('-c:a', 'aac', '-ac', '2', '-b:a', '192k');
    }
    args.push('-sn', '-dn', '-map_chapters', '-1', '-movflags', '+faststart', '-f', 'mp4', tmp);
    const child = spawn(this.ffmpeg, args, { windowsHide: true });
    this.children.add(child);
    let tail = '';
    child.stdout.on('data', (d) => {
      const m = [...String(d).matchAll(/out_time_us=(\d+)/g)].pop();
      if (m && info.duration) job.progress = Math.min(0.99, Number(m[1]) / 1e6 / info.duration);
    });
    child.stderr.on('data', (d) => { tail = (tail + d).slice(-600); });
    const fail = (message) => {
      job.state = 'error';
      job.message = message;
      fs.rm(tmp, { force: true }, () => {});
    };
    child.on('error', (e) => fail(e.message));
    child.on('close', (code) => {
      this.children.delete(child);
      if (job.state === 'error') return;
      if (code !== 0) return fail(tail.trim() || `ffmpeg ${code}`);
      try {
        fs.renameSync(tmp, out);
        job.state = 'ready';
        this.jobs.delete(out);
        this.trimCache(out);
      } catch (e) { fail(e.message); }
    });
  }

  trimCache(keep) {
    const files = fs.readdirSync(this.cacheDir).filter((f) => f.endsWith('.mp4'))
      .map((f) => path.join(this.cacheDir, f))
      .map((p) => ({ p, s: fs.statSync(p) }))
      .sort((a, b) => a.s.mtimeMs - b.s.mtimeMs);
    let total = files.reduce((n, f) => n + f.s.size, 0);
    for (const f of files) {
      if (total <= this.maxCacheBytes) break;
      if (f.p === keep) continue;
      try { fs.rmSync(f.p); total -= f.s.size; } catch {}
    }
  }

  close() {
    for (const c of this.children) c.kill();
  }
}

module.exports = { Library, MIME, VIDEO_EXTS, toVtt, decodeText };
