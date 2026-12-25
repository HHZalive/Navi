package com.navi.assistant.ui

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.view.View
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import com.navi.assistant.NaviApp
import com.navi.assistant.bridge.NaviBridge
import com.navi.assistant.media.AttachmentHandler
import com.navi.assistant.util.str
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * 单个 WebView 页面容器：从 APK assets/web 提供 src/renderer（经 WebViewAssetLoader 映射到
 * https://appassets.androidplatform.net/assets/web/…，因此 CSP connect-src 'none' 继续生效、网络请求全在原生层），
 * 并挂载 NaviHost 消息桥与系统文件选择器（SAF）。
 */
class NaviWebHost(
    private val app: NaviApp,
    private val activity: Activity,
    private val page: String,
) {
    val webView: WebView = WebView(activity)
    private val bridge: NaviBridge = NaviBridge(app, webView, page, activity)
    private var filePathCallback: ValueCallback<Array<Uri>>? = null

    init {
        webView.setBackgroundColor(Color.BLACK)
        webView.overScrollMode = View.OVER_SCROLL_NEVER
        webView.isVerticalScrollBarEnabled = false
        webView.isHorizontalScrollBarEnabled = false
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            mediaPlaybackRequiresUserGesture = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            textZoom = 100
            cacheMode = android.webkit.WebSettings.LOAD_DEFAULT
        }
        val loader = WebViewAssetLoader.Builder()
            .setDomain(ASSETS_DOMAIN)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(app))
            .build()
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
                val url = request?.url ?: return null
                return loader.shouldInterceptRequest(url)
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url ?: return true
                if (url.host == ASSETS_DOMAIN) return false
                val scheme = url.scheme?.lowercase() ?: return true
                if (scheme == "http" || scheme == "https") {
                    try {
                        view?.context?.startActivity(Intent(Intent.ACTION_VIEW, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    } catch (_: Exception) {
                    }
                }
                return true
            }
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
            ): Boolean {
                return openFileChooser(filePathCallback, fileChooserParams)
            }
        }
        WebViewCompat.addWebMessageListener(webView, "NaviHost", setOf(ASSETS_ORIGIN), bridge)
        app.hub.register(bridge)
    }

    fun load(overlayMode: Boolean = false) {
        val query = if (overlayMode) "?overlay=1" else ""
        webView.loadUrl("$ASSETS_ORIGIN/assets/web/$page$query")
    }

    /** 悬浮输入框模式下把 WebView 底色设为透明，避免盖住背后的原屏幕。 */
    fun setTransparentBackground(transparent: Boolean) {
        webView.setBackgroundColor(if (transparent) Color.TRANSPARENT else Color.BLACK)
    }

    fun destroy() {
        app.hub.unregister(bridge)
        try {
            filePathCallback?.onReceiveValue(null)
        } catch (_: Exception) {
        }
        filePathCallback = null
        try {
            webView.loadUrl("about:blank")
            webView.destroy()
        } catch (_: Exception) {
        }
    }

    /* ----------------------------- 系统文件选择器 ----------------------------- */

    private fun openFileChooser(callback: ValueCallback<Array<Uri>>?, params: WebChromeClient.FileChooserParams?): Boolean {
        if (callback == null) return false
        try {
            filePathCallback?.onReceiveValue(null)
        } catch (_: Exception) {
        }
        val cfg = app.store.config()
        val permission = cfg.str("permissionMode", "full")
        if (permission == "chat") {
            callback.onReceiveValue(null)
            Toast.makeText(app, "当前权限为“仅限聊天”，不能发送图片或文件。", Toast.LENGTH_SHORT).show()
            return true
        }
        if (permission == "restricted" && cfg.str("allowedDirectory").isEmpty()) {
            callback.onReceiveValue(null)
            Toast.makeText(app, "限制区域还没有选择文件夹，请先到设置中选择。", Toast.LENGTH_SHORT).show()
            return true
        }
        filePathCallback = callback
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params?.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE)
        }
        return try {
            (activity as? MainActivity)?.suppressBallOnNextLeave = true
            activity.startActivityForResult(intent, REQ_FILE_PICKER)
            true
        } catch (e: Exception) {
            filePathCallback = null
            callback.onReceiveValue(null)
            Toast.makeText(app, "无法打开系统文件选择器：${e.message ?: "未知错误"}", Toast.LENGTH_SHORT).show()
            false
        }
    }

    /** 由 Activity.onActivityResult 调用；返回 true 表示该请求由本页面消费。 */
    fun handleActivityResult(requestCode: Int, resultCode: Int, data: Intent?): Boolean {
        if (requestCode != REQ_FILE_PICKER) return false
        val cb = filePathCallback
        filePathCallback = null
        if (cb == null) return true
        if (resultCode != Activity.RESULT_OK || data == null) {
            cb.onReceiveValue(null)
            return true
        }
        val cfg = app.store.config()
        val permission = cfg.str("permissionMode", "full")
        val allowed = cfg.str("allowedDirectory")
        if (permission == "chat") {
            cb.onReceiveValue(null)
            return true
        }
        val uris = ArrayList<Uri>()
        val clip = data.clipData
        if (clip != null) {
            for (i in 0 until minOf(clip.itemCount, AttachmentHandler.MAX_FILES)) {
                clip.getItemAt(i).uri?.let { uris.add(it) }
            }
        } else {
            data.data?.let { uris.add(it) }
        }
        if (uris.isEmpty()) {
            cb.onReceiveValue(null)
            return true
        }
        app.appScope.launch {
            val pairs = JSONArray()
            val providerUris = ArrayList<Uri>()
            val failures = ArrayList<String>()
            withContext(Dispatchers.IO) {
                for (uri in uris.distinct()) {
                    if (permission == "restricted" && !AttachmentHandler.isUriUnderTree(uri, allowed)) {
                        failures.add("所选文件不在已授权的文件夹内")
                        continue
                    }
                    val out = app.attachments.importUri(app.contentResolver, uri, if (permission == "restricted") allowed else null)
                    if (out.path != null) {
                        val file = File(out.path)
                        pairs.put(JSONObject().put("name", file.name).put("path", out.path))
                        try {
                            providerUris.add(FileProvider.getUriForFile(app, app.packageName + ".fileprovider", file))
                        } catch (_: Exception) {
                        }
                    } else {
                        failures.add(out.error ?: "导入文件失败")
                    }
                }
            }
            withContext(Dispatchers.Main.immediate) {
                if (pairs.length() > 0) {
                    try {
                        webView.evaluateJavascript("window.__naviPicked && window.__naviPicked(${pairs});", null)
                    } catch (_: Exception) {
                    }
                }
                if (failures.isNotEmpty()) {
                    Toast.makeText(app, failures.first(), Toast.LENGTH_LONG).show()
                }
                try {
                    cb.onReceiveValue(if (providerUris.isEmpty()) null else providerUris.toTypedArray())
                } catch (_: Exception) {
                }
            }
        }
        return true
    }

    companion object {
        const val ASSETS_DOMAIN = "appassets.androidplatform.net"
        const val ASSETS_ORIGIN = "https://appassets.androidplatform.net"
        const val REQ_FILE_PICKER = 7002
    }
}