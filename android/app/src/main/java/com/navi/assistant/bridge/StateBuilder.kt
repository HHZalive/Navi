package com.navi.assistant.bridge

import android.os.Build
import com.navi.assistant.BuildConfig
import com.navi.assistant.NaviApp
import com.navi.assistant.util.objOrNull
import com.navi.assistant.util.str
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** 组装与桌面版 getState / getSettings 对齐的数据结构，供主界面和设置页读取。 */
object StateBuilder {

    fun appInfo(app: NaviApp): JSONObject {
        val android = JSONObject()
            .put("accessibilityEnabled", app.automation.isEnabledInSettings())
            .put("accessibilityConnected", app.automation.isConnected())
            .put("webQuotaSupported", false)
            .put("sdkInt", Build.VERSION.SDK_INT)
            .put("screenCaptureSupported", true)
        return JSONObject()
            .put("name", "Navi")
            .put("version", BuildConfig.VERSION_NAME)
            .put("platform", "android")
            .put("dataDir", File(app.filesDir, "navi").absolutePath)
            .put("security", JSONObject().put("weak", false).put("message", "API Key 由 Android Keystore（AES-256-GCM）加密保存，仅原生层解密用于请求。"))
            .put("shortcuts", JSONObject.NULL)
            .put("android", android)
    }

    fun settingsPayload(app: NaviApp): JSONObject = JSONObject()
        .put("settings", app.store.getSafeSettings())
        .put("catalog", app.catalog.providersJson())
        .put("localEngines", app.catalog.localEnginesJson())
        .put("webVendors", app.catalog.webVendorsJson())
        .put("thinkingOptions", app.catalog.thinkingJson())
        .put("permissionOptions", app.catalog.permissionsJson())
        .put("appInfo", appInfo(app))

    fun appState(app: NaviApp): JSONObject = JSONObject()
        .put("settings", app.store.getSafeSettings())
        .put("catalog", app.catalog.providersJson())
        .put("localEngines", app.catalog.localEnginesJson())
        .put("webVendors", app.catalog.webVendorsJson())
        .put("thinkingOptions", app.catalog.thinkingJson())
        .put("permissionOptions", app.catalog.permissionsJson())
        .put("conversation", app.store.messages())
        .put("runtime", app.chat.runtimeJson())
        .put("live", app.chat.liveSnapshot() ?: JSONObject.NULL)
        .put("appInfo", appInfo(app))

    /** 设置窗口/主窗口保存后读取的通用“某来源当前配置”结构（不包含明文 Key，只带 hasKey 与密文状态）。 */
    fun providerDraftFor(app: NaviApp, draft: JSONObject?): JSONObject {
        val cfg = app.store.config()
        val out = JSONObject()
        val providerId = draft?.str("provider")?.takeIf { it.isNotEmpty() } ?: cfg.str("provider")
        out.put("provider", providerId)
        val incoming = draft?.objOrNull("providers")
        val savedProviders = cfg.objOrNull("providers") ?: JSONObject()
        val merged = JSONObject()
        val ids = LinkedHashSet<String>()
        ids.addAll(app.catalog.providers.map { it.str("id") })
        for (id in ids) {
            val saved = savedProviders.objOrNull(id) ?: JSONObject()
            val inc = incoming?.objOrNull(id)
            val p = JSONObject()
            p.put("baseUrl", (if (inc != null && inc.has("baseUrl")) inc.opt("baseUrl") else saved.opt("baseUrl"))?.toString() ?: "")
            p.put("model", (if (inc != null && inc.has("model")) inc.opt("model") else saved.opt("model"))?.toString() ?: "")
            if (inc != null && inc.has("localOptions")) {
                p.put("localOptions", inc.opt("localOptions"))
            } else {
                p.put("localOptions", saved.opt("localOptions") ?: JSONObject())
            }
            p.put("hasKey", saved.optBoolean("hasKey", false))
            if (inc != null && inc.has("apiKey") && inc.str("apiKey").isNotBlank()) p.put("apiKey", inc.str("apiKey").trim())
            if (inc != null && inc.optBoolean("clearKey", false)) p.put("clearKey", true)
            merged.put(id, p)
        }
        out.put("providers", merged)
        return out
    }
}