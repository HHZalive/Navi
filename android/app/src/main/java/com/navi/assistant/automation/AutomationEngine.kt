package com.navi.assistant.automation

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Context
import android.content.Intent
import android.graphics.Path
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import com.navi.assistant.util.arrOrNull
import com.navi.assistant.util.str
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import kotlin.coroutines.resume
import kotlin.math.abs

/**
 * Android 无障碍自动化（P7 实验版）：把当前窗口的语义树编号为 e1…，执行语义点击、填写并读回校验、
 * 坐标点击/滑动、滚动、打开应用。只实现并声明真正支持的动作；桌面版其余 desktop_* 工具在 Android 上不声明。
 */
class AutomationEngine(private val context: Context, private val ownPackage: String) {

    private val lastElements = LinkedHashMap<String, AccessibilityNodeInfo>()
    private var lastWindow: JSONObject? = null
    private var lastObservation: JSONObject? = null

    fun isConnected(): Boolean = NaviAccessibilityService.current() != null

    fun isEnabledInSettings(): Boolean = NaviAccessibilityService.isEnabledInSettings(context) || isConnected()

    /** 前台窗口信息（用于读屏上下文与通知）：优先无障碍窗口列表里非本应用的窗口，否则如实返回 Navi 自己。 */
    fun foregroundAppInfo(): Triple<String, String, String> {
        val svc = NaviAccessibilityService.current()
        val pm = context.packageManager
        val ownLabel = try {
            pm.getApplicationLabel(pm.getApplicationInfo(ownPackage, 0)).toString()
        } catch (_: Exception) {
            "Navi"
        }
        if (svc != null) {
            try {
                val windows = svc.windows
                if (windows != null) {
                    for (w in windows) {
                        val root = w.root ?: continue
                        val pkg = root.packageName?.toString() ?: continue
                        if (pkg == ownPackage) continue
                        val label = try {
                            pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
                        } catch (_: Exception) {
                            pkg
                        }
                        val title = w.title?.toString()?.takeIf { it.isNotBlank() } ?: label
                        return Triple(label, title, pkg)
                    }
                }
            } catch (_: Exception) {
            }
        }
        return Triple(ownLabel, ownLabel, ownPackage)
    }

    /* ----------------------------- 工具入口 ----------------------------- */

    suspend fun execute(name: String, args: JSONObject): JSONObject = withContext(Dispatchers.Main.immediate) {
        when (name) {
            "desktop_observe" -> observe(args.str("window_title").takeIf { it.isNotBlank() })
            "desktop_windows" -> windows()
            "desktop_invoke" -> invoke(args.str("element_id"))
            "desktop_set_value" -> setValue(args.str("element_id"), args.str("value"))
            "desktop_type" -> type(args.str("text"), args.str("element_id").takeIf { it.isNotBlank() })
            "desktop_click" -> click(args.opt("x"), args.opt("y"), args.str("element_id").takeIf { it.isNotBlank() })
            "desktop_scroll" -> scroll(args.str("direction", "down"), args.optInt("amount", 1).coerceIn(1, 10), args.opt("x"), args.opt("y"))
            "desktop_launch" -> launch(args.str("target"))
            "desktop_wait" -> {
                delay(args.optInt("ms", 300).coerceIn(0, 5000).toLong())
                JSONObject().put("ok", true).put("waited_ms", args.optInt("ms", 300).coerceIn(0, 5000))
            }
            else -> err("Android 版未实现工具 $name。")
        }
    }

    /** 动作执行后重新观察并生成给模型的观察文本；无法观察时如实返回错误说明。 */
    suspend fun observationText(windowTitle: String? = null): String = withContext(Dispatchers.Main.immediate) {
        val obs = observe(windowTitle?.takeIf { it.isNotBlank() })
        if (!obs.optBoolean("ok")) {
            "[界面观察] 无法读取当前界面：${obs.str("error")}"
        } else {
            formatObservation(obs)
        }
    }

    /* ----------------------------- 观察 ----------------------------- */

    private fun observe(windowTitle: String?): JSONObject {
        val svc = NaviAccessibilityService.current() ?: return err("无障碍服务未开启，无法观察界面。")
        val window = selectWindow(svc, windowTitle)
        val root = window?.root ?: try {
            svc.rootInActiveWindow
        } catch (_: Exception) {
            null
        } ?: return err("当前没有可读取的活动窗口。")
        releaseElements()
        val elements = JSONArray()
        val queue = ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
        queue.add(root to 0)
        var scanned = 0
        val start = System.currentTimeMillis()
        val deadline = start + OBSERVE_TIME_BUDGET_MS
        while (queue.isNotEmpty() && elements.length() < MAX_ELEMENTS && scanned < MAX_SCANNED && System.currentTimeMillis() < deadline) {
            val (node, depth) = queue.removeFirst()
            scanned += 1
            if (depth > MAX_DEPTH) continue
            val visible = try {
                node.isVisibleToUser
            } catch (_: Exception) {
                false
            }
            val text = node.text?.toString()?.trim().orEmpty()
            val desc = node.contentDescription?.toString()?.trim().orEmpty()
            val hint = try {
                node.hintText?.toString()?.trim().orEmpty()
            } catch (_: Exception) {
                ""
            }
            val clickable = node.isClickable
            val longClickable = node.isLongClickable
            val editable = node.isEditable
            val checkable = node.isCheckable
            val scrollable = node.isScrollable
            val isPassword = try {
                node.isPassword
            } catch (_: Exception) {
                false
            }
            val interesting = visible && (clickable || longClickable || editable || checkable || scrollable || text.isNotEmpty() || desc.isNotEmpty())
            if (interesting) {
                val id = "e${elements.length() + 1}"
                lastElements[id] = node
                val actions = JSONArray()
                val supportsClick = clickable || checkable
                if (supportsClick) actions.put("click")
                if (longClickable) actions.put("long_click")
                if (editable) actions.put("set_text")
                if (scrollable) actions.put("scroll")
                val rect = Rect()
                try {
                    node.getBoundsInScreen(rect)
                } catch (_: Exception) {
                }
                val cls = node.className?.toString() ?: ""
                val type = simpleType(cls, node.viewIdResourceName)
                val shownName = when {
                    isPassword -> "（密码框，内容已隐藏）"
                    text.isNotEmpty() -> text
                    desc.isNotEmpty() -> desc
                    hint.isNotEmpty() -> hint
                    else -> ""
                }
                elements.put(JSONObject().apply {
                    put("id", id)
                    put("type", type)
                    put("name", shownName.take(160))
                    put("value", if (isPassword) "" else if (editable) text.take(300) else "")
                    put("hint", hint.take(120))
                    put("actions", actions)
                    put("bounds", JSONArray().put(rect.left).put(rect.top).put(rect.right).put(rect.bottom))
                    put("enabled", node.isEnabled)
                    put("focused", node.isFocused)
                    put("editable", editable)
                    put("checked", if (checkable) try {
                        node.isChecked
                    } catch (_: Exception) {
                        false
                    } else false)
                    put("password", isPassword)
                })
            }
            for (i in 0 until node.childCount) {
                val child = try {
                    node.getChild(i)
                } catch (_: Exception) {
                    null
                } ?: continue
                queue.add(child to depth + 1)
            }
        }
        val winObj = try {
            JSONObject()
                .put("title", window?.title?.toString().orEmpty())
                .put("package", root.packageName?.toString().orEmpty())
                .put("is_active", window?.isActive ?: true)
        } catch (_: Exception) {
            JSONObject().put("title", "").put("package", "").put("is_active", true)
        }
        lastWindow = winObj
        val obs = JSONObject()
            .put("ok", true)
            .put("window", winObj)
            .put("elements", elements)
            .put("count", elements.length())
            .put("elapsed_ms", System.currentTimeMillis() - start)
            .put("note", "element_id 只对最新一次观察有效；如果没找到目标控件，可先 desktop_scroll 滚动或 desktop_click 点击坐标，再重新 desktop_observe。")
        lastObservation = obs
        return obs
    }

    private fun joinJson(arr: JSONArray?): String {
        if (arr == null) return ""
        val parts = ArrayList<String>(arr.length())
        for (i in 0 until arr.length()) {
            if (arr.isNull(i)) continue
            parts.add(arr.optString(i, ""))
        }
        return parts.joinToString(",")
    }

    private fun formatObservation(obs: JSONObject): String {
        val w = obs.optJSONObject("window") ?: JSONObject()
        val sb = StringBuilder()
        sb.append("[界面观察] 当前窗口：").append(w.str("title").ifEmpty { "（无标题）" })
            .append("（").append(w.str("package")).append("）\n")
        val elements = obs.arrOrNull("elements") ?: JSONArray()
        if (elements.length() == 0) {
            sb.append("（没有可交互或带文字的元素；可以尝试 desktop_click 坐标点击，或 desktop_launch 打开目标应用。）\n")
        } else {
            for (i in 0 until elements.length()) {
                val e = elements.optJSONObject(i) ?: continue
                val actions = joinJson(e.arrOrNull("actions"))
                val bounds = joinJson(e.arrOrNull("bounds"))
                sb.append(e.str("id")).append(" · ").append(e.str("type")).append(" · ")
                val name = e.str("name")
                sb.append("“").append(name).append("”")
                if (actions.isNotEmpty()) sb.append(" · actions=").append(actions)
                if (bounds.isNotEmpty()) sb.append(" · bounds=[").append(bounds).append("]")
                if (!e.optBoolean("enabled", true)) sb.append(" · disabled")
                if (e.optBoolean("focused", false)) sb.append(" · focused")
                if (e.optBoolean("checked", false)) sb.append(" · checked")
                if (e.str("value").isNotEmpty()) sb.append(" · value=“").append(e.str("value")).append("”")
                sb.append('\n')
            }
        }
        sb.append("（element_id 仅对最新一次观察有效；一次只执行一个 desktop_* 动作，动作后会自动重新观察。）")
        return sb.toString()
    }

    private fun selectWindow(svc: NaviAccessibilityService, title: String?): AccessibilityWindowInfo? {
        val windows: List<AccessibilityWindowInfo> = try {
            svc.windows ?: emptyList()
        } catch (_: Exception) {
            emptyList()
        }
        if (title != null) {
            windows.firstOrNull { w ->
                val t = w.title?.toString() ?: ""
                t.contains(title, ignoreCase = true) && w.root != null
            }?.let { return it }
        }
        return windows.firstOrNull { it.isActive && it.root != null }
            ?: windows.firstOrNull { it.root != null }
    }

    private fun releaseElements() {
        if (Build.VERSION.SDK_INT < 33) {
            for (n in lastElements.values) {
                try {
                    @Suppress("DEPRECATION")
                    n.recycle()
                } catch (_: Exception) {
                }
            }
        }
        lastElements.clear()
    }

    private fun simpleType(className: String, viewId: String?): String {
        val simple = className.substringAfterLast('.')
        val short = when {
            simple.contains("EditText", true) || simple.contains("AutoCompleteTextView", true) -> "输入框"
            simple.contains("Button", true) -> "按钮"
            simple.contains("CheckBox", true) || simple.contains("Switch", true) || simple.contains("ToggleButton", true) -> "开关"
            simple.contains("TextView", true) -> "文本"
            simple.contains("ImageView", true) -> "图片"
            simple.contains("RecyclerView", true) || simple.contains("ListView", true) || simple.contains("ScrollView", true) -> "列表"
            simple.contains("WebView", true) -> "网页"
            else -> simple.ifEmpty { "控件" }
        }
        val idPart = viewId?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
        return if (idPart != null) "$short($idPart)" else short
    }

    /* ----------------------------- 动作 ----------------------------- */

    private fun invoke(elementId: String): JSONObject {
        val node = lastElements[elementId] ?: return err("找不到元素 $elementId，请重新 desktop_observe。")
        var ok = false
        if (node.isClickable || node.isCheckable) {
            ok = try {
                node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            } catch (_: Exception) {
                false
            }
        }
        if (!ok) {
            // 文本节点不可点时，向上找最近的可点击父容器（与桌面版按语义点击近似）。
            var parent = try {
                node.parent
            } catch (_: Exception) {
                null
            }
            var depth = 0
            while (parent != null && depth < 4) {
                if (parent.isClickable) {
                    ok = try {
                        parent.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                    } catch (_: Exception) {
                        false
                    }
                    if (ok) break
                }
                parent = try {
                    parent.parent
                } catch (_: Exception) {
                    null
                }
                depth += 1
            }
        }
        if (!ok) return err("元素 $elementId 不支持语义点击（actions 中没有 click，或其父容器也不可点击）。可以重新 desktop_observe，或改用 desktop_click 按 bounds 坐标点击。")
        return JSONObject().put("ok", true).put("element_id", elementId).put("action", "click").put("note", "已执行点击；界面可能需要短暂停留，下一步可 desktop_wait 或 desktop_observe。")
    }

    private fun setValue(elementId: String, value: String): JSONObject {
        if (value.length > 2000) return err("填写内容过长（上限 2000 字）。")
        val node = lastElements[elementId] ?: return err("找不到元素 $elementId，请重新 desktop_observe。")
        if (!node.isEditable) return err("元素 $elementId 不是可编辑输入框（editable=false），不能填写。")
        val started = performSetText(node, value)
        if (!started) return err("系统拒绝向元素 $elementId 写入文字（ACTION_SET_TEXT 失败）。")
        try {
            node.refresh()
        } catch (_: Exception) {
        }
        val readBack = try {
            node.text?.toString() ?: ""
        } catch (_: Exception) {
            ""
        }
        if (readBack != value) {
            return JSONObject()
                .put("ok", false)
                .put("error", "填写后读回校验不一致：期望“${value.take(80)}”，实际读回“${readBack.take(80)}”。可能输入框有长度限制、格式限制或拒绝输入。")
                .put("value", readBack)
                .put("expected", value)
                .put("element_id", elementId)
        }
        return JSONObject().put("ok", true).put("element_id", elementId).put("value", readBack).put("action", "set_text").put("verified", true)
    }

    private fun performSetText(node: AccessibilityNodeInfo, value: String): Boolean {
        return try {
            val args = Bundle()
            args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value)
            node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        } catch (_: Exception) {
            false
        }
    }

    private fun type(text: String, elementId: String?): JSONObject {
        if (text.isEmpty()) return err("text 不能为空。")
        if (elementId != null) {
            val node = lastElements[elementId] ?: return err("找不到元素 $elementId，请重新 desktop_observe。")
            if (!node.isEditable) return err("元素 $elementId 不是可编辑输入框（editable=false）。")
            val existing = node.text?.toString() ?: ""
            val result = setValue(elementId, existing + text)
            return if (result.optBoolean("ok")) result.put("action", "type") else result
        }
        val svc = NaviAccessibilityService.current() ?: return err("无障碍服务未开启。")
        val root = try {
            svc.rootInActiveWindow
        } catch (_: Exception) {
            null
        } ?: return err("当前没有可读取的活动窗口。")
        var focused: AccessibilityNodeInfo? = null
        try {
            val f = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
            if (f != null && f.isEditable) focused = f
        } catch (_: Exception) {
        }
        if (focused == null) {
            // BFS 找第一个 focused 且 editable 的节点。
            val queue = ArrayDeque<AccessibilityNodeInfo>()
            queue.add(root)
            var scanned = 0
            while (queue.isNotEmpty() && scanned < 300) {
                val n = queue.removeFirst()
                scanned += 1
                if (n.isFocused && n.isEditable) {
                    focused = n
                    break
                }
                for (i in 0 until n.childCount) {
                    try {
                        n.getChild(i)?.let { queue.add(it) }
                    } catch (_: Exception) {
                    }
                }
            }
        }
        val node = focused ?: return err("没有找到已聚焦的输入框。请先 desktop_observe，把 editable=true 的 element_id 传给 desktop_type 或 desktop_set_value。")
        val existing = node.text?.toString() ?: ""
        val target = existing + text
        if (target.length > 2000) return err("填写内容过长（上限 2000 字）。")
        if (!performSetText(node, target)) return err("系统拒绝向当前输入框写入文字（ACTION_SET_TEXT 失败）。")
        try {
            node.refresh()
        } catch (_: Exception) {
        }
        val readBack = node.text?.toString() ?: ""
        if (!readBack.endsWith(text)) {
            return JSONObject().put("ok", false)
                .put("error", "输入后读回校验不一致：期望以“${text.take(60)}”结尾，实际读回“${readBack.take(80)}”。")
                .put("value", readBack)
        }
        return JSONObject().put("ok", true).put("action", "type").put("value", readBack).put("verified", true)
    }

    private suspend fun click(x: Any?, y: Any?, elementId: String?): JSONObject {
        if (elementId != null) return invoke(elementId)
        val fx = toFloat(x)
        val fy = toFloat(y)
        if (fx == null || fy == null) return err("desktop_click 需要坐标 (x, y) 或 element_id。")
        val ok = tap(fx, fy)
        return if (ok) JSONObject().put("ok", true).put("action", "tap").put("x", fx).put("y", fy)
        else err("坐标点击失败（dispatchGesture 被系统拒绝或取消）。")
    }

    private suspend fun tap(x: Float, y: Float): Boolean {
        val svc = NaviAccessibilityService.current() ?: return false
        return suspendCancellableCoroutine { cont ->
            try {
                val path = Path().apply { moveTo(x, y) }
                val gesture = GestureDescription.Builder()
                    .addStroke(GestureDescription.StrokeDescription(path, 0, 60))
                    .build()
                val accepted = svc.dispatchGesture(gesture, object : AccessibilityService.GestureResultCallback() {
                    override fun onCompleted(gestureDescription: GestureDescription?) {
                        if (cont.isActive) cont.resume(true)
                    }

                    override fun onCancelled(gestureDescription: GestureDescription?) {
                        if (cont.isActive) cont.resume(false)
                    }
                }, null)
                if (!accepted && cont.isActive) cont.resume(false)
            } catch (_: Exception) {
                if (cont.isActive) cont.resume(false)
            }
        }
    }

    private suspend fun scroll(direction: String, amount: Int, x: Any?, y: Any?): JSONObject {
        val svc = NaviAccessibilityService.current() ?: return err("无障碍服务未开启。")
        val dir = direction.lowercase(Locale.ROOT)
        val forward = dir == "down" || dir == "right" || dir == "forward" || dir == "next"
        val backward = dir == "up" || dir == "left" || dir == "back" || dir == "previous"
        if (!forward && !backward) return err("direction 只支持 down / up / left / right。")
        val action = if (forward) AccessibilityNodeInfo.ACTION_SCROLL_FORWARD else AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD

        // 优先在最近一次观察到的元素中找：坐标命中的最小 scrollable 元素 → 任一 scrollable 元素。
        var target: AccessibilityNodeInfo? = null
        val px = toFloat(x)
        val py = toFloat(y)
        val candidates = ArrayList<Pair<AccessibilityNodeInfo, Rect>>()
        for (node in lastElements.values) {
            if (!node.isScrollable) continue
            val r = Rect()
            try {
                node.getBoundsInScreen(r)
            } catch (_: Exception) {
                continue
            }
            candidates.add(node to r)
        }
        if (px != null && py != null && candidates.isNotEmpty()) {
            target = candidates.filter { it.second.contains(px.toInt(), py.toInt()) }
                .minByOrNull { (it.second.width().toLong() * it.second.height()) }?.first
        }
        if (target == null) target = candidates.firstOrNull()?.first
        if (target == null) {
            // 在活动窗口里 BFS 找第一个 scrollable 节点。
            val root = try {
                svc.rootInActiveWindow
            } catch (_: Exception) {
                null
            }
            if (root != null) {
                val queue = ArrayDeque<AccessibilityNodeInfo>()
                queue.add(root)
                var scanned = 0
                while (queue.isNotEmpty() && scanned < 400) {
                    val n = queue.removeFirst()
                    scanned += 1
                    if (n.isScrollable) {
                        target = n
                        break
                    }
                    for (i in 0 until n.childCount) {
                        try {
                            n.getChild(i)?.let { queue.add(it) }
                        } catch (_: Exception) {
                        }
                    }
                }
            }
        }
        if (target != null) {
            var done = 0
            for (i in 0 until amount) {
                val ok = try {
                    target.performAction(action)
                } catch (_: Exception) {
                    false
                }
                if (!ok) break
                done += 1
                delay(120)
            }
            if (done > 0) return JSONObject().put("ok", true).put("action", "scroll").put("direction", dir).put("scrolled", done)
        }
        // 没有可滚动语义节点但给了坐标：用滑动手势。
        if (px != null && py != null) {
            val ok = swipe(px, py, forward, dir == "left" || dir == "right")
            if (ok) return JSONObject().put("ok", true).put("action", "swipe").put("direction", dir)
        }
        return err("没有找到可滚动区域（scrollable 元素）。请先 desktop_observe 查看 actions 含 scroll 的元素，或提供可滑动区域的坐标。")
    }

    private suspend fun swipe(x: Float, y: Float, forward: Boolean, horizontal: Boolean): Boolean {
        val svc = NaviAccessibilityService.current() ?: return false
        val span = 300f
        val delta = if (forward) -span else span // 内容向前滚动 = 手指从下往上/从右往左滑
        return suspendCancellableCoroutine { cont ->
            try {
                val path = Path()
                if (horizontal) {
                    path.moveTo(x - delta / 2, y)
                    path.lineTo(x + delta / 2, y)
                } else {
                    path.moveTo(x, y - delta / 2)
                    path.lineTo(x, y + delta / 2)
                }
                val gesture = GestureDescription.Builder()
                    .addStroke(GestureDescription.StrokeDescription(path, 0, 260))
                    .build()
                val accepted = svc.dispatchGesture(gesture, object : AccessibilityService.GestureResultCallback() {
                    override fun onCompleted(gestureDescription: GestureDescription?) {
                        if (cont.isActive) cont.resume(true)
                    }

                    override fun onCancelled(gestureDescription: GestureDescription?) {
                        if (cont.isActive) cont.resume(false)
                    }
                }, null)
                if (!accepted && cont.isActive) cont.resume(false)
            } catch (_: Exception) {
                if (cont.isActive) cont.resume(false)
            }
        }
    }

    private fun launch(target: String): JSONObject {
        val t = target.trim()
        if (t.isEmpty()) return err("target 不能为空（应用名、包名或 http/https 网址）。")
        if (Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(t)) {
            return try {
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(t)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(intent)
                JSONObject().put("ok", true).put("action", "launch_url").put("target", t)
            } catch (e: Exception) {
                err("没有可以打开该网址的浏览器：${e.message ?: "未知错误"}")
            }
        }
        val pm = context.packageManager
        val mainIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val activities = try {
            pm.queryIntentActivities(mainIntent, 0)
        } catch (_: Exception) {
            emptyList()
        }
        data class AppEntry(val label: String, val pkg: String, val activity: String)
        val apps = activities.mapNotNull { ri ->
            val act = ri.activityInfo ?: return@mapNotNull null
            val label = try {
                ri.loadLabel(pm).toString()
            } catch (_: Exception) {
                act.packageName
            }
            AppEntry(label, act.packageName, act.name)
        }
        val lower = t.lowercase(Locale.ROOT)
        val exact = apps.firstOrNull { it.pkg.equals(t, true) || it.label.equals(t, true) }
        val contains = exact ?: apps.firstOrNull { it.label.lowercase(Locale.ROOT).contains(lower) || it.pkg.lowercase(Locale.ROOT).contains(lower) }
        val hit = contains ?: return err("没有找到名为“$t”的可启动应用（按应用名或包名匹配）。")
        return try {
            val intent = pm.getLaunchIntentForPackage(hit.pkg) ?: Intent().setClassName(hit.pkg, hit.activity)
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            JSONObject().put("ok", true).put("action", "launch_app").put("launched", hit.label).put("package", hit.pkg)
        } catch (e: Exception) {
            err("已找到应用 ${hit.label}，但系统拒绝启动：${e.message ?: "未知错误"}")
        }
    }

    private fun windows(): JSONObject {
        val svc = NaviAccessibilityService.current() ?: return err("无障碍服务未开启。")
        val list = JSONArray()
        try {
            val wins = svc.windows ?: emptyList()
            for (w in wins) {
                val root = w.root
                val rect = Rect()
                try {
                    w.getBoundsInScreen(rect)
                } catch (_: Exception) {
                }
                list.put(JSONObject().apply {
                    put("title", w.title?.toString().orEmpty())
                    put("package", root?.packageName?.toString().orEmpty())
                    put("active", w.isActive)
                    put("type", when (w.type) {
                        AccessibilityWindowInfo.TYPE_APPLICATION -> "application"
                        AccessibilityWindowInfo.TYPE_INPUT_METHOD -> "input_method"
                        AccessibilityWindowInfo.TYPE_SYSTEM -> "system"
                        AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY -> "accessibility_overlay"
                        else -> "other"
                    })
                    put("bounds", JSONArray().put(rect.left).put(rect.top).put(rect.right).put(rect.bottom))
                })
            }
        } catch (_: Exception) {
        }
        return JSONObject().put("ok", true).put("windows", list).put("count", list.length())
            .put("note", "Android 只列出当前可交互的可见窗口（无障碍窗口列表），不是系统全部窗口或最近任务。")
    }

    private fun toFloat(v: Any?): Float? = when (v) {
        is Number -> v.toFloat()
        is String -> v.trim().toFloatOrNull()
        else -> null
    }

    private fun err(message: String): JSONObject = JSONObject().put("ok", false).put("error", message)

    companion object {
        private const val MAX_ELEMENTS = 160
        private const val MAX_SCANNED = 900
        private const val OBSERVE_TIME_BUDGET_MS = 150L
        private const val MAX_DEPTH = 40
    }
}