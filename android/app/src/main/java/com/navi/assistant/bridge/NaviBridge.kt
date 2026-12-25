package com.navi.assistant.bridge

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.provider.DocumentsContract
import android.util.Log
import android.app.Activity
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import com.navi.assistant.NaviApp
import com.navi.assistant.data.Catalog
import com.navi.assistant.data.LocalOptions
import com.navi.assistant.net.Net
import com.navi.assistant.net.OpenAiClient
import com.navi.assistant.ui.MainActivity
import com.navi.assistant.ui.SettingsActivity
import com.navi.assistant.util.objOrNull
import com.navi.assistant.util.str
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

private class BridgeError(message: String) : Exception(message)

/**
 * WebView ↔ 原生桥（对应 desktopAPI 的 29 个方法 + Android 专属方法）。
 * 页面通过 window.NaviHost.postMessage(JSON.stringify({id, method, args})) 发送请求；
 * 原生处理后在主线程调用 replyProxy.postMessage(JSON.stringify({id, ok, result|error}))。
 */
class NaviBridge(
    private val app: NaviApp,
    val webView: WebView,
    val page: String,
    private val hostActivity: Activity,
) : WebViewCompat.WebMessageListener {

    private val mainHandler = Handler(Looper.getMainLooper())

    override fun onPostMessage(
        view: WebView,
        message: WebMessageCompat,
        sourceOrigin: Uri,
        isMainFrame: Boolean,
        replyProxy: JavaScriptReplyProxy,
    ) {
        val raw = message.data ?: return
        app.appScope.launch {
            val response = withContext(Dispatchers.IO) {
                var id: Any = JSONObject.NULL
                try {
                    val req = JSONObject(raw)
                    id = req.opt("id") ?: JSONObject.NULL
                    val method = req.str("method")
                    val args = req.optJSONArray("args") ?: JSONArray()
                    val result = dispatch(method, args)
                    JSONObject().put("id", id).put("ok", true).put("result", result ?: JSONObject.NULL)
                } catch (e: BridgeError) {
                    JSONObject().put("id", id).put("ok", false).put("error", e.message ?: "操作失败")
                } catch (e: Exception) {
                    JSONObject().put("id", id).put("ok", false).put("error", e.message ?: "原生处理失败")
                }
            }
            mainHandler.post {
                try {
                    replyProxy.postMessage(response.toString())
                } catch (e: Exception) {
                    Log.w(TAG, "Failed to deliver bridge reply via replyProxy", e)
                }
            }
        }
    }

    private suspend fun dispatch(method: String, args: JSONArray): Any? {
        return when (method) {
            "getState" -> StateBuilder.appState(app)
            "getSettings" -> StateBuilder.settingsPayload(app)
            "saveSettings" -> {
                val draft = args.optJSONObject(0)
                val grantErr = checkRestrictedUriGrant(draft)
                if (grantErr != null) grantErr
                else {
                    val res = app.store.updateSettings(draft)
                    if (res.optBoolean("ok", false)) {
                        app.hub.emit("settings:changed", res.optJSONObject("settings"))
                    }
                    res
                }
            }
            "updateOptions" -> {
                val draft = args.optJSONObject(0)
                val grantErr = checkRestrictedUriGrant(draft)
                if (grantErr != null) grantErr else app.store.updateQuickOptions(draft)
            }
            "testProvider" -> testProvider(args.optJSONObject(0))
            "listModels" -> listModels(args.optJSONObject(0))
            "listCurrentModels" -> listModels(null)
            "sendMessage" -> {
                val text = args.optString(0, "")
                val paths = ArrayList<String>()
                val arr = args.optJSONArray(1)
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val s = arr.optString(i, "").trim()
                        if (s.isNotEmpty()) paths.add(s)
                    }
                }
                app.chat.sendMessage(text, paths)
            }
            "inspectFiles" -> {
                val cfg = app.store.config()
                val paths = ArrayList<String>()
                val arr = args.optJSONArray(0)
                if (arr != null) for (i in 0 until arr.length()) paths.add(arr.optString(i, ""))
                app.attachments.inspect(paths, cfg.str("permissionMode", "full"), cfg.str("allowedDirectory"))
            }
            "cancel" -> withContext(Dispatchers.Main.immediate) { JSONObject().put("ok", app.chat.cancel()) }
            "clearConversation" -> app.chat.clearConversation()
            "copyText" -> copyText(args.optString(0, ""))
            "saveImage" -> ImageSaver.save(app, args.optString(0, ""), args.optString(1, ""))
            "openExternal" -> openExternal(args.optString(0, ""))
            "openSettings" -> withContext(Dispatchers.Main.immediate) {
                try {
                    (app.currentActivity as? MainActivity)?.suppressBallOnNextLeave = true
                    app.startActivity(Intent(app, SettingsActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    true
                } catch (_: Exception) {
                    false
                }
            }
            "closeSettings" -> withContext(Dispatchers.Main.immediate) {
                if (canCloseSettingsPage(page) && hostActivity is SettingsActivity) {
                    hostActivity.finish()
                    true
                } else {
                    false
                }
            }
            "quitApp" -> withContext(Dispatchers.Main.immediate) {
                app.currentActivity?.finishAffinity()
                app.appScope.launch {
                    delay(180)
                    app.shutdown()
                }
                true
            }
            "resizeWindow" -> withContext(Dispatchers.Main.immediate) {
                val height = args.optInt(0, 0)
                if (height > 0) (app.currentActivity as? MainActivity)?.onContentHeightChanged(height)
                true
            }
            "hideToTray" -> withContext(Dispatchers.Main.immediate) { hideToTray() }
            "chooseDirectory" -> withContext(Dispatchers.Main.immediate) {
                val act = app.currentActivity as? SettingsActivity
                act?.chooseDirectory() ?: JSONObject.NULL
            }
            "webLogin", "webLogout" -> JSONObject().put("ok", false).put("error", "Android 首版暂不支持网页账号额度，请到“API”或“本地模型”里选择来源。")
            "androidOpenAccessibilitySettings" -> withContext(Dispatchers.Main.immediate) {
                try {
                    app.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    true
                } catch (_: Exception) {
                    false
                }
            }
            else -> throw BridgeError("未知的原生方法：$method")
        }
    }

    /* ----------------------------- 模型连接 ----------------------------- */

    private class Target(
        val providerId: String,
        val provider: JSONObject,
        val baseUrl: String,
        val model: String,
        val apiKey: String,
        val localOptions: JSONObject?,
    )

    private fun resolveTarget(draft: JSONObject?): Target {
        val cfg = app.store.config()
        val merged = StateBuilder.providerDraftFor(app, draft)
        val providerId = merged.str("provider").ifEmpty { cfg.str("provider") }
        val item = app.catalog.provider(providerId) ?: throw BridgeError("未知的 AI 来源。")
        if (item.str("kind") == "web") throw BridgeError("Android 首版暂不支持网页账号额度，请改用 API 或本地模型。")
        val p = merged.objOrNull("providers")?.objOrNull(providerId) ?: JSONObject()
        val baseUrl = p.str("baseUrl").trim().trimEnd('/')
        val model = p.str("model").trim()
        val apiKey = when {
            p.str("apiKey").isNotBlank() -> p.str("apiKey").trim()
            p.optBoolean("clearKey", false) -> ""
            else -> app.store.apiKey(providerId)
        }
        val localOptions = if (item.str("kind") == "local") {
            LocalOptions.normalize(p.objOrNull("localOptions"), app.catalog.localDefaultOptions, app.catalog.localEngineIds)
        } else null
        return Target(providerId, item, baseUrl, model, apiKey, localOptions)
    }

    private fun validateTarget(t: Target, needModel: Boolean): String? {
        if (t.baseUrl.isEmpty()) return "请先填写接口地址（Base URL）。"
        if (!Catalog.isValidHttpUrl(t.baseUrl)) return "接口地址需要以 http:// 或 https:// 开头。"
        if (needModel && t.model.isEmpty()) return "请先填写模型名称。"
        if (t.provider.str("kind") == "api" && !t.provider.optBoolean("keyOptional", false) && t.apiKey.isEmpty()) {
            return "请先填写 ${t.provider.str("name")} 的 API Key。"
        }
        return null
    }

    private suspend fun listModels(draft: JSONObject?): JSONObject {
        val target = try {
            resolveTarget(draft)
        } catch (e: BridgeError) {
            return JSONObject().put("ok", false).put("error", e.message ?: "配置不完整")
        }
        validateTarget(target, needModel = false)?.let { msg ->
            return JSONObject().put("ok", false).put("error", msg)
        }
        return try {
            val models = withContext(Dispatchers.IO) {
                OpenAiClient.listModels(target.baseUrl, target.apiKey, target.providerId)
            }
            JSONArray().also { arr -> for (m in models) arr.put(m) }.let {
                JSONObject().put("ok", true).put("models", it)
            }
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("error", e.message ?: "获取模型列表失败。")
        }
    }

    private suspend fun testProvider(draft: JSONObject?): JSONObject {
        val target = try {
            resolveTarget(draft)
        } catch (e: BridgeError) {
            return JSONObject().put("ok", false).put("message", e.message ?: "配置不完整")
        }
        validateTarget(target, needModel = true)?.let { msg ->
            return JSONObject().put("ok", false).put("message", msg)
        }
        return try {
            val (reply, usedModel) = withContext(Dispatchers.IO) {
                OpenAiClient.testChat(target.baseUrl, target.model, target.apiKey, target.providerId, target.localOptions)
            }
            val short = reply.trim().replace(Regex("\\s+"), " ").take(120)
            var message = "${app.catalog.providerShortName(target.providerId)} 连接成功（$usedModel）：${short.ifEmpty { "模型已响应" }}"
            if (Net.isCleartext(target.baseUrl)) {
                message += " 注意：当前使用明文 HTTP，仅应在可信的本机或局域网使用。"
            }
            JSONObject().put("ok", true).put("message", message)
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("message", e.message ?: "连接失败，请检查接口地址、API Key 和模型名称。")
        }
    }

    /* ----------------------------- 系统能力 ----------------------------- */

    private suspend fun copyText(text: String): Boolean = withContext(Dispatchers.Main.immediate) {
        try {
            val cm = app.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("Navi", text))
            true
        } catch (_: Exception) {
            false
        }
    }

    private suspend fun openExternal(raw: String): Boolean = withContext(Dispatchers.Main.immediate) {
        val url = raw.trim()
        if (!(url.startsWith("http://", true) || url.startsWith("https://", true))) return@withContext false
        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            app.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    /** 校验切到限制区域（或修改 allowedDirectory）时 content:// 目录仍持有持久读取授权；非 content:// 交给 ConfigStore 处理。 */
    private fun checkRestrictedUriGrant(draft: JSONObject?): JSONObject? {
        draft ?: return null
        val current = app.store.config()
        val mode = if (draft.has("permissionMode") && !draft.isNull("permissionMode")) draft.optString("permissionMode") else current.optString("permissionMode", "full")
        val dir = if (draft.has("allowedDirectory") && !draft.isNull("allowedDirectory")) draft.optString("allowedDirectory") else current.optString("allowedDirectory", "")
        if (mode != "restricted" || !dir.startsWith("content://")) return null
        val targetDocId = try { DocumentsContract.getTreeDocumentId(Uri.parse(dir)) } catch (_: Exception) { null }
        val granted = try {
            app.contentResolver.persistedUriPermissions.any { p ->
                p.isReadPermission && (p.uri.toString() == dir || (targetDocId != null && DocumentsContract.getTreeDocumentId(p.uri) == targetDocId))
            }
        } catch (e: Exception) {
            Log.w(TAG, "persistedUriPermissions check failed", e)
            false
        }
        return if (granted) null else JSONObject().put("ok", false).put("error", "所选文件夹的持久访问授权已失效，请重新选择文件夹。")
    }

    /** Android 上收起改为显示桌面悬浮球；悬浮窗权限未开启时由 MainActivity 弹窗引导授权。 */
    private suspend fun hideToTray(): Boolean = withContext(Dispatchers.Main.immediate) {
        val activity = app.currentActivity
        if (activity is MainActivity) {
            activity.collapseToBall()
        } else {
            try {
                activity?.moveTaskToBack(true)
            } catch (_: Exception) {
            }
        }
        true
    }

    companion object {
        private const val TAG = "NaviBridge"
        fun canCloseSettingsPage(page: String): Boolean = page == "settings.html"
    }
}