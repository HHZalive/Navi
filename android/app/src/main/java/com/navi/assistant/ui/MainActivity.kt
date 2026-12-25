package com.navi.assistant.ui

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.navi.assistant.NaviApp
import com.navi.assistant.NaviNotifications
import com.navi.assistant.R
import com.navi.assistant.overlay.FloatingBallService
import com.navi.assistant.screen.ScreenCaptureCoordinator
import com.navi.assistant.util.str

/**
 * Navi 主界面：全屏 WebView 加载 src/renderer/index.html（经 NaviWebHost 从 APK assets 提供）。
 * 收起（底部收起按钮、返回键或回到桌面）后在桌面边缘显示悬浮球；点击悬浮球回到对话。
 */
class MainActivity : Activity() {
    private lateinit var app: NaviApp
    private lateinit var host: NaviWebHost
    private lateinit var root: FrameLayout
    private var lastTheme: String = ""
    private var overlayDialog: AlertDialog? = null
    private var pendingCollapseAfterOverlay = false
    @Volatile
    var suppressBallOnNextLeave = false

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
        root.postDelayed({ maybePromptOverlayPermission() }, 600)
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
        suppressBallOnNextLeave = false
        FloatingBallService.hide(this)
        NaviNotifications.cancelFloating(this)
        if (pendingCollapseAfterOverlay) {
            pendingCollapseAfterOverlay = false
            if (Settings.canDrawOverlays(this)) {
                Toast.makeText(this, R.string.overlay_permission_enabled, Toast.LENGTH_SHORT).show()
                root.postDelayed({ collapseToBallNow() }, 120)
            } else {
                Toast.makeText(this, "未开启悬浮窗权限，收起时无法显示悬浮球。", Toast.LENGTH_SHORT).show()
            }
        }
        try {
            host.webView.evaluateJavascript("window.__naviBridgeEmit && window.__naviBridgeEmit('app:resumed', null);", null)
        } catch (_: Exception) {
        }
    }

    override fun onPause() {
        app.detachActivity(this)
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
    }

    /**
     * 收起为悬浮球：已授予悬浮窗权限时启动悬浮球服务并退到后台；
     * 未授权时弹窗引导到系统设置，授权返回后自动完成本次收起。
     */
    fun collapseToBall() {
        if (isFinishing) return
        if (!Settings.canDrawOverlays(this)) {
            showOverlayPermissionDialog(false)
            return
        }
        collapseToBallNow()
    }

    private fun collapseToBallNow() {
        if (isFinishing) return
        FloatingBallService.show(this)
        try {
            moveTaskToBack(true)
        } catch (_: Exception) {
        }
    }

    /** 用户按 Home 或切换应用离开时，同样显示悬浮球；从应用内部打开设置/文件选择器时不显示。 */
    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (suppressBallOnNextLeave) {
            suppressBallOnNextLeave = false
            return
        }
        if (overlayDialog?.isShowing == true) {
            overlayDialog?.dismiss()
            return
        }
        if (isFinishing) return
        if (Settings.canDrawOverlays(this)) {
            FloatingBallService.show(this)
        }
    }

    private fun maybePromptOverlayPermission() {
        if (isFinishing || Settings.canDrawOverlays(this)) return
        val prefs = getSharedPreferences(PREFS_UI, MODE_PRIVATE)
        if (prefs.getBoolean(KEY_OVERLAY_PROMPTED, false)) return
        prefs.edit().putBoolean(KEY_OVERLAY_PROMPTED, true).apply()
        showOverlayPermissionDialog(true)
    }

    private fun showOverlayPermissionDialog(autoPrompt: Boolean) {
        if (isFinishing) return
        if (overlayDialog?.isShowing == true) return
        overlayDialog = AlertDialog.Builder(this)
            .setTitle(R.string.overlay_permission_title)
            .setMessage(R.string.overlay_permission_message)
            .setPositiveButton(R.string.overlay_permission_go) { _, _ ->
                pendingCollapseAfterOverlay = !autoPrompt
                openOverlaySettings()
            }
            .setNegativeButton(R.string.overlay_permission_later, null)
            .setOnDismissListener { overlayDialog = null }
            .show()
    }

    private fun openOverlaySettings() {
        val packageUri = Uri.parse("package:$packageName")
        try {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, packageUri))
        } catch (_: Exception) {
            try {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri))
            } catch (_: Exception) {
                pendingCollapseAfterOverlay = false
                Toast.makeText(this, "无法打开悬浮窗权限设置，请到系统设置中手动授权。", Toast.LENGTH_LONG).show()
            }
        }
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
        if (overlayDialog?.isShowing == true) {
            overlayDialog?.dismiss()
            return
        }
        collapseToBall()
    }

    override fun onDestroy() {
        try {
            overlayDialog?.dismiss()
        } catch (_: Exception) {
        }
        overlayDialog = null
        if (::host.isInitialized) host.destroy()
        super.onDestroy()
    }

    companion object {
        const val REQ_POST_NOTIFICATIONS = 7003
        const val EXTRA_FROM_FLOATING_BALL = "from_floating_ball"
        private const val PREFS_UI = "navi_main_ui"
        private const val KEY_OVERLAY_PROMPTED = "overlay_permission_prompted"
    }
}