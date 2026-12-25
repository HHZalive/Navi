package com.navi.assistant.chat

import android.os.SystemClock
import com.navi.assistant.automation.AutomationEngine
import com.navi.assistant.data.Catalog
import com.navi.assistant.data.ConfigStore
import com.navi.assistant.data.LocalOptions
import com.navi.assistant.media.AttachmentHandler
import com.navi.assistant.media.ImagePart
import com.navi.assistant.net.NaviAbortException
import com.navi.assistant.net.NaviException
import com.navi.assistant.net.OpenAiClient
import com.navi.assistant.net.PrepareOptions
import com.navi.assistant.screen.ScreenBlocks
import com.navi.assistant.screen.ScreenCaptureCoordinator
import com.navi.assistant.screen.ScreenContext
import com.navi.assistant.screen.ScreenIntent
import com.navi.assistant.screen.ScreenOutcome
import com.navi.assistant.util.arrOrNull
import com.navi.assistant.util.deepCopy
import com.navi.assistant.util.objOrNull
import com.navi.assistant.util.objectList
import com.navi.assistant.util.objects
import com.navi.assistant.util.str
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.Call
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.max

interface ChatCallbacks {
    fun onConversationChanged(messages: JSONArray)
    fun onLiveUpdate(live: JSONObject)
    fun onRuntimeChanged(runtime: JSONObject)
    fun onTurnFinished(message: JSONObject, status: String, error: String)
}

/**
 * Android 对话编排：对应桌面版 main.js 的 “发送消息 → 构建上下文 → 流式调用 → 工具循环 → 落盘”。
 * 约束：
 * - 权限三档在原生层强制执行（chat 拒绝附件/读屏/工具；restricted 仅允许授权目录里选中的文件且不读屏不操作界面；full 才可读屏/操作界面）；
 * - 首版只声明 Android 真正实现了的工具（web_search + P7 无障碍子集），不声明 desktop_screenshot 等未实现工具；
 * - 流式期间周期落盘；取消立即中断 OkHttp Call；历史只保留最近 40 条消息（与桌面 MAX_MESSAGES 一致）。
 */
class ChatEngine(
    private val store: ConfigStore,
    private val catalog: Catalog,
    private val attachments: AttachmentHandler,
    private val automation: AutomationEngine,
    private val screen: ScreenCaptureCoordinator,
    private val callbacks: ChatCallbacks,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val stateLock = Any()

    @Volatile
    private var activeTurn: Turn? = null

    @Volatile
    private var activeCoroutine: kotlinx.coroutines.Job? = null

    @Volatile
    private var preparing = false

    private class ToolLogEntry(val json: JSONObject)

    private class Turn(
        val messageId: String,
        val providerId: String,
        val providerName: String,
        val model: String,
        val baseUrl: String,
        val apiKey: String,
        val thinking: String,
        val permissionMode: String,
        val allowedDirectory: String,
        val localOptions: JSONObject?,
        val startedAt: Long,
    ) {
        @Volatile var cancelled: Boolean = false
        @Volatile var call: Call? = null
        @Volatile var phase: String = "starting"
        @Volatile var statusText: String = ""
        @Volatile var liveText: String = ""
        @Volatile var reasoningSeen: Boolean = false
        @Volatile var lastLiveAt: Long = 0
        @Volatile var lastPersistAt: Long = 0
        @Volatile var imageCount: Int = 0
        @Volatile var usage: JSONObject? = null
        @Volatile var toolsUnsupported: Boolean = false
        @Volatile var visionFallback: Boolean = false
        @Volatile var contextUsed: JSONObject? = null
        val finishedStepsText: StringBuilder = StringBuilder()
        val toolsLog: MutableList<JSONObject> = ArrayList()

        fun combinedText(): String {
            val done = finishedStepsText.toString()
            val live = liveText
            return when {
                done.isEmpty() -> live
                live.isEmpty() -> done
                done.endsWith("\n") -> done + live
                else -> "$done\n\n$live"
            }
        }

        fun toolsSnapshot(): JSONArray {
            val arr = JSONArray()
            for (t in toolsLog) arr.put(JSONObject(t.toString()))
            return arr
        }
    }

    /* ----------------------------- 对外接口 ----------------------------- */

    fun isRunning(): Boolean = activeTurn != null

    fun runtimeJson(): JSONObject {
        val turn = activeTurn
        return JSONObject().put("running", turn != null).put("activeId", turn?.messageId ?: JSONObject.NULL)
    }

    fun liveSnapshot(): JSONObject? {
        val turn = activeTurn ?: return null
        return buildLive(turn)
    }

    fun cancel(): Boolean {
        val turn = activeTurn ?: return false
        turn.cancelled = true
        try {
            turn.call?.cancel()
        } catch (_: Exception) {
        }
        try {
            activeCoroutine?.cancel()
        } catch (_: Exception) {
        }
        return true
    }

    fun clearConversation(): JSONObject {
        synchronized(stateLock) {
            if (activeTurn != null || preparing) return JSONObject().put("ok", false).put("error", "任务还在进行中，请先停止或等完成后再清空对话。")
            store.clearConversation()
        }
        callbacks.onConversationChanged(JSONArray())
        return JSONObject().put("ok", true)
    }

    fun shutdown() {
        cancel()
        scope.cancel()
    }

    /* ----------------------------- 发送入口 ----------------------------- */

    suspend fun sendMessage(rawText: String, rawPaths: List<String>): JSONObject {
        val text = rawText.trim()
        if (text.length > MAX_INPUT_CHARS) return err("消息过长，请控制在 $MAX_INPUT_CHARS 字以内。")
        val paths = rawPaths.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        if (text.isEmpty() && paths.isEmpty()) return err("先输入内容，或添加图片/文件再发送。")
        if (paths.size > AttachmentHandler.MAX_FILES) return err("一次最多发送 ${AttachmentHandler.MAX_FILES} 个附件。")

        synchronized(stateLock) {
            if (activeTurn != null || preparing) return err("上一个任务还在进行中，请稍等或点击停止。")
            preparing = true
        }
        try {
            val cfg = store.config()
            val providerId = cfg.str("provider")
            val item = catalog.provider(providerId) ?: return err("未知的 AI 来源，请到设置中重新选择。")
            if (item.str("kind") == "web") return err("Android 首版暂不支持网页账号额度，请改用 API 或本地模型。")
            val pcfg = cfg.objOrNull("providers")?.objOrNull(providerId) ?: return err("配置缺少该来源，请到设置中重新保存。")
            val baseUrl = pcfg.str("baseUrl").trim()
            val model = pcfg.str("model").trim()
            val localOptions = if (item.str("kind") == "local") LocalOptions.normalize(pcfg.objOrNull("localOptions"), catalog.localDefaultOptions, catalog.localEngineIds) else null
            val thinking = pcfg.str("thinking", "medium")
            val apiKey = store.apiKey(providerId)
            if (baseUrl.isEmpty()) return err("请先在设置里填写接口地址。")
            if (!Catalog.isValidHttpUrl(baseUrl)) return err("接口地址需要以 http:// 或 https:// 开头。")
            if (model.isEmpty()) return err("请先在设置里填写模型名称。")
            if (item.str("kind") == "api" && !item.optBoolean("keyOptional", false) && apiKey.isEmpty()) return err("请先在设置里填写 ${item.str("name")} 的 API Key。")

            val permission = cfg.str("permissionMode", "full")
            val allowedDirectory = cfg.str("allowedDirectory")
            if (permission == "chat" && paths.isNotEmpty()) return err("当前权限为“仅限聊天”，不能发送图片或文件。")
            if (permission == "restricted" && allowedDirectory.isEmpty()) return err("限制区域还没有选择文件夹，请先到设置中选择。")
            for (p in paths) {
                val deny = attachments.checkReadable(p, permission, allowedDirectory)
                if (deny != null) return err(deny)
            }
            val computerControl = cfg.optBoolean("computerControl", true)
            val autoScreen = permission == "full" && cfg.optBoolean("screenContext", false)
            val explicitScreen = ScreenIntent.requestsScreen(text)
            val wantScreen = permission == "full" && (autoScreen || explicitScreen)

            // 读屏：每次读取都弹系统录屏授权（Android 14+ 一次授权只允许一次捕获）。
            var screenCtx: ScreenContext? = null
            var screenDenied = false
            var screenFailure = ""
            if (wantScreen) {
                when (val outcome = screen.capture()) {
                    is ScreenOutcome.Success -> screenCtx = outcome.context
                    is ScreenOutcome.Denied -> screenDenied = true
                    is ScreenOutcome.Failed -> screenFailure = outcome.error
                }
            }
            if (screenDenied && explicitScreen) {
                return err("未授权屏幕读取，本条消息未发送。请重新发送，并在系统弹窗中点击“允许”。")
            }

            val payload = attachments.buildPayload(paths, permission, allowedDirectory)
            if (payload.errors.isNotEmpty() && payload.files.length() == 0) {
                return err(payload.errors.first())
            }

            // 图片：附件图片 + 屏幕截图。
            val images = ArrayList<ImagePart>()
            images.addAll(payload.images)
            var screenImage: ImagePart? = null
            screenCtx?.let { ctx ->
                try {
                    screenImage = attachments.encodeBitmap(ctx.bitmap, "screen.jpg")
                } catch (_: Throwable) {
                    screenImage = null
                }
                try {
                    ctx.bitmap.recycle()
                } catch (_: Exception) {
                }
            }
            if (screenImage != null) images.add(screenImage)

            val extraBlocks = ArrayList<String>()
            extraBlocks.addAll(payload.blocks)
            if (screenCtx != null) extraBlocks.add(ScreenBlocks.build(screenCtx, text, screenImage != null))
            val combinedExtra = extraBlocks.filter { it.isNotBlank() }.joinToString("\n\n")
            val requestText = when {
                combinedExtra.isEmpty() -> text
                text.isEmpty() -> combinedExtra
                else -> "$combinedExtra\n\n用户消息：$text"
            }

            // 系统提示词。
            val desktopToolsAllowed = AndroidTools.desktopAllowed(permission, computerControl)
            val automationAvailable = desktopToolsAllowed && automation.isConnected()
            val tools = AndroidTools.build(catalog.webSearchTool, desktopToolsAllowed, automation.isConnected())
            val basePrompt = normalizePrompt(pcfg.str("systemPrompt", catalog.defaultSystemPrompt))
            val systemPrompt = buildSystemPrompt(
                basePrompt, permission, catalog.permissionLabel(permission), screenCtx,
                tools != null, automationAvailable, images.size
            )

            // 历史与请求消息。
            val history = JSONArray()
            for (m in store.messages().objectList()) {
                val role = m.str("role")
                val t = m.str("text").trim()
                if (t.isEmpty()) continue
                if (role == "user") {
                    history.put(JSONObject().put("role", "user").put("text", t))
                } else if (role == "assistant") {
                    val status = m.str("status")
                    if (status == "pending") continue
                    history.put(JSONObject().put("role", "assistant").put("text", t))
                }
            }
            history.put(JSONObject().put("role", "user").put("text", requestText))
            val prepareOpts = if (providerId == "local") {
                PrepareOptions(contextLength = localOptions?.optInt("contextLength", 0) ?: 0, maxTokens = localOptions?.optInt("maxTokens", 0) ?: 0)
            } else PrepareOptions()
            val requestMessages = OpenAiClient.prepareMessages(history, systemPrompt, prepareOpts)
            val baseMessages = withImages(requestMessages, images)
            val contextUsedJson: JSONObject? = screenCtx?.let { ctx ->
                JSONObject()
                    .put("title", ctx.title)
                    .put("processName", ctx.appLabel)
                    .put("screenshot", screenImage != null)
                    .put("screenCount", ctx.detectedDisplays)
                    .put("capturedDisplays", ctx.capturedDisplays)
                    .put("width", ctx.width)
                    .put("height", ctx.height)
                    .put("ocr", ctx.ocrText.isNotEmpty())
            }

            // 落盘用户消息与待完成的助手消息。
            val now = System.currentTimeMillis()
            val userMsg = JSONObject().apply {
                put("id", ConfigStore.newId("u"))
                put("role", "user")
                put("text", text)
                put("ts", now)
                put("providerId", providerId)
                put("model", model)
                put("meta", JSONObject().put("attachments", payload.files))
            }
            val assistantId = ConfigStore.newId("a")
            val assistantMsg = JSONObject().apply {
                put("id", assistantId)
                put("role", "assistant")
                put("text", "")
                put("ts", now)
                put("providerId", providerId)
                put("providerName", item.str("providerName").ifEmpty { catalog.providerName(providerId) })
                put("model", model)
                put("status", "pending")
                put("error", "")
                put("meta", JSONObject().apply {
                    put("startedAt", now)
                    put("thinking", thinking)
                    put("thinkingLabel", catalog.thinkingLabel(thinking))
                    put("permissionMode", permission)
                    put("permissionLabel", catalog.permissionLabel(permission))
                    put("allowedDirectory", allowedDirectory)
                    put("computerControl", computerControl)
                    put("imageCount", images.size)
                    put("files", payload.files)
                    put("tools", JSONArray())
                    if (contextUsedJson != null) put("contextUsed", contextUsedJson)
                })
            }
            store.addMessages(userMsg, assistantMsg)

            val turn = Turn(
                messageId = assistantId,
                providerId = providerId,
                providerName = catalog.providerName(providerId),
                model = model,
                baseUrl = baseUrl,
                apiKey = apiKey,
                thinking = thinking,
                permissionMode = permission,
                allowedDirectory = allowedDirectory,
                localOptions = localOptions,
                startedAt = now,
            )
            turn.imageCount = images.size
            turn.contextUsed = contextUsedJson
            synchronized(stateLock) { activeTurn = turn; preparing = false }
            callbacks.onConversationChanged(store.messages())
            callbacks.onRuntimeChanged(runtimeJson())
            activeCoroutine = scope.launch { runTurn(turn, baseMessages, tools, desktopToolsAllowed) }

            val contextOut = screenCtx?.let { ctx ->
                JSONObject()
                    .put("title", ctx.title)
                    .put("processName", ctx.appLabel)
                    .put("screenshot", screenImage != null)
                    .put("screenCount", ctx.detectedDisplays)
                    .put("capturedDisplays", ctx.capturedDisplays)
            }
            val res = JSONObject().put("ok", true).put("messageId", assistantId).put("files", payload.files)
            if (contextOut != null) res.put("context", contextOut)
            return res
        } catch (e: Exception) {
            return err("发送失败：${e.message ?: "未知错误"}")
        } finally {
            synchronized(stateLock) { if (activeTurn == null) preparing = false }
        }
    }

    /* ----------------------------- 主循环 ----------------------------- */

    private suspend fun runTurn(turn: Turn, baseMessages: JSONArray, initialTools: JSONArray?, allowDesktopTools: Boolean) {
        var status = "error"
        var finalText = ""
        var finalError = "请求未能完成，请稍后重试。"
        var errorCode = ""
        var working = JSONArray(baseMessages.toString())
        var tools = initialTools
        var fallbackTriedTools = false
        var fallbackTriedVision = false
        var completed = false
        try {
            var steps = 0
            while (steps < MAX_STEPS) {
                if (turn.cancelled) throw NaviAbortException()
                steps += 1
                turn.liveText = ""
                turn.phase = "starting"
                turn.statusText = ""
                publishLive(turn, force = true)

                val result = try {
                    OpenAiClient.streamChat(
                        baseUrl = turn.baseUrl,
                        model = turn.model,
                        apiKey = turn.apiKey,
                        messages = working,
                        thinking = turn.thinking,
                        providerId = turn.providerId,
                        localOptions = turn.localOptions,
                        tools = tools,
                        toolChoice = "auto",
                        onCall = { call ->
                            turn.call = call
                            if (turn.cancelled) call.cancel()
                        },
                        onDelta = { _, full, reasoning ->
                            if (reasoning.isNotEmpty()) turn.reasoningSeen = true
                            turn.liveText = full
                            turn.phase = if (full.isEmpty()) "thinking" else "streaming"
                            publishLive(turn)
                            persistLive(turn)
                        },
                    )
                } catch (e: NaviException) {
                    turn.call = null
                    if (e is NaviAbortException || turn.cancelled) throw NaviAbortException()
                    val msg = e.message ?: ""
                    // 工具调用不被支持：去掉 tools 重试一次。
                    if (tools != null && !fallbackTriedTools && isToolUnsupportedError(msg)) {
                        fallbackTriedTools = true
                        turn.toolsUnsupported = true
                        tools = null
                        turn.liveText = ""
                        working.put(JSONObject().put("role", "user").put("content", "[系统提示] 当前接口或模型不支持工具调用，已关闭工具。请直接依据已有文字与图片回答，不要输出工具调用。"))
                        publishLive(turn, force = true)
                        steps -= 1
                        continue
                    }
                    // 模型不支持图片：去掉图片改读 OCR/文字后重试一次。
                    if (turn.imageCount > 0 && !fallbackTriedVision && isVisionUnsupportedError(msg)) {
                        fallbackTriedVision = true
                        turn.visionFallback = true
                        working = stripImages(working, baseMessages)
                        working.put(JSONObject().put("role", "user").put("content", "[系统提示] 当前模型不支持图片输入，图片已移除；请依据消息里的 OCR/文字说明回答，看不清的内容如实说明。"))
                        turn.liveText = ""
                        publishLive(turn, force = true)
                        steps -= 1
                        continue
                    }
                    throw e
                }
                turn.call = null
                if (turn.cancelled) throw NaviAbortException()
                if (result.usage != null) turn.usage = result.usage

                val toolCalls = result.toolCalls
                if (toolCalls.length() == 0) {
                    turn.liveText = result.text
                    finalText = turn.combinedText().trim()
                    completed = true
                    break
                }

                // 本轮回复包含工具调用：把中间文字与 tool_calls 追加到工作消息。
                val assistantMsg = JSONObject()
                assistantMsg.put("role", "assistant")
                assistantMsg.put("content", result.text)
                assistantMsg.put("tool_calls", toolCalls)
                working.put(assistantMsg)
                if (result.text.trim().isNotEmpty()) {
                    if (turn.finishedStepsText.isNotEmpty()) turn.finishedStepsText.append("\n\n")
                    turn.finishedStepsText.append(result.text.trim())
                }

                var desktopExecuted = false
                for (tc in toolCalls.objectList()) {
                    val tcId = tc.str("id")
                    val fn = tc.objOrNull("function") ?: JSONObject()
                    val name = fn.str("name")
                    val argsRaw = fn.str("arguments")
                    var args = JSONObject()
                    var argError: String? = null
                    if (argsRaw.isNotBlank()) {
                        try {
                            args = JSONObject(argsRaw)
                        } catch (_: Exception) {
                            argError = "工具参数不是合法 JSON：${argsRaw.take(120)}"
                        }
                    }
                    if (argError != null) {
                        working.put(toolMsg(tcId, JSONObject().put("ok", false).put("error", argError)))
                        continue
                    }
                    if (turn.toolsLog.size >= MAX_TOOL_LOG) {
                        working.put(toolMsg(tcId, err("工具调用次数已达本轮上限（$MAX_TOOL_LOG 次），请直接依据已有信息用中文汇总回答。")))
                        continue
                    }
                    val isDesktop = name.startsWith("desktop_")
                    if (tools == null) {
                        working.put(toolMsg(tcId, err("本轮未启用工具，不能调用 $name。")))
                        continue
                    }
                    if (isDesktop && !allowDesktopTools) {
                        working.put(toolMsg(tcId, err("当前权限或“操作电脑”开关未允许界面操作，不能调用 $name。")))
                        continue
                    }
                    if (isDesktop && desktopExecuted) {
                        working.put(toolMsg(tcId, err("一次只执行一个 desktop_* 动作；请阅读上一条工具结果与最新界面观察后再决定下一步。")))
                        continue
                    }
                    val label = AndroidTools.label(name)
                    val logEntry = JSONObject()
                        .put("name", name)
                        .put("label", label)
                        .put("status", "running")
                        .put("summary", describeCall(name, args).let { if (it.isEmpty()) label else "$label $it" })
                        .put("step", steps)
                    turn.toolsLog.add(logEntry)
                    turn.phase = "acting"
                    turn.statusText = "正在${label}…"
                    publishLive(turn, force = true)

                    val payload: JSONObject = try {
                        when {
                            name == "web_search" -> WebSearch.webSearch(args.str("query"), args.str("location"))
                            isDesktop -> {
                                if (!automation.isConnected()) {
                                    err("Navi 界面操作（无障碍服务）未开启，无法执行 $name。请让用户在系统设置中开启，或直接说明无法操作。")
                                } else {
                                    desktopExecuted = true
                                    automation.execute(name, args)
                                }
                            }
                            else -> err("未知或未实现的工具：$name。")
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        err("工具执行失败：${e.message ?: "未知错误"}")
                    }
                    val ok = payload.optBoolean("ok", false)
                    logEntry.put("status", if (ok) "done" else "error")
                    logEntry.put("summary", describeResult(name, args, payload))
                    publishLive(turn, force = true)
                    working.put(toolMsg(tcId, payload))

                    if (isDesktop && ok && shouldFollowWithObservation(name)) {
                        try {
                            delay(220)
                        } catch (_: Exception) {
                        }
                        val obsText = automation.observationText(if (name == "desktop_observe") args.str("window_title").takeIf { it.isNotBlank() } else null)
                        working.put(JSONObject().put("role", "user").put("content", "$obsText\n\n（请根据以上最新界面观察继续下一步；不需要继续操作时直接用中文简洁汇报结果。）"))
                    }
                }
                turn.liveText = ""
                turn.phase = "thinking"
                turn.statusText = ""
                publishLive(turn, force = true)
            }
            if (!completed) {
                finalText = (turn.combinedText().trim() + "\n\n（已达到本轮最大步骤数（$MAX_STEPS 步），自动停止；如果还需要继续，请再发一条消息。）").trim()
            }
            if (turn.cancelled) throw NaviAbortException()
            status = "done"
            finalError = ""
            errorCode = ""
        } catch (e: NaviAbortException) {
            status = "cancelled"
            finalText = turn.combinedText().trim()
            finalError = ""
            errorCode = ""
        } catch (e: CancellationException) {
            status = "cancelled"
            finalText = turn.combinedText().trim()
            finalError = ""
            errorCode = ""
        } catch (e: NaviException) {
            status = "error"
            finalText = turn.combinedText().trim()
            finalError = e.message?.ifBlank { "请求未能完成，请稍后重试。" } ?: "请求未能完成，请稍后重试。"
            errorCode = e.code
        } catch (e: Exception) {
            status = "error"
            finalText = turn.combinedText().trim()
            finalError = "请求失败：${e.message ?: "未知错误"}"
            errorCode = "UNKNOWN"
        } finally {
            finalizeTurn(turn, status, finalText, finalError, errorCode)
        }
    }

    private fun finalizeTurn(turn: Turn, status: String, text: String, error: String, errorCode: String) {
        val now = System.currentTimeMillis()
        val outText = when {
            text.isNotEmpty() -> text
            status == "cancelled" -> "已停止本次回复。"
            else -> ""
        }
        store.updateMessage(turn.messageId) { m ->
            if ((status == "done" || status == "cancelled") && m.str("status") == "pending") {
                // 可能已被取消/完成过：仍以本次最终状态为准。
            }
            m.put("text", outText)
            m.put("status", status)
            m.put("error", if (status == "error") error else "")
            val meta = m.optJSONObject("meta") ?: JSONObject().also { m.put("meta", it) }
            meta.put("elapsedMs", max(0L, now - turn.startedAt))
            meta.put("finishedAt", now)
            meta.put("thinkingLabel", catalog.thinkingLabel(turn.thinking))
            meta.put("permissionLabel", catalog.permissionLabel(turn.permissionMode))
            meta.put("imageCount", turn.imageCount)
            meta.put("tools", turn.toolsSnapshot())
            if (turn.usage != null) meta.put("usage", turn.usage)
            if (turn.toolsUnsupported) meta.put("toolsUnsupported", true)
            if (turn.visionFallback) meta.put("visionFallback", true)
            if (errorCode.isNotEmpty()) meta.put("errorCode", errorCode)
            if (turn.contextUsed != null) meta.put("contextUsed", turn.contextUsed)
        }
        synchronized(stateLock) {
            if (activeTurn === turn) {
                activeTurn = null
                activeCoroutine = null
            }
        }
        callbacks.onConversationChanged(store.messages())
        callbacks.onRuntimeChanged(runtimeJson())
        val msg = store.messageById(turn.messageId)
        if (msg != null) callbacks.onTurnFinished(msg, status, error)
    }

    /* ----------------------------- 实时事件与落盘 ----------------------------- */

    private fun buildLive(turn: Turn): JSONObject = JSONObject().apply {
        put("messageId", turn.messageId)
        put("startedAt", turn.startedAt)
        put("phase", turn.phase)
        put("liveText", turn.liveText)
        put("statusText", turn.statusText)
        put("reasoningSeen", turn.reasoningSeen)
        put("tools", turn.toolsSnapshot())
    }

    private fun publishLive(turn: Turn, force: Boolean = false) {
        val now = SystemClock.elapsedRealtime()
        if (!force && now - turn.lastLiveAt < 60) return
        turn.lastLiveAt = now
        try {
            callbacks.onLiveUpdate(buildLive(turn))
        } catch (_: Exception) {
        }
    }

    /** 流式期间约每 1.2 秒把已生成部分写回 conversation.json，进程被杀也能保留已完成内容。 */
    private fun persistLive(turn: Turn) {
        val now = SystemClock.elapsedRealtime()
        if (now - turn.lastPersistAt < 1200) return
        turn.lastPersistAt = now
        val text = turn.combinedText()
        if (text.isEmpty()) return
        try {
            store.updateMessage(turn.messageId) { m ->
                if (m.str("status") == "pending") m.put("text", text)
            }
        } catch (_: Exception) {
        }
    }

    /* ----------------------------- 系统提示词与消息工具 ----------------------------- */

    private fun normalizePrompt(raw: String): String {
        var p = raw.replace("\r\n", "\n").trim()
        if (p.isEmpty()) p = catalog.defaultSystemPrompt
        if (catalog.legacySystemPrompts.contains(p)) p = catalog.defaultSystemPrompt
        return p.take(8000)
    }

    private fun buildSystemPrompt(
        base: String,
        permission: String,
        permissionLabel: String,
        screenCtx: ScreenContext?,
        toolsEnabled: Boolean,
        automationAvailable: Boolean,
        imagesCount: Int,
    ): String {
        val sb = StringBuilder(base)
        sb.append("\n\n[Android 运行说明]\n")
        sb.append("当前运行在 Android 手机上（竖屏优先），不是 Windows 电脑。上文提示词中关于 Windows 桌面、托盘、全局快捷键、“截图覆盖所有显示器”的说法在 Android 上不适用，以本说明和本轮权限为准。\n")
        sb.append("本轮权限（").append(permissionLabel).append("）：")
        sb.append(
            when (permission) {
                "chat" -> "仅限聊天：只做文字对话，不读取文件、屏幕，也不能操作界面。"
                "restricted" -> "限制区域：只能读取从已授权文件夹里选中的文件；不读屏、不操作界面。"
                else -> "完全开放：可读取用户通过系统选择器选中的附件文件；读屏每次都会弹系统录屏授权，且只捕获主屏；在无障碍服务开启时可按界面元素操作当前屏幕。"
            }
        )
        sb.append('\n')
        if (screenCtx != null) {
            val other = max(0, screenCtx.detectedDisplays - screenCtx.capturedDisplays)
            sb.append("本轮已附带 [当前屏幕上下文]：通过 MediaProjection 捕获主屏 1 块（").append(screenCtx.width).append('×').append(screenCtx.height).append("）")
            if (other > 0) {
                sb.append("；设备共检测到 ").append(screenCtx.detectedDisplays).append(" 块屏幕，其余 ").append(other).append(" 块未捕获，涉及未捕获屏幕的内容不能确认，请如实说明。\n")
            } else {
                sb.append("；设备只有这一块屏幕。\n")
            }
        }
        if (toolsEnabled) {
            sb.append("本轮可用工具：web_search")
            if (automationAvailable) sb.append("、desktop_observe、desktop_windows、desktop_invoke、desktop_set_value、desktop_type、desktop_click、desktop_scroll、desktop_launch、desktop_wait")
            sb.append("。\n")
            if (automationAvailable) {
                sb.append("界面操作规则：先用 desktop_observe 获取 e1… 元素；每步只调用一个 desktop_* 动作，动作后会自动附带最新界面观察；element_id 只对最新一次观察有效；填写后必须查看读回值是否一致；密码框、系统安全页面或自绘界面可能无法读取或操作，失败就如实说明，不要编造成功；付款、删除数据、发送重要消息前先向用户确认。\n")
            }
            sb.append("除此之外没有其它工具（desktop_screenshot、desktop_key、desktop_drag、desktop_move 等在 Android 未实现，不要调用或假装调用）。\n")
        } else {
            sb.append("本轮没有可用工具：不要输出或假装调用任何工具，直接依据已有文字与图片回答。\n")
        }
        if (imagesCount > 0) {
            sb.append("本轮附带 ").append(imagesCount).append(" 张图片（直接作为图片输入）；若当前模型不支持图片，会收到错误并自动改用只读 OCR/文字内容重试。\n")
        }
        return sb.toString()
    }

    private fun withImages(messages: JSONArray, images: List<ImagePart>): JSONArray {
        val out = JSONArray(messages.toString())
        if (images.isEmpty()) return out
        var lastUser = -1
        for (i in 0 until out.length()) {
            val m = out.optJSONObject(i) ?: continue
            if (m.str("role") == "user") lastUser = i
        }
        if (lastUser < 0) return out
        val m = out.getJSONObject(lastUser)
        val text = m.str("content")
        val parts = JSONArray()
        if (text.isNotEmpty()) parts.put(JSONObject().put("type", "text").put("text", text))
        for (img in images) {
            parts.put(
                JSONObject()
                    .put("type", "image_url")
                    .put("image_url", JSONObject().put("url", "data:${img.mime};base64,${img.base64}"))
            )
        }
        m.put("content", parts)
        return out
    }

    private fun stripImages(working: JSONArray, base: JSONArray): JSONArray {
        val out = JSONArray()
        for (i in 0 until working.length()) {
            val m = working.optJSONObject(i) ?: continue
            val content = m.opt("content")
            if (content is JSONArray) {
                val sb = StringBuilder()
                for (j in 0 until content.length()) {
                    val part = content.optJSONObject(j) ?: continue
                    if (part.str("type") == "text") sb.append(part.str("text"))
                }
                val copy = JSONObject(m.toString())
                copy.put("content", sb.toString())
                out.put(copy)
            } else {
                out.put(m)
            }
        }
        return out
    }

    private fun toolMsg(toolCallId: String, payload: JSONObject): JSONObject =
        JSONObject().put("role", "tool").put("tool_call_id", toolCallId).put("content", payload.toString())

    /* ----------------------------- 工具摘要与错误识别 ----------------------------- */

    private fun shouldFollowWithObservation(name: String): Boolean = when (name) {
        "desktop_invoke", "desktop_set_value", "desktop_type", "desktop_click", "desktop_scroll", "desktop_launch" -> true
        else -> false
    }

    private fun describeCall(name: String, args: JSONObject): String {
        val s = when (name) {
            "web_search" -> args.str("query") + if (args.str("location").isNotEmpty()) "（${args.str("location")}）" else ""
            "desktop_observe" -> args.str("window_title")
            "desktop_invoke", "desktop_set_value" -> args.str("element_id")
            "desktop_type" -> (args.str("element_id") + " " + args.str("text")).trim()
            "desktop_click" -> args.str("element_id").ifEmpty { "${args.opt("x")},${args.opt("y")}" }
            "desktop_scroll" -> args.str("direction") + if (args.has("amount")) " ×${args.optInt("amount", 1)}" else ""
            "desktop_launch" -> args.str("target")
            "desktop_wait" -> "${args.optInt("ms", 300)}ms"
            else -> ""
        }
        return s.replace(Regex("\\s+"), " ").take(60)
    }

    private fun describeResult(name: String, args: JSONObject, payload: JSONObject): String {
        val label = AndroidTools.label(name)
        if (!payload.optBoolean("ok", false)) {
            val e = payload.str("error").ifEmpty { "失败" }
            return "$label 失败：${e.take(60)}"
        }
        val detail = when (name) {
            "web_search" -> when (payload.str("type")) {
                "weather" -> "${payload.str("location")} 天气"
                "search" -> "返回 ${payload.optJSONArray("results")?.length() ?: 0} 条结果"
                else -> "完成"
            }
            "desktop_observe" -> "${payload.optInt("count", 0)} 个元素"
            "desktop_windows" -> "${payload.optInt("count", 0)} 个窗口"
            "desktop_launch" -> payload.str("launched").ifEmpty { "已完成" }
            "desktop_set_value", "desktop_type" -> if (payload.optBoolean("verified", false)) "已读回校验" else "已完成"
            else -> "完成"
        }
        return "$label：$detail"
    }

    private fun isToolUnsupportedError(msg: String): Boolean {
        val m = msg.lowercase()
        if (m.contains("tool_choice")) return true
        val toolMention = m.contains("tool") || m.contains("function") || msg.contains("工具")
        val unsupported = m.contains("not support") || m.contains("unsupported") || m.contains("not allowed") ||
            m.contains("does not support") || m.contains("invalid") || m.contains("unknown") || msg.contains("不支持") || msg.contains("无法使用")
        return toolMention && unsupported
    }

    private fun isVisionUnsupportedError(msg: String): Boolean {
        val m = msg.lowercase()
        val imageMention = m.contains("image") || m.contains("vision") || m.contains("multimodal") || m.contains("image_url") || msg.contains("图片") || msg.contains("图像")
        val unsupported = m.contains("not support") || m.contains("unsupported") || m.contains("does not support") || m.contains("invalid") ||
            m.contains("unknown") || m.contains("not allowed") || m.contains("expected") || msg.contains("不支持") || msg.contains("无效")
        return imageMention && unsupported
    }

    private fun err(message: String): JSONObject = JSONObject().put("ok", false).put("error", message)

    companion object {
        const val MAX_STEPS = 12
        const val MAX_TOOL_LOG = 24
        const val MAX_INPUT_CHARS = 12000
    }
}