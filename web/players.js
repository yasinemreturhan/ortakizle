// Gömülü oynatıcılar için ortak arayüz: play, pause, seek, time, playing, setRate, live, destroy.
(() => {
  'use strict';
  const scripts = new Map();
  function loadScript(src, ready) {
    if (!scripts.has(src)) {
      scripts.set(src, new Promise((resolve, reject) => {
        const tag = document.createElement('script');
        tag.src = src;
        tag.onload = () => (ready ? ready(resolve) : resolve());
        tag.onerror = () => { scripts.delete(src); tag.remove(); reject(new Error('Oynatıcı yüklenemedi')); };
        document.head.appendChild(tag);
      }));
    }
    return scripts.get(src);
  }

  function parseLink(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    let u;
    try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); } catch { return null; }
    const host = u.hostname.replace(/^(www|m|music)\./, '').toLowerCase();
    const parts = u.pathname.split('/').filter(Boolean);
    if (host === 'youtu.be' || host === 'youtube.com' || host === 'youtube-nocookie.com') {
      const id = host === 'youtu.be' ? parts[0]
        : u.searchParams.get('v') || (['shorts', 'live', 'embed'].includes(parts[0]) ? parts[1] : null);
      return /^[\w-]{11}$/.test(id || '') ? { source: 'youtube', id, title: 'YouTube videosu' } : null;
    }
    if (host === 'twitch.tv') {
      if (parts[0] === 'videos' && /^\d+$/.test(parts[1] || '')) return { source: 'twitch', id: `v:${parts[1]}`, title: 'Twitch kaydı' };
      if (parts.length === 1 && /^\w{3,25}$/.test(parts[0])) return { source: 'twitch', id: `c:${parts[0].toLowerCase()}`, title: `Twitch: ${parts[0]}`, live: true };
      return null;
    }
    if (host === 'kick.com') {
      return parts.length === 1 && /^[\w-]{2,40}$/.test(parts[0])
        ? { source: 'kick', id: parts[0].toLowerCase(), title: `Kick: ${parts[0]}`, live: true } : null;
    }
    if (host === 'vimeo.com' || host === 'player.vimeo.com') {
      const i = parts.findIndex((p) => /^\d+$/.test(p));
      if (i < 0) return null;
      const hash = u.searchParams.get('h') || (/^[0-9a-f]{6,}$/.test(parts[i + 1] || '') ? parts[i + 1] : '');
      return { source: 'vimeo', id: hash ? `${parts[i]}:${hash}` : parts[i], title: 'Vimeo videosu' };
    }
    if (/\.(mp4|webm|m4v|mov|mkv|m3u8|ogv)$/i.test(u.pathname)) {
      return { source: 'url', id: u.href, title: decodeURIComponent(parts[parts.length - 1]), live: false };
    }
    return null;
  }

  async function youtube(box, media, cb) {
    await loadScript('https://www.youtube.com/iframe_api', (resolve) => {
      if (window.YT && window.YT.Player) return resolve();
      window.onYouTubeIframeAPIReady = resolve;
    });
    const node = box.appendChild(document.createElement('div'));
    const S = window.YT.PlayerState;
    return new Promise((resolve) => {
      const p = new window.YT.Player(node, {
        videoId: media.id,
        width: '100%',
        height: '100%',
        playerVars: { autoplay: 0, rel: 0, playsinline: 1, fs: 0, origin: location.origin },
        events: {
          onReady: () => {
            const data = () => (p.getVideoData && p.getVideoData()) || {};
            if (data().title) cb.title(data().title);
            resolve({
              play: () => p.playVideo(),
              pause: () => p.pauseVideo(),
              seek: (t) => p.seekTo(t, true),
              time: () => Number(p.getCurrentTime()) || 0,
              playing: () => {
                const s = p.getPlayerState();
                if (s === S.PLAYING) return true;
                return s === S.PAUSED || s === S.ENDED ? false : null;
              },
              setRate: (r) => { if (p.getPlaybackRate() !== r) p.setPlaybackRate(r); },
              rate: () => p.getPlaybackRate() || 1,
              get live() { return Boolean(data().isLive); },
              destroy: () => p.destroy(),
            });
          },
          onStateChange: () => { const d = p.getVideoData && p.getVideoData(); if (d && d.title) cb.title(d.title); },
          onError: (e) => cb.error([101, 150].includes(e.data) ? 'Bu videonun sahibi YouTube dışında oynatılmasına izin vermiyor.' : `YouTube videosu açılamadı (${e.data}).`),
        },
      });
    });
  }

  async function twitch(box, media, cb) {
    await loadScript('https://player.twitch.tv/js/embed/v1.js');
    const [kind, id] = media.id.split(':');
    const node = box.appendChild(document.createElement('div'));
    node.id = 'twitchPlayer';
    const p = new window.Twitch.Player(node.id, {
      width: '100%', height: '100%', autoplay: false, parent: [location.hostname],
      ...(kind === 'v' ? { video: id } : { channel: id }),
    });
    let state = null;
    p.addEventListener(window.Twitch.Player.PLAYING, () => { state = true; });
    p.addEventListener(window.Twitch.Player.PAUSE, () => { state = false; });
    p.addEventListener(window.Twitch.Player.ENDED, () => { state = false; });
    p.addEventListener(window.Twitch.Player.OFFLINE, () => cb.error('Bu kanal şu an yayında değil.'));
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Twitch oynatıcısı yanıt vermedi')), 20000);
      p.addEventListener(window.Twitch.Player.READY, () => { clearTimeout(timer); resolve(); });
    });
    return {
      play: () => p.play(), pause: () => p.pause(), seek: (t) => p.seek(t),
      time: () => Number(p.getCurrentTime()) || 0, playing: () => state,
      setRate: () => {}, rate: () => 1, live: kind === 'c', destroy: () => node.remove(),
    };
  }

  async function vimeo(box, media, cb) {
    await loadScript('https://player.vimeo.com/api/player.js');
    const [id, hash] = media.id.split(':');
    const node = box.appendChild(document.createElement('div'));
    const p = new window.Vimeo.Player(node, { url: `https://vimeo.com/${id}${hash ? `/${hash}` : ''}`, width: 1280, playsinline: true });
    let time = 0;
    let at = 0;
    let state = null;
    const mark = (d) => { time = d.seconds; at = Date.now(); };
    p.on('timeupdate', mark);
    p.on('seeked', mark);
    p.on('play', () => { state = true; at = Date.now(); });
    p.on('pause', () => { state = false; });
    p.on('ended', () => { state = false; });
    p.on('error', (e) => { if (e.name !== 'NotAllowedError') cb.error('Vimeo videosu açılamadı.'); });
    await p.ready();
    p.getVideoTitle().then(cb.title).catch(() => {});
    return {
      play: () => p.play().catch(() => cb.blocked()), pause: () => p.pause(), seek: (t) => { mark({ seconds: t }); p.setCurrentTime(t).catch(() => {}); },
      time: () => (state ? time + Math.min(1, (Date.now() - at) / 1000) : time), playing: () => state,
      setRate: () => {}, rate: () => 1, live: false, destroy: () => p.destroy(),
    };
  }

  async function kick(box, media) {
    const f = document.createElement('iframe');
    f.src = `https://player.kick.com/${encodeURIComponent(media.id)}?autoplay=true`;
    f.allow = 'autoplay; encrypted-media';
    box.appendChild(f);
    return {
      play() {}, pause() {}, seek() {}, time: () => 0, playing: () => null,
      setRate() {}, rate: () => 1, live: true, destroy: () => f.remove(),
    };
  }

  window.Players = { parseLink, mount: (box, media, cb) => ({ youtube, twitch, vimeo, kick })[media.source](box, media, cb) };
})();
