package com.yasinemreturhan.ortakizle

import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import kotlinx.coroutines.*
import org.json.JSONObject

/** Oda açıkken sunucuyu ve tüneli, uygulama arka plandayken de ayakta tutar. */
class HostService : Service() {
    companion object {
        @Volatile var current: HostService? = null
        @Volatile var ready = CompletableDeferred<HostService>()
        const val STOP = "stop"
        fun start(c: Context) { ready = CompletableDeferred(); c.startForegroundService(Intent(c, HostService::class.java)) }
        fun stop(c: Context) { c.stopService(Intent(c, HostService::class.java)) }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    lateinit var server: HostServer; private set
    private var tunnel: Tunnel? = null
    private var beacon: Beacon? = null
    private var wake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null
    var onAction: ((String) -> Unit)? = null

    val inviteUrl: String? get() = tunnel?.url?.let { "$it/?k=${server.key}" }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) { stopSelf(); return START_NOT_STICKY }
        foreground()
        if (current == null) scope.launch {
            try { open(); current = this@HostService; ready.complete(this@HostService) } catch (e: Exception) { ready.completeExceptionally(e); stopSelf() }
        }
        return START_NOT_STICKY
    }

    private fun foreground() {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("oda", "Açık oda", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, HostService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
        val n = Notification.Builder(this, "oda").setSmallIcon(R.drawable.ic_note).setContentTitle("Odan açık")
            .setContentText("Filmler bu telefondan yayınlanıyor").setOngoing(true).setContentIntent(open)
            .addAction(Notification.Action.Builder(null, "Odayı kapat", stop).build()).build()
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE) else startForeground(1, n)
    }

    private fun open() {
        val s = Settings(this)
        val films = Films(this).also { this.films = it }
        server = HostServer(this, scope, films, s.name, s.turn,
            tunnel = { tunnel?.let { Triple(it.state, it.url, it.limited) } ?: Triple("off", null, false) },
            onAction = { a ->
                if (a == "retry-tunnel") tunnel?.start()
                else if (a.startsWith("remove:")) films.remove(a.substringAfter(':'))
                else onAction?.invoke(a)
            })
        val port = server.start(3080)
        if (s.useTunnel) tunnel = Tunnel(this, scope, port).also { it.start() }
        if (s.lanOpen) beacon = Beacon { JSONObject().put("id", server.id).put("name", s.name).put("port", port).put("key", server.key).put("title", server.rooms.title) }
        wake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ortakizle:oda").apply { acquire(12 * 3600_000L) }
        @Suppress("DEPRECATION")
        wifi = (applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "ortakizle").apply { acquire() }
    }

    lateinit var films: Films; private set

    override fun onDestroy() {
        current = null
        tunnel?.stop()
        beacon?.close()
        val s = if (::server.isInitialized) server else null
        Thread { s?.stop(); scope.cancel() }.start()
        wake?.let { if (it.isHeld) it.release() }
        wifi?.let { if (it.isHeld) it.release() }
        onAction?.invoke("closed")
        super.onDestroy()
    }

    override fun onTaskRemoved(rootIntent: Intent?) = stopSelf()
}

class Settings(context: Context) {
    private val p = context.getSharedPreferences("ayarlar", Context.MODE_PRIVATE)
    var name: String get() = p.getString("name", "")!!; set(v) = p.edit().putString("name", v).apply()
    var cam: Boolean get() = p.getBoolean("cam", true); set(v) = p.edit().putBoolean("cam", v).apply()
    var mic: Boolean get() = p.getBoolean("mic", true); set(v) = p.edit().putBoolean("mic", v).apply()
    var lanOpen: Boolean get() = p.getBoolean("lanOpen", true); set(v) = p.edit().putBoolean("lanOpen", v).apply()
    var useTunnel: Boolean get() = p.getBoolean("useTunnel", true); set(v) = p.edit().putBoolean("useTunnel", v).apply()
    var turn: String get() = p.getString("turn", "")!!; set(v) = p.edit().putString("turn", v).apply()
    fun json(): JSONObject = JSONObject().put("name", name).put("cam", cam).put("mic", mic).put("lanOpen", lanOpen).put("useTunnel", useTunnel).put("fixedUrl", "").put("turn", turn)
}
