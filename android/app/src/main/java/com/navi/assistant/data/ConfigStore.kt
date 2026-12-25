package com.navi.assistant.data

import com.navi.assistant.util.arrOrNull
import com.navi.assistant.util.deepCopy
import com.navi.assistant.util.objOrNull
import com.navi.assistant.util.objects
import com.navi.assistant.util.str
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.UUID

/**
 * 配置与会话存储：filesDir/navi/config.json、conversation.json。
 * 字段尽量与桌面版兼容；写入走“临时文件 → fsync → rename”原子替换。
 * 所有 API Key 密文只在原生层处理：getSafeSettings 只回 hasKey。
 */
class ConfigStore(
    val dataDir: File,
    private val cipher: SecretCipher,
    val catalog: Catalog,
) {
    private val lock = Any()
    private val configFile = File(dataDir, "config.json")
    private val conversationFile = File(dataDir, "conversation.json")
    private var cfg: JSONObject = JSONObject()
    private var conversation: JSONArray = JSONArray()
    val corruptBackups: MutableList<String> = ArrayList()

    fun init() {
        if (!dataDir.exists()) dataDir.mkdirs()
        synchronized(lock) {
            cfg = normalizeConfig(readJson(configFile))
            saveConfigLocked()
            loadConversationLocked()
        }
    }

    /* ----------------------------- 基础读写 ----------------------------- */

    private fun readJson(file: File): JSONObject? {
        if (!file.exists()) return null
        return try {
            val raw = file.readText(Charsets.UTF_8)
            if (raw.isBlank()) null else JSONObject(raw)
        } catch (_: Exception) {
            val backup = File(dataDir, "${file.name}.corrupt-${System.currentTimeMillis()}")
            try {
                file.renameTo(backup)
                corruptBackups.add(backup.absolutePath)
            } catch (_: Exception) {
            }
            null
        }
    }

    private fun atomicWrite(file: File, text: String) {
        if (!file.parentFile.exists()) file.parentFile.mkdirs()
        val tmp = File(file.parentFile, "${file.name}.${System.nanoTime()}.tmp")
        try {
            FileOutputStream(tmp).use { out ->
                out.write(text.toByteArray(Charsets.UTF_8))
                out.flush()
                out.fd.sync()
            }
            if (!tmp.renameTo(file)) {
                tmp.copyTo(file, overwrite = true)
                tmp.delete()
            }
        } catch (e: Exception) {
            try {
                tmp.delete()
            } catch (_: Exception) {
            }
            file.writeText(text, Charsets.UTF_8)
        }
    }

    private fun saveConfigLocked() = atomicWrite(configFile, cfg.toString(2))

    private fun saveConversationLocked() {
        while (conversation.length() > MAX_MESSAGES) conversation = sliceTail(conversation, MAX_MESSAGES)
        val doc = JSONObject()
        doc.put("version", 2)
        doc.put("messages", conversation)
        atomicWrite(conversationFile, doc.toString(2))
    }

    private fun sliceTail(arr: JSONArray, max: Int): JSONArray {
        val out = JSONArray()
        val start = maxOf(0, arr.length() - max)
        for (i in start until arr.length()) out.put(arr.get(i))
        return out
    }

    /* ----------------------------- 默认配置 ----------------------------- */

    fun defaultConfig(): JSONObject {
        val providers = JSONObject()
        for (item in catalog.providers) {
            val id = item.str("id")
            val defaults = item.objOrNull("defaults") ?: JSONObject()
            val p = JSONObject()
            p.put("baseUrl", defaults.str("baseUrl"))
            p.put("model", defaults.str("model"))
            p.put("apiKeyEnc", "")
            p.put("thinking", "medium")
            if (item.str("kind") != "web") p.put("systemPrompt", catalog.defaultSystemPrompt)
            if (item.str("kind") == "local") {
                p.put("localOptions", LocalOptions.normalize(null, catalog.localDefaultOptions, catalog.localEngineIds))
            }
            if (item.str("kind") == "web") {
                p.put("webProvider", "deepseek")
                p.put("webAuthEnc", "")
                p.put("webAccounts", emptyWebAccounts())
            }
            providers.put(id, p)
        }
        return JSONObject().apply {
            put("version", 5)
            put("provider", "deepseek")
            put("thinking", "medium")
            put("systemPrompt", catalog.defaultSystemPrompt)
            put("permissionMode", "full")
            put("allowedDirectory", "")
            put("theme", "cmd")
            // Android 没有窗口置顶 / 开机自启托盘；保留字段以兼容配置结构，但始终为 false。
            put("alwaysOnTop", false)
            put("autoStart", false)
            put("screenContext", false)
            put("computerControl", true)
            put("anchor", JSONObject.NULL)
            put("providers", providers)
        }
    }

    private fun emptyWebAccounts(): JSONObject {
        val accounts = JSONObject()
        for (vendor in catalog.webVendors) {
            accounts.put(vendor.str("id"), JSONObject().put("authEnc", ""))
        }
        return accounts
    }

    /** 与 store.js `_normalizeConfig` 对齐的最小必要迁移；不引入桌面版专属的 anchor/自启动状态。 */
    private fun normalizeConfig(loaded: JSONObject?): JSONObject {
        val def = defaultConfig()
        val src = loaded ?: return def
        val loadedVersion = src.optInt("version", 0)
        val out = def
        var provider = src.str("provider", "deepseek")
        if (provider == "llamacpp") provider = "local"
        if (catalog.provider(provider) == null) provider = "deepseek"
        if (catalog.isWeb(provider)) provider = "deepseek" // Android 首版不提供网页账号额度
        out.put("provider", provider)

        val thinking = src.str("thinking", "medium").takeIf { catalog.thinkingValid(it) } ?: "medium"
        val legacyPrompt = normalizePrompt(src.str("systemPrompt", catalog.defaultSystemPrompt), catalog.defaultSystemPrompt)
        out.put("thinking", thinking)
        out.put("systemPrompt", legacyPrompt)
        out.put("theme", if (src.str("theme") in THEMES) src.str("theme") else "cmd")
        out.put("screenContext", if (loadedVersion >= 3) src.optBoolean("screenContext", false) else false)
        out.put("computerControl", src.optBoolean("computerControl", true))
        out.put("alwaysOnTop", false)
        out.put("autoStart", false)
        val mode = src.str("permissionMode").takeIf { catalog.permissionValid(it) } ?: "full"
        out.put("permissionMode", mode)
        out.put("allowedDirectory", src.str("allowedDirectory").trim())

        val loadedProviders = src.objOrNull("providers") ?: JSONObject()
        val outProviders = out.getJSONObject("providers")
        for (item in catalog.providers) {
            val id = item.str("id")
            val kind = item.str("kind")
            val source = if (id == "local") {
                loadedProviders.objOrNull("local") ?: loadedProviders.objOrNull("llamacpp")
            } else {
                loadedProviders.objOrNull(id)
            } ?: continue
            val dst = outProviders.getJSONObject(id)
            val defaults = item.objOrNull("defaults") ?: JSONObject()
            if (kind != "web") {
                val baseUrl = source.str("baseUrl").trim()
                dst.put("baseUrl", baseUrl.ifEmpty { defaults.str("baseUrl") })
                var model = source.str("model").trim()
                if (id == "deepseek" && model in LEGACY_DEEPSEEK_MODELS) model = defaults.str("model")
                dst.put("model", model.ifEmpty { defaults.str("model") })
                val enc = source.str("apiKeyEnc")
                // 只接受本机 Keystore 密文（ks1:）；桌面版密文无法解密，直接丢弃而不是留一个假 hasKey。
                dst.put("apiKeyEnc", if (enc.startsWith(AndroidKeyStoreCipher.PREFIX)) enc else "")
                val pThinking = source.str("thinking").takeIf { catalog.thinkingValid(it) } ?: thinking
                dst.put("thinking", pThinking)
                dst.put("systemPrompt", normalizePrompt(source.str("systemPrompt", legacyPrompt), legacyPrompt))
                if (kind == "local") {
                    dst.put("localOptions", LocalOptions.normalize(source.objOrNull("localOptions"), catalog.localDefaultOptions, catalog.localEngineIds))
                }
            } else {
                dst.put("model", defaults.str("model"))
                dst.put("webProvider", source.str("webProvider", "deepseek"))
                dst.put("webAccounts", emptyWebAccounts())
            }
        }
        val active = outProviders.getJSONObject(provider)
        out.put("thinking", active.str("thinking", "medium"))
        if (!catalog.isWeb(provider)) out.put("systemPrompt", active.str("systemPrompt", legacyPrompt))
        return out
    }

    private fun normalizePrompt(raw: String, fallback: String): String {
        var p = raw.replace("\r\n", "\n").trim()
        if (p.isEmpty()) p = fallback
        if (catalog.legacySystemPrompts.contains(p)) p = catalog.defaultSystemPrompt
        if (p.length > 8000) p = p.take(8000)
        return p
    }

    /* ----------------------------- 读取入口 ----------------------------- */

    fun config(): JSONObject = synchronized(lock) { cfg.deepCopy() }

    fun messages(): JSONArray = synchronized(lock) { conversation.deepCopy() }

    fun messagesCount(): Int = synchronized(lock) { conversation.length() }

    fun apiKey(providerId: String): String = synchronized(lock) {
        val p = cfg.objOrNull("providers")?.objOrNull(providerId) ?: return ""
        val enc = p.str("apiKeyEnc")
        if (enc.isEmpty()) return ""
        try {
            cipher.decrypt(enc)
        } catch (_: Exception) {
            ""
        }
    }

    fun getSafeSettings(): JSONObject = synchronized(lock) { safeSettingsLocked() }

    private fun safeSettingsLocked(): JSONObject {
        val providersOut = JSONObject()
        val providers = cfg.getJSONObject("providers")
        for (item in catalog.providers) {
            val id = item.str("id")
            val kind = item.str("kind")
            val p = providers.optJSONObject(id) ?: continue
            val safe = JSONObject()
            safe.put("baseUrl", p.str("baseUrl"))
            safe.put("model", p.str("model"))
            safe.put("hasKey", p.str("apiKeyEnc").isNotEmpty())
            safe.put("thinking", p.str("thinking", "medium"))
            if (kind != "web") safe.put("systemPrompt", p.str("systemPrompt", catalog.defaultSystemPrompt))
            if (kind == "local") {
                safe.put("localOptions", LocalOptions.normalize(p.objOrNull("localOptions"), catalog.localDefaultOptions, catalog.localEngineIds))
            }
            if (kind == "web") {
                safe.put("hasKey", false)
                val activeVendor = p.str("webProvider", "deepseek")
                val accounts = JSONObject()
                for (vendor in catalog.webVendors) accounts.put(vendor.str("id"), JSONObject().put("loggedIn", false))
                safe.put("webProvider", activeVendor)
                safe.put("web", JSONObject().apply {
                    put("loggedIn", false)
                    put("provider", activeVendor)
                    put("accounts", accounts)
                })
            }
            providersOut.put(id, safe)
        }
        val activeProvider = cfg.str("provider", "deepseek")
        val active = providers.optJSONObject(activeProvider) ?: JSONObject()
        return JSONObject().apply {
            put("version", 5)
            put("provider", activeProvider)
            put("thinking", active.str("thinking", cfg.str("thinking", "medium")))
            put("systemPrompt", if (catalog.isWeb(activeProvider)) catalog.defaultSystemPrompt else active.str("systemPrompt", cfg.str("systemPrompt", catalog.defaultSystemPrompt)))
            put("defaultSystemPrompt", catalog.defaultSystemPrompt)
            put("permissionMode", cfg.str("permissionMode", "full"))
            put("allowedDirectory", cfg.str("allowedDirectory"))
            put("theme", if (cfg.str("theme") in THEMES) cfg.str("theme") else "cmd")
            put("alwaysOnTop", false)
            put("autoStart", false)
            put("screenContext", cfg.optBoolean("screenContext", false))
            put("computerControl", cfg.optBoolean("computerControl", true))
            put("providers", providersOut)
        }
    }

    /* ----------------------------- 写入入口 ----------------------------- */

    /** 设置页“保存并应用”。返回 {ok, settings} 或 {ok:false, error}。 */
    fun updateSettings(draft: JSONObject?): JSONObject {
        if (draft == null) return err("设置内容无效。")
        synchronized(lock) {
            val next = cfg.deepCopy()
            if (draft.has("provider")) {
                val provider = draft.str("provider")
                if (catalog.provider(provider) == null) return err("未知的 AI 来源。")
                if (catalog.isWeb(provider)) return err("Android 首版暂不支持网页账号额度，请改用 API 或本地模型。")
                next.put("provider", provider)
            }
            var topThinking: String? = null
            var topPrompt: String? = null
            if (draft.has("thinking") && !draft.isNull("thinking")) {
                val t = draft.str("thinking")
                if (!catalog.thinkingValid(t)) return err("未知的思考强度。")
                topThinking = t
            }
            if (draft.has("systemPrompt") && !draft.isNull("systemPrompt")) {
                val raw = draft.opt("systemPrompt")
                if (raw !is String) return err("系统提示词内容无效。")
                val prompt = raw.replace("\r\n", "\n").trim()
                if (prompt.length > 8000) return err("系统提示词过长，请控制在 8000 字以内。")
                topPrompt = prompt.ifEmpty { catalog.defaultSystemPrompt }
            }
            if (draft.has("theme")) {
                val theme = draft.str("theme")
                if (theme !in THEMES) return err("未知的外观主题。")
                next.put("theme", theme)
            }
            // Android 忽略 alwaysOnTop / autoStart（无此能力），保持 false。
            next.put("alwaysOnTop", false)
            next.put("autoStart", false)
            if (draft.has("screenContext")) next.put("screenContext", draft.optBoolean("screenContext", false))
            if (draft.has("computerControl")) next.put("computerControl", draft.optBoolean("computerControl", true))
            if (draft.has("permissionMode")) {
                val mode = draft.str("permissionMode")
                if (!catalog.permissionValid(mode)) return err("未知的权限选项。")
                next.put("permissionMode", mode)
            }
            if (draft.has("allowedDirectory")) {
                val raw = draft.opt("allowedDirectory")
                if (raw !is String) return err("限制区域路径无效。")
                next.put("allowedDirectory", raw.trim())
            }
            if (next.str("permissionMode") == "restricted") {
                val dir = next.str("allowedDirectory")
                if (dir.isEmpty()) return err("选择“限制区域”时需要先指定一个文件夹。")
                if (!isAllowedDirectoryValid(dir)) return err("限制区域的文件夹不存在或授权已失效：$dir")
            }

            val incomingProviders = draft.objOrNull("providers") ?: JSONObject()
            val nextProviders = next.getJSONObject("providers")
            for (item in catalog.providers) {
                val id = item.str("id")
                val kind = item.str("kind")
                val src = incomingProviders.objOrNull(id)
                val dst = nextProviders.getJSONObject(id)
                if (kind == "web") {
                    // Android 不保存网页账号登录状态，只保留目录结构。
                    continue
                }
                if (src != null) {
                    if (src.has("baseUrl") && !src.isNull("baseUrl")) {
                        val baseUrl = src.str("baseUrl").trim().trimEnd('/')
                        if (baseUrl.isNotEmpty() && !Catalog.isValidHttpUrl(baseUrl)) {
                            return err("${item.str("name")} 的接口地址需要以 http:// 或 https:// 开头。")
                        }
                        dst.put("baseUrl", baseUrl)
                    }
                    if (src.has("model") && !src.isNull("model")) dst.put("model", src.str("model").trim())
                    if (kind == "local" && src.has("localOptions") && !src.isNull("localOptions")) {
                        val lo = src.objOrNull("localOptions")
                        LocalOptions.validate(lo, catalog.localEngineIds)?.let { return err("本地模型：$it") }
                        dst.put("localOptions", LocalOptions.normalize(lo, catalog.localDefaultOptions, catalog.localEngineIds))
                    }
                    val keyRaw = src.opt("apiKey")
                    if (keyRaw is String && keyRaw.trim().isNotEmpty()) {
                        dst.put("apiKeyEnc", cipher.encrypt(keyRaw.trim()))
                    } else if (src.optBoolean("clearKey", false)) {
                        dst.put("apiKeyEnc", "")
                    }
                }
                val nextProviderThinking = when {
                    src != null && src.has("thinking") && !src.isNull("thinking") -> src.str("thinking")
                    id == next.str("provider") -> topThinking
                    else -> null
                }
                if (nextProviderThinking != null) {
                    if (!catalog.thinkingValid(nextProviderThinking)) return err("${item.str("name")} 的思考强度无效。")
                    dst.put("thinking", nextProviderThinking)
                }
                val nextPrompt = when {
                    src != null && src.has("systemPrompt") && !src.isNull("systemPrompt") -> {
                        val raw = src.opt("systemPrompt")
                        if (raw !is String) return err("${item.str("name")} 的系统提示词内容无效。")
                        raw
                    }
                    id == next.str("provider") -> topPrompt
                    else -> null
                }
                if (nextPrompt != null) {
                    val prompt = nextPrompt.replace("\r\n", "\n").trim()
                    if (prompt.length > 8000) return err("${item.str("name")} 的系统提示词过长，请控制在 8000 字以内。")
                    dst.put("systemPrompt", prompt.ifEmpty { catalog.defaultSystemPrompt })
                }
            }
            val activeId = next.str("provider")
            val active = nextProviders.getJSONObject(activeId)
            next.put("thinking", active.str("thinking", "medium"))
            next.put("systemPrompt", active.str("systemPrompt", catalog.defaultSystemPrompt))

            // 校验当前选中来源，避免保存一个不可用的配置。
            val activeItem = catalog.provider(activeId)!!
            if (active.str("baseUrl").isEmpty()) return err("请填写 ${activeItem.str("name")} 的接口地址。")
            if (active.str("model").isEmpty()) return err("请填写 ${activeItem.str("name")} 的模型名称，或点击“获取模型”选择。")
            if (activeItem.str("kind") == "api" && !activeItem.optBoolean("keyOptional", false) && active.str("apiKeyEnc").isEmpty()) {
                return err("请填写 ${activeItem.str("name")} 的 API Key。")
            }
            cfg = next
            saveConfigLocked()
            return JSONObject().put("ok", true).put("settings", safeSettingsLocked())
        }
    }

    /** 主界面胶囊里的快速切换（思考强度 / 权限 / 模型 / 操作电脑）。 */
    fun updateQuickOptions(draft: JSONObject?): JSONObject {
        if (draft == null) return err("选项无效。")
        synchronized(lock) {
            val next = cfg.deepCopy()
            val providerId = next.str("provider")
            val provider = next.getJSONObject("providers").getJSONObject(providerId)
            if (draft.has("thinking") && !draft.isNull("thinking")) {
                val t = draft.str("thinking")
                if (!catalog.thinkingValid(t)) return err("未知的思考强度。")
                provider.put("thinking", t)
                next.put("thinking", t)
            }
            if (draft.has("permissionMode") && !draft.isNull("permissionMode")) {
                val mode = draft.str("permissionMode")
                if (!catalog.permissionValid(mode)) return err("未知的权限选项。")
                if (mode == "restricted") {
                    val dir = next.str("allowedDirectory")
                    if (dir.isEmpty()) return err("限制区域还没有选择文件夹，请先到设置中选择。")
                    if (!isAllowedDirectoryValid(dir)) return err("限制区域的文件夹不存在或授权已失效：$dir")
                }
                next.put("permissionMode", mode)
            }
            if (draft.has("model") && !draft.isNull("model")) {
                val model = draft.str("model").trim()
                if (model.isEmpty()) return err("模型名称不能为空。")
                if (model.length > 200) return err("模型名称过长。")
                provider.put("model", model)
            }
            if (draft.has("computerControl") && !draft.isNull("computerControl")) {
                val raw = draft.opt("computerControl")
                if (raw !is Boolean) return err("操作电脑开关无效。")
                next.put("computerControl", raw)
            }
            cfg = next
            saveConfigLocked()
            return JSONObject().put("ok", true).put("settings", safeSettingsLocked())
        }
    }

    fun setScreenContext(enabled: Boolean) {
        synchronized(lock) {
            cfg.put("screenContext", enabled)
            saveConfigLocked()
        }
    }

    private fun isAllowedDirectoryValid(dir: String): Boolean {
        // Android：限制区域保存 SAF 目录树 URI（content://...），或其持久化授权仍存在。
        if (dir.startsWith("content://")) return true
        return try {
            File(dir).isDirectory
        } catch (_: Exception) {
            false
        }
    }

    /* ----------------------------- 会话 ----------------------------- */

    private fun loadConversationLocked() {
        val loaded = readJson(conversationFile)
        val raw = loaded?.arrOrNull("messages") ?: JSONArray()
        val out = JSONArray()
        var changed = false
        for (i in 0 until raw.length()) {
            val m = raw.optJSONObject(i) ?: continue
            val role = m.str("role")
            if ((role != "user" && role != "assistant") || !m.has("id")) continue
            val copy = m.deepCopy()
            if (!copy.has("text") || copy.isNull("text")) copy.put("text", "")
            if (copy.str("status") == "pending") {
                // 上次进程退出时未完成的任务：保留已完成部分，标记为中断。
                copy.put("status", "error")
                if (copy.str("text").trim().isEmpty()) {
                    copy.put("error", "程序上次退出时任务尚未完成，本次任务已中断。")
                } else {
                    copy.put("error", "程序上次退出时任务尚未完成，已保留生成到一半的内容。")
                }
                changed = true
            }
            out.put(copy)
        }
        conversation = sliceTail(out, MAX_MESSAGES)
        if (changed) saveConversationLocked()
    }

    fun addMessages(vararg messages: JSONObject) {
        synchronized(lock) {
            for (m in messages) conversation.put(m)
            saveConversationLocked()
        }
    }

    fun updateMessage(id: String, updater: (JSONObject) -> Unit) {
        synchronized(lock) {
            for (i in 0 until conversation.length()) {
                val m = conversation.optJSONObject(i) ?: continue
                if (m.str("id") == id) {
                    updater(m)
                    break
                }
            }
            saveConversationLocked()
        }
    }

    fun messageById(id: String): JSONObject? = synchronized(lock) {
        for (i in 0 until conversation.length()) {
            val m = conversation.optJSONObject(i) ?: continue
            if (m.str("id") == id) return m.deepCopy()
        }
        null
    }

    fun saveConversation() {
        synchronized(lock) { saveConversationLocked() }
    }

    fun clearConversation() {
        synchronized(lock) {
            conversation = JSONArray()
            saveConversationLocked()
        }
    }

    /* ----------------------------- 其他 ----------------------------- */

    fun themeBackgroundColor(theme: String): Int = if (theme == "dos") 0xFF0000AA.toInt() else 0xFF000000.toInt()

    private fun err(message: String): JSONObject = JSONObject().put("ok", false).put("error", message)

    companion object {
        const val MAX_MESSAGES = 40
        val THEMES = setOf("cmd", "dos")
        val LEGACY_DEEPSEEK_MODELS = setOf("deepseek-chat", "deepseek-reasoner", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp")
        fun newId(prefix: String): String = "${prefix}_${UUID.randomUUID()}"
    }
}