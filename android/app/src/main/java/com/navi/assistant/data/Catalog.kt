package com.navi.assistant.data

import com.navi.assistant.util.objects
import com.navi.assistant.util.objOrNull
import com.navi.assistant.util.arrOrNull
import com.navi.assistant.util.stringList
import com.navi.assistant.util.str
import org.json.JSONArray
import org.json.JSONObject

/**
 * Android 目录：只包含 API 提供方、思考强度、Android 默认提示词与 web_search 工具定义。
 * 数据来自 src/lib/catalog.js 等源码经 scripts/gen-android-assets.js 生成的 assets/generated/catalog.json，
 * 不包含本地模型、网页账号额度与访问权限档位。
 */
class Catalog(val root: JSONObject) {
    val providers: List<JSONObject> = root.objects("providers")
    val thinkingOptions: List<JSONObject> = root.objects("thinkingOptions")
    val defaultSystemPrompt: String = root.str("defaultSystemPrompt")
    val legacySystemPrompts: List<String> = root.arrOrNull("legacySystemPrompts")?.stringList() ?: emptyList()
    val webSearchTool: JSONObject? = root.objOrNull("webSearchTool")
    private val providerMap: Map<String, JSONObject> = providers.associateBy { it.str("id") }

    fun provider(id: String): JSONObject? = providerMap[id]
    fun providerOrFirst(id: String): JSONObject = providerMap[id] ?: providers.first()
    fun providerName(id: String): String = provider(id)?.str("name") ?: id
    fun providerShortName(id: String): String {
        val short = provider(id)?.str("shortName") ?: ""
        return if (short.isNotBlank()) short else providerName(id)
    }

    fun providersJson(): JSONArray = JSONArray(root.getJSONArray("providers").toString())
    fun thinkingJson(): JSONArray = JSONArray(root.getJSONArray("thinkingOptions").toString())

    fun thinkingLabel(id: String): String = thinkingOptions.firstOrNull { it.str("id") == id }?.str("label") ?: "中"
    fun thinkingValid(id: String): Boolean = thinkingOptions.any { it.str("id") == id }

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