package com.navi.assistant.ui

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowManager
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
import kotlin.math.roundToInt

/**
 * Navi 主界面：WebView 加载 src/renderer/index.html（经 NaviWebHost 从 APK assets 提供）。
 * - 从应用图标启动：铺满全屏的对话页。
 * - 从悬浮球点击进入：窗口缩到屏幕下方、背景透明，只显示输入框和消息，上方仍能看到原屏幕。
 * 收起（底部收起按钮、返回键或回到桌面）后显示屏幕边缘悬浮球；底部悬浮输入框打开时，点击或滑动其他页面不会退出输入框。
 */
class MainActivity : Activity() {
    private lateinit var app: NaviApp
    private lateinit var host: NaviWebHost
    private lateinit var root: FrameLayout
    private var overlayDialog: AlertDialog? = null
    private var pendingCollapseAfterOverlay = false
    private var awaitingOverlaySettingsReturn = false
    private var overlayMode = false
    private var overlayContentHeightCss = DEFAULT_OVERLAY_HEIGHT_DP
    private var insetLeft = 0
    private var insetRight = 0
    private var insetTop = 0
    private var insetBottom = 0
    @Volatile
    var suppressBallOnNextLeave = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        overlayMode = intent?.getBooleanExtra(EXTRA_FROM_FLOATING_BALL, false) == true
        overlayContentHeightCss = getSharedPreferences(PREFS_UI, MODE_PRIVATE)
            .getInt(KEY_OVERLAY_HEIGHT, DEFAULT_OVERLAY_HEIGHT_DP)
        if (overlayMode) window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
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
        // 先按目标模式定好窗口位置、尺寸和透明背景，再把 WebView 挂上去，
        // 防止悬浮窗口先以全屏尺寸创建、缩小时残留旧画面。
        applyWindowMode()
        applyTheme()
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            insetLeft = bars.left
            insetRight = bars.right
            insetTop = if (overlayMode) 0 else bars.top
            insetBottom = maxOf(bars.bottom, ime.bottom)
            v.setPadding(insetLeft, insetTop, insetRight, insetBottom)
            if (overlayMode) v.post { if (overlayMode) updateOverlayWindowHeight() }
            WindowInsetsCompat.CONSUMED
        }
        host.load(overlayMode)
        root.postDelayed({ maybePromptOverlayPermission() }, 600)
    }

    /** 点悬浮球进入的底部悬浮输入框模式：透明、窗口只占屏幕下方内容高度，上方原屏幕保持可见。 */
    private fun applyWindowMode() {
        if (overlayMode) {
            try {
                window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
                window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
                // 只让窗口外的触摸透传给其他页面，不监听 ACTION_OUTSIDE，也不因触摸外部而收起。
                window.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL)
                window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING)
                window.setGravity(Gravity.BOTTOM)
                root.setBackgroundColor(Color.TRANSPARENT)
                if (::host.isInitialized) host.setTransparentBackground(true)
                updateOverlayWindowHeight()
            } catch (_: Exception) {
            }
        } else {
            val bg = try {
                app.store.themeBackgroundColor(app.store.config().str("theme", "cmd"))
            } catch (_: Exception) {
                Color.BLACK
            }
            try {
                window.setBackgroundDrawable(ColorDrawable(bg))
                window.clearFlags(
                    WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                        WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH or
                        WindowManager.LayoutParams.FLAG_DIM_BEHIND
                )
                window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
                window.setGravity(Gravity.TOP or Gravity.START)
                window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                root.setBackgroundColor(bg)
                if (::host.isInitialized) host.setTransparentBackground(false)
            } catch (_: Exception) {
            }
        }
        syncOverlayModeToWeb()
    }

    private fun syncOverlayModeToWeb() {
        if (!::host.isInitialized) return
        try {
            val flag = if (overlayMode) "true" else "false"
            host.webView.evaluateJavascript(
                "window.__naviSetOverlayMode && window.__naviSetOverlayMode($flag);",
                null
            )
        } catch (_: Exception) {
        }
    }

    /** 页面通过 resizeWindow 上报 stage 的实际内容高度（单位：dp / CSS px），这里据此调整底部窗口高度。 */
    fun onContentHeightChanged(cssHeight: Int) {
        if (!overlayMode || cssHeight <= 0) return
        val clamped = cssHeight.coerceIn(MIN_OVERLAY_HEIGHT_DP, 4096)
        if (clamped == overlayContentHeightCss) return
        overlayContentHeightCss = clamped
        getSharedPreferences(PREFS_UI, MODE_PRIVATE).edit()
            .putInt(KEY_OVERLAY_HEIGHT, clamped)
            .apply()
        updateOverlayWindowHeight()
    }

    private fun updateOverlayWindowHeight() {
        if (!overlayMode || isFinishing) return
        val density = resources.displayMetrics.density
        val screenH = resources.displayMetrics.heightPixels
        val contentPx = (overlayContentHeightCss * density).roundToInt()
        val target = (contentPx + insetBottom)
            .coerceIn(dp(MIN_OVERLAY_HEIGHT_DP) + insetBottom, maxOf(dp(MIN_OVERLAY_HEIGHT_DP) + insetBottom, screenH))
        try {
            window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, target)
            window.decorView.requestLayout()
        } catch (_: Exception) {
        }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun applyTheme() {
        if (overlayMode) {
            root.setBackgroundColor(Color.TRANSPARENT)
            if (::host.isInitialized) host.setTransparentBackground(true)
            return
        }
        try {
            val theme = app.store.config().str("theme", "cmd")
            val color = app.store.themeBackgroundColor(theme)
            root.setBackgroundColor(color)
            window.setBackgroundDrawable(ColorDrawable(color))
        } catch (_: Exception) {
            root.setBackgroundColor(Color.BLACK)
        }
    }

    override fun onResume() {
        super.onResume()
        app.attachActivity(this)
        applyWindowMode()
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
        if (awaitingOverlaySettingsReturn) {
            awaitingOverlaySettingsReturn = false
            root.post { requestNotificationPermissionIfNeeded() }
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
        val nextOverlay = intent.getBooleanExtra(EXTRA_FROM_FLOATING_BALL, false)
        // 全屏窗口和底部悬浮窗口尺寸差异很大；透明模式下直接缩小旧窗口会残留全屏时的画面，
        // 所以切换模式时重建 Activity 和窗口，让新窗口从创建起就是目标尺寸。
        if (overlayMode != nextOverlay) {
            recreate()
            return
        }
        applyWindowMode()
        applyTheme()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (overlayDialog?.isShowing == true) {
            overlayDialog?.dismiss()
            return
        }
        collapseToBall()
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
        if (isFinishing) return
        if (Settings.canDrawOverlays(this)) {
            requestNotificationPermissionIfNeeded()
            return
        }
        val prefs = getSharedPreferences(PREFS_UI, MODE_PRIVATE)
        if (prefs.getBoolean(KEY_OVERLAY_PROMPTED, false)) {
            requestNotificationPermissionIfNeeded()
            return
        }
        prefs.edit().putBoolean(KEY_OVERLAY_PROMPTED, true).apply()
        showOverlayPermissionDialog(true)
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        val prefs = getSharedPreferences(PREFS_UI, MODE_PRIVATE)
        if (prefs.getBoolean(KEY_NOTIFICATION_PROMPTED, false)) return
        prefs.edit().putBoolean(KEY_NOTIFICATION_PROMPTED, true).apply()
        try {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_POST_NOTIFICATIONS)
        } catch (_: Exception) {
        }
    }

    private fun showOverlayPermissionDialog(autoPrompt: Boolean) {
        if (isFinishing) return
        if (overlayDialog?.isShowing == true) return
        overlayDialog = AlertDialog.Builder(this)
            .setTitle(R.string.overlay_permission_title)
            .setMessage(R.string.overlay_permission_message)
            .setPositiveButton(R.string.overlay_permission_go) { _, _ ->
                pendingCollapseAfterOverlay = !autoPrompt
                awaitingOverlaySettingsReturn = true
                openOverlaySettings()
            }
            .setNegativeButton(R.string.overlay_permission_later, null)
            .setOnDismissListener {
                overlayDialog = null
                if (!awaitingOverlaySettingsReturn) requestNotificationPermissionIfNeeded()
            }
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
                awaitingOverlaySettingsReturn = false
                Toast.makeText(this, "无法打开悬浮窗权限设置，请到系统设置中手动授权。", Toast.LENGTH_LONG).show()
                requestNotificationPermissionIfNeeded()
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
        private const val KEY_NOTIFICATION_PROMPTED = "notification_permission_prompted"
        private const val KEY_OVERLAY_HEIGHT = "overlay_content_height"
        private const val DEFAULT_OVERLAY_HEIGHT_DP = 104
        private const val MIN_OVERLAY_HEIGHT_DP = 56
    }
}