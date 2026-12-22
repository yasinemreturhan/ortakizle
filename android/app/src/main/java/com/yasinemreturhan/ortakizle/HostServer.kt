package com.yasinemreturhan.ortakizle

import android.content.Context
import android.net.Uri
import android.util.Base64
import android.util.Log
import io.ktor.http.*
import io.ktor.server.application.*
import io.ktor.server.cio.*
import io.ktor.server.engine.*
import io.ktor.server.request.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import io.ktor.server.websocket.*
import io.ktor.utils.io.*
import io.ktor.websocket.*
import kotlinx.coroutines.*
import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONObject
import java.io.FileInputStream
import java.net.BindException
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlin.time.Duration.Companion.seconds

private fun token(n: Int) = Base64.encodeToString(ByteArray(n).also { SecureRandom().nextBytes(it) }, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
private fun same(a: String?, b: String) = a != null && MessageDigest.isEqual(a.toByteArray(), b.toByteArray())

fun iceServers(turn: String): JSONArray {
    val list = JSONArray().put(JSONObject().put("urls", JSONArray(listOf("stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"))))
    Regex("^(?:turn:)?([^\\s|]+:\\d+)\\|(\\S+)$").find(turn.trim())?.let {
        val (address, secret) = it.destructured
        val user = "${System.currentTimeMillis() / 1000 + 12 * 3600}:ortakizle"
        val mac = Mac.getInstance("HmacSHA1").apply { init(SecretKeySpec(secret.toByteArray(), "HmacSHA1")) }
        list.put(JSONObject().put("urls", JSONArray(listOf("turn:$address?transport=udp", "turn:$address?transport=tcp")))
            .put("username", user).put("credential", Base64.encodeToString(mac.doFinal(user.toByteArray()), Base64.NO_WRAP)))
    }
    return list
}

/** core/server.js ile aynı adresleri sunar. */
class HostServer(private val context: Context, private val scope: CoroutineScope, films: Films, private val name: String, private val turn: String,
                 private val tunnel: () -> Triple<String, String?, Boolean>, private val onAction: (String) -> Unit) {
    val id = token(8)
    val key = token(9)
    val hostToken = token(18)
    var port = 0; private set
    private val films = films
    private val sockets: MutableSet<DefaultWebSocketServerSession> = ConcurrentHashMap.newKeySet()
    private val library = Library(context, films, scope, { "http://127.0.0.1:$port/api/media/$it/raw" }, "oi_h=$hostToken")
    val rooms = Rooms { fid -> library.find(fid)?.let(library::json) }
    private var engine: EmbeddedServer<*, *>? = null
    private val failures = ArrayDeque<Long>()

    @Synchronized private fun checkKey(k: String?): Boolean {
        val now = System.currentTimeMillis()
        while (failures.isNotEmpty() && now - failures.first() > 60000) failures.removeFirst()
        if (failures.size >= 30) return false
        if (same(k, key)) return true
        failures.addLast(now)
        return false
    }

    private fun ApplicationCall.owner() = same(request.cookies["oi_h"], hostToken)
    private fun ApplicationCall.member() = owner() || same(request.cookies["oi_k"], key)
    private fun ApplicationCall.remember(n: String, v: String) = response.headers.append(HttpHeaders.SetCookie, "$n=$v; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800")
    private suspend fun ApplicationCall.json(o: JSONObject, code: HttpStatusCode = HttpStatusCode.OK) {
        response.headers.append(HttpHeaders.CacheControl, "no-store")
        respondText(o.toString(), ContentType.Application.Json, code)
    }
    private suspend fun ApplicationCall.error(text: String, code: HttpStatusCode) = json(JSONObject().put("error", text), code)
    private fun lan() = lanAddresses().map { JSONObject().put("address", it.address).put("port", port).put("tailscale", it.tailscale) }

    fun start(wanted: Int): Int {
        try { launch(wanted) } catch (e: Exception) {
            if (generateSequence<Throwable>(e) { it.cause }.none { it is BindException }) throw e
            launch(0)
        }
        port = runBlocking { engine!!.engine.resolvedConnectors().first().port }
        return port
    }

    private fun launch(p: Int) {
        engine = embeddedServer(CIO, applicationEnvironment(), configure = {
            connectors.add(EngineConnectorBuilder().apply { host = "0.0.0.0"; this.port = p })
            connectionIdleTimeoutSeconds = 120
        }) {
            install(WebSockets) { pingPeriod = 20.seconds; timeout = 40.seconds; maxFrameSize = 256 * 1024 }
            routing {
                webSocket("/ws") {
                    val origin = call.request.headers[HttpHeaders.Origin]?.let { Uri.parse(it).encodedAuthority }
                    if (!call.member() || origin == null || origin != call.request.headers[HttpHeaders.Host]) {
                        return@webSocket close(CloseReason(CloseReason.Codes.VIOLATED_POLICY, "izin yok"))
                    }
                    sockets += this
                    try { rooms.serve(this, call.owner()) } finally { sockets -= this }
                }
                get("/api/{path...}") { guarded { api(call) } }
                post("/api/{path...}") { guarded { post(call) } }
                get("/{path...}") { guarded { page(call) } }
            }
        }.also { it.start(wait = false) }
    }

    private suspend fun RoutingContext.guarded(block: suspend () -> Unit) {
        try { block() } catch (e: CancellationException) { throw e } catch (e: Exception) {
            if (call.response.isCommitted) throw e
            Log.w("HostServer", call.request.path(), e)
            if (!call.response.isCommitted) call.error("Sunucu hatası", HttpStatusCode.InternalServerError)
        }
    }

    private suspend fun page(call: ApplicationCall) {
        val path = call.request.path()
        if (path == "/") {
            val q = call.request.queryParameters
            q["k"]?.let { if (checkKey(it)) call.remember("oi_k", it) }
            q["h"]?.let { h ->
                if (same(h, hostToken)) call.remember("oi_h", h)
                val rest = q.entries().filter { it.key != "h" }.joinToString("&") { "${it.key}=${Uri.encode(it.value.first())}" }
                return call.respondRedirect("/?$rest")
            }
        }
        val file = if (path == "/") "index.html" else path.drop(1)
        val type = when (file.substringAfterLast('.')) {
            "html" -> ContentType.Text.Html; "js" -> ContentType.Text.JavaScript; "css" -> ContentType.Text.CSS; "png" -> ContentType.Image.PNG; else -> null
        }
        val bytes = if (type == null || ".." in file) null else runCatching { context.assets.open("web/$file").use { it.readBytes() } }.getOrNull()
        if (bytes == null) return call.respondText("Bulunamadı", status = HttpStatusCode.NotFound)
        call.response.headers.append(HttpHeaders.CacheControl, "no-cache")
        call.response.headers.append("Referrer-Policy", "strict-origin-when-cross-origin")
        call.respondBytes(bytes, if (type!!.contentType == "image") type else type.withCharset(Charsets.UTF_8))
    }

    private suspend fun post(call: ApplicationCall) {
        val body = JSONObject(call.receiveText().take(10000).ifEmpty { "{}" })
        when (call.request.path()) {
            "/api/login" -> if (checkKey(body.optString("key"))) { call.remember("oi_k", key); call.json(JSONObject().put("ok", true)) } else call.error("Şifre yanlış.", HttpStatusCode.Forbidden)
            "/api/host" -> {
                if (!call.owner()) return call.error("Yalnızca oda sahibi yapabilir.", HttpStatusCode.Forbidden)
                onAction(body.optString("action"))
                call.json(JSONObject().put("ok", true))
            }
            else -> call.error("Bulunamadı", HttpStatusCode.NotFound)
        }
    }

    private suspend fun api(call: ApplicationCall) {
        val path = call.request.path()
        if (path == "/api/status") {
            val k = call.request.queryParameters["k"]
            val member = call.member() || (!k.isNullOrEmpty() && checkKey(k))
            return call.json(JSONObject().put("app", "ortakizle").put("version", BuildConfig.VERSION_NAME).put("id", id).put("name", name)
                .put("member", member).put("single", true).apply { if (member) put("lan", JSONArray(lan())) })
        }
        if (!call.member()) return call.error("Bu odaya girmek için davet linki gerekiyor.", HttpStatusCode.Unauthorized)
        when (path) {
            "/api/session" -> return call.json(JSONObject().put("owner", call.owner()).put("single", true)
                .put("actions", JSONArray(if (call.owner()) listOf("add-files", "share") else emptyList<String>())))
            "/api/ice" -> return call.json(JSONObject().put("iceServers", iceServers(turn)))
            "/api/media" -> return call.json(JSONObject().put("items", JSONArray(films.list.map(library::json))))
            "/api/invite" -> {
                val (state, url, limited) = tunnel()
                val q = "/?k=${Uri.encode(key)}"
                return call.json(JSONObject().put("state", state).put("limited", limited).put("url", url?.plus(q) ?: JSONObject.NULL).put("lan", JSONArray(lan().map {
                    JSONObject().put("url", "http://${it.getString("address")}:$port$q").put("tailscale", it.getBoolean("tailscale"))
                })))
            }
        }
        val m = Regex("^/api/media/([a-f0-9]{16})/(thumb|tracks|prepare|stream|raw|sub)(?:/(\\d+))?$").find(path) ?: return call.error("Bulunamadı", HttpStatusCode.NotFound)
        val (fid, what, n) = m.destructured
        val film = library.find(fid) ?: return call.error("Dosya bulunamadı", HttpStatusCode.NotFound)
        val audio = call.request.queryParameters["audio"]?.toIntOrNull()
        when (what) {
            "tracks" -> call.json(library.tracks(film))
            "prepare" -> call.json(library.prepare(film, audio))
            "thumb" -> library.thumb(film)?.let { call.respondBytes(it.readBytes(), ContentType.Image.JPEG) } ?: call.error("yok", HttpStatusCode.NotFound)
            "sub" -> library.subtitle(film, n.toIntOrNull() ?: 0)?.let { call.respondText(it, ContentType.parse("text/vtt; charset=utf-8")) } ?: call.error("yok", HttpStatusCode.NotFound)
            "raw" -> if (call.owner()) stream(call, film.uri, ContentType.Application.OctetStream) else call.error("izin yok", HttpStatusCode.Forbidden)
            "stream" -> {
                val p = library.plan(film, audio)
                when {
                    p.direct -> stream(call, film.uri, if (film.ext == "webm") ContentType("video", "webm") else ContentType.Video.MP4)
                    p.out.exists() -> stream(call, Uri.fromFile(p.out).toString(), ContentType.Video.MP4)
                    else -> call.error("Hazır değil", HttpStatusCode.NotFound)
                }
            }
        }
    }

    private suspend fun stream(call: ApplicationCall, uri: String, type: ContentType) = withContext(Dispatchers.IO) {
        val pfd = context.contentResolver.openFileDescriptor(Uri.parse(uri), "r") ?: throw IllegalStateException("dosya açılamadı")
        pfd.use {
            val size = pfd.statSize
            var start = 0L
            var end = size - 1
            val range = call.request.headers[HttpHeaders.Range]?.let { Regex("^bytes=(\\d*)-(\\d*)$").find(it) }
            if (range != null) {
                val (a, b) = range.destructured
                if (a.isNotEmpty()) { start = a.toLong(); if (b.isNotEmpty()) end = minOf(end, b.toLong()) } else if (b.isNotEmpty()) start = maxOf(0, size - b.toLong())
                if (start > end) {
                    call.response.headers.append(HttpHeaders.ContentRange, "bytes */$size")
                    return@withContext call.respond(HttpStatusCode.RequestedRangeNotSatisfiable)
                }
                call.response.headers.append(HttpHeaders.ContentRange, "bytes $start-$end/$size")
            }
            call.response.headers.append(HttpHeaders.AcceptRanges, "bytes")
            call.response.headers.append(HttpHeaders.CacheControl, "private, no-store")
            call.respondBytesWriter(type, if (range != null) HttpStatusCode.PartialContent else HttpStatusCode.OK, end - start + 1) {
                val ch = FileInputStream(pfd.fileDescriptor).channel
                val buf = ByteBuffer.allocate(128 * 1024)
                var pos = start
                while (pos <= end) {
                    buf.clear()
                    buf.limit(minOf(buf.capacity().toLong(), end - pos + 1).toInt())
                    val n = ch.read(buf, pos)
                    if (n <= 0) break
                    writeFully(buf.array(), 0, n)
                    flush()
                    pos += n
                }
            }
        }
    }

    fun stop() {
        library.close()
        runBlocking { withTimeoutOrNull(500) { rooms.closeAll(sockets.toList()) } }
        engine?.stop(100, 500)
    }
}
