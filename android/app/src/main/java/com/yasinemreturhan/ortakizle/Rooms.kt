package com.yasinemreturhan.ortakizle

import io.ktor.server.websocket.*
import io.ktor.websocket.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.consumeEach
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

private val SOURCES = setOf("file", "youtube", "twitch", "kick", "vimeo", "url")

/** core/rooms.js ile aynı protokol; telefonda tek oda vardır. */
class Rooms(private val describeFile: (String) -> JSONObject?) {
    private class Peer(val id: String, val owner: Boolean, val name: String, var cam: Boolean, var mic: Boolean) {
        val out = Channel<String>(Channel.UNLIMITED)
    }

    private val lock = Any()
    private val peers = LinkedHashMap<String, Peer>()
    private val roomId = List(6) { "ABCDEFGHJKLMNPQRSTUVWXYZ23456789".random() }.joinToString("")
    private var hostId: String? = null
    private var everyone = true
    private var media: JSONObject? = null
    private var playing = false
    private var time = 0.0
    private var rate = 1.0
    private var updated = System.currentTimeMillis()

    val title: String get() = synchronized(lock) { media?.optString("title").orEmpty() }
    val count: Int get() = synchronized(lock) { peers.size }

    private fun now() = if (playing) time + (System.currentTimeMillis() - updated) / 1000.0 * rate else time

    private fun state() = JSONObject()
        .put("roomId", roomId).put("hostId", hostId).put("allowEveryoneControl", everyone)
        .put("media", media ?: JSONObject.NULL).put("playing", playing).put("currentTime", now()).put("playbackRate", rate)
        .put("peers", JSONArray(peers.values.map {
            JSONObject().put("id", it.id).put("name", it.name).put("camOn", it.cam).put("micOn", it.mic).put("isHost", it.id == hostId)
        }))

    private fun msg(type: String) = JSONObject().put("type", type)
    private fun broadcast(m: JSONObject, except: String? = null) {
        val s = m.toString()
        for (p in peers.values) if (p.id != except) p.out.trySend(s)
    }

    private fun clean(m: JSONObject?): JSONObject? {
        val source = m?.optString("source") ?: return null
        if (source !in SOURCES) return null
        if (source == "file") return describeFile(m.optString("id"))
        val id = m.optString("id").trim().take(2000)
        val ok = if (source == "url") Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(id) else Regex("[A-Za-z0-9_:-]{1,80}").matches(id)
        if (!ok) return null
        return JSONObject().put("source", source).put("id", id).put("title", m.optString("title").trim().take(200).ifEmpty { id })
            .put("subtitle", "").put("live", m.optBoolean("live"))
    }

    suspend fun serve(session: DefaultWebSocketServerSession, owner: Boolean) {
        var peer: Peer? = null
        try {
            session.incoming.consumeEach { frame ->
                if (frame !is Frame.Text) return@consumeEach
                val m = runCatching { JSONObject(frame.readText()) }.getOrNull() ?: return@consumeEach
                val current = peer
                if (current == null) {
                    if (m.optString("type") != "room:join") return@consumeEach
                    val p = Peer(UUID.randomUUID().toString().take(10), owner, m.optString("name").trim().take(32).ifEmpty { "Misafir" }, m.optBoolean("camOn"), m.optBoolean("micOn"))
                    peer = p
                    session.launch { for (s in p.out) session.send(s) }
                    synchronized(lock) {
                        val h = peers[hostId]
                        if (h == null || (owner && !h.owner)) hostId = p.id
                        peers[p.id] = p
                        p.out.trySend(msg("room:joined").put("selfId", p.id).put("state", state()).toString())
                        broadcast(msg("peer:joined").put("peer", JSONObject().put("id", p.id).put("name", p.name)).put("state", state()), p.id)
                    }
                } else synchronized(lock) { handle(current, m) }
            }
        } finally {
            peer?.let { p ->
                p.out.close()
                synchronized(lock) {
                    peers.remove(p.id)
                    if (peers.isEmpty()) {
                        time = now(); playing = false; updated = System.currentTimeMillis()
                    } else {
                        if (hostId == p.id) hostId = peers.keys.first()
                        broadcast(msg("peer:left").put("peerId", p.id).put("name", p.name).put("state", state()))
                    }
                }
            }
        }
    }

    private fun handle(self: Peer, m: JSONObject) {
        val canControl = everyone || self.id == hostId
        when (m.optString("type")) {
            "media:select" -> {
                if (!canControl) return
                media = clean(m.optJSONObject("media")) ?: return
                playing = false; time = 0.0; rate = 1.0; updated = System.currentTimeMillis()
                broadcast(msg("media:selected").put("by", self.name).put("state", state()))
            }
            "playback:update" -> {
                if (!canControl || media == null) return
                if (m.opt("playing") is Boolean) playing = m.getBoolean("playing")
                m.optDouble("currentTime").let { if (it.isFinite()) time = maxOf(0.0, it) }
                m.optDouble("playbackRate").let { if (it in 0.25..4.0) rate = it }
                updated = System.currentTimeMillis()
                broadcast(msg("playback:sync").put("action", m.optString("action", "sync").take(12)).put("by", self.name)
                    .put("playing", playing).put("currentTime", time).put("playbackRate", rate), self.id)
            }
            "playback:request_sync" -> self.out.trySend(msg("playback:sync").put("action", "resync").put("by", "")
                .put("playing", playing).put("currentTime", now()).put("playbackRate", rate).toString())
            "room:settings" -> if (self.id == hostId && m.opt("allowEveryoneControl") is Boolean) {
                everyone = m.getBoolean("allowEveryoneControl")
                broadcast(msg("room:state").put("state", state()))
            }
            "peer:media" -> {
                self.cam = m.optBoolean("camOn"); self.mic = m.optBoolean("micOn")
                broadcast(msg("peer:media").put("peerId", self.id).put("camOn", self.cam).put("micOn", self.mic), self.id)
            }
            "chat:msg" -> m.optString("text").trim().take(500).takeIf { it.isNotEmpty() }?.let {
                broadcast(msg("chat:msg").put("fromId", self.id).put("fromName", self.name).put("text", it))
            }
            "chat:react" -> m.optString("emoji").take(8).takeIf { it.isNotEmpty() }?.let { broadcast(msg("chat:react").put("emoji", it)) }
            "rtc:signal" -> peers[m.optString("to")]?.out?.trySend(msg("rtc:signal").put("from", self.id)
                .put("description", m.opt("description")).put("candidate", m.opt("candidate")).toString())
        }
    }

    suspend fun closeAll(sessions: Collection<DefaultWebSocketServerSession>) {
        for (s in sessions) runCatching { s.close(CloseReason(4001, "closed")) }
    }
}
