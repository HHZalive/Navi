package com.navi.assistant.screen

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.util.DisplayMetrics
import android.view.Display
import com.navi.assistant.NaviApp
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.io.FileOutputStream
import java.lang.ref.WeakReference
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.max

data class ScreenContext(
    val bitmap: Bitmap,
    val width: Int,
    val height: Int,
    val detectedDisplays: Int,
    val capturedDisplays: Int,
    val displayLabel: String,
    val title: String,
    val appLabel: String,
    val foregroundPackage: String,
    val ocrText: String,
    val screenshotPath: String,
    val capturedAt: Long,
)

sealed class ScreenOutcome {
    data class Success(val context: ScreenContext) : ScreenOutcome()
    object Denied : ScreenOutcome()
    data class Failed(val error: String) : ScreenOutcome()
}

/** “本条消息是否明确要求读屏”的判断，正则与 src/lib/screen-context.js 的 messageRequestsScreen 对齐。 */
object ScreenIntent {
    private val SCREEN_STRONG_RE = Regex("(屏幕|屏上|全屏|截屏|截图|截个图|截一下图|显示器|多屏|当前画面|画面|界面|当前页|这个页|这一页|这页|当前网页|这个网页|当前窗口|这个窗口|活动窗口|前台窗口|当前活动窗口)", RegexOption.IGNORE_CASE)
    private val DESKTOP_INTENT_RE = Regex("((看看|看一下|看下|看|查看|识别|分析|读取|读一下|读下)\\s*(我的|当前|现在的?)?桌面|桌面(上|里)?\\s*(现在)?\\s*(有|是|显示|放着|看到|内容|怎么样|什么情况|有哪些))", RegexOption.IGNORE_CASE)
    private val DESKTOP_FILE_HINT_RE = Regex("(文件|文件夹|文档|目录|路径|\\.(txt|md|docx?|xlsx?|pptx?|pdf|js|ts|py|json|png|jpe?g|webp|zip|rar|exe)\\b)", RegexOption.IGNORE_CASE)
    private val ENGLISH_SCREEN_RE = Regex("\\b(screen|screens|screenshot|screencap|display|monitor|monitors|multi-?monitor|current (page|window|view|screen)|this (page|window|screen)|what'?s on my (desktop|screen)|look at (my |the )?(screen|desktop|window|page)|read (my |the )?(screen|desktop|window|page))\\b", RegexOption.IGNORE_CASE)

    private const val SCREEN_REF = "(?:刚才|刚刚|当前|现在|这个|那个|此|正在(?:用|使用|打开)(?:的)?|打开(?:着)?的|桌面(?:上)?(?:的)?|屏幕(?:上)?(?:的)?)"
    private const val SCREEN_SURFACE = "(?:窗口|软件|应用|程序|app|记事本|浏览器|页面|网页|界面|游戏|安装程序|对话框|终端|控制台|播放器)"
    private val NATURAL_SCREEN_RE = Regex(
        "(?:(?:看看|看一下|看下|查看|看|识别|分析|读取|读一下|读下|读一读|瞧瞧|读)[^\\n。！？]{0,18}$SCREEN_REF[^\\n。！？]{0,8}$SCREEN_SURFACE" +
            "|$SCREEN_SURFACE[^\\n。！？]{0,10}(?:里(?:面)?|上(?:面)?)?(?:写(?:了|的)?(?:什么|啥)|显示(?:了)?(?:什么|啥)|有(?:什么|啥)|是什么|怎么样|内容是什么|是什么(?:软件|应用|程序))" +
            "|$SCREEN_REF[^\\n。！？]{0,8}$SCREEN_SURFACE[^\\n。！？]{0,10}(?:里(?:面)?|上(?:面)?)?(?:写(?:了|的)?(?:什么|啥)|显示(?:了)?(?:什么|啥)|有(?:什么|啥)))",
        RegexOption.IGNORE_CASE
    )

    fun requestsScreen(text: String): Boolean {
        val s = text.trim()
        if (s.isEmpty()) return false
        if (SCREEN_STRONG_RE.containsMatchIn(s)) return true
        if (ENGLISH_SCREEN_RE.containsMatchIn(s)) return true
        if (NATURAL_SCREEN_RE.containsMatchIn(s)) return true
        if (DESKTOP_INTENT_RE.containsMatchIn(s) && !DESKTOP_FILE_HINT_RE.containsMatchIn(s)) return true
        return false
    }
}

/** 生成给模型的 [当前屏幕上下文] 文本块；对 Android 实际捕获范围（仅主屏）如实说明。 */
object ScreenBlocks {
    fun build(ctx: ScreenContext, userText: String, imageAttached: Boolean): String {
        val lines = ArrayList<String>()
        lines.add("[当前屏幕上下文]")
        lines.add("说明：以下内容是 Navi 在用户要求查看屏幕时（或开启每条消息自动读取时）通过 Android MediaProjection 读取的主屏截图与本地 OCR 文字，请直接据此回答，不要让用户重复提供截图。")
        lines.add("窗口标题：${ctx.title.ifEmpty { "（未识别到活动窗口）" }}")
        lines.add("应用：${ctx.appLabel}")
        if (ctx.ocrText.isNotEmpty()) lines.add("页面/窗口文字（本地 OCR，可能有个别错字）：\n${ctx.ocrText}")
        val other = max(0, ctx.detectedDisplays - ctx.capturedDisplays)
        if (other > 0) {
            lines.add("截图范围：仅主屏 ${ctx.displayLabel}（${ctx.width}×${ctx.height}）；设备检测到 ${ctx.detectedDisplays} 块屏幕，其余 $other 块未捕获，不能确认其中的内容。")
        } else {
            lines.add("截图范围：主屏 ${ctx.displayLabel}（${ctx.width}×${ctx.height}，设备只检测到 1 块屏幕）。")
        }
        if (imageAttached) {
            lines.add("全屏截图：已附带主屏整屏截图（MediaProjection 捕获的主屏画面，不是单个窗口裁剪），请直接查看截图里的窗口、图片和自绘界面；OCR 文字可能漏字，以截图画面为准。")
        } else {
            lines.add("截图：本次未能附带截图，只能依据以上 OCR 文字回答；看不清或缺失的部分如实说明。")
        }
        lines.add("[/当前屏幕上下文]")
        return if (userText.isNotEmpty()) lines.joinToString("\n") + "\n\n用户消息：$userText" else lines.joinToString("\n")
    }
}

/**
 * 读屏协调器：每次读取都弹系统录屏授权（Android 14+ 每次同意只允许一次捕获）；启动 mediaProjection 前台服务 →
 * MediaProjection 创建 VirtualDisplay 镜像默认屏幕（display 0）→ 等两帧取最新画面 → 停止投影与服务。
 * 公开 API 不支持捕获其他显示器，因此只捕获主屏并如实把设备检测到的屏幕数写进上下文。
 */
class ScreenCaptureCoordinator(private val app: NaviApp) {
    private val mainHandler = Handler(Looper.getMainLooper())
    @Volatile
    private var pending: CompletableDeferred<Pair<Int, Intent?>?>? = null
    @Volatile
    private var currentActivity: WeakReference<Activity>? = null

    fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?): Boolean {
        if (requestCode != REQ_MEDIA_PROJECTION) return false
        val deferred = pending
        pending = null
        currentActivity = null
        deferred?.complete(resultCode to data)
        return true
    }

    fun cancelPending() {
        val deferred = pending
        pending = null
        currentActivity = null
        deferred?.complete(null)
    }

    suspend fun capture(): ScreenOutcome {
        val activity = app.currentActivity ?: return ScreenOutcome.Failed("没有可用的前台界面来弹出录屏授权。")
        val deferred = CompletableDeferred<Pair<Int, Intent?>?>()
        pending = deferred
        currentActivity = WeakReference(activity)
        val launched = withContext(Dispatchers.Main) {
            try {
                val mpm = activity.getSystemService(MediaProjectionManager::class.java)
                if (mpm == null) {
                    false
                } else {
                    activity.startActivityForResult(mpm.createScreenCaptureIntent(), REQ_MEDIA_PROJECTION)
                    true
                }
            } catch (_: Exception) {
                false
            }
        }
        if (!launched) {
            pending = null
            currentActivity = null
            return ScreenOutcome.Failed("无法弹出录屏授权窗口。")
        }
        val result = withTimeoutOrNull(180_000) { deferred.await() }
        if (pending === deferred) pending = null
        currentActivity = null
        if (result == null) return ScreenOutcome.Failed("等待录屏授权超时或已取消。")
        if (result.first != Activity.RESULT_OK || result.second == null) return ScreenOutcome.Denied
        return withContext(Dispatchers.IO) { captureWithConsent(result.first, result.second!!) }
    }

    private suspend fun captureWithConsent(resultCode: Int, data: Intent): ScreenOutcome {
        val context = app.applicationContext
        val latch = CountDownLatch(1)
        ScreenCaptureService.startLatch = latch
        ScreenCaptureService.start(context)
        val started = latch.await(3, TimeUnit.SECONDS)
        if (!started) {
            ScreenCaptureService.stop(context)
            return ScreenOutcome.Failed("无法启动读屏前台服务（系统可能限制了启动）。")
        }
        val mpm = context.getSystemService(MediaProjectionManager::class.java)
        if (mpm == null) {
            ScreenCaptureService.stop(context)
            return ScreenOutcome.Failed("系统不支持 MediaProjection。")
        }
        val projection: MediaProjection = try {
            mpm.getMediaProjection(resultCode, data)
        } catch (e: Exception) {
            ScreenCaptureService.stop(context)
            return ScreenOutcome.Failed("获取屏幕投影失败：${e.message ?: "系统拒绝"}")
        } ?: run {
            ScreenCaptureService.stop(context)
            return ScreenOutcome.Failed("系统未返回屏幕投影。")
        }

        var imageReader: ImageReader? = null
        var virtualDisplay: VirtualDisplay? = null
        var handlerThread: HandlerThread? = null
        var callback: MediaProjection.Callback? = null
        try {
            val dm = context.getSystemService(DisplayManager::class.java)
            val displays = try {
                dm?.displays ?: emptyArray()
            } catch (_: Exception) {
                emptyArray()
            }
            val detected = max(1, displays.size)
            val defaultDisplay = try {
                dm?.getDisplay(Display.DEFAULT_DISPLAY)
            } catch (_: Exception) {
                null
            } ?: displays.firstOrNull()
            val metrics = DisplayMetrics()
            if (defaultDisplay != null) {
                @Suppress("DEPRECATION")
                defaultDisplay.getRealMetrics(metrics)
            }
            if (metrics.widthPixels <= 0 || metrics.heightPixels <= 0) {
                metrics.widthPixels = context.resources.displayMetrics.widthPixels
                metrics.heightPixels = context.resources.displayMetrics.heightPixels
            }
            val width = metrics.widthPixels
            val height = metrics.heightPixels
            val densityDpi = context.resources.displayMetrics.densityDpi

            handlerThread = HandlerThread("navi-screen-capture").also { it.start() }
            val handler = Handler(handlerThread.looper)
            imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
            val frame = CompletableDeferred<Bitmap?>()
            val settled = java.util.concurrent.atomic.AtomicBoolean(false)
            imageReader.setOnImageAvailableListener({ reader ->
                val img: Image? = try {
                    reader.acquireLatestImage()
                } catch (_: Exception) {
                    null
                }
                if (img == null) return@setOnImageAvailableListener
                if (!settled.compareAndSet(false, true)) {
                    img.close()
                    return@setOnImageAvailableListener
                }
                // 首帧可能尚未完成合成：等约 260ms 再取最新一帧，保证截到完整界面。
                handler.postDelayed({
                    val img2: Image? = try {
                        reader.acquireLatestImage()
                    } catch (_: Exception) {
                        null
                    }
                    val chosen = img2 ?: img
                    try {
                        frame.complete(imageToBitmap(chosen, width, height))
                    } catch (t: Throwable) {
                        frame.complete(null)
                    } finally {
                        try {
                            chosen.close()
                        } catch (_: Exception) {
                        }
                        if (chosen !== img) {
                            try {
                                img.close()
                            } catch (_: Exception) {
                            }
                        }
                    }
                }, 260)
            }, handler)

            val projectionCallback = object : MediaProjection.Callback() {
                override fun onStop() {
                    frame.complete(null)
                }
            }
            callback = projectionCallback
            projection.registerCallback(projectionCallback, handler)
            virtualDisplay = projection.createVirtualDisplay(
                "NaviScreen",
                width,
                height,
                densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                imageReader.surface,
                null,
                handler
            )
            val bitmap = withTimeoutOrNull(4500) { frame.await() }
            if (bitmap == null) return ScreenOutcome.Failed("没有在限定时间内取得屏幕画面。")

            // 保存截图到 cacheDir/navi-screen（FileProvider 暴露），供本轮图片附件使用。
            val shotDir = File(context.cacheDir, "navi-screen").apply { mkdirs() }
            val shotFile = File(shotDir, "current-screen.jpg")
            try {
                shotFile.outputStream().use { out ->
                    bitmap.compress(Bitmap.CompressFormat.JPEG, 84, out)
                    out.flush()
                }
            } catch (_: Exception) {
            }

            // OCR 在缩小后的副本上运行，控制耗时与内存。
            val ocrText = try {
                val longest = max(bitmap.width, bitmap.height)
                val ocrBitmap = if (longest > 1600) {
                    val s = 1600f / longest
                    Bitmap.createScaledBitmap(bitmap, (bitmap.width * s).toInt().coerceAtLeast(1), (bitmap.height * s).toInt().coerceAtLeast(1), true)
                } else bitmap
                val text = app.ocr.recognize(ocrBitmap).trim()
                if (ocrBitmap !== bitmap) ocrBitmap.recycle()
                if (text.length > 9000) text.take(9000) + "\n…（OCR 文字过长已截断）" else text
            } catch (_: Throwable) {
                ""
            }

            val fg = app.foregroundAppInfo()
            val ctx = ScreenContext(
                bitmap = bitmap,
                width = width,
                height = height,
                detectedDisplays = detected,
                capturedDisplays = 1,
                displayLabel = "display 0",
                title = fg.second,
                appLabel = fg.first,
                foregroundPackage = fg.third,
                ocrText = ocrText,
                screenshotPath = shotFile.absolutePath,
                capturedAt = System.currentTimeMillis(),
            )
            return ScreenOutcome.Success(ctx)
        } catch (e: SecurityException) {
            return ScreenOutcome.Failed("系统拒绝了屏幕捕获：${e.message ?: "权限不足"}")
        } catch (e: Exception) {
            return ScreenOutcome.Failed("读取屏幕失败：${e.message ?: "未知错误"}")
        } finally {
            try {
                virtualDisplay?.release()
            } catch (_: Exception) {
            }
            try {
                callback?.let { projection.unregisterCallback(it) }
            } catch (_: Exception) {
            }
            try {
                projection.stop()
            } catch (_: Exception) {
            }
            try {
                imageReader?.close()
            } catch (_: Exception) {
            }
            try {
                handlerThread?.quitSafely()
            } catch (_: Exception) {
            }
            ScreenCaptureService.startLatch = null
            ScreenCaptureService.stop(context)
        }
    }

    private fun imageToBitmap(image: Image, width: Int, height: Int): Bitmap? {
        val plane = image.planes.firstOrNull() ?: return null
        val buffer = plane.buffer
        val pixelStride = plane.pixelStride
        val rowStride = plane.rowStride
        val rowPadding = rowStride - pixelStride * width
        val paddedWidth = width + rowPadding / pixelStride
        val padded = Bitmap.createBitmap(paddedWidth, height, Bitmap.Config.ARGB_8888)
        padded.copyPixelsFromBuffer(buffer)
        if (paddedWidth == width) return padded
        val cropped = Bitmap.createBitmap(padded, 0, 0, width, height)
        padded.recycle()
        return cropped
    }

    companion object {
        const val REQ_MEDIA_PROJECTION = 7001
    }
}