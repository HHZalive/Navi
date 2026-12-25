package com.navi.assistant.screen

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.content.ContextCompat
import com.navi.assistant.NaviNotifications
import java.util.concurrent.CountDownLatch

/**
 * mediaProjection 类型前台服务：只在用户刚刚同意录屏后启动，读取完一帧立即停止。
 * Android 10+ 要求 MediaProjection 必须由带 mediaProjection 类型的前台服务持有；
 * Android 14+ 要求先 startForeground 再 getMediaProjection，且每次授权只能创建一次 VirtualDisplay。
 */
class ScreenCaptureService : Service() {
    override fun onCreate() {
        super.onCreate()
        NaviNotifications.ensureChannels(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val notification = NaviNotifications.screenNotification(this)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NaviNotifications.SCREEN_NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
            } else {
                startForeground(NaviNotifications.SCREEN_NOTIFICATION_ID, notification)
            }
        } catch (_: Exception) {
            // 前台服务启动失败由协调器超时兜底并如实返回错误。
        }
        startLatch?.countDown()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        @Volatile
        var startLatch: CountDownLatch? = null

        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, ScreenCaptureService::class.java))
        }

        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, ScreenCaptureService::class.java))
            } catch (_: Exception) {
            }
        }
    }
}