(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const show = (node, on) => node.classList.toggle('hidden', !on);
  const inApp = navigator.userAgent.includes('OrtakIzleApp');
  const stage = $('stage');
  const video = $('movieVideo');
  const tiles = window.createTiles(stage);

  let ws = null;
  let selfId = null;
  let room = null;
  let session = { owner: false, single: true, actions: [] };
  let iceServers = [];
  let myName = '';
  let left = false;

  const api = async (path, body) => {
    const r = await fetch(`./api/${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || 'Sunucuya ulaşılamadı.'), { status: r.status });
    return data;
  };
  const send = (obj) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); };

  let toastTimer;
  function toast(text) {
    $('syncToast').textContent = text;
    show($('syncToast'), true);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => show($('syncToast'), false), 2800);
  }
  function clockText(sec) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = String(Math.floor(sec % 60)).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }
  function label(btn, icon, text) {
    btn.textContent = icon;
    const s = document.createElement('span');
    s.className = 'lbl';
    s.textContent = text;
    btn.appendChild(s);
  }

  // --- Giriş ---
  const params = new URLSearchParams(location.search);
  const inviteKey = params.get('k') || '';
  const autoJoin = params.get('gir') === '1';
  $('roomInput').value = (params.get('oda') || '').toUpperCase();
  $('nameInput').value = params.get('ad') || localStorage.getItem('ortakizle_name') || '';
  if (params.has('kamera')) $('joinCam').checked = params.get('kamera') === '1';
  if (params.has('mikrofon')) $('joinMic').checked = params.get('mikrofon') === '1';

  function lobbyError(text) {
    $('lobbyError').textContent = text || '';
    show($('lobbyError'), Boolean(text));
  }

  async function startLobby() {
    let status;
    try { status = await api('status'); } catch {
      show($('lobbyForm'), false);
      return lobbyError('Odaya ulaşılamadı. Oda kapanmış olabilir.');
    }
    try { session = await api('session'); } catch (e) {
      if (e.status !== 401) return lobbyError(e.message);
      if (status.single) {
        show($('lobbyForm'), false);
        return lobbyError('Bu davet linki eksik ya da eski. Oda sahibinden yeni link iste.');
      }
      show($('passwordGroup'), true);
    }
    show($('roomGroup'), !status.single);
    if (!status.single && !session.owner) loadRooms();
    if (!inApp && status.single && /Android|Windows|Macintosh/.test(navigator.userAgent)) {
      $('openInApp').href = `ortakizle://katil?u=${encodeURIComponent(location.href)}`;
      show($('openInApp'), true);
    }
    if (autoJoin && $('nameInput').value.trim()) join();
    else $('nameInput').focus();
  }

  async function loadRooms() {
    if ($('lobby').classList.contains('hidden')) return;
    setTimeout(loadRooms, 4000);
    let rooms = [];
    try { rooms = (await api('rooms')).rooms; } catch {}
    show($('activeRoomsBox'), rooms.length > 0);
    $('activeRoomsList').replaceChildren(...rooms.map((r) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'active-room-item';
      b.textContent = `${r.roomId} · ${r.mediaTitle || r.hostName} · ${r.peerCount} kişi`;
      b.onclick = () => { $('roomInput').value = r.roomId; join(); };
      return b;
    }));
  }

  async function join() {
    const name = $('nameInput').value.trim();
    if (!name) { lobbyError('Önce adını yaz.'); return $('nameInput').focus(); }
    lobbyError('');
    $('joinBtn').disabled = true;
    try {
      if (!$('passwordGroup').classList.contains('hidden')) {
        await api('login', { key: $('passwordInput').value });
        session = await api('session');
        show($('passwordGroup'), false);
      }
      iceServers = (await api('ice')).iceServers;
    } catch (e) {
      $('joinBtn').disabled = false;
      return lobbyError(e.message);
    }
    myName = name;
    localStorage.setItem('ortakizle_name', name);
    await Promise.all([$('joinCam').checked && setCam(true), $('joinMic').checked && setMic(true)]);
    connect($('roomInput').value.trim());
  }
  $('joinBtn').onclick = join;
  for (const id of ['nameInput', 'passwordInput', 'roomInput']) {
    $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });
  }

  // --- Kamera ve mikrofon ---
  const local = { video: null, audio: null };
  const peers = new Map();
  const VIDEO_WANT = { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 }, facingMode: 'user' };
  const AUDIO_WANT = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

  async function capture(kind, quiet) {
    if (!navigator.mediaDevices) {
      toast('Kamera ve mikrofon için davet linkini ya da uygulamayı kullan.');
      return null;
    }
    try {
      const s = await navigator.mediaDevices.getUserMedia(kind === 'video' ? { video: VIDEO_WANT } : { audio: AUDIO_WANT });
      return s.getTracks()[0];
    } catch (e) {
      if (quiet) return null;
      const what = kind === 'video' ? 'Kamera' : 'Mikrofon';
      toast(e.name === 'NotAllowedError' ? `${what} izni verilmedi` : e.name === 'NotFoundError' ? `${what} bulunamadı` : `${what} açılamadı`);
      return null;
    }
  }

  // Telefon arka plana geçince kamerayı kapatır; geri dönünce yeniden açılır.
  const lost = new Map();
  let recovering = false;
  async function recover() {
    if (document.hidden || recovering) return;
    recovering = true;
    for (const [kind, tries] of [...lost]) {
      const track = await capture(kind, true);
      if (!lost.has(kind)) { if (track) track.stop(); continue; }
      if (track) {
        if (kind === 'audio' && ptt) track.enabled = talking;
        await setTrack(kind, track);
      } else if (tries >= 20) lost.delete(kind);
      else lost.set(kind, tries + 1);
    }
    recovering = false;
    if (lost.size) setTimeout(recover, 1500);
  }

  async function setTrack(kind, track) {
    if (local[kind] && local[kind] !== track) local[kind].stop();
    local[kind] = track;
    if (track) {
      track.onended = async () => {
        if (local[kind] !== track) return;
        await setTrack(kind, null);
        lost.set(kind, 0);
        recover();
      };
    }
    lost.delete(kind);
    for (const p of peers.values()) await attachLocal(p);
    if (kind === 'video') $('localVideo').srcObject = track ? new MediaStream([track]) : null;
    refreshMediaButtons();
  }

  function refreshMediaButtons() {
    const cam = Boolean(local.video);
    const mic = Boolean(local.audio && local.audio.enabled);
    $('camBtn').className = `ctrl-btn ${cam ? 'active' : 'off'}`;
    $('micBtn').className = `ctrl-btn ${mic ? 'active' : 'off'}`;
    label($('camBtn'), cam ? '📹' : '🚫', cam ? 'Kamera açık' : 'Kamera kapalı');
    label($('micBtn'), mic ? '🎙️' : '🔇', mic ? 'Mikrofon açık' : 'Mikrofon kapalı');
    show($('localPlaceholder'), !cam);
    send({ type: 'peer:media', camOn: cam, micOn: mic });
  }

  async function setCam(on) {
    if (!on) lost.delete('video');
    if (on === Boolean(local.video)) return;
    await setTrack('video', on ? await capture('video') : null);
  }
  async function setMic(on) {
    if (on && !local.audio) {
      const track = await capture('audio');
      if (!track) return refreshMediaButtons();
      await setTrack('audio', track);
    }
    if (local.audio) local.audio.enabled = on;
    refreshMediaButtons();
  }

  let ptt = false;
  let talking = false;
  async function setPtt(on) {
    ptt = on;
    talking = false;
    $('pttModeBtn').classList.toggle('active', on);
    show($('pttHoldBtn'), on);
    if (on) { await setMic(true); await setMic(false); } else await setMic(true);
  }
  function talk(on) {
    if (!ptt || talking === on) return;
    talking = on;
    $('pttHoldBtn').classList.toggle('talking', on);
    $('pttHoldBtn').textContent = on ? '🟢 Konuşuyorsun' : '🎙️ Basılı tut, konuş';
    setMic(on);
  }
  $('camBtn').onclick = () => setCam(!local.video);
  $('micBtn').onclick = () => (ptt ? setPtt(false) : setMic(!(local.audio && local.audio.enabled)));
  $('pttModeBtn').onclick = () => setPtt(!ptt);
  $('pttHoldBtn').onpointerdown = (e) => { e.preventDefault(); $('pttHoldBtn').setPointerCapture(e.pointerId); talk(true); };
  $('pttHoldBtn').onpointerup = $('pttHoldBtn').onpointercancel = () => talk(false);
  window.addEventListener('blur', () => talk(false));

  // --- Görüntülü bağlantı: katılan taraf arar, iz değişimi yeniden pazarlık gerektirmez ---
  function peerTile(id, name) {
    const tile = document.createElement('div');
    tile.className = 'cam-tile';
    tile.innerHTML = `
      <video autoplay playsinline></video>
      <div class="cam-placeholder">👤</div>
      <div class="cam-zoom">
        <button type="button" class="zoom-btn" data-zoom="-" title="Küçült">−</button>
        <button type="button" class="zoom-btn" data-zoom="+" title="Büyüt">+</button>
      </div>
      <div class="cam-vol" title="Konuşma sesi"><span>🔊</span><input type="range" min="0" max="1" step="0.05" value="1" /></div>
      <div class="cam-meta"><span class="cam-name"></span><span class="cam-badges"></span></div>
      <div class="cam-resize-handle">⤢</div>`;
    const slider = tile.querySelector('input');
    slider.oninput = () => { tile.querySelector('video').volume = Number(slider.value); };
    const n = peers.size - 1;
    if (n > 0) tile.style.right = `${14 + n * 160}px`;
    $('camerasGrid').appendChild(tile);
    tiles.attach(tile);
    tile.querySelector('.cam-name').textContent = name;
    return tile;
  }

  function ensurePeer(info) {
    let p = peers.get(info.id);
    if (!p) {
      p = { id: info.id, pc: null, queue: [], stream: new MediaStream(), caller: false, info };
      peers.set(info.id, p);
      p.tile = peerTile(info.id, info.name);
    }
    p.info = info;
    p.tile.querySelector('.cam-name').textContent = info.name + (info.isHost ? ' 👑' : '');
    refreshBadges(p);
    return p;
  }

  function refreshBadges(p) {
    p.tile.querySelector('.cam-badges').textContent = p.failed ? '⚠️' : p.info.micOn ? '🎙️' : '🔇';
    show(p.tile.querySelector('.cam-placeholder'), !(p.info.camOn && p.stream.getVideoTracks().length && p.connected));
  }

  async function attachLocal(p) {
    if (!p.pc) return;
    for (const t of p.pc.getTransceivers()) await t.sender.replaceTrack(local[t.receiver.track.kind]).catch(() => {});
  }

  function openPc(p) {
    if (p.pc) p.pc.close();
    const pc = new RTCPeerConnection({ iceServers });
    Object.assign(p, { pc, queue: [], connected: false });
    p.stream.getTracks().forEach((t) => p.stream.removeTrack(t));
    pc.onicecandidate = (e) => { if (e.candidate) send({ type: 'rtc:signal', to: p.id, candidate: e.candidate }); };
    pc.ontrack = (e) => {
      p.stream.addTrack(e.track);
      const v = p.tile.querySelector('video');
      v.srcObject = p.stream;
      v.play().catch(() => toast('Karşı tarafın sesini açmak için ekrana dokun'));
    };
    pc.onconnectionstatechange = () => {
      if (p.pc !== pc) return;
      p.connected = pc.connectionState === 'connected';
      p.failed = pc.connectionState === 'failed';
      refreshBadges(p);
      if (!p.failed) return;
      p.tries = (p.tries || 0) + 1;
      if (p.tries === 3) toast(`${p.info.name} ile görüntülü bağlantı kurulamadı. Film etkilenmez.`);
      if (p.caller && p.tries < 6) setTimeout(() => { if (p.pc === pc) offer(p, true); }, 1500);
    };
    return pc;
  }

  async function offer(p, restart = false) {
    try {
      await p.pc.setLocalDescription(await p.pc.createOffer({ iceRestart: restart }));
      send({ type: 'rtc:signal', to: p.id, description: p.pc.localDescription });
    } catch (e) { console.warn('offer', e); }
  }

  async function call(info) {
    const p = ensurePeer(info);
    p.caller = true;
    const pc = openPc(p);
    pc.addTransceiver('audio', { direction: 'sendrecv' });
    pc.addTransceiver('video', { direction: 'sendrecv' });
    await attachLocal(p);
    await offer(p);
  }

  async function onSignal({ from, description, candidate }) {
    const p = peers.get(from);
    if (!p) return;
    if (description) {
      if (description.type === 'offer') {
        if (!p.pc) openPc(p);
        await p.pc.setRemoteDescription(description);
        for (const t of p.pc.getTransceivers()) t.direction = 'sendrecv';
        await attachLocal(p);
        await p.pc.setLocalDescription(await p.pc.createAnswer());
        send({ type: 'rtc:signal', to: from, description: p.pc.localDescription });
      } else if (p.pc) await p.pc.setRemoteDescription(description);
      for (const c of p.queue.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
    } else if (candidate) {
      if (p.pc && p.pc.remoteDescription) await p.pc.addIceCandidate(candidate).catch(() => {});
      else p.queue.push(candidate);
    }
  }

  function dropPeer(id) {
    const p = peers.get(id);
    if (!p) return;
    if (p.pc) p.pc.close();
    p.tile.remove();
    peers.delete(id);
  }
  document.addEventListener('pointerdown', () => {
    for (const p of peers.values()) {
      const v = p.tile.querySelector('video');
      if (v.srcObject && v.paused) v.play().catch(() => {});
    }
  }, { passive: true });

  // --- Oynatma eşitliği. clock: odanın bilinen durumu ---
  let clock = { playing: false, time: 0, at: 0, rate: 1 };
  let media = null;
  let loadId = 0;
  let videoReady = false;
  let audioTrack = '';
  let hls = null;
  let embed = null;
  const seen = { settle: 0, last: 0, at: 0, played: false, paused: false, fixedAt: 0 };

  const expected = () => clock.time + (clock.playing ? ((Date.now() - clock.at) / 1000) * clock.rate : 0);
  const canControl = () => Boolean(room) && (room.allowEveryoneControl || room.hostId === selfId);

  function publish(action, playing, time, rate = 1) {
    if (!canControl()) {
      toast('Videoyu yalnızca oda sahibi kontrol edebilir');
      return apply();
    }
    clock = { playing, time, at: Date.now(), rate };
    send({ type: 'playback:update', action, playing, currentTime: time, playbackRate: rate });
  }

  function apply() {
    if (!media) return;
    const target = expected();
    if (embed) {
      Object.assign(seen, { settle: Date.now() + 2500, last: target, at: Date.now(), played: false, paused: false });
      if (!embed.live) {
        embed.setRate(clock.rate);
        if (Math.abs(embed.time() - target) > 1.2) embed.seek(target);
      }
      if (clock.playing) embed.play(); else embed.pause();
      return;
    }
    if (!videoReady) return;
    if (video.playbackRate !== clock.rate) video.playbackRate = clock.rate;
    if (Number.isFinite(video.duration) && Math.abs(video.currentTime - target) > 0.7) video.currentTime = Math.min(target, video.duration);
    if (clock.playing && !video.ended) {
      video.play().then(() => show($('autoplayBanner'), false)).catch((e) => {
        if (e.name === 'NotAllowedError') show($('autoplayBanner'), true);
      });
    } else {
      video.pause();
      show($('autoplayBanner'), false);
    }
  }

  video.addEventListener('play', () => {
    if (videoReady && !clock.playing) publish('play', true, video.currentTime, video.playbackRate);
  });
  video.addEventListener('pause', () => {
    if (videoReady && clock.playing && !document.hidden) publish('pause', false, video.currentTime, video.playbackRate);
  });
  video.addEventListener('seeked', () => {
    if (videoReady && Math.abs(video.currentTime - expected()) > 1) publish('seek', clock.playing, video.currentTime, video.playbackRate);
  });
  video.addEventListener('ratechange', () => {
    if (videoReady && video.playbackRate !== clock.rate) publish('rate', clock.playing, video.currentTime, video.playbackRate);
  });
  video.addEventListener('error', () => {
    if (!media || !video.getAttribute('src')) return;
    toast(video.error && video.error.code === 2 ? 'Bağlantı kesildi, video yeniden açılacak' : 'Bu cihaz videonun biçimini oynatamıyor');
    if (video.error && video.error.code === 2) setTimeout(() => loadVideo(), 3000);
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { apply(); recover(); } });

  setInterval(() => {
    if (!media || document.hidden) return;
    const now = Date.now();
    if (embed) {
      const playing = embed.playing();
      const time = embed.time();
      const step = seen.last + (playing ? (now - seen.at) / 1000 * embed.rate() : 0);
      const jumped = !embed.live && Math.abs(time - step) > 2.3;
      Object.assign(seen, { last: time, at: now });
      if (playing === true) seen.played = true;
      if (playing === false) seen.paused = true;
      if (now < seen.settle || playing === null) return;
      if (playing !== clock.playing) {
        if (playing ? seen.paused : seen.played) publish(playing ? 'play' : 'pause', playing, time, embed.rate());
        else if (clock.playing) show($('autoplayBanner'), true);
      } else if (jumped) {
        publish('seek', playing, time, embed.rate());
      } else if (!embed.live && playing && Math.abs(time - expected()) > 2.5 && now - seen.fixedAt > 9000) {
        seen.fixedAt = now;
        apply();
      }
      return;
    }
    if (!videoReady || !clock.playing || video.paused || video.seeking || video.readyState < 3) return;
    if (Math.abs(video.currentTime - expected()) > 1.5 && now - seen.fixedAt > 8000 && expected() < (video.duration || Infinity)) {
      seen.fixedAt = now;
      video.currentTime = expected();
    }
  }, 700);

  $('unblockPlayBtn').onclick = () => { show($('autoplayBanner'), false); send({ type: 'playback:request_sync' }); };
  $('resyncBtn').onclick = () => { send({ type: 'playback:request_sync' }); toast('Odayla eşitlendi'); };

  function unload() {
    loadId++;
    videoReady = false;
    if (embed) { try { embed.destroy(); } catch {} embed = null; }
    if (hls) { hls.destroy(); hls = null; }
    $('embedWrap').replaceChildren();
    video.removeAttribute('src');
    video.load();
    clearSubs();
    for (const id of ['audioSelect', 'subSelect', 'prepareBox', 'autoplayBanner']) show($(id), false);
  }

  async function loadMedia(next) {
    unload();
    media = next;
    audioTrack = '';
    show($('emptyMovieState'), !media);
    $('nowPlayingTitle').textContent = media ? media.title : '';
    if (!media) return;
    const id = loadId;
    const isVideo = media.source === 'file' || media.source === 'url';
    show($('embedWrap'), !isVideo);
    show(video, isVideo);
    if (isVideo) {
      if (media.source === 'file') loadTracks(id); else fillSubs([]);
      return loadVideo();
    }
    try {
      const player = await window.Players.mount($('embedWrap'), media, {
        title: (t) => { if (id === loadId) $('nowPlayingTitle').textContent = t; },
        error: (t) => { if (id === loadId) toast(t); },
        blocked: () => { if (id === loadId) show($('autoplayBanner'), true); },
      });
      if (id !== loadId) return player.destroy();
      embed = player;
      apply();
    } catch (e) { if (id === loadId) toast(e.message); }
  }

  async function loadVideo() {
    const id = loadId;
    let src = media.id;
    if (media.source === 'file') {
      const q = audioTrack === '' ? '' : `?audio=${audioTrack}`;
      for (;;) {
        let r;
        try { r = await api(`media/${media.id}/prepare${q}`); } catch (e) { r = { state: e.status ? 'error' : 'working', progress: 0, message: e.message }; }
        if (id !== loadId) return;
        if (r.state === 'ready') break;
        if (r.state === 'error') { show($('prepareBox'), false); return toast(`Video hazırlanamadı: ${r.message}`); }
        show($('prepareBox'), true);
        $('prepareText').textContent = `Video hazırlanıyor, %${Math.round(r.progress * 100)}`;
        $('prepareBar').style.width = `${Math.max(3, r.progress * 100)}%`;
        await new Promise((ok) => setTimeout(ok, 800));
        if (id !== loadId) return;
      }
      show($('prepareBox'), false);
      src = `./api/media/${media.id}/stream${q}`;
    }
    videoReady = false;
    video.addEventListener('loadedmetadata', () => { if (id === loadId) { videoReady = true; apply(); } }, { once: true });
    if (/\.m3u8(\?|$)/i.test(src) && !video.canPlayType('application/vnd.apple.mpegurl') && window.Hls.isSupported()) {
      hls = new window.Hls();
      hls.on(window.Hls.Events.ERROR, (_, d) => { if (d.fatal) toast('Yayın açılamadı'); });
      hls.loadSource(src);
      hls.attachMedia(video);
    } else {
      video.src = src;
    }
  }

  // --- Ses dili ve altyazı ---
  let subUrl = null;
  function clearSubs() {
    video.querySelectorAll('track').forEach((t) => t.remove());
    if (subUrl) URL.revokeObjectURL(subUrl);
    subUrl = null;
  }
  function option(value, text) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    return o;
  }
  function fillSubs(list) {
    $('subSelect').replaceChildren(option('', 'Altyazı kapalı'), ...list.map((s) => option(String(s.n), `Altyazı: ${s.label}`)), option('file', 'Altyazı dosyası seç…'));
    show($('subSelect'), true);
  }
  async function loadTracks(id) {
    fillSubs([]);
    try {
      const t = await api(`media/${media.id}/tracks`);
      if (id !== loadId) return;
      fillSubs(t.subs);
      $('audioSelect').replaceChildren(...t.audio.map((a) => option(String(a.index), `Ses: ${a.label}`)));
      show($('audioSelect'), t.audio.length > 1);
    } catch {}
  }
  function addSub(src, name) {
    clearSubs();
    const t = document.createElement('track');
    t.kind = 'subtitles';
    t.label = name;
    t.srclang = 'tr';
    t.src = src;
    video.appendChild(t);
    t.track.mode = 'showing';
  }
  $('audioSelect').onchange = () => { audioTrack = $('audioSelect').value; loadVideo(); };
  $('subSelect').onchange = () => {
    const v = $('subSelect').value;
    if (v === 'file') return $('subFile').click();
    if (v === '') return clearSubs();
    addSub(`./api/media/${media.id}/sub/${v}`, 'Altyazı');
  };
  $('subFile').addEventListener('cancel', () => { $('subSelect').value = ''; clearSubs(); });
  $('subFile').onchange = async () => {
    const f = $('subFile').files[0];
    $('subFile').value = '';
    if (!f) return;
    const buf = await f.arrayBuffer();
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('windows-1254').decode(buf); }
    if (!text.startsWith('WEBVTT')) text = `WEBVTT\n\n${text.replace(/\r\n?/g, '\n').replace(/(\d{1,2}:\d{2}:\d{2}),(\d{1,3})/g, '$1.$2')}`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
    addSub(url, f.name);
    subUrl = url;
    toast(`Altyazı açıldı: ${f.name}`);
  };

  // --- Oda ---
  function chatLine(text, from) {
    const div = document.createElement('div');
    div.className = from ? 'chat-msg' : 'chat-msg system';
    if (from) {
      const b = document.createElement('strong');
      b.textContent = `${from}:`;
      div.append(b, ' ');
    }
    div.append(text);
    $('chatMessages').appendChild(div);
    $('chatMessages').scrollTop = $('chatMessages').scrollHeight;
  }

  function setRoom(state) {
    room = state;
    $('peerCount').textContent = `👥 ${state.peers.length}`;
    show($('controlModeWrap'), state.hostId === selfId);
    $('allowAllToggle').checked = state.allowEveryoneControl;
    const ids = new Set(state.peers.map((p) => p.id));
    for (const p of state.peers) if (p.id !== selfId) ensurePeer(p);
    for (const id of [...peers.keys()]) if (!ids.has(id)) dropPeer(id);
  }
  function setClock(m) { clock = { playing: m.playing, time: m.currentTime, at: Date.now(), rate: m.playbackRate }; }

  const handlers = {
    async 'room:joined'(m) {
      selfId = m.selfId;
      show($('lobby'), false);
      show($('app'), true);
      history.replaceState({}, '', session.single ? `./${inviteKey ? `?k=${encodeURIComponent(inviteKey)}` : ''}` : `./?oda=${encodeURIComponent(m.state.roomId)}`);
      setRoom(m.state);
      setClock(m.state);
      const same = media && m.state.media && media.id === m.state.media.id && media.source === m.state.media.source;
      if (same) apply(); else await loadMedia(m.state.media);
      for (const p of m.state.peers) if (p.id !== selfId) await call(p);
    },
    'peer:joined'(m) { setRoom(m.state); toast(`${m.peer.name} katıldı`); chatLine(`${m.peer.name} katıldı`); },
    'peer:left'(m) { dropPeer(m.peerId); setRoom(m.state); toast(`${m.name} ayrıldı`); chatLine(`${m.name} ayrıldı`); },
    'peer:media'(m) { const p = peers.get(m.peerId); if (p) { Object.assign(p.info, { camOn: m.camOn, micOn: m.micOn }); refreshBadges(p); } },
    'room:state'(m) { setRoom(m.state); },
    'media:selected'(m) { setRoom(m.state); setClock(m.state); loadMedia(m.state.media); toast(`${m.by} seçti: ${m.state.media.title}`); },
    'playback:sync'(m) {
      setClock(m);
      apply();
      if (m.action === 'play') toast(`▶ ${m.by} başlattı`);
      if (m.action === 'pause') toast(`⏸ ${m.by} duraklattı`);
      if (m.action === 'seek') toast(`${m.by} ${clockText(m.currentTime)} konumuna sardı`);
    },
    'chat:msg'(m) {
      chatLine(m.text, m.fromName);
      if (m.fromId !== selfId && $('chatPanel').classList.contains('hidden')) toast(`💬 ${m.fromName}: ${m.text.slice(0, 80)}`);
    },
    'chat:react'(m) {
      const n = document.createElement('div');
      n.className = 'floating-emoji';
      n.textContent = m.emoji;
      n.style.left = `${15 + Math.random() * 70}%`;
      $('reactionsLayer').appendChild(n);
      setTimeout(() => n.remove(), 2700);
    },
    'rtc:signal': onSignal,
  };

  function connect(roomId) {
    const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws = sock;
    let chain = Promise.resolve();
    sock.onopen = () => send({ type: 'room:join', roomId, name: myName, camOn: Boolean(local.video), micOn: Boolean(local.audio && local.audio.enabled) });
    sock.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      const run = async () => { if (handlers[m.type]) await handlers[m.type](m); };
      if (m.type === 'rtc:signal' || m.type === 'room:joined') chain = chain.then(run).catch((e) => console.warn(m.type, e));
      else run();
    };
    sock.onclose = (e) => {
      if (left || ws !== sock) return;
      for (const id of [...peers.keys()]) dropPeer(id);
      if (e.code === 4001) toast('Oda sahibi odayı kapattı');
      else toast('Bağlantı koptu, yeniden bağlanılıyor');
      if (!room) { $('joinBtn').disabled = false; lobbyError('Odaya bağlanılamadı, tekrar dene.'); return; }
      setTimeout(() => { if (!left) connect(room.roomId); }, 2500);
    };
  }

  $('leaveBtn').onclick = () => {
    left = true;
    if (ws) ws.close();
    location.href = inApp ? 'ortakizle://ev' : './';
  };

  // --- Video seçme ---
  let items = [];
  async function openLibrary() {
    show($('libraryModal'), true);
    show($('linkError'), false);
    show($('addFilesBtn'), session.actions.includes('add-files'));
    show($('openFolderBtn'), session.actions.includes('open-folder'));
    await refreshLibrary();
  }
  function note(text) {
    const p = document.createElement('p');
    p.className = 'muted grid-note';
    p.textContent = text;
    $('mediaGrid').replaceChildren(p);
  }
  async function refreshLibrary() {
    try { items = (await api('media')).items; renderLibrary(); } catch (e) { note(e.message); }
  }
  function renderLibrary() {
    const q = $('mediaSearchInput').value.trim().toLocaleLowerCase('tr');
    const list = items.filter((m) => `${m.title} ${m.subtitle}`.toLocaleLowerCase('tr').includes(q));
    if (!list.length) {
      if (items.length) return note('Aramana uyan film yok.');
      if (session.actions.includes('add-files')) return note('Henüz film yok. "Telefondan ekle" ile seçebilirsin.');
      return note(session.actions.includes('open-folder') ? 'Henüz film yok. "Film klasörünü aç" ile klasöre film at, sonra listeyi yenile.' : 'Oda sahibi henüz film eklememiş.');
    }
    $('mediaGrid').replaceChildren(...list.map((m) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'media-card';
      card.innerHTML = '<div class="media-thumb"><img alt="" loading="lazy" /></div><div class="media-info"><div class="media-title"></div><div class="media-sub"></div></div>';
      const img = card.querySelector('img');
      img.onerror = () => { img.parentNode.textContent = '🎬'; };
      img.src = `./${m.thumb}`;
      card.querySelector('.media-title').textContent = m.title;
      card.querySelector('.media-sub').textContent = m.subtitle;
      card.onclick = () => pick(m);
      if (!session.actions.includes('add-files')) return card;
      const del = document.createElement('span');
      del.className = 'media-del';
      del.textContent = '✕';
      del.title = 'Listeden kaldır (dosya silinmez)';
      del.onclick = (e) => {
        e.stopPropagation();
        api('host', { action: `remove:${m.id}` }).then(refreshLibrary).catch((err) => toast(err.message));
      };
      card.appendChild(del);
      return card;
    }));
  }
  function pick(m) {
    if (!canControl()) return toast('Videoyu yalnızca oda sahibi seçebilir');
    send({ type: 'media:select', media: m });
    show($('libraryModal'), false);
  }
  $('openLibraryBtn').onclick = $('emptySelectBtn').onclick = openLibrary;
  $('closeLibraryBtn').onclick = () => show($('libraryModal'), false);
  $('refreshLibraryBtn').onclick = refreshLibrary;
  $('mediaSearchInput').oninput = renderLibrary;
  $('openFolderBtn').onclick = () => api('host', { action: 'open-folder' }).catch((e) => toast(e.message));
  $('addFilesBtn').onclick = () => api('host', { action: 'add-files' }).catch((e) => toast(e.message));
  window.addEventListener('focus', () => { if (!$('libraryModal').classList.contains('hidden')) refreshLibrary(); });
  window.ortakizleFilesAdded = refreshLibrary;
  $('linkForm').onsubmit = (e) => {
    e.preventDefault();
    const m = window.Players.parseLink($('linkInput').value);
    show($('linkError'), !m);
    if (!m) { $('linkError').textContent = 'Bu link açılamıyor. YouTube, Twitch, Kick, Vimeo ya da .mp4/.m3u8 linki yapıştır.'; return; }
    $('linkInput').value = '';
    pick(m);
  };

  // --- Davet ---
  let inviteTimer;
  async function openInvite() {
    show($('inviteModal'), true);
    clearTimeout(inviteTimer);
    let inv;
    try { inv = await api('invite'); } catch (e) { $('inviteState').textContent = e.message; return; }
    if ($('inviteModal').classList.contains('hidden')) return;
    const own = location.protocol === 'https:' ? location.href : null;
    const url = inv.url || (inv.state === 'off' ? own : null);
    $('inviteState').className = `status-pill${url ? ' ok' : ''}`;
    $('inviteState').textContent = url ? 'Link hazır, her yerden açılır.'
      : inv.state === 'starting' ? 'Link hazırlanıyor, yaklaşık 15 saniye sürer…'
        : inv.limited ? 'Cloudflare kısa sürede çok fazla link açıldığı için bekletiyor. Uygulama birazdan yeniden dener; aynı ağdakiler şimdi katılabilir.'
          : 'İnternet linki alınamadı. Aynı ağdakiler yine katılabilir.';
    show($('retryTunnelBtn'), !url && inv.state === 'error' && session.owner);
    show($('inviteReady'), Boolean(url));
    if (url && $('inviteLink').value !== url) {
      $('inviteLink').value = url;
      const qr = window.qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      $('qrBox').innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
    }
    show($('shareLinkBtn'), Boolean(navigator.share) || session.actions.includes('share'));
    show($('lanBox'), inv.lan.length > 0);
    $('lanList').replaceChildren(...inv.lan.map((l) => {
      const d = document.createElement('div');
      d.textContent = l.url + (l.tailscale ? ' (Tailscale)' : '');
      return d;
    }));
    if (!url && inv.state !== 'off') inviteTimer = setTimeout(openInvite, 1500);
  }
  $('inviteBtn').onclick = openInvite;
  $('closeInviteBtn').onclick = () => { show($('inviteModal'), false); clearTimeout(inviteTimer); };
  $('retryTunnelBtn').onclick = async () => { await api('host', { action: 'retry-tunnel' }).catch(() => {}); openInvite(); };
  $('copyLinkBtn').onclick = async () => {
    const input = $('inviteLink');
    try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand('copy'); }
    $('copyLinkBtn').textContent = 'Kopyalandı';
    setTimeout(() => { $('copyLinkBtn').textContent = 'Kopyala'; }, 1800);
  };
  $('shareLinkBtn').onclick = () => {
    if (session.actions.includes('share')) return api('host', { action: 'share' }).catch(() => {});
    navigator.share({ title: 'Ortak İzle', text: 'Birlikte izleyelim:', url: $('inviteLink').value }).catch(() => {});
  };
  for (const id of ['libraryModal', 'inviteModal']) {
    $(id).addEventListener('pointerdown', (e) => { if (e.target === $(id)) show($(id), false); });
  }

  // --- Görünüm ---
  function setOverlay(on) {
    tiles.overlay = on;
    stage.classList.toggle('layout-overlay', on);
    stage.classList.toggle('layout-side', !on);
    label($('layoutToggleBtn'), on ? '📋' : '🖼️', on ? 'Yan panel' : 'Film üstü kamera');
    document.querySelectorAll('.cam-tile').forEach((t) => { for (const k of ['left', 'top', 'right', 'bottom', 'width']) t.style[k] = ''; });
  }
  $('layoutToggleBtn').onclick = () => setOverlay(!tiles.overlay);
  $('selfPreviewBtn').onclick = () => {
    const on = $('localCamTile').classList.toggle('hidden');
    $('selfPreviewBtn').classList.toggle('active', !on);
  };
  $('cleanCamBtn').onclick = () => $('cleanCamBtn').classList.toggle('active', stage.classList.toggle('clean-cams'));
  $('toggleChatBtn').onclick = () => { show($('chatPanel'), $('chatPanel').classList.contains('hidden')); };
  $('closeChatBtn').onclick = () => show($('chatPanel'), false);
  $('chatForm').onsubmit = (e) => {
    e.preventDefault();
    const text = $('chatInput').value.trim();
    if (text) send({ type: 'chat:msg', text });
    $('chatInput').value = '';
  };
  document.querySelectorAll('.react-btn').forEach((b) => { b.onclick = () => send({ type: 'chat:react', emoji: b.dataset.emoji }); });
  $('allowAllToggle').onchange = () => send({ type: 'room:settings', allowEveryoneControl: $('allowAllToggle').checked });

  let hideTimer;
  const isFs = () => stage.classList.contains('fs');
  function fsBar(open, hideAfter = 0) {
    clearTimeout(hideTimer);
    stage.classList.toggle('fs-controls-open', open);
    $('fsRevealBtn').textContent = open ? '▼ Gizle' : '▲ Kontroller';
    if (open && hideAfter) hideTimer = setTimeout(() => fsBar(false), hideAfter);
  }
  function setFs(on) {
    if (on && !tiles.overlay) setOverlay(true);
    stage.classList.toggle('fs', on);
    if (on) show($('chatPanel'), false);
    fsBar(false);
    setTimeout(tiles.clampAll, 200);
  }
  $('fullscreenBtn').onclick = () => {
    if (isFs()) {
      if (document.fullscreenElement) document.exitFullscreen(); else setFs(false);
      return;
    }
    setFs(true);
    if (stage.requestFullscreen) stage.requestFullscreen().catch(() => {});
  };
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement === video) { setFs(true); stage.requestFullscreen().catch(() => {}); return; }
    if (!document.fullscreenElement) setFs(false);
  });
  const exitBtn = document.createElement('button');
  exitBtn.className = 'ctrl-btn fs-exit';
  exitBtn.textContent = '⛶ Tam ekrandan çık';
  exitBtn.onclick = () => $('fullscreenBtn').click();
  $('bottomBar').querySelector('.bar-group').prepend(exitBtn);
  $('fsRevealBtn').onclick = () => { const open = !stage.classList.contains('fs-controls-open'); fsBar(open, open ? 6000 : 0); };
  stage.addEventListener('mousemove', (e) => { if (isFs() && innerHeight - e.clientY <= 56) fsBar(true, 3500); });
  $('bottomBar').onpointerenter = () => clearTimeout(hideTimer);
  $('bottomBar').onpointerleave = () => { if (isFs()) hideTimer = setTimeout(() => fsBar(false), 2500); };

  document.addEventListener('keydown', (e) => {
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || !$('lobby').classList.contains('hidden')) return;
    if (e.code === 'Escape') { show($('libraryModal'), false); show($('inviteModal'), false); if (isFs() && !document.fullscreenElement) setFs(false); }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key.toLowerCase();
    if (e.code === 'Space' && media && e.target.tagName !== 'BUTTON' && e.target !== video) {
      e.preventDefault();
      if (embed) publish(clock.playing ? 'pause' : 'play', !clock.playing, embed.time(), embed.rate());
      else publish(clock.playing ? 'pause' : 'play', !clock.playing, video.currentTime, video.playbackRate);
      apply();
    } else if (key === 'f') $('fullscreenBtn').click();
    else if (key === 'v' && !e.repeat) talk(true);
  });
  document.addEventListener('keyup', (e) => { if (e.key.toLowerCase() === 'v') talk(false); });

  refreshMediaButtons();
  startLobby();
})();
