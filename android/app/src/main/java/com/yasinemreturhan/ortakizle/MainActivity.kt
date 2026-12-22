package com.yasinemreturhan.ortakizle

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.webkit.*
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

private const val HOME_ORIGIN = "https://appassets.androidplatform.net"
private const val HOME = "$HOME_ORIGIN/home/index.html"

class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var root: FrameLayout
    private lateinit var settings: Settings
    private var discovery: Discovery? = null
    private var multicast: WifiManager.MulticastLock? = null
    private var forwarder: Forwarder? = null
    private var roomOrigin: String? = null
    private var pending: String? = null
    private var fullView: View? = null
    private var fullCallback: WebChromeClient.CustomViewCallback? = null
    private var permissionAnswer: CompletableDeferred<Unit>? = null
    private var fileAnswer: ValueCallback<Array<Uri>>? = null

    private val askPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { permissionAnswer?.complete(Unit) }
    private val pickSubtitle = registerForActivityResult(ActivityResultContracts.OpenDocument()) { fileAnswer?.onReceiveValue(it?.let { u -> arrayOf(u) }); fileAnswer = null }
    private val pickFilms = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty()) return@registerForActivityResult
        HostService.current?.films?.add(uris)
        web.evaluateJavascript("window.ortakizleFilesAdded && window.ortakizleFilesAdded()", null)
    }

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        settings = Settings(this)
        root = FrameLayout(this).apply { setBackgroundColor(0xFF0B0E14.toInt()) }
        web = WebView(this)
        root.addView(web, FrameLayout.LayoutParams(-1, -1))
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val i = if (fullView != null) androidx.core.graphics.Insets.NONE
                else insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            root.setPadding(i.left, i.top, i.right, i.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setupWeb()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = when {
                fullView != null -> web.evaluateJavascript("document.exitFullscreen()", null)
                roomOrigin != null -> confirmLeave()
                else -> finish()
            }
        })
        takeLink(intent)
        val running = HostService.current
        if (running != null) lifecycleScope.launch { enterHost(running) } else web.loadUrl(HOME)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        takeLink(intent)
        val link = pending ?: return
        if (roomOrigin == null) { pending = null; web.evaluateJavascript("window.ortakPending(${JSONObject.quote(link)})", null) } else goHome()
    }

    private fun takeLink(i: Intent?) {
        pending = when (i?.action) {
            Intent.ACTION_VIEW -> i.dataString
            Intent.ACTION_SEND -> i.getStringExtra(Intent.EXTRA_TEXT)
            else -> null
        } ?: pending
    }

    override fun onStart() {
        super.onStart()
        multicast = (applicationContext.getSystemService(WIFI_SERVICE) as WifiManager).createMulticastLock("ortakizle").apply { acquire() }
        discovery = Discovery()
    }

    override fun onStop() {
        discovery?.close()
        discovery = null
        multicast?.release()
        super.onStop()
    }

    override fun onDestroy() {
        HostService.current?.onAction = null
        forwarder?.close()
        web.destroy()
        super.onDestroy()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWeb() {
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        web.setBackgroundColor(0xFF0B0E14.toInt())
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            userAgentString = "$userAgentString OrtakIzleApp/${BuildConfig.VERSION_NAME}"
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true)
        WebViewCompat.addWebMessageListener(web, "ortakNative", setOf(HOME_ORIGIN)) { _, message, _, isMain, reply ->
            if (!isMain) return@addWebMessageListener
            val m = JSONObject(message.data!!)
            lifecycleScope.launch {
                val answer = JSONObject().put("id", m.getInt("id"))
                try { answer.put("result", command(m.getString("cmd"), m.getJSONObject("args")) ?: JSONObject.NULL) } catch (e: Exception) { answer.put("error", e.message ?: "Bir sorun oluştu.") }
                reply.postMessage(answer.toString())
            }
        }
        val assets = WebViewAssetLoader.Builder().addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this)).build()
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest) = assets.shouldInterceptRequest(r.url)
            override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
                val u = r.url
                val http = u.scheme == "http" || u.scheme == "https"
                if (!r.isForMainFrame) return !http
                if (u.scheme == "ortakizle" && u.host == "ev") { goHome(); return true }
                if ("${u.scheme}://${u.encodedAuthority}" == roomOrigin) return false
                if (http && r.hasGesture()) runCatching { startActivity(Intent(Intent.ACTION_VIEW, u)) }
                return true
            }
            override fun onRenderProcessGone(v: WebView, d: RenderProcessGoneDetail): Boolean { recreate(); return true }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun getDefaultVideoPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
            override fun onPermissionRequest(request: PermissionRequest) {
                if (request.origin.toString().trimEnd('/') != roomOrigin) return request.deny()
                val wanted = request.resources.mapNotNull {
                    when (it) {
                        PermissionRequest.RESOURCE_VIDEO_CAPTURE -> it to Manifest.permission.CAMERA
                        PermissionRequest.RESOURCE_AUDIO_CAPTURE -> it to Manifest.permission.RECORD_AUDIO
                        else -> null
                    }
                }
                lifecycleScope.launch {
                    ensure(wanted.map { it.second })
                    val ok = wanted.filter { has(it.second) }.map { it.first }
                    if (ok.isEmpty()) request.deny() else request.grant(ok.toTypedArray())
                }
            }
            override fun onShowFileChooser(v: WebView, cb: ValueCallback<Array<Uri>>, p: FileChooserParams): Boolean {
                fileAnswer?.onReceiveValue(null)
                fileAnswer = cb
                pickSubtitle.launch(arrayOf("*/*"))
                return true
            }
            override fun onShowCustomView(view: View, cb: CustomViewCallback) {
                fullView?.let { return cb.onCustomViewHidden() }
                fullView = view
                fullCallback = cb
                root.setPadding(0, 0, 0, 0)
                root.addView(view, FrameLayout.LayoutParams(-1, -1))
                requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                WindowInsetsControllerCompat(window, root).apply {
                    systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    hide(WindowInsetsCompat.Type.systemBars())
                }
            }
            override fun onHideCustomView() {
                root.removeView(fullView ?: return)
                fullView = null
                fullCallback?.onCustomViewHidden()
                requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                WindowInsetsControllerCompat(window, root).show(WindowInsetsCompat.Type.systemBars())
                ViewCompat.requestApplyInsets(root)
            }
        }
    }

    private fun has(p: String) = checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED
    private suspend fun ensure(list: List<String>) {
        val missing = list.filterNot(::has)
        if (missing.isEmpty()) return
        permissionAnswer?.await()
        val answer = CompletableDeferred<Unit>()
        permissionAnswer = answer
        askPermissions.launch(missing.toTypedArray())
        answer.await()
        permissionAnswer = null
    }

    private fun saveMe(a: JSONObject) {
        settings.name = a.optString("name").trim().take(28)
        settings.cam = a.optBoolean("cam")
        settings.mic = a.optBoolean("mic")
    }

    private suspend fun command(cmd: String, a: JSONObject): Any? = when (cmd) {
        "state" -> {
            val link = pending
            pending = null
            JSONObject().put("settings", settings.json()).put("version", BuildConfig.VERSION_NAME).put("pending", link ?: JSONObject.NULL).put("platform", "android")
        }
        "save" -> {
            val turn = a.optString("turn")
            require(turn.isEmpty() || Regex("^(turn:)?[^\\s|]+:\\d+\\|\\S+$").matches(turn)) { "Kamera rölesi sunucu:port|anahtar biçiminde olmalı." }
            saveMe(a)
            settings.lanOpen = a.optBoolean("lanOpen")
            settings.useTunnel = a.optBoolean("useTunnel")
            settings.turn = turn
            null
        }
        "nearby" -> JSONArray(discovery?.list(HostService.current?.server?.id).orEmpty().map { JSONObject().put("id", it.id).put("name", it.name).put("title", it.title) })
        "host" -> {
            saveMe(a)
            if (Build.VERSION.SDK_INT >= 33) ensure(listOf(Manifest.permission.POST_NOTIFICATIONS))
            HostService.start(this)
            enterHost(HostService.ready.await())
            null
        }
        "join" -> { saveMe(a); joinTarget(resolveInvite(a.optString("link"))); null }
        "joinNearby" -> {
            saveMe(a)
            val r = discovery?.list(null)?.find { it.id == a.optString("id") } ?: throw IllegalStateException("Bu oda artık açık değil.")
            joinTarget(Target(null, r.address, r.port, mapOf("k" to r.key)))
            null
        }
        else -> throw IllegalArgumentException("Bilinmeyen komut")
    }

    private fun enterHost(service: HostService) {
        service.onAction = { runOnUiThread { hostAction(it) } }
        enter("http://localhost:${service.server.port}", mapOf("h" to service.server.hostToken, "k" to service.server.key))
    }

    private fun hostAction(action: String) {
        when (action) {
            "add-files" -> pickFilms.launch(arrayOf("video/*", "application/x-matroska"))
            "share" -> HostService.current?.inviteUrl?.let {
                startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "Birlikte izleyelim: $it"), "Davet linkini gönder"))
            }
            "closed" -> if (roomOrigin != null && forwarder == null) goHome()
        }
    }

    private fun joinTarget(t: Target) {
        if (t.origin != null) return enter(t.origin, t.params)
        val f = Forwarder(t.address, t.port)
        forwarder?.close()
        forwarder = f
        enter("http://localhost:${f.port}", t.params)
    }

    private fun enter(origin: String, params: Map<String, String>) {
        roomOrigin = origin
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val all = params + mapOf("ad" to settings.name, "kamera" to if (settings.cam) "1" else "0", "mikrofon" to if (settings.mic) "1" else "0", "gir" to "1")
        CookieManager.getInstance().removeAllCookies {
            web.loadUrl("$origin/?" + all.entries.joinToString("&") { "${it.key}=${Uri.encode(it.value)}" })
        }
    }

    private fun confirmLeave() {
        AlertDialog.Builder(this).setMessage(if (HostService.current != null) "Odadan çıkarsan oda herkes için kapanır." else "Odadan çıkılsın mı?")
            .setPositiveButton("Çık") { _, _ -> goHome() }.setNegativeButton("Kal", null).show()
    }

    private fun goHome() {
        roomOrigin = null
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        HostService.current?.onAction = null
        HostService.stop(this)
        forwarder?.close()
        forwarder = null
        web.loadUrl(HOME)
        web.clearHistory()
    }
}
