package com.navi.assistant

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import com.navi.assistant.ui.MainActivity

/** 通知渠道与通知构建：读屏前台服务通知（常驻仅读取期间）与“后台运行”通知。 */
object NaviNotifications {
    const val CHANNEL_SCREEN = "navi_screen"
    const val CHANNEL_BACKGROUND = "navi_background"
    const val CHANNEL_FLOATING = "navi_floating"
    const val SCREEN_NOTIFICATION_ID = 4201
    const val BACKGROUND_NOTIFICATION_ID = 4202
    const val TURN_DONE_NOTIFICATION_ID = 4203
    const val FLOATING_NOTIFICATION_ID = 4204

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_SCREEN, context.getString(R.string.screen_capture_channel_name), NotificationManager.IMPORTANCE_LOW).apply {
                description = context.getString(R.string.screen_capture_channel_desc)
                setShowBadge(false)
            }
        )
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_BACKGROUND, context.getString(R.string.background_channel_name), NotificationManager.IMPORTANCE_LOW).apply {
                description = context.getString(R.string.background_channel_name)
                setShowBadge(false)
            }
        )
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_FLOATING, context.getString(R.string.floating_channel_name), NotificationManager.IMPORTANCE_LOW).apply {
                description = context.getString(R.string.floating_channel_desc)
                setShowBadge(false)
            }
        )
    }

    fun screenNotification(context: Context): Notification {
        ensureChannels(context)
        return NotificationCompat.Builder(context, CHANNEL_SCREEN)
            .setSmallIcon(R.drawable.ic_stat_navi)
            .setContentTitle(context.getString(R.string.screen_capture_notification_title))
            .setContentText(context.getString(R.string.screen_capture_notification_text))
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    private fun contentIntent(context: Context): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0)
        return PendingIntent.getActivity(context, 0, intent, flags)
    }

    fun showBackground(context: Context) {
        ensureChannels(context)
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val notification = NotificationCompat.Builder(context, CHANNEL_BACKGROUND)
            .setSmallIcon(R.drawable.ic_stat_navi)
            .setContentTitle(context.getString(R.string.background_notification_title))
            .setContentText(context.getString(R.string.background_notification_text))
            .setContentIntent(contentIntent(context))
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .build()
        try {
            manager.notify(BACKGROUND_NOTIFICATION_ID, notification)
        } catch (_: SecurityException) {
            // Android 13+ 未授予通知权限时静默跳过；应用仍在后台运行。
        }
    }

    fun cancelBackground(context: Context) {
        try {
            context.getSystemService(NotificationManager::class.java)?.cancel(BACKGROUND_NOTIFICATION_ID)
        } catch (_: Exception) {
        }
    }

    /** 悬浮球前台服务通知：悬浮球显示期间常驻，点击回到对话。 */
    fun floatingNotification(context: Context): Notification {
        ensureChannels(context)
        return NotificationCompat.Builder(context, CHANNEL_FLOATING)
            .setSmallIcon(R.drawable.ic_stat_navi)
            .setContentTitle(context.getString(R.string.floating_notification_title))
            .setContentText(context.getString(R.string.floating_notification_text))
            .setContentIntent(contentIntent(context))
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    fun cancelFloating(context: Context) {
        try {
            context.getSystemService(NotificationManager::class.java)?.cancel(FLOATING_NOTIFICATION_ID)
        } catch (_: Exception) {
        }
    }

    /** 应用在后台时回复完成/失败的提醒；点击回到对话。 */
    fun showTurnFinished(context: Context, ok: Boolean, text: String) {
        ensureChannels(context)
        try {
            val notification = NotificationCompat.Builder(context, CHANNEL_BACKGROUND)
                .setSmallIcon(R.drawable.ic_stat_navi)
                .setContentTitle(if (ok) "Navi 回复完成" else "Navi 未能完成回复")
                .setContentText(text.take(80))
                .setContentIntent(contentIntent(context))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .build()
            context.getSystemService(NotificationManager::class.java)?.notify(TURN_DONE_NOTIFICATION_ID, notification)
        } catch (_: SecurityException) {
        }
    }
}