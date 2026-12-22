(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  // Masaüstünde preload köprüsü, Android'de WebMessageListener kullanılır.
  let call = window.ortakBridge && window.ortakBridge.call;
  if (!call) {
    const waiting = new Map();
    let next = 0;
    window.ortakNative.onmessage = (e) => {
      const { id, result, error } = JSON.parse(e.data);
      const w = waiting.get(id);
      waiting.delete(id);
      if (w) (error ? w.reject(new Error(error)) : w.resolve(result));
    };
    call = (cmd, args) => new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, { resolve, reject });
      window.ortakNative.postMessage(JSON.stringify({ id, cmd, args: args || {} }));
    });
  }

  let state = null;
  const say = (text, info) => { $('message').textContent = text || ''; $('message').classList.toggle('info', Boolean(info)); };
  const me = () => ({ name: $('name').value.trim(), cam: $('cam').checked, mic: $('mic').checked });

  function busy(on) { for (const b of document.querySelectorAll('button')) b.disabled = on; }
  async function go(cmd, args, text) {
    if (!me().name) { say('Önce adını yaz.'); return $('name').focus(); }
    busy(true);
    say(text, true);
    try { await call(cmd, { ...me(), ...args }); } catch (e) { say(e.message.replace(/^Error invoking remote method.*?Error: /, '')); }
    busy(false);
  }

  function fill(s) {
    state = s;
    $('name').value = s.settings.name;
    $('cam').checked = s.settings.cam;
    $('mic').checked = s.settings.mic;
    $('lanOpen').checked = s.settings.lanOpen;
    $('useTunnel').checked = s.settings.useTunnel;
    $('fixedUrl').value = s.settings.fixedUrl;
    $('turn').value = s.settings.turn;
    $('version').textContent = `Sürüm ${s.version}`;
    $('folder').classList.toggle('hidden', !s.folder);
    $('pickFolder').classList.toggle('hidden', !s.folder);
    $('fixedBox').classList.toggle('hidden', !s.folder);
    $('folder').textContent = `Film klasörü: ${s.folder}`;
    if (s.pending) { $('link').value = s.pending; if (s.settings.name) go('join', { link: s.pending }, 'Odaya bağlanılıyor…'); else say('Adını yaz, sonra Katıl’a bas.', true); }
  }

  $('host').onclick = () => go('host', {}, 'Oda açılıyor…');
  $('joinForm').onsubmit = (e) => { e.preventDefault(); go('join', { link: $('link').value }, 'Odaya bağlanılıyor…'); };
  $('folder').onclick = () => call('openFolder');
  $('pickFolder').onclick = async () => fill(await call('pickFolder'));
  $('save').onclick = async () => {
    try {
      await call('save', { ...me(), lanOpen: $('lanOpen').checked, useTunnel: $('useTunnel').checked, fixedUrl: $('fixedUrl').value.trim(), turn: $('turn').value.trim() });
      say('Ayarlar kaydedildi.', true);
    } catch (e) { say(e.message); }
  };

  async function nearby() {
    try {
      const rooms = await call('nearby');
      $('nearby').replaceChildren(...rooms.map((r) => {
        const b = document.createElement('button');
        b.className = 'room';
        const t = document.createElement('span');
        t.textContent = `${r.name} odası`;
        const s = document.createElement('small');
        s.textContent = r.title || 'Aynı ağda';
        t.append(s);
        b.append(t, 'Katıl');
        b.onclick = () => go('joinNearby', { id: r.id }, 'Odaya bağlanılıyor…');
        return b;
      }));
    } catch {}
    setTimeout(nearby, 2000);
  }
  window.ortakPending = (link) => { $('link').value = link; go('join', { link }, 'Odaya bağlanılıyor…'); };
  call('state').then(fill).then(nearby).catch((e) => say(e.message));
})();
