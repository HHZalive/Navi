package com.navi.assistant.automation

import android.accessibilityservice.AccessibilityService
import android.content.ComponentName
import android.content.Context
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent
import java.lang.ref.WeakReference

/**
 * 实验版自动化后端：仅在用户在系统设置中手动开启本无障碍服务后才会收到事件/读取窗口。
 * 只监听窗口状态与内容变化以了解前台应用；不读取键盘输入，不处理密码框内容（AutomationEngine 会对 isPassword 字段脱敏）。
 */
class NaviAccessibilityService : AccessibilityService() {

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = WeakReference(this)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        val pkg = event.packageName?.toString()
        if (!pkg.isNullOrEmpty()) {
            lastPackage = pkg
            lastEventAt = System.currentTimeMillis()
        }
    }

    override fun onInterrupt() = Unit

    override fun onUnbind(intent: android.content.Intent?): Boolean {
        instance = null
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        instance = null
        super.onDestroy()
    }

    companion object {
        @Volatile
        var instance: WeakReference<NaviAccessibilityService>? = null

        @Volatile
        var lastPackage: String = ""

        @Volatile
        var lastEventAt: Long = 0

        fun current(): NaviAccessibilityService? = instance?.get()

        /** 系统设置中是否已勾选本无障碍服务（即使服务进程尚未连接）。 */
        fun isEnabledInSettings(context: Context): Boolean {
            return try {
                val expected = ComponentName(context, NaviAccessibilityService::class.java)
                val enabled = Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: return false
                enabled.split(':').any {
                    it.equals(expected.flattenToString(), ignoreCase = true) || it.equals(expected.flattenToShortString(), ignoreCase = true)
                }
            } catch (_: Exception) {
                false
            }
        }
    }
}