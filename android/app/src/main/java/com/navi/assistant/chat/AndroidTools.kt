package com.navi.assistant.chat

import org.json.JSONArray
import org.json.JSONObject

/**
 * Android 首版实际声明给模型的工具：只包含已实现的 web_search 与 P7 无障碍桌面工具子集。
 * 未实现的桌面版工具（desktop_screenshot / desktop_key / desktop_drag / desktop_move / desktop_focus）一律不声明。
 */
object AndroidTools {
    fun tool(name: String, description: String, properties: JSONObject, required: List<String> = emptyList()): JSONObject {
        val params = JSONObject()
            .put("type", "object")
            .put("properties", properties)
        if (required.isNotEmpty()) params.put("required", JSONArray(required))
        return JSONObject().put("type", "function").put(
            "function",
            JSONObject().put("name", name).put("description", description).put("parameters", params)
        )
    }

    /** 桌面界面操作工具仅在完全开放且开启“操作电脑”时允许；web_search 不受 computerControl 限制。 */
    fun desktopAllowed(permission: String, computerControl: Boolean): Boolean = permission == "full" && computerControl

    fun build(webSearchTool: JSONObject?, desktopAllowed: Boolean, automationAvailable: Boolean): JSONArray? {
        val list = ArrayList<JSONObject>()
        if (webSearchTool != null) list.add(webSearchTool)
        if (desktopAllowed && automationAvailable) list.addAll(desktopTools())
        if (list.isEmpty()) return null
        val arr = JSONArray()
        for (t in list) arr.put(t)
        return arr
    }

    fun desktopTools(): List<JSONObject> = listOf(
        tool(
            "desktop_observe",
            "观察当前 Android 屏幕窗口，返回带编号的界面元素列表（e1、e2…，含类型、文字、可执行动作 actions、屏幕坐标 bounds）。需要查看或操作界面时先调用它；element_id 只对最新一次观察有效。",
            JSONObject().put("window_title", JSONObject().put("type", "string").put("description", "可选；要观察的窗口标题关键词，不填则观察当前活动窗口。"))
        ),
        tool(
            "desktop_windows",
            "列出当前可交互的可见窗口（标题、包名、是否活动、范围）。Android 只返回系统无障碍窗口列表，不是全部应用或最近任务。",
            JSONObject()
        ),
        tool(
            "desktop_invoke",
            "对 desktop_observe 返回的某个元素执行语义点击（无障碍 ACTION_CLICK）；文本节点不可点时会尝试最近的可点击父容器。",
            JSONObject().put("element_id", JSONObject().put("type", "string").put("description", "最新一次 desktop_observe 返回的元素编号，例如 e3")),
            listOf("element_id")
        ),
        tool(
            "desktop_set_value",
            "把普通输入框（editable=true）的内容替换为指定文字（ACTION_SET_TEXT），并立即读回校验是否一致；不一致会返回 ok:false 与实际读回值。",
            JSONObject()
                .put("element_id", JSONObject().put("type", "string").put("description", "最新一次 desktop_observe 中 editable=true 的元素编号"))
                .put("value", JSONObject().put("type", "string").put("description", "要填入的完整文字（最多 2000 字）")),
            listOf("element_id", "value")
        ),
        tool(
            "desktop_type",
            "向已聚焦的输入框追加文字；传 element_id 时向指定可编辑元素追加。写入后会读回校验。适合搜索框、聊天输入框、备忘录等。",
            JSONObject()
                .put("element_id", JSONObject().put("type", "string").put("description", "可选；指定可编辑元素的编号，不填则使用当前已聚焦的输入框"))
                .put("text", JSONObject().put("type", "string").put("description", "要输入的文字")),
            listOf("text")
        ),
        tool(
            "desktop_click",
            "按屏幕坐标点击（无障碍手势 dispatchGesture）。当元素列表里没有可点击目标（例如游戏、自绘界面）时使用；也可以直接传 element_id 走语义点击。坐标取自 desktop_observe 的 bounds（屏幕像素）。",
            JSONObject()
                .put("x", JSONObject().put("type", "number").put("description", "横坐标（屏幕像素）"))
                .put("y", JSONObject().put("type", "number").put("description", "纵坐标（屏幕像素）"))
                .put("element_id", JSONObject().put("type", "string").put("description", "可选；直接对元素执行语义点击，与 x/y 二选一")),
            emptyList()
        ),
        tool(
            "desktop_scroll",
            "滚动可滚动区域（无障碍 ACTION_SCROLL_FORWARD/BACKWARD）；指定坐标时优先滚动该坐标命中的可滚动元素，没有语义滚动节点时改用滑动手势。",
            JSONObject()
                .put("direction", JSONObject().put("type", "string").put("enum", JSONArray().put("down").put("up").put("left").put("right")).put("description", "滚动方向：down 向后/向下看更多内容，up 向前/向上返回。"))
                .put("amount", JSONObject().put("type", "integer").put("description", "滚动次数，1–10，默认 1。"))
                .put("x", JSONObject().put("type", "number").put("description", "可选；滑动区域中心横坐标"))
                .put("y", JSONObject().put("type", "number").put("description", "可选；滑动区域中心纵坐标")),
            listOf("direction")
        ),
        tool(
            "desktop_launch",
            "打开应用或网址：target 可以安装包名（如 com.android.settings）、应用名（如“设置”“相机”），或 http/https 网址（用系统浏览器打开）。",
            JSONObject().put("target", JSONObject().put("type", "string").put("description", "应用名、包名或 http/https 网址")),
            listOf("target")
        ),
        tool(
            "desktop_wait",
            "等待一小段时间（毫秒，0–5000），用于界面加载、页面跳转或动画结束后再观察。",
            JSONObject().put("ms", JSONObject().put("type", "integer").put("description", "等待毫秒数，默认 300，最大 5000")),
            emptyList()
        ),
    )

    fun label(name: String): String = when (name) {
        "web_search" -> "联网查询"
        "desktop_observe" -> "观察界面"
        "desktop_windows" -> "查看窗口"
        "desktop_invoke" -> "点击元素"
        "desktop_set_value" -> "填写内容"
        "desktop_type" -> "输入文字"
        "desktop_click" -> "点击坐标"
        "desktop_scroll" -> "滚动界面"
        "desktop_launch" -> "打开应用"
        "desktop_wait" -> "等待"
        else -> name
    }
}