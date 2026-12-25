package com.navi.assistant

import com.navi.assistant.data.Catalog
import com.navi.assistant.data.LocalOptions
import com.navi.assistant.net.OpenAiClient
import com.navi.assistant.net.PrepareOptions
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class OpenAiClientTest {

    private fun catalog(): Catalog {
        val f = listOf(File("src/main/assets/generated/catalog.json"), File("app/src/main/assets/generated/catalog.json")).first { it.exists() }
        return Catalog(JSONObject(f.readText(Charsets.UTF_8)))
    }

    @Test
    fun endpointsAndHosts() {
        assertEquals("https://api.deepseek.com/v1/chat/completions", OpenAiClient.chatEndpoint("https://api.deepseek.com/v1/"))
        assertEquals("https://api.deepseek.com/v1/chat/completions", OpenAiClient.chatEndpoint("https://api.deepseek.com/v1/chat/completions"))
        assertEquals("https://api.deepseek.com/v1/models", OpenAiClient.modelsEndpoint("https://api.deepseek.com/v1"))
        assertEquals("https://api.deepseek.com/v1/models", OpenAiClient.modelsEndpoint("https://api.deepseek.com/v1/chat/completions"))
        assertEquals("api.deepseek.com", OpenAiClient.hostOf("https://api.deepseek.com/v1/chat/completions"))
        assertEquals("localhost:11434", OpenAiClient.hostOf("http://localhost:11434/v1"))
    }

    @Test
    fun thinkingPayloadPerProvider() {
        // DeepSeek：medium 映射到 high，off 关闭
        var p = OpenAiClient.buildThinkingPayload("deepseek", "medium")
        assertEquals("enabled", p.getJSONObject("thinking").getString("type"))
        assertEquals("high", p.getString("reasoning_effort"))
        p = OpenAiClient.buildThinkingPayload("deepseek", "off")
        assertEquals("disabled", p.getJSONObject("thinking").getString("type"))
        assertEquals("none", p.getString("reasoning_effort"))
        p = OpenAiClient.buildThinkingPayload("deepseek", "high")
        assertEquals("max", p.getString("reasoning_effort"))

        // 自动 / 空：不添加任何字段
        assertEquals(0, OpenAiClient.buildThinkingPayload("deepseek", "auto").length())
        assertEquals(0, OpenAiClient.buildThinkingPayload("deepseek", "").length())

        // 通义千问
        p = OpenAiClient.buildThinkingPayload("qwen", "low")
        assertTrue(p.getBoolean("enable_thinking"))
        assertEquals(2048, p.getInt("thinking_budget"))
        p = OpenAiClient.buildThinkingPayload("qwen", "off")
        assertFalse(p.getBoolean("enable_thinking"))

        // Gemini / Claude / 智谱
        assertEquals("none", OpenAiClient.buildThinkingPayload("gemini", "off").getString("reasoning_effort"))
        assertEquals("high", OpenAiClient.buildThinkingPayload("gemini", "high").getString("reasoning_effort"))
        val claude = OpenAiClient.buildThinkingPayload("claude", "high")
        assertEquals("enabled", claude.getJSONObject("thinking").getString("type"))
        assertEquals(8192, claude.getJSONObject("thinking").getInt("budget_tokens"))

        // Kimi K3 / K2.7
        assertEquals("high", OpenAiClient.buildThinkingPayload("kimi", "medium", "kimi-k3-preview").getString("reasoning_effort"))
        assertEquals("low", OpenAiClient.buildThinkingPayload("kimi", "off", "kimi-k3").getString("reasoning_effort"))
        val k27off = OpenAiClient.buildThinkingPayload("kimi", "off", "kimi-k2.7-code")
        assertEquals("enabled", k27off.getJSONObject("thinking").getString("type"))
        val k26off = OpenAiClient.buildThinkingPayload("kimi", "off", "kimi-k2.6")
        assertEquals("disabled", k26off.getJSONObject("thinking").getString("type"))

        // OpenAI 仅对推理系列发送 reasoning_effort
        assertEquals(0, OpenAiClient.buildThinkingPayload("openai", "high", "gpt-4o-mini").length())
        assertEquals("high", OpenAiClient.buildThinkingPayload("openai", "high", "o3-mini").getString("reasoning_effort"))

        // 本地模型：sendThinking=false 时不发送；默认发送
        val noThink = JSONObject().put("sendThinking", false)
        assertEquals(0, OpenAiClient.buildThinkingPayload("local", "medium", "", noThink).length())
        p = OpenAiClient.buildThinkingPayload("local", "medium", "", JSONObject().put("sendThinking", true))
        assertEquals("medium", p.getString("reasoning_effort"))
        assertTrue(p.getJSONObject("chat_template_kwargs").getBoolean("enable_thinking"))
        assertEquals(4096, p.getJSONObject("chat_template_kwargs").getInt("thinking_budget"))
        p = OpenAiClient.buildThinkingPayload("local", "off", "", JSONObject())
        assertEquals("none", p.getString("reasoning_effort"))
        assertFalse(p.getJSONObject("chat_template_kwargs").getBoolean("enable_thinking"))

        // minimax / custom 不主动添加思考参数
        assertEquals(0, OpenAiClient.buildThinkingPayload("minimax", "medium").length())
        assertEquals(0, OpenAiClient.buildThinkingPayload("custom", "medium").length())
    }

    @Test
    fun localOptionsNormalizeAndPayload() {
        val cat = catalog()
        val normalized = LocalOptions.normalize(JSONObject()
            .put("engine", "ollama")
            .put("contextLength", 4096)
            .put("maxTokens", 512)
            .put("temperature", 0.7)
            .put("topP", 0.9)
            .put("sendThinking", true)
            .put("extraBody", "{\"top_k\":40,\"options\":{\"seed\":7}}"), cat.localDefaultOptions, cat.localEngineIds)
        val payload = OpenAiClient.buildLocalPayload(normalized)
        assertEquals(0.7, payload.getDouble("temperature"), 1e-9)
        assertEquals(0.9, payload.getDouble("top_p"), 1e-9)
        assertEquals(512, payload.getInt("max_tokens"))
        assertEquals(4096, payload.getJSONObject("options").getInt("num_ctx"))
        assertEquals(40, payload.getInt("top_k"))
        assertEquals(7, payload.getJSONObject("options").getInt("seed"))

        // llamacpp 不发送 options.num_ctx；默认参数不发送 temperature / max_tokens
        val defaults = LocalOptions.normalize(null, cat.localDefaultOptions, cat.localEngineIds)
        assertEquals("llamacpp", defaults.getString("engine"))
        assertEquals(8192, defaults.getInt("contextLength"))
        assertEquals(JSONObject.NULL, defaults.get("temperature"))
        assertEquals(JSONObject.NULL, defaults.get("topP"))
        val llama2 = LocalOptions.normalize(JSONObject().put("engine", "llamacpp").put("contextLength", 4096), cat.localDefaultOptions, cat.localEngineIds)
        val llamaPayload = OpenAiClient.buildLocalPayload(llama2)
        assertFalse(llamaPayload.has("options"))
        assertFalse(llamaPayload.has("temperature"))
        assertFalse(llamaPayload.has("max_tokens"))

        // 非法值回落默认
        val bad = LocalOptions.normalize(JSONObject().put("engine", "unknown").put("contextLength", 999999999).put("temperature", 9).put("topP", -1), cat.localDefaultOptions, cat.localEngineIds)
        assertEquals("llamacpp", bad.getString("engine"))
        assertEquals(8192, bad.getInt("contextLength"))
        assertEquals(JSONObject.NULL, bad.get("temperature"))
        assertEquals(JSONObject.NULL, bad.get("topP"))

        // validate
        assertNotNull(LocalOptions.validate(JSONObject().put("contextLength", 1.5), cat.localEngineIds))
        assertNotNull(LocalOptions.validate(JSONObject().put("maxTokens", -1), cat.localEngineIds))
        assertNotNull(LocalOptions.validate(JSONObject().put("temperature", 3), cat.localEngineIds))
        assertNotNull(LocalOptions.validate(JSONObject().put("engine", "nope"), cat.localEngineIds))
        assertNotNull(LocalOptions.validate(JSONObject().put("extraBody", "{bad json"), cat.localEngineIds))
        assertEquals(null, LocalOptions.validate(JSONObject().put("contextLength", 4096).put("extraBody", "{\"a\":1}"), cat.localEngineIds))
    }

    @Test
    fun prepareMessagesKeepsSystemAndTrimsHistory() {
        val history = JSONArray()
            .put(JSONObject().put("role", "user").put("text", "你好"))
            .put(JSONObject().put("role", "assistant").put("text", "在的"))
            .put(JSONObject().put("role", "user").put("text", "继续"))
        var msgs = OpenAiClient.prepareMessages(history, "SYS")
        assertEquals(4, msgs.length())
        assertEquals("system", msgs.getJSONObject(0).getString("role"))
        assertEquals("SYS", msgs.getJSONObject(0).getString("content"))
        assertEquals("user", msgs.getJSONObject(1).getString("role"))
        assertEquals("继续", msgs.getJSONObject(3).getString("content"))

        // 以 assistant 开头的历史会被裁掉，保证第一条非 system 是 user
        val leadingAssistant = JSONArray()
            .put(JSONObject().put("role", "assistant").put("text", "旧回复"))
            .put(JSONObject().put("role", "user").put("text", "新问题"))
        msgs = OpenAiClient.prepareMessages(leadingAssistant, "")
        assertEquals(1, msgs.length())
        assertEquals("新问题", msgs.getJSONObject(0).getString("content"))

        // maxMessages 截断后再裁掉开头 assistant
        val many = JSONArray()
            .put(JSONObject().put("role", "user").put("text", "a"))
            .put(JSONObject().put("role", "assistant").put("text", "b"))
            .put(JSONObject().put("role", "user").put("text", "c"))
        msgs = OpenAiClient.prepareMessages(many, "S", PrepareOptions(maxMessages = 2))
        assertEquals(2, msgs.length())
        assertEquals("c", msgs.getJSONObject(1).getString("content"))

        // 空文本与非法角色被忽略
        val dirty = JSONArray()
            .put(JSONObject().put("role", "system").put("text", "忽略"))
            .put(JSONObject().put("role", "user").put("text", "   "))
            .put(JSONObject().put("role", "user").put("text", "有效"))
        msgs = OpenAiClient.prepareMessages(dirty, "")
        assertEquals(1, msgs.length())
        assertEquals("有效", msgs.getJSONObject(0).getString("content"))
    }

    @Test
    fun normalizeContentAndToolCalls() {
        assertEquals("", OpenAiClient.normalizeContent(null))
        assertEquals("abc", OpenAiClient.normalizeContent("abc"))
        assertEquals("图文", OpenAiClient.normalizeContent(JSONArray().put(JSONObject().put("type", "text").put("text", "图")).put(JSONObject().put("text", "文"))))
        assertEquals("hi", OpenAiClient.normalizeContent(JSONObject().put("content", "hi")))

        val raw = JSONArray()
            .put(JSONObject().put("id", "call_1").put("function", JSONObject().put("name", "web_search").put("arguments", JSONObject().put("query", "广州天气"))))
            .put(JSONObject().put("function", JSONObject().put("name", "desktop_wait").put("arguments", "{\"ms\":100}")))
            .put(JSONObject().put("id", "call_x").put("function", JSONObject().put("name", "   ")))
        val normalized = OpenAiClient.normalizeToolCalls(raw)
        assertEquals(2, normalized.length())
        assertEquals("call_1", normalized.getJSONObject(0).getString("id"))
        assertEquals("function", normalized.getJSONObject(0).getString("type"))
        assertEquals("web_search", normalized.getJSONObject(0).getJSONObject("function").getString("name"))
        assertTrue(normalized.getJSONObject(0).getJSONObject("function").getString("arguments").contains("广州天气"))
        // 缺少 id 时生成 call_ 前缀 id
        assertTrue(normalized.getJSONObject(1).getString("id").startsWith("call_"))
        assertEquals(0, OpenAiClient.normalizeToolCalls(null).length())
    }

    @Test
    fun mergeStreamToolCallsCombinesChunks() {
        val target = ArrayList<JSONObject>()
        OpenAiClient.mergeStreamToolCalls(target, JSONArray().put(JSONObject()
            .put("index", 0).put("id", "call_1")
            .put("function", JSONObject().put("name", "desk").put("arguments", "{\"a\""))))
        OpenAiClient.mergeStreamToolCalls(target, JSONArray().put(JSONObject()
            .put("index", 0)
            .put("function", JSONObject().put("name", "top_observe").put("arguments", ":1}"))))
        OpenAiClient.mergeStreamToolCalls(target, JSONArray().put(JSONObject()
            .put("index", 0)
            .put("function", JSONObject().put("name", "desktop_observe").put("arguments", ""))))
        assertEquals(1, target.size)
        val tc = target[0]
        assertEquals("call_1", tc.getString("id"))
        assertEquals("desktop_observe", tc.getJSONObject("function").getString("name"))
        assertEquals("{\"a\":1}", tc.getJSONObject("function").getString("arguments"))

        // 多个并行工具调用按 index 分开
        OpenAiClient.mergeStreamToolCalls(target, JSONArray().put(JSONObject()
            .put("index", 1)
            .put("id", "call_2")
            .put("function", JSONObject().put("name", "desktop_windows").put("arguments", "{}"))))
        assertEquals(2, target.size)
        assertEquals("desktop_windows", target[1].getJSONObject("function").getString("name"))
    }

    @Test
    fun friendlyHttpErrors() {
        var e = OpenAiClient.friendlyHttpError(401, "{\"error\":{\"message\":\"bad key\"}}")
        assertEquals("HTTP_401", e.code)
        assertTrue(e.message!!.contains("API Key 无效"))
        assertTrue(e.message!!.contains("bad key"))

        e = OpenAiClient.friendlyHttpError(404, "{\"error\":{\"message\":\"model deepseek-x not found\"}}")
        assertEquals("HTTP_404", e.code)
        assertTrue(e.message!!.startsWith("模型不可用"))

        e = OpenAiClient.friendlyHttpError(429, "")
        assertTrue(e.message!!.contains("额度不足"))

        e = OpenAiClient.friendlyHttpError(503, "upstream down")
        assertEquals("HTTP_503", e.code)
        assertTrue(e.message!!.contains("服务端暂时不可用"))
    }

    @Test
    fun estimateTokensCountsCjkAndLatin() {
        assertEquals(0, OpenAiClient.estimateTokens(""))
        assertEquals(2, OpenAiClient.estimateTokens("你好"))
        // 2 个中文字符 + 5 个拉丁字符/4 = 3.25 → 向上取整 4
        assertEquals(4, OpenAiClient.estimateTokens("你好world"))
    }
}