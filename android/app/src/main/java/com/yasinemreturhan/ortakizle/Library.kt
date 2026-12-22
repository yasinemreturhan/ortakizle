package com.yasinemreturhan.ortakizle

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Log
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

private val DIRECT_EXTS = setOf("mp4", "m4v", "webm")
private val DIRECT_VIDEO = setOf("h264", "vp8", "vp9", "av1")
private val COPY_VIDEO = setOf("h264", "hevc", "vp9", "av1")
private val SAFE_AUDIO = setOf("aac", "mp3", "opus", "vorbis", "flac")
private val TEXT_SUBS = setOf("subrip", "srt", "ass", "ssa", "webvtt", "mov_text", "text")
private val LANGS = mapOf(
    "tur" to "Türkçe", "eng" to "İngilizce", "jpn" to "Japonca", "ger" to "Almanca", "deu" to "Almanca", "fre" to "Fransızca",
    "fra" to "Fransızca", "spa" to "İspanyolca", "ita" to "İtalyanca", "rus" to "Rusça", "ara" to "Arapça", "kor" to "Korece", "ind" to "Endonezce",
)

fun sha(s: String) = MessageDigest.getInstance("SHA-1").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }.take(16)

data class Film(val id: String, val uri: String, val name: String, val size: Long) {
    val ext get() = name.substringAfterLast('.', "").lowercase()
    val title get() = name.substringBeforeLast('.').replace(Regex("[._]+"), " ").trim()
}
data class Track(val index: Int, val codec: String, val label: String, val lang: String)
data class Info(val duration: Double, val video: Track?, val audio: List<Track>, val subs: List<Track>)
data class Plan(val film: Film, val info: Info, val audio: Track?, val direct: Boolean, val out: File)

/** Telefondan seçilen filmler. Dosyalar kopyalanmaz; yalnızca okuma izni saklanır. */
class Films(private val context: Context) {
    private val store = File(context.filesDir, "filmler.json")
    @Volatile var list: List<Film> = runCatching {
        JSONArray(store.readText()).let { a -> (0 until a.length()).map { a.getJSONObject(it) } }
            .map { Film(it.getString("id"), it.getString("uri"), it.getString("name"), it.getLong("size")) }
    }.getOrDefault(emptyList()); private set

    private fun save(l: List<Film>) {
        list = l
        store.writeText(JSONArray(l.map { JSONObject().put("id", it.id).put("uri", it.uri).put("name", it.name).put("size", it.size) }).toString())
    }

    @Synchronized fun add(uris: List<Uri>) {
        val fresh = uris.mapNotNull { uri ->
            runCatching {
                context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)!!.use {
                    it.moveToFirst()
                    Film(sha(uri.toString()), uri.toString(), it.getString(0), it.getLong(1))
                }
            }.onFailure { Log.w("Films", "eklenemedi", it) }.getOrNull()
        }
        save((fresh + list).distinctBy { it.id })
    }

    @Synchronized fun remove(id: String) {
        list.find { it.id == id }?.let {
            runCatching { context.contentResolver.releasePersistableUriPermission(Uri.parse(it.uri), Intent.FLAG_GRANT_READ_URI_PERMISSION) }
        }
        save(list.filter { it.id != id })
    }
}

class Library(private val context: Context, private val films: Films, private val scope: CoroutineScope, private val rawUrl: (String) -> String, private val cookie: String) {
    private class Job { @Volatile var state = "working"; @Volatile var progress = 0.0; @Volatile var message = "" }

    private val cache = File(context.externalCacheDir ?: context.cacheDir, "video").apply { mkdirs(); listFiles()?.filter { it.name.endsWith(".part") }?.forEach { it.delete() } }
    private val probes = ConcurrentHashMap<String, Info>()
    private val jobs = ConcurrentHashMap<String, Job>()
    private val running: MutableSet<Process> = ConcurrentHashMap.newKeySet()
    private val thumbs = Mutex()
    private val probing = Mutex()

    fun find(id: String) = films.list.find { it.id == id }
    fun json(f: Film): JSONObject = JSONObject().put("id", f.id).put("source", "file").put("title", f.title).put("subtitle", "").put("thumb", "api/media/${f.id}/thumb")

    private fun tool(name: String, args: List<String>): Process {
        val bin = File(context.applicationInfo.nativeLibraryDir, "lib$name.so").path
        return ProcessBuilder(listOf(bin) + args).start().also { running += it }
    }
    private fun input(f: Film) = listOf("-headers", "Cookie: $cookie\r\n", "-i", rawUrl(f.id))

    private suspend fun output(name: String, args: List<String>): String = withContext(Dispatchers.IO) {
        val p = tool(name, args)
        try {
            val err = async { p.errorStream.bufferedReader().readText() }
            val out = p.inputStream.bufferedReader().readText()
            val message = err.await()
            if (p.waitFor() != 0) throw IllegalStateException(message.takeLast(300))
            out
        } finally { p.destroy(); running -= p }
    }

    suspend fun probe(f: Film): Info = probing.withLock {
        probes[f.id]?.let { return it }
        val data = JSONObject(output("ffprobe", listOf("-v", "error", "-print_format", "json", "-show_format", "-show_streams") + input(f)))
        val streams = data.getJSONArray("streams").let { a -> (0 until a.length()).map { a.getJSONObject(it) } }
        fun tracks(type: String, fallback: String) = streams.filter {
            it.optString("codec_type") == type && it.optJSONObject("disposition")?.optInt("attached_pic") != 1
        }.mapIndexed { i, s ->
            val tags = s.optJSONObject("tags")
            val lang = tags?.optString("language").orEmpty().lowercase()
            val title = tags?.optString("title").orEmpty().trim()
            val known = LANGS[lang]
            val label = if (known != null && title.isNotEmpty() && !title.contains(known, true)) "$known ($title)" else title.ifEmpty { known ?: "$fallback ${i + 1}" }
            Track(s.getInt("index"), s.optString("codec_name").lowercase(), label, lang.ifEmpty { "und" })
        }
        Info(data.optJSONObject("format")?.optDouble("duration", 0.0) ?: 0.0, tracks("video", "Video").firstOrNull(), tracks("audio", "Ses"),
            tracks("subtitle", "Altyazı").filter { it.codec in TEXT_SUBS }).also { probes[f.id] = it }
    }

    suspend fun tracks(f: Film): JSONObject {
        val i = probe(f)
        return JSONObject().put("duration", i.duration)
            .put("audio", JSONArray(i.audio.map { JSONObject().put("index", it.index).put("label", it.label) }))
            .put("subs", JSONArray(i.subs.mapIndexed { n, s -> JSONObject().put("n", n).put("label", s.label).put("lang", s.lang) }))
    }

    suspend fun subtitle(f: Film, n: Int): String? {
        val s = probe(f).subs.getOrNull(n) ?: return null
        return output("ffmpeg", listOf("-v", "error") + input(f) + listOf("-map", "0:${s.index}", "-f", "webvtt", "pipe:1"))
    }

    suspend fun thumb(f: Film): File? = thumbs.withLock {
        val out = File(cache, "${f.id}.jpg")
        if (out.exists()) return out
        withContext(Dispatchers.IO) {
            val r = MediaMetadataRetriever()
            try {
                r.setDataSource(context, Uri.parse(f.uri))
                val ms = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0
                val b = r.getFrameAtTime(minOf(ms / 5, 240_000) * 1000) ?: return@withContext null
                val small = Bitmap.createScaledBitmap(b, 400, maxOf(1, 400 * b.height / b.width), true)
                out.outputStream().use { small.compress(Bitmap.CompressFormat.JPEG, 80, it) }
                out
            } catch (e: Exception) { null } finally { r.release() }
        }
    }

    suspend fun plan(f: Film, wanted: Int?): Plan {
        val i = probe(f)
        val a = i.audio.find { it.index == wanted } ?: i.audio.firstOrNull()
        val direct = f.ext in DIRECT_EXTS && (i.video == null || i.video.codec in DIRECT_VIDEO) && (a == null || (a.codec in SAFE_AUDIO && a == i.audio.first()))
        return Plan(f, i, a, direct, File(cache, "${f.id}-a${a?.index ?: "x"}.mp4"))
    }

    suspend fun prepare(f: Film, wanted: Int?): JSONObject {
        val p = plan(f, wanted)
        if (p.direct || p.out.exists()) return JSONObject().put("state", "ready")
        val job = jobs.getOrPut(p.out.name) { Job().also { j -> scope.launch(Dispatchers.IO) { convert(p, j) } } }
        if (job.state == "error") jobs.remove(p.out.name)
        return JSONObject().put("state", job.state).put("progress", job.progress).put("message", job.message)
    }

    private fun convert(p: Plan, job: Job) {
        fun fail(m: String) { job.message = m; job.state = "error" }
        val video = p.info.video
        if (video != null && video.codec !in COPY_VIDEO) return fail("telefon bu eski video biçimini (${video.codec}) dönüştüremiyor, bilgisayardan aç.")
        cache.listFiles()?.filter { it.name.endsWith(".mp4") }?.sortedBy { it.lastModified() }?.forEach { if (cache.usableSpace < p.film.size * 11 / 10) it.delete() }
        if (cache.usableSpace < p.film.size * 11 / 10) return fail("telefonda yeterli boş yer yok (yaklaşık %.1f GB gerekli).".format(p.film.size * 1.1 / 1e9))
        val tmp = File(p.out.path + ".part")
        val args = mutableListOf("-y", "-v", "error", "-progress", "pipe:1", "-nostats") + input(p.film)
        val map = buildList {
            if (video != null) {
                addAll(listOf("-map", "0:${video.index}", "-c:v", "copy"))
                if (video.codec == "hevc") addAll(listOf("-tag:v", "hvc1"))
            }
            p.audio?.let {
                addAll(listOf("-map", "0:${it.index}"))
                addAll(if (it.codec == "aac") listOf("-c:a", "copy") else listOf("-c:a", "aac", "-ac", "2", "-b:a", "192k"))
            }
            addAll(listOf("-sn", "-dn", "-map_chapters", "-1", "-movflags", "+faststart", "-f", "mp4", tmp.path))
        }
        try {
            val proc = tool("ffmpeg", args + map)
            var tail = ""
            val err = kotlin.concurrent.thread { runCatching { proc.errorStream.bufferedReader().forEachLine { tail = (tail + it + "\n").takeLast(400) } } }
            proc.inputStream.bufferedReader().forEachLine { l ->
                if (l.startsWith("out_time_us=") && p.info.duration > 0) l.substringAfter('=').toDoubleOrNull()?.let { job.progress = (it / 1e6 / p.info.duration).coerceIn(0.0, 0.99) }
            }
            val code = proc.waitFor()
            err.join(1000)
            running -= proc
            if (code == 0 && tmp.renameTo(p.out)) { job.state = "ready"; jobs.remove(p.out.name) } else fail(tail.trim().ifEmpty { "ffmpeg $code" })
        } catch (e: Exception) { fail(e.message ?: "bilinmeyen hata") } finally { tmp.delete() }
    }

    fun close() = running.forEach { it.destroy() }
}
