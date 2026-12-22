package com.yasinemreturhan.ortakizle

import android.content.Context
import android.net.Uri
import android.util.Log
import kotlinx.coroutines.*
import org.json.JSONObject
import java.io.File

class Tunnel(private val context: Context, private val scope: CoroutineScope, private val port: Int) {
    @Volatile var state = "off"; private set
    @Volatile var url: String? = null; private set
    @Volatile var limited = false; private set
    private var process: Process? = null
    private var job: Job? = null

    fun start() {
        stop()
        state = "starting"
        job = scope.launch(Dispatchers.IO) {
            for (attempt in 1..7) {
                try { run() } catch (e: CancellationException) { throw e } catch (e: Exception) { Log.w("Tunnel", "cloudflared", e) }
                url = null
                state = "error"
                delay(if (limited) 60_000L else 3000L * attempt)
                if (attempt < 7) state = "starting"
            }
        }
    }

    private suspend fun run() = coroutineScope {
        val bin = File(context.applicationInfo.nativeLibraryDir, "libcloudflared.so").path
        val p = ProcessBuilder(bin, "tunnel", "--no-autoupdate", "--config", "/dev/null", "--url", "http://127.0.0.1:$port")
            .redirectErrorStream(true)
            .apply { environment()["HOME"] = context.filesDir.path; environment()["TMPDIR"] = context.cacheDir.path }
            .start()
        process = p
        val closer = coroutineContext.job.invokeOnCompletion { p.destroy() }
        var found: String? = null
        limited = false
        var check: Job? = null
        try {
            p.inputStream.bufferedReader().use { r ->
                while (isActive) {
                    val line = r.readLine() ?: break
                    if (BuildConfig.DEBUG) Log.d("Tunnel", line)
                    if (line.contains("status 429")) limited = true
                    Regex("https://(?!api\\.)[a-z0-9-]+\\.trycloudflare\\.com").find(line)?.let { found = it.value }
                    val u = found
                    if (u != null && check == null && line.contains("Registered tunnel connection")) {
                        check = launch { waitForDns(Uri.parse(u).host!!); url = u; state = "ready" }
                    }
                }
            }
        } finally {
            check?.cancel()
            closer.dispose()
            p.destroy()
        }
    }

    /** Yeni adres DNS'te birkaç saniye sonra görünür; erken sorgu "yok" cevabını önbelleğe aldırır. */
    private suspend fun waitForDns(host: String) {
        delay(6000)
        repeat(12) {
            val ok = runCatching { JSONObject(httpGet("https://dns.google/resolve?name=$host&type=A", 4000)).has("Answer") }.getOrDefault(false)
            if (ok) return
            delay(1500)
        }
    }

    fun stop() {
        job?.cancel()
        process?.destroy()
        process = null
        url = null
        state = "off"
    }
}
