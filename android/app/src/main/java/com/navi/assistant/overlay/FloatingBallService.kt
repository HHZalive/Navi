package com.navi.assistant.overlay

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.core.content.ContextCompat
import com.navi.assistant.NaviNotifications
import com.navi.assistant.R
import com.navi.assistant.ui.MainActivity
import kotlin.math.hypot
import kotlin.math.roundToInt

/**
 * 悬浮球前台服务：Navi 收起后（点收起按钮、按返回键或回到桌面）在屏幕边缘显示可拖动的圆形悬浮球，
 * 点击悬浮球在主屏下方打开悬浮输入框并移除悬浮球。
 * 需要“显示在其他应用的上层”（SYSTEM_ALERT_WINDOW）权限；未授权时不会添加任何悬浮窗。
 */
class FloatingBallService : Service() {
    private lateinit var windowManager: WindowManager
    private var ballView: View? = null
    private var ballParams: WindowManager.LayoutParams? = null
    private var density = 1f
    private var ballSize = 0
    private var touchSize = 0
    private var ballOffset = 0
    private var edgeMargin = 0
    private var touchSlop = 0
    private var downRawX = 0f
    private var downRawY = 0f
    private var downParamX = 0
    private var downParamY = 0
    private var dragging = false
    private var foregroundStarted = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        density = resources.displayMetrics.density
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        touchSlop = ViewConfiguration.get(this).scaledTouchSlop
        NaviNotifications.ensureChannels(this)
        val notification = NaviNotifications.floatingNotification(this)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(
                    NaviNotifications.FLOATING_NOTIFICATION_ID,
                    notification,
                    android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                )
            } else {
                startForeground(NaviNotifications.FLOATING_NOTIFICATION_ID, notification)
            }
            foregroundStarted = true
        } catch (_: Exception) {
            foregroundStarted = false
            stopSelf()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_HIDE) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (foregroundStarted) showBall()
        return START_NOT_STICKY
    }

    private fun dp(value: Int): Int = (value * density).toInt()

    private fun screenMetrics(): Pair<Int, Int> {
        val metrics = resources.displayMetrics
        return Pair(metrics.widthPixels, metrics.heightPixels)
    }

    private fun showBall() {
        if (ballView != null) return
        if (!Settings.canDrawOverlays(this)) {
            stopSelf()
            return
        }
        val (screenW, screenH) = screenMetrics()
        // 半径缩小 75%：直径从 54dp 缩到 13.5dp；触摸区域保留 28dp 便于点按。
        ballSize = (BASE_BALL_SIZE_DP * BALL_SCALE * density).roundToInt().coerceAtLeast(1)
        touchSize = maxOf(ballSize, dp(MIN_TOUCH_DP))
        ballOffset = (touchSize - ballSize) / 2
        edgeMargin = dp(8)
        val hit = FrameLayout(this)
        val ball = FrameLayout(this)
        val stroke = maxOf(1, (BASE_STROKE_DP * BALL_SCALE * density).roundToInt())
        val background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.BLACK)
            setStroke(stroke, Color.WHITE)
        }
        ball.background = background
        ball.elevation = dp(2).toFloat()
        val icon = ImageView(this)
        icon.setImageResource(R.drawable.ic_navi_mark)
        icon.scaleType = ImageView.ScaleType.FIT_CENTER
        val iconSize = maxOf((BASE_ICON_DP * BALL_SCALE * density).roundToInt(), dp(8))
        ball.addView(icon, FrameLayout.LayoutParams(iconSize, iconSize, Gravity.CENTER))
        hit.addView(ball, FrameLayout.LayoutParams(ballSize, ballSize, Gravity.CENTER))
        hit.contentDescription = getString(R.string.floating_ball_desc)

        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
        val right = prefs.getBoolean(KEY_RIGHT, false)
        val savedY = prefs.getInt(KEY_Y, -1)
        val defaultY = (screenH - touchSize) / 2
        val y = if (savedY >= 0) savedY.coerceIn(0, maxOf(0, screenH - touchSize)) else defaultY
        val params = WindowManager.LayoutParams(
            touchSize,
            touchSize,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        )
        params.gravity = Gravity.TOP or Gravity.START
        params.x = edgeX(right, screenW)
        params.y = y

        hit.setOnClickListener { openNavi() }
        hit.setOnTouchListener { v, event ->
            val p = ballParams ?: return@setOnTouchListener false
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downRawX = event.rawX
                    downRawY = event.rawY
                    downParamX = p.x
                    downParamY = p.y
                    dragging = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - downRawX
                    val dy = event.rawY - downRawY
                    if (!dragging && hypot(dx, dy) > touchSlop) dragging = true
                    if (dragging) {
                        val (w, h) = screenMetrics()
                        p.x = (downParamX + dx.toInt()).coerceIn(0, maxOf(0, w - touchSize))
                        p.y = (downParamY + dy.toInt()).coerceIn(0, maxOf(0, h - touchSize))
                        try {
                            windowManager.updateViewLayout(v, p)
                        } catch (_: Exception) {
                        }
                    }
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    if (dragging) {
                        snapToEdge(p)
                        try {
                            windowManager.updateViewLayout(v, p)
                        } catch (_: Exception) {
                        }
                    } else if (event.actionMasked == MotionEvent.ACTION_UP) {
                        v.performClick()
                    }
                    dragging = false
                    true
                }
                else -> false
            }
        }
        try {
            windowManager.addView(hit, params)
            ballView = hit
            ballParams = params
        } catch (_: Exception) {
            stopSelf()
        }
    }

    private fun edgeX(right: Boolean, screenW: Int): Int {
        return if (right) {
            maxOf(0, screenW - edgeMargin - ballSize - ballOffset)
        } else {
            maxOf(0, edgeMargin - ballOffset)
        }
    }

    private fun snapToEdge(params: WindowManager.LayoutParams) {
        val (screenW, screenH) = screenMetrics()
        params.y = params.y.coerceIn(0, maxOf(0, screenH - touchSize))
        val right = params.x + touchSize / 2 > screenW / 2
        params.x = edgeX(right, screenW)
        getSharedPreferences(PREFS, MODE_PRIVATE).edit()
            .putBoolean(KEY_RIGHT, right)
            .putInt(KEY_Y, params.y)
            .apply()
    }

    private fun openNavi() {
        try {
            val intent = Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                putExtra(MainActivity.EXTRA_FROM_FLOATING_BALL, true)
            }
            startActivity(intent)
        } catch (_: Exception) {
        }
        stopSelf()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val view = ballView ?: return
        val params = ballParams ?: return
        snapToEdge(params)
        try {
            windowManager.updateViewLayout(view, params)
        } catch (_: Exception) {
        }
    }

    override fun onDestroy() {
        try {
            ballView?.let { windowManager.removeView(it) }
        } catch (_: Exception) {
        }
        ballView = null
        ballParams = null
        NaviNotifications.cancelFloating(this)
        if (foregroundStarted) {
            try {
                stopForeground(true)
            } catch (_: Exception) {
            }
        }
        super.onDestroy()
    }

    companion object {
        const val ACTION_SHOW = "com.navi.assistant.action.SHOW_FLOATING_BALL"
        const val ACTION_HIDE = "com.navi.assistant.action.HIDE_FLOATING_BALL"
        private const val PREFS = "navi_floating_ball"
        private const val KEY_RIGHT = "right"
        private const val KEY_Y = "y"
        private const val BASE_BALL_SIZE_DP = 54f
        private const val BASE_STROKE_DP = 2f
        private const val BASE_ICON_DP = 28f
        private const val BALL_SCALE = 0.25f
        private const val MIN_TOUCH_DP = 28

        fun show(context: Context) {
            try {
                val intent = Intent(context, FloatingBallService::class.java).setAction(ACTION_SHOW)
                ContextCompat.startForegroundService(context, intent)
            } catch (_: Exception) {
            }
        }

        fun hide(context: Context) {
            try {
                context.stopService(Intent(context, FloatingBallService::class.java))
            } catch (_: Exception) {
            }
        }
    }
}