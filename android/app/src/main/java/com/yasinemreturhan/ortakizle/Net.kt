package com.yasinemreturhan.ortakizle

import android.net.Uri
import kotlinx.coroutines.*
import org.json.JSONObject
import java.io.IOException
import java.net.*
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

const val DISCOVERY_PORT = 47811

data class Lan(val address: String, val broadcast: String?, val tailscale: Boolean)
data class NearbyRoom(val id: String, val name: String, val title: String, val address: String, val port: Int, val key: String, val seen: Long)

/** origin doluysa doğrudan açılır; değilse address:port'a yerel yönlendirici ile bağlanılır. */
data class Target(val origin: String?, val address: String, val port: Int, val params: Map<String, String>)

fun isPrivate(ip: String): Boolean {
    val p = ip.split(".").mapNotNull { it.toIntOrNull() }
    if (p.size != 4 || p.any { it !in 0..255 }) return false
    val (a, b) = p
    return a == 10 || (a == 172 && b in 16..31) || (a == 192 && b == 168) || (a == 100 && b in 64..127)
}

fun lanAddresses(): List<Lan> = runCatching {
    NetworkInterface.getNetworkInterfaces().toList()
        .filter { it.isUp && !it.isLoopback && !it.name.startsWith("rmnet") && !it.name.startsWith("ccmni") }
        .flatMap { it.interfaceAddresses }
        .filter { it.address is Inet4Address && isPrivate(it.address.hostAddress!!) }
        .map { Lan(it.address.hostAddress!!, it.broadcast?.hostAddress, it.address.hostAddress!!.startsWith("100.")) }
        .sortedBy { it.tailscale }
}.getOrDefault(emptyList())

class Beacon(private val info: () -> JSONObject) {
    private val socket = DatagramSocket().apply { broadcast = true }
    init {
        thread(isDaemon = true, name = "beacon") {
            while (!socket.isClosed) {
                val data = info().put("app", "ortakizle").toString().toByteArray()
                for (t in setOf("255.255.255.255") + lanAddresses().filter { !it.tailscale }.mapNotNull { it.broadcast }) {
                    runCatching { socket.send(DatagramPacket(data, data.size, InetAddress.getByName(t), DISCOVERY_PORT)) }
                }
                Thread.sleep(2000)
            }
        }
    }
    fun close() = socket.close()
}

class Discovery {
    private val found = ConcurrentHashMap<String, NearbyRoom>()
    private var socket: DatagramSocket? = null
    init {
        thread(isDaemon = true, name = "discovery") {
            try {
                val s = DatagramSocket(null).apply { reuseAddress = true; broadcast = true; bind(InetSocketAddress(DISCOVERY_PORT)) }
                socket = s
                val buf = ByteArray(2048)
                while (true) {
                    val p = DatagramPacket(buf, buf.size)
                    s.receive(p)
                    runCatching {
                        val m = JSONObject(String(p.data, 0, p.length))
                        if (m.getString("app") != "ortakizle") return@runCatching
                        val id = m.getString("id")
                        found[id] = NearbyRoom(id, m.optString("name", "Oda").take(40), m.optString("title").take(120),
                            p.address.hostAddress!!, m.getInt("port"), m.optString("key"), System.currentTimeMillis())
                    }
                }
            } catch (_: IOException) {}
        }
    }
    fun list(except: String?): List<NearbyRoom> {
        val now = System.currentTimeMillis()
        found.values.removeAll { now - it.seen > 7000 }
        return found.values.filter { it.id != except }
    }
    fun close() { socket?.close() }
}

/** Kamera izni yalnızca güvenli adreslerde verildiği için aynı ağdaki odaya localhost üzerinden bağlanılır. */
class Forwarder(private val host: String, private val remotePort: Int) {
    private val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    val port get() = server.localPort
    init {
        thread(isDaemon = true, name = "forwarder") {
            while (!server.isClosed) {
                val local = runCatching { server.accept() }.getOrNull() ?: break
                thread(isDaemon = true) {
                    val remote = Socket()
                    try {
                        remote.connect(InetSocketAddress(host, remotePort), 8000)
                        local.tcpNoDelay = true
                        remote.tcpNoDelay = true
                        val up = thread(isDaemon = true) { pump(local, remote) }
                        pump(remote, local)
                        up.join()
                    } catch (_: IOException) {} finally {
                        runCatching { local.close() }
                        runCatching { remote.close() }
                    }
                }
            }
        }
    }
    private fun pump(a: Socket, b: Socket) {
        try { a.getInputStream().copyTo(b.getOutputStream(), 64 * 1024) } catch (_: IOException) {}
        runCatching { a.close() }
        runCatching { b.close() }
    }
    fun close() { runCatching { server.close() } }
}

fun httpGet(url: String, timeout: Int): String {
    val c = URL(url).openConnection() as HttpURLConnection
    // Süre adres başınadır: IPv6 çalışmıyorsa hızla IPv4 denenir.
    c.connectTimeout = minOf(timeout, 2500)
    c.readTimeout = timeout
    c.instanceFollowRedirects = false
    try {
        if (c.responseCode != 200) throw IOException("HTTP ${c.responseCode}")
        return c.inputStream.use { it.readNBytesCompat(200_000) }.toString(Charsets.UTF_8)
    } finally { c.disconnect() }
}

private fun java.io.InputStream.readNBytesCompat(max: Int): ByteArray {
    val out = java.io.ByteArrayOutputStream()
    val buf = ByteArray(8192)
    while (out.size() < max) {
        val n = read(buf)
        if (n < 0) break
        out.write(buf, 0, n)
    }
    return out.toByteArray()
}

private fun status(origin: String, key: String, timeout: Int): JSONObject {
    val s = JSONObject(httpGet("$origin/api/status?k=${Uri.encode(key)}", timeout))
    if (s.optString("app") != "ortakizle") throw IOException("başka sunucu")
    return s
}

fun parseInvite(input: String): Uri {
    var s = input.trim()
    Regex("(?:ortakizle|https?)://\\S+", RegexOption.IGNORE_CASE).find(s)?.let { s = it.value }
    if (s.startsWith("ortakizle://", true)) s = Uri.parse(s).getQueryParameter("u").orEmpty()
    if (s.isNotEmpty() && !Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(s)) {
        s = (if (Regex("^\\d+(\\.\\d+){3}(:\\d+)?([/?]|$)").containsMatchIn(s)) "http://" else "https://") + s
    }
    val u = Uri.parse(s)
    if (u.host.isNullOrEmpty() || !u.host!!.contains('.')) throw IllegalArgumentException("Bu bir davet linki değil.")
    return u
}

suspend fun resolveInvite(input: String): Target = withContext(Dispatchers.IO) {
    val u = parseInvite(input)
    val key = u.getQueryParameter("k").orEmpty()
    val origin = "${u.scheme!!.lowercase()}://${u.encodedAuthority}"
    var found: JSONObject? = null
    for (i in 0..2) {
        found = runCatching { status(origin, key, 10000) }.onFailure { android.util.Log.w("Net", "davet: $it") }.getOrNull()
        if (found != null) break
        delay(2000)
    }
    val st = found ?: throw IOException("Odaya ulaşılamadı. Oda kapanmış olabilir; yeni link iste.")
    val params = buildMap {
        if (key.isNotEmpty()) put("k", key)
        u.getQueryParameter("oda")?.let { put("oda", it) }
    }
    val lan = st.optJSONArray("lan")
    val candidates = (0 until (lan?.length() ?: 0)).map { lan!!.getJSONObject(it) }
        .map { it.getString("address") to it.getInt("port") }.filter { isPrivate(it.first) && it.second in 1..65535 }
    val local = candidates.map { (a, p) ->
        async { runCatching { status("http://$a:$p", key, 1500).getString("id") == st.getString("id") }.getOrDefault(false) to (a to p) }
    }.awaitAll().firstOrNull { it.first }?.second
    when {
        local != null -> Target(null, local.first, local.second, params)
        u.scheme.equals("http", true) -> Target(null, u.host!!, if (u.port > 0) u.port else 80, params)
        else -> Target(origin, "", 0, params)
    }
}
