package com.navi.assistant.ui

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.navi.assistant.NaviApp
import com.navi.assistant.util.str
import kotlinx.coroutines.CompletableDeferred

/**
 * Navi 设置界面：WebView 加载 src/renderer/settings.html。
 * “选择文件夹”（限制区域）走系统 ACTION_OPEN_DOCUMENT_TREE 并持久化读权限；返回 URI 字符串给页面。
 */
class SettingsActivity : Activity() {
    private lateinit var app: NaviApp
    private lateinit var host: NaviWebHost
    private lateinit var root: FrameLayout
    private var lastTheme: String = ""
    private var dirDeferred: CompletableDeferred<String?>? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        app = application as NaviApp
        WindowCompat.setDecorFitsSystemWindows(window, false)
        @Suppress("DEPRECATION")
        window.statusBarColor = Color.TRANSPARENT
        @Suppress("DEPRECATION")
        window.navigationBarColor = Color.TRANSPARENT
        try {
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            controller.isAppearanceLightStatusBars = false
            controller.isAppearanceLightNavigationBars = false
        } catch (_: Exception) {
        }
        root = FrameLayout(this)
        host = NaviWebHost(app, this, "settings.html")
        root.addView(
            host.webView,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            WindowInsetsCompat.CONSUMED
        }
        applyTheme()
        host.load()
    }

    private fun applyTheme() {
        try {
            val theme = app.store.config().str("theme", "cmd")
            if (theme != lastTheme) {
                lastTheme = theme
                root.setBackgroundColor(app.store.themeBackgroundColor(theme))
            }
        } catch (_: Exception) {
            root.setBackgroundColor(Color.BLACK)
        }
    }

    /** 由 NaviBridge.chooseDirectory 调用：打开系统文件夹选择器并等待结果（取消返回 null）。 */
    suspend fun chooseDirectory(): String? {
        val deferred = CompletableDeferred<String?>()
        dirDeferred?.complete(null)
        dirDeferred = deferred
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        }
        return try {
            @Suppress("DEPRECATION")
            startActivityForResult(intent, REQ_DIRECTORY)
            deferred.await()
        } catch (_: Exception) {
            if (dirDeferred === deferred) dirDeferred = null
            null
        }
    }

    override fun onResume() {
        super.onResume()
        app.attachActivity(this)
        applyTheme()
        try {
            host.webView.evaluateJavascript("window.__naviBridgeEmit && window.__naviBridgeEmit('app:resumed', null);", null)
        } catch (_: Exception) {
        }
    }

    override fun onPause() {
        app.detachActivity(this)
        super.onPause()
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQ_DIRECTORY) {
            val deferred = dirDeferred
            dirDeferred = null
            if (resultCode == RESULT_OK && data?.data != null) {
                val uri = data.data!!
                try {
                    contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                } catch (_: Exception) {
                }
                deferred?.complete(uri.toString())
            } else {
                deferred?.complete(null)
            }
            return
        }
        if (host.handleActivityResult(requestCode, resultCode, data)) return
        super.onActivityResult(requestCode, resultCode, data)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        finish()
    }

    override fun onDestroy() {
        dirDeferred?.complete(null)
        dirDeferred = null
        if (::host.isInitialized) host.destroy()
        super.onDestroy()
    }

    companion object {
        const val REQ_DIRECTORY = 7004
    }
}