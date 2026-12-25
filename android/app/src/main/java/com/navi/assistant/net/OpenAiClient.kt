package com.navi.assistant.net

import com.navi.assistant.util.arrOrNull
import com.navi.assistant.util.deepCopy
import com.navi.assistant.util.objectList
import com.navi.assistant.util.objOrNull
import com.navi.assistant.util.str
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

open class NaviException(message: String, val code: String) : Exception(message)
class NaviAbortException : NaviException("任务已取消", "ABORTED")

class StreamResult(
    val text: String,
    val reasoning: String,
    val usage: JSONObject?,
    val model: String,
    val toolCalls: JSONArray,
    val finishReason: String,
)

data class PrepareOptions(
    val maxMessages: Int = 20,
    val maxChars: Int = 28000,
    val contextLength: Int = 0,
    val maxTokens: Int = 0,
)

/**
 * OpenAI 兼容协议的 Kotlin 移植：请求体规则、思考参数、工具调用流式合并、错误文案均对齐 src/lib/openai.js。
 * 运行在 OkHttp 上；流式请求不设读超时，取消通过 Call.cancel() 立即中断阻塞读取。
 */
object OpenAiClient {
    private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()

    fun trimBase(baseUrl: String): String = baseUrl.trim().trimEnd('/')

    fun chatEndpoint(baseUrl: String): String {
        val base = trimBase(baseUrl)
        return if (Regex("/chat/completions$", RegexOption.IGNORE_CASE).containsMatchIn(base)) base else "$base/chat/completions"
    }

    fun modelsEndpoint(baseUrl: String): String {
        var base = trimBase(baseUrl).replace(Regex("/chat/completions$", RegexOption.IGNORE_CASE), "")
        if (Regex("/models$", RegexOption.IGNORE_CASE).containsMatchIn(base)) return base
        return "$base/models"
    }

    fun hostOf(url: String): String = url.toHttpUrlOrNull()?.let { it.host + (if (it.port == 80 || it.port == 443) "" else ":${it.port}") } ?: "服务地址"

    fun normalizeContent(value: Any?): String = when (value) {
        null, JSONObject.NULL -> ""
        is String -> value
        is JSONArray -> {
            val sb = StringBuilder()
            for (i in 0 until value.length()) {
                val part = value.opt(i)
                when (part) {
                    is String -> sb.append(part)
                    is JSONObject -> {
                        val t = part.str("text")
                        if (t.isNotEmpty()) sb.append(t) else sb.append(part.str("content"))
                    }
                }
            }
            sb.toString()
        }
        is JSONObject -> {
            val t = value.str("text")
            if (t.isNotEmpty()) t else value.str("content")
        }
        else -> value.toString()
    }

    private fun stringifyToolArgs(value: Any?): String = when (value) {
        null, JSONObject.NULL -> ""
        is String -> value
        else -> value.toString()
    }

    fun normalizeToolCalls(list: JSONArray?): JSONArray {
        val out = JSONArray()
        if (list == null) return out
        for (i in 0 until list.length()) {
            val raw = list.optJSONObject(i) ?: continue
            val fn = raw.objOrNull("function") ?: JSONObject()
            val name = fn.str("name").ifEmpty { raw.str("name") }.trim()
            if (name.isEmpty()) continue
            val args = stringifyToolArgs(if (fn.has("arguments") && !fn.isNull("arguments")) fn.opt("arguments") else raw.opt("arguments"))
            out.put(JSONObject().apply {
                put("id", raw.str("id").ifEmpty { "call_${System.currentTimeMillis().toString(36)}_$i" })
                put("type", "function")
                put("function", JSONObject().put("name", name).put("arguments", args))
            })
        }
        return out
    }

    fun mergeStreamToolCalls(target: MutableList<JSONObject>, incoming: JSONArray?) {
        if (incoming == null) return
        for (i in 0 until incoming.length()) {
            val part = incoming.optJSONObject(i) ?: continue
            var idx = if (part.has("index") && !part.isNull("index")) part.optInt("index", -1) else -1
            if (idx < 0) idx = if (target.isNotEmpty() && part.str("id").isEmpty()) target.size - 1 else target.size
            while (target.size <= idx) {
                target.add(JSONObject().apply {
                    put("id", "")
                    put("type", "function")
                    put("function", JSONObject().put("name", "").put("arguments", ""))
                })
            }
            val cur = target[idx]
            if (part.str("id").isNotEmpty()) cur.put("id", part.str("id"))
            if (part.str("type").isNotEmpty()) cur.put("type", part.str("type"))
            val fn = part.objOrNull("function")
            if (fn != null) {
                val cf = cur.getJSONObject("function")
                val name = fn.str("name")
                if (name.isNotEmpty()) {
                    val curName = cf.str("name")
                    when {
                        curName.isEmpty() -> cf.put("name", name)
                        name.startsWith(curName) -> cf.put("name", name)
                        !curName.endsWith(name) -> cf.put("name", curName + name)
                    }
                }
                if (fn.has("arguments") && !fn.isNull("arguments")) {
                    cf.put("arguments", cf.str("arguments") + stringifyToolArgs(fn.opt("arguments")))
                }
            }
            if (part.str("name").isNotEmpty() && cur.getJSONObject("function").str("name").isEmpty()) {
                cur.getJSONObject("function").put("name", part.str("name"))
            }
        }
    }

    private fun extractApiError(bodyText: String?): String {
        if (bodyText.isNullOrBlank()) return ""
        try {
            val data = JSONObject(bodyText)
            if (data.has("error") && !data.isNull("error")) {
                val err = data.opt("error")
                if (err is String) return err
                if (err is JSONObject && err.opt("message") is String) return err.optString("message")
            }
            if (data.opt("message") is String) return data.optString("message")
        } catch (_: Exception) {
        }
        return bodyText.replace(Regex("\\s+"), " ").take(400)
    }

    fun friendlyHttpError(status: Int, bodyText: String?, providerId: String = ""): NaviException {
        val detail = extractApiError(bodyText)
        val lead = when {
            status == 401 || status == 403 -> "API Key 无效，或当前账号没有调用权限"
            status == 404 -> "接口地址或模型名称不存在，请检查 Base URL 和模型"
            status == 429 -> "请求过于频繁或额度不足，请稍后再试"
            status == 400 -> "请求参数被服务拒绝，请检查模型名称是否受支持"
            status >= 500 -> "服务端暂时不可用，请稍后再试"
            else -> "服务返回了 HTTP $status"
        }
        var message = lead + if (detail.isNotEmpty()) "（$detail）" else ""
        if (detail.isNotEmpty() && Regex("model.*(not found|does not exist|unknown)|no such model", RegexOption.IGNORE_CASE).containsMatchIn(detail)) {
            message = "模型不可用，请检查模型名称（$detail）"
        }
        return NaviException(message, "HTTP_$status")
    }

    fun buildThinkingPayload(providerId: String, thinking: String, model: String = "", localOptions: JSONObject? = null): JSONObject {
        val id = if (providerId == "llamacpp") "local" else providerId
        val level = thinking
        val payload = JSONObject()
        if (level.isEmpty() || level == "auto") return payload
        val budget = when (level) {
            "low" -> 2048
            "medium" -> 4096
            "high" -> 8192
            else -> 0
        }
        val isLevel = budget > 0
        when (id) {
            "deepseek" -> {
                if (level == "off") {
                    payload.put("thinking", JSONObject().put("type", "disabled"))
                    payload.put("reasoning_effort", "none")
                } else {
                    val effort = when (level) {
                        "low" -> "low"
                        "medium" -> "high"
                        "high" -> "max"
                        else -> null
                    }
                    if (effort != null) {
                        payload.put("thinking", JSONObject().put("type", "enabled"))
                        payload.put("reasoning_effort", effort)
                    }
                }
            }
            "local" -> {
                if (localOptions != null && localOptions.optBoolean("sendThinking", true).not()) return JSONObject()
                if (level == "off") {
                    payload.put("reasoning_effort", "none")
                    payload.put("chat_template_kwargs", JSONObject().put("enable_thinking", false))
                } else if (isLevel) {
                    payload.put("reasoning_effort", level)
                    payload.put("chat_template_kwargs", JSONObject().put("enable_thinking", true).put("thinking_budget", budget))
                }
            }
            "zhipu" -> {
                if (level == "off") payload.put("thinking", JSONObject().put("type", "disabled"))
                else if (isLevel) payload.put("thinking", JSONObject().put("type", "enabled"))
            }
            "qwen" -> {
                if (level == "off") payload.put("enable_thinking", false)
                else if (isLevel) {
                    payload.put("enable_thinking", true)
                    payload.put("thinking_budget", budget)
                }
            }
            "gemini" -> {
                if (level == "off") payload.put("reasoning_effort", "none")
                else if (isLevel) payload.put("reasoning_effort", level)
            }
            "claude" -> {
                if (level == "off") payload.put("thinking", JSONObject().put("type", "disabled"))
                else if (isLevel) payload.put("thinking", JSONObject().put("type", "enabled").put("budget_tokens", budget))
            }
            "kimi" -> {
                val m = model.trim().lowercase(Locale.ROOT)
                if (Regex("^kimi-k3").containsMatchIn(m)) {
                    val effort = when (level) {
                        "off", "low" -> "low"
                        "medium" -> "high"
                        "high" -> "max"
                        else -> null
                    }
                    if (effort != null) payload.put("reasoning_effort", effort)
                } else if (Regex("^kimi-k2\\.(6|7)").containsMatchIn(m)) {
                    if (level == "off" && !Regex("^kimi-k2\\.7").containsMatchIn(m)) {
                        payload.put("thinking", JSONObject().put("type", "disabled"))
                    } else if (isLevel || level == "off") {
                        payload.put("thinking", JSONObject().put("type", "enabled"))
                    }
                }
            }
            "openai" -> {
                val m = model.trim().lowercase(Locale.ROOT)
                if (Regex("^(o1|o3|o4|gpt-5)").containsMatchIn(m) && isLevel) payload.put("reasoning_effort", level)
            }
            "minimax", "custom" -> Unit
            else -> {
                if (level == "off") payload.put("reasoning_effort", "none")
                else if (isLevel) payload.put("reasoning_effort", level)
            }
        }
        return payload
    }

    fun mergePlainObjects(target: JSONObject, source: JSONObject) {
        val keys = source.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val value = source.opt(key)
            val existing = target.opt(key)
            if (value is JSONObject && existing is JSONObject) {
                mergePlainObjects(existing, value)
            } else {
                target.put(key, value)
            }
        }
    }

    /** 输入必须已由 LocalOptions.normalize 归一化（engine/contextLength/maxTokens/temperature/topP/extraBody）。 */
    fun buildLocalPayload(opts: JSONObject): JSONObject {
        val payload = JSONObject()
        if (opts.has("temperature") && !opts.isNull("temperature")) payload.put("temperature", opts.optDouble("temperature"))
        if (opts.has("topP") && !opts.isNull("topP")) payload.put("top_p", opts.optDouble("topP"))
        val maxTokens = opts.optInt("maxTokens", 0)
        if (maxTokens > 0) payload.put("max_tokens", maxTokens)
        val contextLength = opts.optInt("contextLength", 0)
        if (opts.str("engine") == "ollama" && contextLength > 0) payload.put("options", JSONObject().put("num_ctx", contextLength))
        val extra = opts.str("extraBody")
        if (extra.isNotBlank()) {
            try {
                mergePlainObjects(payload, JSONObject(extra))
            } catch (_: Exception) {
            }
        }
        return payload
    }

    fun estimateTokens(text: String): Int {
        if (text.isEmpty()) return 0
        var cjk = 0
        for (ch in text) {
            val code = ch.code
            if ((code in 0x3400..0x9fff) || (code in 0xF900..0xFAFF) || (code in 0x3040..0x30FF) || (code in 0xAC00..0xD7AF)) cjk += 1
        }
        return ceil(cjk + (text.length - cjk) / 4.0).toInt()
    }

    /** history: [{role, text}]（按时间顺序）。port of prepareMessages。 */
    fun prepareMessages(history: JSONArray, systemPrompt: String, options: PrepareOptions = PrepareOptions()): JSONArray {
        data class Clean(val role: String, val content: String)

        val clean = ArrayList<Clean>()
        for (i in 0 until history.length()) {
            val item = history.optJSONObject(i) ?: continue
            val role = item.str("role")
            if (role != "user" && role != "assistant") continue
            val text = if (item.opt("text") is String) item.str("text").trim() else ""
            if (text.isEmpty()) continue
            clean.add(Clean(role, text))
        }
        val maxMessages = if (options.maxMessages > 0) options.maxMessages else 20
        val maxChars = if (options.maxChars > 0) options.maxChars else 28000
        val contextLimit = if (options.contextLength > 0) options.contextLength else 0
        var maxHistoryTokens = 0
        if (contextLimit > 0) {
            val systemTokens = estimateTokens(systemPrompt) + 16
            val outputReserve = max(0, min(options.maxTokens, floor(contextLimit * 0.5).toInt()))
            maxHistoryTokens = max(512, contextLimit - systemTokens - outputReserve - 32)
        }
        val selected = ArrayDeque<Clean>()
        var total = 0
        var totalTokens = 0
        for (i in clean.indices.reversed()) {
            val msg = clean[i]
            if (selected.size >= maxMessages) break
            val msgTokens = estimateTokens(msg.content) + 4
            if (selected.isNotEmpty() && (total + msg.content.length > maxChars || (maxHistoryTokens > 0 && totalTokens + msgTokens > maxHistoryTokens))) break
            selected.addFirst(msg)
            total += msg.content.length
            totalTokens += msgTokens
        }
        while (selected.isNotEmpty() && selected.first().role != "user") selected.removeFirst()
        val messages = JSONArray()
        if (systemPrompt.isNotEmpty()) messages.put(JSONObject().put("role", "system").put("content", systemPrompt))
        for (m in selected) messages.put(JSONObject().put("role", m.role).put("content", m.content))
        return messages
    }

    private fun mapIoError(e: IOException, url: String): NaviException {
        if (e.message?.startsWith("为确保安全") == true) return NaviException(e.message!!, "CLEARTEXT_BLOCKED")
        val host = hostOf(url)
        return when (e) {
            is SocketTimeoutException -> NaviException("连接 $host 超时，请检查网络或服务是否已启动", "TIMEOUT")
            else -> {
                val reason = when (e) {
                    is UnknownHostException -> "无法解析域名"
                    is ConnectException -> "连接被拒绝"
                    else -> e.message?.take(120) ?: "网络错误"
                }
                NaviException("无法连接 $host（$reason）。请检查接口地址、网络，或确认本地 AI 服务已启动。", "NETWORK")
            }
        }
    }

    private fun authHeaders(builder: Request.Builder, apiKey: String, extraAccept: String?) {
        if (extraAccept != null) builder.header("Accept", extraAccept)
        if (apiKey.trim().isNotEmpty()) builder.header("Authorization", "Bearer ${apiKey.trim()}")
    }

    /**
     * 调用 /chat/completions，支持 SSE 流式与一次性 JSON。
     * @param onCall 请求发出前回调 Call，供上层调用 cancel() 立即中断。
     * @param onDelta (增量文本, 累计文本, 累计思考) -> Unit
     */
    fun streamChat(
        baseUrl: String,
        model: String,
        apiKey: String = "",
        messages: JSONArray,
        thinking: String = "",
        providerId: String = "",
        localOptions: JSONObject? = null,
        tools: JSONArray? = null,
        toolChoice: String = "auto",
        client: OkHttpClient = Net.client,
        onCall: (Call) -> Unit = {},
        onDelta: (String, String, String) -> Unit = { _, _, _ -> },
    ): StreamResult {
        if (baseUrl.isBlank()) throw NaviException("尚未填写接口地址，请先打开设置。", "CONFIG")
        if (model.isBlank()) throw NaviException("尚未填写模型名称，请先打开设置。", "CONFIG")
        val url = chatEndpoint(baseUrl)
        val hasTools = tools != null && tools.length() > 0
        val body = JSONObject()
        body.put("model", model)
        body.put("messages", messages)
        body.put("stream", true)
        mergePlainObjects(body, buildThinkingPayload(providerId, thinking, model, localOptions))
        if (providerId == "local" || providerId == "llamacpp") {
            if (localOptions != null) mergePlainObjects(body, buildLocalPayload(localOptions))
        }
        if (hasTools) {
            body.put("tools", tools)
            if (toolChoice.isNotEmpty()) body.put("tool_choice", toolChoice)
        }
        val request = Request.Builder()
            .url(url)
            .header("Content-Type", "application/json")
            .apply { authHeaders(this, apiKey, "text/event-stream, application/json") }
            .post(body.toString().toRequestBody(JSON_MEDIA))
            .build()
        val call = client.newCall(request)
        onCall(call)
        val response = try {
            call.execute()
        } catch (e: IOException) {
            if (call.isCanceled()) throw NaviAbortException()
            throw mapIoError(e, url)
        }
        try {
            response.use { res ->
                if (!res.isSuccessful) {
                    val text = try {
                        res.body?.string() ?: ""
                    } catch (_: IOException) {
                        ""
                    }
                    throw friendlyHttpError(res.code, text, providerId)
                }
                val contentType = res.header("Content-Type")?.lowercase(Locale.ROOT) ?: ""
                var fullText = StringBuilder()
                var reasoning = StringBuilder()
                var usage: JSONObject? = null
                var finishReason = ""
                val streamToolCalls = ArrayList<JSONObject>()
                val pushText: (String) -> Unit = { delta ->
                    if (delta.isNotEmpty()) {
                        fullText.append(delta)
                        onDelta(delta, fullText.toString(), reasoning.toString())
                    }
                }

                if (contentType.contains("text/event-stream") && res.body != null) {
                    val source = res.body!!.source()
                    var doneStream = false
                    fun handleLine(rawLine: String) {
                        if (doneStream) return
                        val line = rawLine.trimEnd('\r').trim()
                        if (line.isEmpty() || line.startsWith(":") || !line.startsWith("data:")) return
                        val payload = line.substring(5).trim()
                        if (payload.isEmpty()) return
                        if (payload == "[DONE]") {
                            doneStream = true
                            return
                        }
                        val data = try {
                            JSONObject(payload)
                        } catch (_: Exception) {
                            return
                        }
                        if (data.has("error") && !data.isNull("error")) {
                            val err = data.opt("error")
                            val message = when (err) {
                                is String -> err
                                is JSONObject -> err.str("message").ifEmpty { err.toString() }
                                else -> err.toString()
                            }
                            throw NaviException("模型服务返回错误：$message", "STREAM_ERROR")
                        }
                        if (data.objOrNull("usage") != null) usage = data.objOrNull("usage")
                        val choices = data.arrOrNull("choices")
                        val choice = if (choices != null && choices.length() > 0) choices.optJSONObject(0) else null
                        if (choice == null) return
                        val delta = choice.objOrNull("delta") ?: choice.objOrNull("message") ?: JSONObject()
                        if (choice.str("finish_reason").isNotEmpty()) finishReason = choice.str("finish_reason")
                        val reasoningDelta = normalizeContent(if (delta.has("reasoning_content")) delta.opt("reasoning_content") else delta.opt("reasoning"))
                        if (reasoningDelta.isNotEmpty()) reasoning.append(reasoningDelta)
                        delta.arrOrNull("tool_calls")?.let { mergeStreamToolCalls(streamToolCalls, it) }
                        pushText(normalizeContent(delta.opt("content")))
                    }
                    while (!doneStream) {
                        val line = source.readUtf8Line() ?: break
                        handleLine(line)
                    }
                } else {
                    val raw = res.body?.string() ?: ""
                    val data = try {
                        JSONObject(raw)
                    } catch (_: Exception) {
                        null
                    }
                    if (data != null && data.has("error") && !data.isNull("error")) {
                        val err = data.opt("error")
                        val message = when (err) {
                            is String -> err
                            is JSONObject -> err.str("message").ifEmpty { err.toString() }
                            else -> err.toString()
                        }
                        throw NaviException("模型服务返回错误：$message", "STREAM_ERROR")
                    }
                    val choices = data?.arrOrNull("choices")
                    val choice = if (choices != null && choices.length() > 0) choices.optJSONObject(0) else null
                    val message = choice?.objOrNull("message") ?: choice?.objOrNull("delta") ?: JSONObject()
                    if (choice != null && choice.str("finish_reason").isNotEmpty()) finishReason = choice.str("finish_reason")
                    val content = normalizeContent(message.opt("content"))
                    val rawToolCalls = message.arrOrNull("tool_calls") ?: data?.arrOrNull("tool_calls") ?: JSONArray()
                    for (tc in normalizeToolCalls(rawToolCalls).objectList()) {
                        val single = JSONArray()
                        single.put(JSONObject().apply {
                            put("index", streamToolCalls.size)
                            put("id", tc.str("id"))
                            put("type", tc.str("type"))
                            put("function", JSONObject().put("name", tc.getJSONObject("function").str("name")).put("arguments", tc.getJSONObject("function").str("arguments")))
                        })
                        mergeStreamToolCalls(streamToolCalls, single)
                    }
                    val msgReasoning = normalizeContent(if (message.has("reasoning_content")) message.opt("reasoning_content") else message.opt("reasoning"))
                    if (msgReasoning.isNotEmpty()) reasoning.append(msgReasoning)
                    if (data != null && data.objOrNull("usage") != null) usage = data.objOrNull("usage")
                    val hasToolName = streamToolCalls.any { it.objOrNull("function")?.str("name")?.isNotEmpty() == true }
                    if (content.isEmpty() && !hasToolName) {
                        if (raw.toByteArray(Charsets.UTF_8).size > 50000 && contentType.contains("json")) {
                            throw NaviException("模型返回了空内容，请检查模型名称或接口兼容性。", "EMPTY")
                        }
                        throw NaviException("模型返回了空内容或非预期格式，请检查接口地址与模型是否兼容。", "EMPTY")
                    }
                    pushText(content)
                }

                val toolCalls = normalizeToolCalls(JSONArray(streamToolCalls))
                if (fullText.trim().isEmpty() && toolCalls.length() == 0) {
                    if (reasoning.trim().isNotEmpty()) {
                        pushText(reasoning.toString().trim())
                    } else {
                        throw NaviException("模型返回了空内容，请稍后重试或更换模型。", "EMPTY")
                    }
                }
                return StreamResult(fullText.toString(), reasoning.toString(), usage, model, toolCalls, finishReason)
            }
        } catch (e: NaviException) {
            if ((e is NaviAbortException || call.isCanceled()) && e !is NaviAbortException) throw NaviAbortException()
            throw e
        } catch (e: IOException) {
            if (call.isCanceled()) throw NaviAbortException()
            throw mapIoError(e, url)
        } finally {
            if (call.isCanceled()) {
                // 已取消的 Call 的资源在 response.close() 中释放。
            }
        }
    }

    fun listModels(baseUrl: String, apiKey: String = "", providerId: String = "", client: OkHttpClient = Net.shortClient): List<String> {
        if (baseUrl.isBlank()) throw NaviException("请先填写接口地址。", "CONFIG")
        val url = modelsEndpoint(baseUrl)
        val builder = Request.Builder().url(url).get()
        authHeaders(builder, apiKey, "application/json")
        val call = client.newCall(builder.build())
        val response = try {
            call.execute()
        } catch (e: IOException) {
            throw mapIoError(e, url)
        }
        response.use { res ->
            if (!res.isSuccessful) {
                val text = try {
                    res.body?.string() ?: ""
                } catch (_: IOException) {
                    ""
                }
                throw friendlyHttpError(res.code, text, providerId)
            }
            val raw = res.body?.string() ?: ""
            val data = try {
                JSONObject(raw)
            } catch (_: Exception) {
                throw NaviException("模型列表返回了无法解析的内容，请检查接口地址是否兼容 OpenAI /models。", "PARSE")
            }
            val source = data.arrOrNull("data") ?: data.arrOrNull("models") ?: JSONArray()
            val list = LinkedHashSet<String>()
            for (i in 0 until source.length()) {
                val item = source.opt(i)
                val id = when (item) {
                    is String -> item
                    is JSONObject -> item.str("id").ifEmpty { item.str("name").ifEmpty { item.str("model") } }
                    else -> ""
                }
                if (id.isNotEmpty()) list.add(id)
            }
            return list.toList().sortedWith { a, b -> a.lowercase(Locale.ROOT).compareTo(b.lowercase(Locale.ROOT)) }
        }
    }

    fun testChat(baseUrl: String, model: String, apiKey: String = "", providerId: String = "", localOptions: JSONObject? = null): Pair<String, String> {
        val messages = JSONArray().put(JSONObject().put("role", "user").put("content", "这是连接测试，请只回复：连接成功"))
        val result = streamChat(
            baseUrl = baseUrl, model = model, apiKey = apiKey, messages = messages,
            thinking = "", providerId = providerId, localOptions = localOptions, client = Net.shortClient,
        )
        return result.text.trim() to result.model
    }
}