const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const SOURCES = new Set(['file', 'youtube', 'twitch', 'kick', 'vimeo', 'url']);
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const text = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

function randomCode(len = 6) {
  let out = '';
  for (let i = 0; i < len; i++) out += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
  return out;
}

class Rooms {
  constructor({ singleRoom = null, describeFile }) {
    this.singleRoom = singleRoom;
    this.describeFile = describeFile;
    this.rooms = new Map();
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
    this.wss.on('connection', (ws, req, isOwner) => this.onConnection(ws, isOwner));
    this.pinger = setInterval(() => {
      for (const ws of this.wss.clients) {
        if (ws.missed >= 2) { ws.terminate(); continue; }
        ws.missed = (ws.missed || 0) + 1;
        ws.ping();
      }
    }, 20000);
  }

  room(requested) {
    const id = this.singleRoom || text(requested, 24).toUpperCase().replace(/[^A-Z0-9_-]/g, '') || randomCode();
    if (!this.rooms.has(id)) {
      this.rooms.set(id, {
        id, hostId: null, allowEveryoneControl: true, media: null,
        playing: false, currentTime: 0, playbackRate: 1, updatedAt: Date.now(), peers: new Map(),
      });
    }
    return this.rooms.get(id);
  }

  time(room) {
    if (!room.playing) return room.currentTime;
    return Math.max(0, room.currentTime + ((Date.now() - room.updatedAt) / 1000) * room.playbackRate);
  }

  state(room) {
    return {
      roomId: room.id,
      hostId: room.hostId,
      allowEveryoneControl: room.allowEveryoneControl,
      media: room.media,
      playing: room.playing,
      currentTime: this.time(room),
      playbackRate: room.playbackRate,
      peers: [...room.peers.values()].map((p) => ({
        id: p.id, name: p.name, camOn: p.camOn, micOn: p.micOn, isHost: p.id === room.hostId,
      })),
    };
  }

  summary() {
    return [...this.rooms.values()].filter((r) => r.peers.size > 0).map((r) => ({
      roomId: r.id,
      peerCount: r.peers.size,
      hostName: (r.peers.get(r.hostId) || {}).name || '',
      mediaTitle: r.media ? r.media.title : '',
      playing: r.playing,
    }));
  }

  send(ws, payload) {
    if (ws.readyState === 1) ws.send(JSON.stringify(payload));
  }

  broadcast(room, payload, exceptId) {
    for (const p of room.peers.values()) if (p.id !== exceptId) this.send(p.ws, payload);
  }

  async cleanMedia(m) {
    if (!m || !SOURCES.has(m.source)) return null;
    if (m.source === 'file') return this.describeFile(text(m.id, 64));
    const id = text(m.id, 2000);
    if (m.source === 'url' ? !/^https?:\/\//i.test(id) : !/^[A-Za-z0-9_:-]{1,80}$/.test(id)) return null;
    return { source: m.source, id, title: text(m.title, 200) || id, subtitle: '', live: Boolean(m.live) };
  }

  onConnection(ws, isOwner) {
    const id = crypto.randomUUID().slice(0, 10);
    let room = null;
    ws.on('pong', () => { ws.missed = 0; });
    ws.on('error', () => {});
    ws.on('message', async (raw) => {
      ws.missed = 0;
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'room:join') {
        if (room) return;
        room = this.room(msg.roomId);
        const peer = { id, ws, isOwner, name: text(msg.name, 32) || 'Misafir', camOn: Boolean(msg.camOn), micOn: Boolean(msg.micOn) };
        const current = room.peers.get(room.hostId);
        if (!current || (isOwner && !current.isOwner)) room.hostId = id;
        room.peers.set(id, peer);
        this.send(ws, { type: 'room:joined', selfId: id, state: this.state(room) });
        this.broadcast(room, { type: 'peer:joined', peer: { id, name: peer.name }, state: this.state(room) }, id);
        return;
      }

      const self = room && room.peers.get(id);
      if (!self) return;
      const canControl = room.allowEveryoneControl || id === room.hostId;

      switch (msg.type) {
        case 'media:select': {
          if (!canControl) return;
          const media = await this.cleanMedia(msg.media);
          if (!media) return;
          Object.assign(room, { media, playing: false, currentTime: 0, playbackRate: 1, updatedAt: Date.now() });
          this.broadcast(room, { type: 'media:selected', by: self.name, state: this.state(room) });
          break;
        }
        case 'playback:update': {
          if (!canControl || !room.media) return;
          if (typeof msg.playing === 'boolean') room.playing = msg.playing;
          if (Number.isFinite(msg.currentTime)) room.currentTime = Math.max(0, msg.currentTime);
          if (msg.playbackRate >= 0.25 && msg.playbackRate <= 4) room.playbackRate = msg.playbackRate;
          room.updatedAt = Date.now();
          this.broadcast(room, {
            type: 'playback:sync', action: text(msg.action, 12) || 'sync', by: self.name,
            playing: room.playing, currentTime: room.currentTime, playbackRate: room.playbackRate,
          }, id);
          break;
        }
        case 'playback:request_sync':
          this.send(ws, {
            type: 'playback:sync', action: 'resync', by: '', playing: room.playing,
            currentTime: this.time(room), playbackRate: room.playbackRate,
          });
          break;
        case 'room:settings':
          if (id !== room.hostId || typeof msg.allowEveryoneControl !== 'boolean') return;
          room.allowEveryoneControl = msg.allowEveryoneControl;
          this.broadcast(room, { type: 'room:state', state: this.state(room) });
          break;
        case 'peer:media':
          self.camOn = Boolean(msg.camOn);
          self.micOn = Boolean(msg.micOn);
          this.broadcast(room, { type: 'peer:media', peerId: id, camOn: self.camOn, micOn: self.micOn }, id);
          break;
        case 'chat:msg': {
          const body = text(msg.text, 500);
          if (body) this.broadcast(room, { type: 'chat:msg', fromId: id, fromName: self.name, text: body });
          break;
        }
        case 'chat:react': {
          const emoji = text(msg.emoji, 8);
          if (emoji) this.broadcast(room, { type: 'chat:react', emoji });
          break;
        }
        case 'rtc:signal': {
          const target = room.peers.get(msg.to);
          if (target) this.send(target.ws, { type: 'rtc:signal', from: id, description: msg.description, candidate: msg.candidate });
          break;
        }
      }
    });
    ws.on('close', () => {
      const self = room && room.peers.get(id);
      if (!self) return;
      room.peers.delete(id);
      if (room.peers.size === 0) {
        room.currentTime = this.time(room);
        room.playing = false;
        room.updatedAt = Date.now();
        if (!this.singleRoom) this.rooms.delete(room.id);
        return;
      }
      if (room.hostId === id) room.hostId = room.peers.keys().next().value;
      this.broadcast(room, { type: 'peer:left', peerId: id, name: self.name, state: this.state(room) });
    });
  }

  close() {
    clearInterval(this.pinger);
    for (const ws of this.wss.clients) ws.close(4001, 'closed');
    this.wss.close();
  }
}

module.exports = { Rooms, randomCode };
