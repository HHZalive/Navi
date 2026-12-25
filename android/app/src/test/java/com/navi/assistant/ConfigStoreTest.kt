package com.navi.assistant

import com.navi.assistant.data.Catalog
import com.navi.assistant.data.ConfigStore
import com.navi.assistant.data.PlainTestCipher
import com.navi.assistant.data.SecretCipher
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class ConfigStoreTest {

    @get:Rule
    val tmp = TemporaryFolder()

    private fun loadCatalog(): Catalog {
        val candidates = listOf(
            File("src/main/assets/generated/catalog.json"),
            File("app/src/main/assets/generated/catalog.json"),
        )
        val f = candidates.firstOrNull { it.exists() }
        assertNotNull("generated catalog.json not found (run scripts/gen-android-assets.js)", f)
        return Catalog(JSONObject(f!!.readText(Charsets.UTF_8)))
    }

    private fun newStore(dir: File, catalog: Catalog, cipher: SecretCipher = PlainTestCipher()): ConfigStore =
        ConfigStore(dir, cipher, catalog).apply { init() }

    private fun deepseekDraft(extra: JSONObject.() -> Unit = {}): JSONObject {
        val provider = JSONObject()
            .put("baseUrl", "https://api.deepseek.com/v1")
            .put("model", "deepseek-test-model")
            .put("thinking", "medium")
            .put("systemPrompt", "")
        provider.extra()
        return JSONObject()
            .put("provider", "deepseek")
            .put("providers", JSONObject().put("deepseek", provider))
    }

    @Test
    fun defaultConfigMatchesAndroidDefaults() {
        val catalog = loadCatalog()
        val dir = File(tmp.root, "defaults")
        val store = newStore(dir, catalog)
        val cfg = store.config()
        assertEquals(5, cfg.getInt("version"))
        assertEquals("deepseek", cfg.getString("provider"))
        assertEquals("full", cfg.getString("permissionMode"))
        assertFalse(cfg.getBoolean("screenContext"))
        assertTrue(cfg.getBoolean("computerControl"))
        assertEquals("cmd", cfg.getString("theme"))
        assertFalse(cfg.getBoolean("alwaysOnTop"))
        assertFalse(cfg.getBoolean("autoStart"))
        assertEquals("", cfg.getString("allowedDirectory"))
        assertTrue(File(dir, "config.json").exists())

        val safe = store.getSafeSettings()
        assertEquals(catalog.defaultSystemPrompt, safe.getString("defaultSystemPrompt"))
        assertEquals("full", safe.getString("permissionMode"))
        val providers = safe.getJSONObject("providers")
        for (item in catalog.providers) {
            val id = item.getString("id")
            val p = providers.getJSONObject(id)
            assertFalse("safe settings must not leak key for $id", p.has("apiKey") || p.has("apiKeyEnc"))
            if (item.getString("kind") == "web") {
                assertFalse(p.getBoolean("hasKey"))
                assertFalse(p.getJSONObject("web").getBoolean("loggedIn"))
                for (vendor in catalog.webVendors.map { it.getString("id") }) {
                    assertFalse(p.getJSONObject("web").getJSONObject("accounts").getJSONObject(vendor).getBoolean("loggedIn"))
                }
            }
        }
    }

    @Test
    fun savingApiKeyEncryptsAndNeverExposesPlaintext() {
        val catalog = loadCatalog()
        val dir = File(tmp.root, "key")
        val store = newStore(dir, catalog)
        val secret = "sk-test-secret-123456"
        val res = store.updateSettings(deepseekDraft {
            put("apiKey", secret)
            put("thinking", "high")
        })
        assertTrue(res.optString("error"), res.getBoolean("ok"))

        val onDisk = File(dir, "config.json").readText(Charsets.UTF_8)
        assertFalse(onDisk.contains(secret))
        assertTrue("ciphertext must use ks1: prefix", onDisk.contains("ks1:test:"))
        val safeJson = store.getSafeSettings().toString()
        assertFalse(safeJson.contains(secret))
        assertFalse(safeJson.contains("apiKeyEnc"))
        assertTrue(store.getSafeSettings().getJSONObject("providers").getJSONObject("deepseek").getBoolean("hasKey"))
        assertEquals(secret, store.apiKey("deepseek"))
        assertEquals("high", store.getSafeSettings().getString("thinking"))

        // 重新加载同一目录，密文可解密还原，不需要再次输入 Key。
        val reloaded = newStore(dir, catalog)
        assertEquals(secret, reloaded.apiKey("deepseek"))
        assertEquals("deepseek-test-model", reloaded.getSafeSettings().getJSONObject("providers").getJSONObject("deepseek").getString("model"))
    }

    @Test
    fun webProviderIsRejectedOnAndroid() {
        val catalog = loadCatalog()
        val webId = catalog.providers.first { it.getString("kind") == "web" }.getString("id")
        val store = newStore(File(tmp.root, "web"), catalog)
        val res = store.updateSettings(JSONObject().put("provider", webId))
        assertFalse(res.getBoolean("ok"))
        assertTrue(res.getString("error").contains("暂不支持网页账号额度"))

        // 旧配置若选中网页来源，加载时回退到 deepseek，不提供网页额度。
        val dir = File(tmp.root, "web-legacy")
        dir.mkdirs()
        File(dir, "config.json").writeText(JSONObject().put("version", 5).put("provider", webId).toString())
        val migrated = newStore(dir, catalog)
        assertEquals("deepseek", migrated.config().getString("provider"))
    }

    @Test
    fun validationRejectsBadInputs() {
        val catalog = loadCatalog()
        val store = newStore(File(tmp.root, "validate"), catalog)
        assertFalse(store.updateSettings(null).getBoolean("ok"))
        assertFalse(store.updateSettings(JSONObject().put("provider", "nope")).getBoolean("ok"))

        // 非法 URL
        var res = store.updateSettings(deepseekDraft { put("baseUrl", "ftp://bad") })
        assertFalse(res.getBoolean("ok"))
        assertTrue(res.getString("error").contains("http://"))

        // 缺少模型
        res = store.updateSettings(deepseekDraft { put("model", "  ") })
        assertFalse(res.getBoolean("ok"))
        assertTrue(res.getString("error").contains("模型名称"))

        // 缺少必需 API Key
        res = store.updateSettings(deepseekDraft { put("model", "deepseek-test-model") })
        assertFalse(res.getBoolean("ok"))
        assertTrue(res.getString("error").contains("API Key"))

        // 系统提示词过长
        val longPrompt = "a".repeat(8001)
        res = store.updateSettings(deepseekDraft { put("apiKey", "sk-x"); put("systemPrompt", longPrompt) })
        assertFalse(res.getBoolean("ok"))
        assertTrue(res.getString("error").contains("8000"))

        // 主题
        res = store.updateSettings(JSONObject().put("theme", "neon"))
        assertFalse(res.getBoolean("ok"))

        // 空系统提示词回落到默认提示词
        res = store.updateSettings(deepseekDraft { put("apiKey", "sk-x") })
        assertTrue(res.getBoolean("ok"))
        assertEquals(catalog.defaultSystemPrompt, store.getSafeSettings().getString("systemPrompt"))
    }

    @Test
    fun restrictedPermissionRequiresValidDirectory() {
        val catalog = loadCatalog()
        val store = newStore(File(tmp.root, "restricted"), catalog)
        // 先保存一个可用的来源配置（含 API Key），后续只改权限字段。
        val seeded = store.updateSettings(deepseekDraft { put("apiKey", "sk-test-key") })
        assertTrue(seeded.optString("error"), seeded.getBoolean("ok"))
        var res = store.updateSettings(JSONObject().put("permissionMode", "restricted"))
        assertFalse(res.getBoolean("ok"))
        assertTrue(res.getString("error").contains("需要先指定一个文件夹"))

        res = store.updateSettings(JSONObject().put("permissionMode", "restricted").put("allowedDirectory", "/definitely/not/exists/navi"))
        assertFalse(res.getBoolean("ok"))
        assertTrue(res.getString("error").contains("不存在或授权已失效"))

        // SAF 目录树 URI 被接受
        res = store.updateSettings(JSONObject().put("permissionMode", "restricted").put("allowedDirectory", "content://com.android.externalstorage.documents/tree/primary%3ADocuments"))
        assertTrue(res.optString("error"), res.getBoolean("ok"))
        assertEquals("restricted", store.getSafeSettings().getString("permissionMode"))

        // 真实存在的本地目录也接受
        val dir = tmp.newFolder("allowed")
        res = store.updateSettings(JSONObject().put("permissionMode", "restricted").put("allowedDirectory", dir.absolutePath))
        assertTrue(res.optString("error"), res.getBoolean("ok"))
        assertEquals(dir.absolutePath, store.getSafeSettings().getString("allowedDirectory"))

        // 快速选项切换到 restricted 时同样校验
        res = store.updateQuickOptions(JSONObject().put("permissionMode", "restricted").put("allowedDirectory", ""))
        // allowedDirectory 仍保留已保存的合法目录 → 成功
        assertTrue(res.optString("error"), res.getBoolean("ok"))
    }

    @Test
    fun quickOptionsUpdateAndRejectInvalid() {
        val catalog = loadCatalog()
        val store = newStore(File(tmp.root, "quick"), catalog)
        var res = store.updateQuickOptions(JSONObject().put("thinking", "high").put("model", "new-model").put("computerControl", false))
        assertTrue(res.getBoolean("ok"))
        val safe = store.getSafeSettings()
        assertEquals("high", safe.getString("thinking"))
        assertFalse(safe.getBoolean("computerControl"))
        assertEquals("new-model", safe.getJSONObject("providers").getJSONObject("deepseek").getString("model"))

        assertFalse(store.updateQuickOptions(JSONObject().put("thinking", "ultra")).getBoolean("ok"))
        assertFalse(store.updateQuickOptions(JSONObject().put("model", "  ")).getBoolean("ok"))
        val badBool = JSONObject().put("computerControl", "yes")
        assertFalse(store.updateQuickOptions(badBool).getBoolean("ok"))
        assertFalse(store.updateQuickOptions(null).getBoolean("ok"))
    }

    @Test
    fun conversationPendingMessagesAreMarkedInterruptedOnLoad() {
        val catalog = loadCatalog()
        val dir = File(tmp.root, "conv")
        val store = newStore(dir, catalog)
        val user = JSONObject().put("id", "u_1").put("role", "user").put("text", "你好").put("ts", 1L)
        val pendingEmpty = JSONObject().put("id", "a_1").put("role", "assistant").put("text", "").put("status", "pending").put("ts", 2L)
        store.addMessages(user, pendingEmpty)
        // 直接模拟进程退出：保留 pending 状态再重新加载
        val reloaded = newStore(dir, catalog)
        val msgs = reloaded.messages()
        assertEquals(2, msgs.length())
        val a1 = msgs.getJSONObject(1)
        assertEquals("error", a1.getString("status"))
        assertTrue(a1.getString("error").contains("尚未完成"))
        assertTrue(a1.getString("error").contains("中断"))

        // 有部分文本时保留一半内容说明
        val dir2 = File(tmp.root, "conv2")
        val store2 = newStore(dir2, catalog)
        store2.addMessages(
            JSONObject().put("id", "u_2").put("role", "user").put("text", "q").put("ts", 1L),
            JSONObject().put("id", "a_2").put("role", "assistant").put("text", "已经写了一半").put("status", "pending").put("ts", 2L),
            JSONObject().put("id", "a_3").put("role", "assistant").put("text", "完成了").put("status", "done").put("ts", 3L),
        )
        val reloaded2 = newStore(dir2, catalog)
        val a2 = reloaded2.messages().getJSONObject(1)
        assertEquals("error", a2.getString("status"))
        assertEquals("已经写了一半", a2.getString("text"))
        assertTrue(a2.getString("error").contains("保留生成到一半的内容"))
        assertEquals("done", reloaded2.messages().getJSONObject(2).getString("status"))
    }

    @Test
    fun conversationKeepsOnlyLastFortyMessages() {
        val catalog = loadCatalog()
        val dir = File(tmp.root, "trim")
        val store = newStore(dir, catalog)
        val arr = JSONArray()
        for (i in 0 until 45) arr.put(JSONObject().put("id", "m_$i").put("role", if (i % 2 == 0) "user" else "assistant").put("text", "t$i").put("ts", i.toLong()))
        store.addMessages(*Array(45) { arr.getJSONObject(it) })
        val msgs = store.messages()
        assertEquals(ConfigStore.MAX_MESSAGES, msgs.length())
        assertEquals("m_5", msgs.getJSONObject(0).getString("id"))
        assertEquals("m_44", msgs.getJSONObject(39).getString("id"))
        val reloaded = newStore(dir, catalog)
        assertEquals(40, reloaded.messages().length())

        // 更新与清空
        reloaded.updateMessage("m_44") { it.put("text", "updated") }
        assertEquals("updated", reloaded.messageById("m_44")!!.getString("text"))
        reloaded.clearConversation()
        assertEquals(0, reloaded.messages().length())
    }

    @Test
    fun corruptConfigIsBackedUpAndDefaultsUsed() {
        val catalog = loadCatalog()
        val dir = File(tmp.root, "corrupt")
        dir.mkdirs()
        File(dir, "config.json").writeText("{not valid json")
        val store = newStore(dir, catalog)
        assertTrue(store.corruptBackups.isNotEmpty())
        assertTrue(File(store.corruptBackups.first()).name.startsWith("config.json.corrupt-"))
        assertEquals("deepseek", store.config().getString("provider"))
    }

    @Test
    fun legacyDeepseekModelAndPromptAreMigrated() {
        val catalog = loadCatalog()
        val dir = File(tmp.root, "legacy")
        dir.mkdirs()
        val defaults = catalog.providers.first { it.getString("id") == "deepseek" }.getJSONObject("defaults")
        val legacy = JSONObject()
            .put("version", 5)
            .put("provider", "deepseek")
            .put("systemPrompt", "你叫 Jimi，是常驻 Windows 桌面的通用 AI 助手，可以在授权范围内直接操作电脑、读取文件与屏幕。\n默认用中文，先给结论或可直接使用的回答，再给必要说明；不主动限制话题、篇幅或表达方式，简单问题简洁回答，复杂任务深入解决。\n随消息附带的 [当前屏幕上下文]、[本地文件] 和用户拖入的图片/文件都可以直接使用，请据此回答，不要让用户重复提供；截图覆盖所有显示器。\n本轮提供 desktop_* 等工具时，需要查看或操作界面就直接调用，按工具返回的最新截图与控件继续；任务完成后立即停止调用并用中文简洁汇报。工具调用必须走真实函数调用通道，不要输出 <|DSML|>、tool_calls、glob 等标签或代码块假装调用。\n不要编造未执行的操作或结果；付款、删除重要数据、发送重要消息等不可逆操作前先向用户确认。")
            .put("providers", JSONObject().put("deepseek", JSONObject()
                .put("baseUrl", "https://api.deepseek.com/v1")
                .put("model", "deepseek-chat")
                .put("apiKeyEnc", "ks1:not-decryptable")
                .put("thinking", "medium")
                .put("systemPrompt", "旧提示词")))
        // 旧模型名在 normalizeConfig 中迁移到默认模型
        File(dir, "config.json").writeText(legacy.toString())
        val store = newStore(dir, catalog)
        val cfg = store.config()
        val ds = cfg.getJSONObject("providers").getJSONObject("deepseek")
        assertEquals(defaults.optString("model"), ds.getString("model"))
        assertEquals("deepseek", cfg.getString("provider"))
        // 无法解密的密文只会返回空串，不抛出异常
        assertEquals("", store.apiKey("deepseek"))
    }
}