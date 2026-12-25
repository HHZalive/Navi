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
import com.navi.assistant.screen.ScreenCaptureCoordinator
import com.navi.assistant.util.str

/**
 * Navi 主界面：全屏 WebView 加载 src/renderer/index.html（经 NaviWebHost 从 APK assets 提供）。
 * 返回键不退出，而是把任务移到后台（与桌面版关闭窗口只收起到托盘的常驻语义一致）。
 */
class MainActivity : Activity() {
    private lateinit var app: NaviApp
    private lateinit var host: NaviWebHost
    private lateinit var root: FrameLayout
    private var lastTheme: String = ""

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
        host = NaviWebHost(app, this, "index.html")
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
        if (requestCode == ScreenCaptureCoordinator.REQ_MEDIA_PROJECTION) {
            if (app.screen.onActivityResult(requestCode, resultCode, data)) return
        }
        if (host.handleActivityResult(requestCode, resultCode, data)) return
        super.onActivityResult(requestCode, resultCode, data)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        // 与桌面版“关闭窗口只收起”一致：不销毁页面，把应用移到后台继续运行。
        try {
            moveTaskToBack(true)
        } catch (_: Exception) {
        }
    }

    override fun onDestroy() {
        if (::host.isInitialized) host.destroy()
        super.onDestroy()
    }

    companion object {
        const val REQ_POST_NOTIFICATIONS = 7003
    }
}