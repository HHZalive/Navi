package com.navi.assistant.data

import com.navi.assistant.util.objects
import com.navi.assistant.util.objOrNull
import com.navi.assistant.util.arrOrNull
import com.navi.assistant.util.stringList
import com.navi.assistant.util.str
import org.json.JSONArray
import org.json.JSONObject

/**
 * 平台无关目录（提供方、思考强度、权限选项、网页账号、默认提示词、web_search 工具定义）。
 * 数据来自 src/lib/catalog.js 等源码生成的 assets/generated/catalog.json，不在 Kotlin 里重复维护。
 */
class Catalog(val root: JSONObject) {
    val providers: List<JSONObject> = root.objects("providers")
    val localEngines: List<JSONObject> = root.objects("localEngines")
    val thinkingOptions: List<JSONObject> = root.objects("thinkingOptions")
    val permissionOptions: List<JSONObject> = root.objects("permissionOptions")
    val webVendors: List<JSONObject> = root.objects("webVendors")
    val defaultSystemPrompt: String = root.str("defaultSystemPrompt")
    val legacySystemPrompts: List<String> = root.arrOrNull("legacySystemPrompts")?.stringList() ?: emptyList()
    val webSearchTool: JSONObject? = root.objOrNull("webSearchTool")
    val localDefaultOptions: JSONObject = root.objOrNull("localDefaultOptions") ?: JSONObject()
    private val providerMap: Map<String, JSONObject> = providers.associateBy { it.str("id") }
    val localEngineIds: Set<String> = localEngines.map { it.str("id") }.toSet()

    fun provider(id: String): JSONObject? = providerMap[id]
    fun providerOrFirst(id: String): JSONObject = providerMap[id] ?: providers.first()
    fun isWeb(id: String): Boolean = provider(id)?.str("kind") == "web"
    fun isLocal(id: String): Boolean = provider(id)?.str("kind") == "local"
    fun providerName(id: String): String = provider(id)?.str("name") ?: id
    fun providerShortName(id: String): String {
        val short = provider(id)?.str("shortName") ?: ""
        return if (short.isNotBlank()) short else providerName(id)
    }

    fun providersJson(): JSONArray = JSONArray(root.getJSONArray("providers").toString())
    fun localEnginesJson(): JSONArray = JSONArray(root.getJSONArray("localEngines").toString())
    fun thinkingJson(): JSONArray = JSONArray(root.getJSONArray("thinkingOptions").toString())
    fun permissionsJson(): JSONArray = JSONArray(root.getJSONArray("permissionOptions").toString())
    fun webVendorsJson(): JSONArray = JSONArray(root.getJSONArray("webVendors").toString())

    fun thinkingLabel(id: String): String = thinkingOptions.firstOrNull { it.str("id") == id }?.str("label") ?: "中"
    fun thinkingValid(id: String): Boolean = thinkingOptions.any { it.str("id") == id }
    fun permissionValid(id: String): Boolean = permissionOptions.any { it.str("id") == id }
    fun permissionLabel(id: String): String = permissionOptions.firstOrNull { it.str("id") == id }?.str("label") ?: "完全开放"
    fun permissionDescription(id: String): String = permissionOptions.firstOrNull { it.str("id") == id }?.str("description") ?: ""

    companion object {
        fun isValidHttpUrl(value: String): Boolean {
            val v = value.trim()
            if (!(v.startsWith("http://", true) || v.startsWith("https://", true))) return false
            return try {
                val uri = java.net.URI(v)
                (uri.scheme.equals("http", true) || uri.scheme.equals("https", true)) && !uri.host.isNullOrBlank()
            } catch (_: Exception) {
                false
            }
        }
    }
}

/** 与 src/lib/catalog.js 的 normalizeLocalOptions / validateLocalOptions 语义保持一致。 */
object LocalOptions {
    fun normalize(raw: JSONObject?, defaultOptions: JSONObject, engineIds: Set<String>): JSONObject {
        val src = raw ?: JSONObject()
        val engine = src.str("engine").takeIf { engineIds.contains(it) } ?: "llamacpp"
        val out = JSONObject()
        out.put("engine", engine)
        out.put("contextLength", toInt(src.opt("contextLength"), 0, 1048576, defaultOptions.optInt("contextLength", 8192)))
        out.put("maxTokens", toInt(src.opt("maxTokens"), 0, 262144, defaultOptions.optInt("maxTokens", 0)))
        out.put("temperature", toOptionalNumber(src.opt("temperature"), 0.0, 2.0) ?: JSONObject.NULL)
        out.put("topP", toOptionalNumber(src.opt("topP"), 0.0, 1.0) ?: JSONObject.NULL)
        out.put("sendThinking", src.opt("sendThinking") != false && src.optBoolean("sendThinking", true))
        out.put("extraBody", normalizeExtraBody(src.opt("extraBody")))
        return out
    }

    fun validate(raw: JSONObject?, engineIds: Set<String>): String? {
        val src = raw ?: JSONObject()
        if (src.has("engine") && !src.isNull("engine")) {
            val engine = src.opt("engine")
            if (engine !is String || !engineIds.contains(engine)) return "未知的部署渠道。"
        }
        validateInt(src.opt("contextLength"), 0, 1048576, "上下文长度")?.let { return it }
        validateInt(src.opt("maxTokens"), 0, 262144, "最大输出 tokens")?.let { return it }
        validateNum(src.opt("temperature"), 0.0, 2.0, "温度")?.let { return it }
        validateNum(src.opt("topP"), 0.0, 1.0, "Top P")?.let { return it }
        val extra = src.opt("extraBody")
        if (extra is String && extra.trim().isNotEmpty()) {
            try {
                val parsed = JSONObject(extra.trim())
                // JSONObject 解析成功即可；JSONArray 会在上面抛异常。
                parsed.length()
            } catch (_: Exception) {
                return "自定义请求参数不是合法的 JSON，请检查引号、逗号和括号。"
            }
        }
        return null
    }

    private fun isAbsent(v: Any?): Boolean = v == null || v == JSONObject.NULL || (v is String && v.isEmpty())

    private fun asDouble(v: Any?): Double? = when (v) {
        is Number -> v.toDouble()
        is String -> v.trim().toDoubleOrNull()
        else -> null
    }

    private fun toInt(v: Any?, min: Int, max: Int, fallback: Int): Int {
        if (isAbsent(v)) return fallback
        val n = asDouble(v) ?: return fallback
        if (!n.isFinite() || n != Math.floor(n) || n < min || n > max) return fallback
        return n.toInt()
    }

    private fun toOptionalNumber(v: Any?, min: Double, max: Double): Double? {
        if (isAbsent(v)) return null
        val n = asDouble(v) ?: return null
        if (!n.isFinite() || n < min || n > max) return null
        return n
    }

    private fun validateInt(v: Any?, min: Int, max: Int, label: String): String? {
        if (isAbsent(v)) return null
        val n = asDouble(v) ?: return "${label}需要是 ${min}–${max} 之间的整数。"
        if (!n.isFinite() || n != Math.floor(n) || n < min || n > max) return "${label}需要是 ${min}–${max} 之间的整数。"
        return null
    }

    private fun validateNum(v: Any?, min: Double, max: Double, label: String): String? {
        if (isAbsent(v)) return null
        val n = asDouble(v) ?: return "${label}需要是 ${min}–${max} 之间的数字。"
        if (!n.isFinite() || n < min || n > max) return "${label}需要是 ${min}–${max} 之间的数字。"
        return null
    }

    private fun normalizeExtraBody(v: Any?): String {
        val s = (v as? String)?.trim() ?: return ""
        if (s.isEmpty()) return ""
        return try {
            JSONObject(s)
            s
        } catch (_: Exception) {
            ""
        }
    }
}