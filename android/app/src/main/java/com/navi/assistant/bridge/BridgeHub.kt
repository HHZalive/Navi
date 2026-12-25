package com.navi.assistant.bridge

import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.concurrent.CopyOnWriteArrayList

/** 向所有已连接的 WebView 页面（主界面、设置页）广播原生事件。 */
class BridgeHub {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val bridges = CopyOnWriteArrayList<WeakReference<NaviBridge>>()

    fun register(bridge: NaviBridge) {
        cleanup()
        if (bridges.none { it.get() === bridge }) bridges.add(WeakReference(bridge))
    }

    fun unregister(bridge: NaviBridge) {
        bridges.removeAll { it.get() == null || it.get() === bridge }
    }

    fun emit(event: String, payload: Any?) {
        val js = "window.__naviBridgeEmit && window.__naviBridgeEmit(${JSONObject.quote(event)}, ${payloadToJson(payload)});"
        mainHandler.post {
            cleanup()
            for (ref in bridges) {
                val b = ref.get() ?: continue
                try {
                    b.webView.evaluateJavascript(js, null)
                } catch (_: Exception) {
                }
            }
        }
    }

    private fun payloadToJson(payload: Any?): String = when (payload) {
        null, JSONObject.NULL -> "null"
        is JSONObject -> payload.toString()
        is JSONArray -> payload.toString()
        is Boolean -> payload.toString()
        is Number -> payload.toString()
        is String -> JSONObject.quote(payload)
        else -> JSONObject.quote(payload.toString())
    }

    private fun cleanup() {
        bridges.removeAll { it.get() == null }
    }
}