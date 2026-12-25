package com.navi.assistant

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.os.Process
import com.navi.assistant.automation.AutomationEngine
import com.navi.assistant.bridge.BridgeHub
import com.navi.assistant.chat.ChatCallbacks
import com.navi.assistant.chat.ChatEngine
import com.navi.assistant.data.AndroidKeyStoreCipher
import com.navi.assistant.data.Catalog
import com.navi.assistant.data.ConfigStore
import com.navi.assistant.media.AttachmentHandler
import com.navi.assistant.ocr.OcrEngine
import com.navi.assistant.overlay.FloatingBallService
import com.navi.assistant.screen.ScreenCaptureCoordinator
import com.navi.assistant.screen.ScreenCaptureService
import com.navi.assistant.util.str
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 应用级容器（对应交接报告的 NaviHost）：持有唯一一份配置存储、附件处理器、OCR、读屏协调器、无障碍自动化与聊天引擎。
 * MainActivity / SettingsActivity 各自只是 WebView 外壳，通过 BridgeHub 共享同一份引擎并广播事件。
 */
class NaviApp : Application(), ChatCallbacks {

    lateinit var catalog: Catalog
    lateinit var store: ConfigStore
    lateinit var ocr: OcrEngine
    lateinit var attachments: AttachmentHandler
    lateinit var automation: AutomationEngine
    lateinit var screen: ScreenCaptureCoordinator
    lateinit var chat: ChatEngine
    lateinit var hub: BridgeHub

    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val naviDir: File by lazy { File(filesDir, "navi") }
    val inForeground = AtomicBoolean(false)

    @Volatile
    private var activityRef: WeakReference<Activity>? = null

    val currentActivity: Activity?
        get() {
            val a = activityRef?.get() ?: return null
            return if (a.isFinishing) null else a
        }

    override fun onCreate() {
        super.onCreate()
        instance = this
        NaviNotifications.ensureChannels(this)
        val catalogText = assets.open("generated/catalog.json").bufferedReader(Charsets.UTF_8).use { it.readText() }
        catalog = Catalog(JSONObject(catalogText))
        store = ConfigStore(naviDir, AndroidKeyStoreCipher(), catalog).apply { init() }
        ocr = OcrEngine()
        attachments = AttachmentHandler(naviDir, ocr).apply { init() }
        automation = AutomationEngine(applicationContext, packageName)
        screen = ScreenCaptureCoordinator(this)
        hub = BridgeHub()
        chat = ChatEngine(store, catalog, attachments, automation, screen, this)
    }

    fun attachActivity(activity: Activity) {
        activityRef = WeakReference(activity)
        inForeground.set(true)
        NaviNotifications.cancelBackground(this)
    }

    fun detachActivity(activity: Activity) {
        if (activityRef?.get() === activity) {
            activityRef = null
            inForeground.set(false)
        }
    }

    fun foregroundAppInfo(): Triple<String, String, String> = automation.foregroundAppInfo()

    /* ----------------------------- ChatCallbacks ----------------------------- */

    override fun onConversationChanged(messages: JSONArray) {
        hub.emit("conversation:changed", messages)
    }

    override fun onLiveUpdate(live: JSONObject) {
        hub.emit("chat:live", live)
    }

    override fun onRuntimeChanged(runtime: JSONObject) {
        hub.emit("runtime:changed", runtime)
    }

    override fun onTurnFinished(message: JSONObject, status: String, error: String) {
        if (!inForeground.get()) {
            val ok = status == "done"
            val text = when {
                ok -> message.str("text").trim().ifEmpty { "回复已完成" }
                status == "cancelled" -> "已停止本次回复。"
                else -> error.ifEmpty { "请求未能完成。" }
            }
            NaviNotifications.showTurnFinished(this, ok, text)
        }
    }

    /** 退出应用：停止读屏服务、取消任务并结束进程（与设置页“退出 Navi”对应）。 */
    fun shutdown() {
        try {
            chat.shutdown()
        } catch (_: Exception) {
        }
        try {
            stopService(Intent(this, ScreenCaptureService::class.java))
        } catch (_: Exception) {
        }
        try {
            FloatingBallService.hide(this)
        } catch (_: Exception) {
        }
        NaviNotifications.cancelFloating(this)
        NaviNotifications.cancelBackground(this)
        try {
            activityRef?.get()?.finishAffinity()
        } catch (_: Exception) {
        }
        Process.killProcess(Process.myPid())
    }

    companion object {
        @Volatile
        lateinit var instance: NaviApp

        fun get(): NaviApp = instance
    }
}