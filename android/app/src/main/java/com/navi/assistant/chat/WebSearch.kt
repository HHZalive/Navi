package com.navi.assistant.chat

import com.navi.assistant.net.Net
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder
import java.util.Locale
import kotlin.math.roundToLong

/**
 * 联网查询工具（web_search）的原生 HTTP 重写，对齐 src/lib/web-search.js：
 * 实时天气走 Open-Meteo（geocoding + forecast），其他信息走 Bing RSS。
 * 不依赖 API Key、不打开浏览器；返回结构（ok/type/.../source/instruction/error）与 JS 版一致。
 */
object WebSearch {
    private const val UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"

    private val WEATHER_CODE_TEXT = mapOf(
        0 to "晴", 1 to "大部晴朗", 2 to "多云", 3 to "阴", 45 to "雾", 48 to "雾凇",
        51 to "小毛毛雨", 53 to "毛毛雨", 55 to "大毛毛雨", 56 to "冻毛毛雨", 57 to "强冻毛毛雨",
        61 to "小雨", 63 to "中雨", 65 to "大雨", 66 to "冻雨", 67 to "强冻雨",
        71 to "小雪", 73 to "中雪", 75 to "大雪", 77 to "米雪",
        80 to "小阵雨", 81 to "中阵雨", 82 to "强阵雨", 85 to "小阵雪", 86 to "大阵雪",
        95 to "雷暴", 96 to "雷暴伴小冰雹", 99 to "雷暴伴大冰雹",
    )

    private val WEATHER_RE = Regex("(天气|气温|温度|下雨|下雪|台风|冷不冷|热不热|weather|forecast|temperature|rain|snow)", RegexOption.IGNORE_CASE)
    private val EN_STRIP_RE = Regex("\\b(what(?:'s| is)?|how(?:'s| is)?|please|tell me|check|the|weather|forecast|temperature|today|tomorrow|now|current|in|for|at|like)\\b", RegexOption.IGNORE_CASE)
    private val ZH_TOKENS = listOf(
        "帮我查一下", "帮我查", "请查一下", "请查", "查一下", "查询", "看看", "告诉我",
        "天气预报", "天气", "气温", "温度", "预报",
        "未来一周", "未来7天", "未来三天", "未来3天", "未来几天", "这周", "本周", "下周", "这几天", "一周", "7天", "三天", "3天",
        "今天", "明天", "后天", "现在", "目前", "实时", "当前", "最近", "未来",
        "会下雨吗", "下雨吗", "会下雪吗", "下雪吗", "怎么样", "如何", "多少度", "冷不冷", "热不热",
    )

    fun weatherText(raw: Any?): String {
        val n: Int? = when (raw) {
            is Number -> raw.toInt()
            is String -> raw.trim().toIntOrNull()
            else -> null
        }
        if (n != null && WEATHER_CODE_TEXT.containsKey(n)) return WEATHER_CODE_TEXT[n]!!
        return "天气代码 ${raw ?: "null"}"
    }

    private fun withUnit(value: Any?, unit: String): String {
        if (value == null || value == JSONObject.NULL) return ""
        if (value is String && value.isEmpty()) return ""
        val s = when (value) {
            is Double -> if (value == Math.floor(value) && !value.isInfinite()) value.roundToLong().toString() else value.toString()
            is Float -> if (value == Math.floor(value.toDouble())) value.toLong().toString() else value.toString()
            else -> value.toString()
        }
        return "$s$unit"
    }

    fun isWeatherQuery(query: String): Boolean = WEATHER_RE.containsMatchIn(query)

    fun extractWeatherLocation(query: String): String {
        var text = query.replace(Regex("[?？!！。.,，:：;；]"), " ")
        for (token in ZH_TOKENS) text = text.replace(token, " ")
        text = text.replace(Regex("[的了吗呢呀啊吧]"), " ")
        text = EN_STRIP_RE.replace(text, " ")
        return text.replace(Regex("\\s+"), " ").trim().take(80)
    }

    fun decodeHtml(input: String?): String {
        if (input == null) return ""
        var s = input.replace(Regex("(?s)<!\\[CDATA\\[(.*?)\\]\\]>"), "$1")
        s = Regex("&#x([0-9a-fA-F]+);").replace(s) { m ->
            val cp = m.groupValues[1].toIntOrNull(16)
            if (cp != null && Character.isValidCodePoint(cp)) String(Character.toChars(cp)) else m.value
        }
        s = Regex("&#(\\d+);").replace(s) { m ->
            val cp = m.groupValues[1].toIntOrNull()
            if (cp != null && Character.isValidCodePoint(cp)) String(Character.toChars(cp)) else m.value
        }
        s = s.replace(Regex("&nbsp;", RegexOption.IGNORE_CASE), " ")
        s = s.replace(Regex("&amp;", RegexOption.IGNORE_CASE), "&")
        s = s.replace(Regex("&lt;", RegexOption.IGNORE_CASE), "<")
        s = s.replace(Regex("&gt;", RegexOption.IGNORE_CASE), ">")
        s = s.replace(Regex("&quot;", RegexOption.IGNORE_CASE), "\"")
        s = s.replace(Regex("&#39;|&apos;", RegexOption.IGNORE_CASE), "'")
        return s
    }

    fun stripHtml(input: String?): String {
        val noTags = (input ?: "").replace(Regex("<[^>]+>"), " ")
        return decodeHtml(noTags).replace(Regex("\\s+"), " ").trim()
    }

    private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    private fun fetchText(url: String, accept: String? = null): String {
        val builder = Request.Builder().url(url).header("User-Agent", UA).get()
        if (accept != null) builder.header("Accept", accept)
        Net.searchClient.newCall(builder.build()).execute().use { res ->
            val body = res.body?.string() ?: ""
            if (!res.isSuccessful) throw IOException("HTTP ${res.code}")
            return body
        }
    }

    private fun fetchWeather(location: String): JSONObject? {
        val place = location.trim().take(100)
        if (place.isEmpty()) return null
        val geoUrl = "https://geocoding-api.open-meteo.com/v1/search?name=${enc(place)}&count=1&language=zh&format=json"
        val geo = JSONObject(fetchText(geoUrl))
        val results = geo.optJSONArray("results")
        if (results == null || results.length() == 0) return null
        val hit = results.optJSONObject(0) ?: return null

        val params = listOf(
            "latitude" to (hit.opt("latitude") ?: "").toString(),
            "longitude" to (hit.opt("longitude") ?: "").toString(),
            "current" to "temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m",
            "daily" to "temperature_2m_max,temperature_2m_min,weather_code",
            "forecast_days" to "7",
            "timezone" to "auto",
        ).joinToString("&") { enc(it.first) + "=" + enc(it.second) }
        val forecast = JSONObject(fetchText("https://api.open-meteo.com/v1/forecast?$params"))
        val cur = forecast.optJSONObject("current") ?: JSONObject()
        val daily = forecast.optJSONObject("daily") ?: JSONObject()

        val days = JSONArray()
        val times = daily.optJSONArray("time")
        if (times != null) {
            val codes = daily.optJSONArray("weather_code")
            val mins = daily.optJSONArray("temperature_2m_min")
            val maxs = daily.optJSONArray("temperature_2m_max")
            for (i in 0 until minOf(times.length(), 7)) {
                days.put(JSONObject().apply {
                    put("date", times.optString(i))
                    put("weather", weatherText(if (codes != null && i < codes.length()) codes.opt(i) else null))
                    put("min", withUnit(if (mins != null && i < mins.length()) mins.opt(i) else null, "°C"))
                    put("max", withUnit(if (maxs != null && i < maxs.length()) maxs.opt(i) else null, "°C"))
                })
            }
        }
        val areaParts = ArrayList<String>()
        for (key in listOf("name", "admin1", "country")) {
            val v = hit.opt(key)
            if (v is String && v.isNotEmpty() && !areaParts.contains(v)) areaParts.add(v)
        }
        val area = areaParts.joinToString("，")
        val current = JSONObject().apply {
            put("temperature", withUnit(cur.opt("temperature_2m"), "°C"))
            put("feelsLike", withUnit(cur.opt("apparent_temperature"), "°C"))
            put("humidity", withUnit(cur.opt("relative_humidity_2m"), "%"))
            put("condition", weatherText(cur.opt("weather_code")))
            put("wind", withUnit(cur.opt("wind_speed_10m"), " km/h"))
        }
        return JSONObject().apply {
            put("ok", true)
            put("type", "weather")
            put("location", area.ifEmpty { place })
            put("updatedAt", cur.optString("time", ""))
            put("current", current)
            put("daily", days)
            put("source", "Open-Meteo（open-meteo.com）")
            put("instruction", "直接依据以上天气数据回答，例如“我查到 xx 的天气，是……”，不要打开浏览器或操作桌面；数据缺少的部分只说明缺少的范围（例如“仅返回了 7 天数据，其余无法确认”），不做额外解释。")
        }
    }

    private fun readTag(block: String, tag: String): String {
        val m = Regex("<$tag[^>]*>([\\s\\S]*?)</$tag>", RegexOption.IGNORE_CASE).find(block) ?: return ""
        return stripHtml(m.groupValues[1])
    }

    private fun readLink(block: String): String {
        val m = Regex("<link[^>]*>([\\s\\S]*?)</link>", RegexOption.IGNORE_CASE).find(block) ?: return ""
        return decodeHtml(m.groupValues[1].replace(Regex("(?s)<!\\[CDATA\\[(.*?)\\]\\]>"), "$1").replace(Regex("(?s)<!\\[CDATA\\[(.*?)\\]\\]>"), "$1")).trim()
    }

    private fun searchBing(query: String): JSONObject {
        val url = "https://www.bing.com/search?format=rss&q=${enc(query)}&setlang=zh-Hans"
        val xml = fetchText(url, "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8")
        val results = JSONArray()
        val itemRe = Regex("<item>([\\s\\S]*?)</item>", RegexOption.IGNORE_CASE)
        for (m in itemRe.findAll(xml)) {
            if (results.length() >= 5) break
            val block = m.groupValues[1]
            val title = readTag(block, "title")
            val link = readLink(block)
            val snippet = readTag(block, "description")
            if (title.isNotEmpty() || snippet.isNotEmpty()) {
                results.put(JSONObject().put("title", title).put("url", link).put("snippet", snippet))
            }
        }
        if (results.length() == 0) {
            return JSONObject().put("ok", false).put("error", "搜索服务没有返回结果，请换一个更具体的关键词，或直接说明缺少的信息。")
        }
        return JSONObject().apply {
            put("ok", true)
            put("type", "search")
            put("query", query)
            put("results", results)
            put("source", "Bing RSS（bing.com）")
            put("instruction", "依据以上摘要直接回答；摘要缺少的部分只说明缺少的范围，不要为此打开浏览器，不做额外解释。")
        }
    }

    suspend fun webSearch(query: String, location: String = ""): JSONObject {
        val q = query.trim().take(500)
        if (q.isEmpty()) return JSONObject().put("ok", false).put("error", "缺少搜索关键词。")
        val explicitLocation = location.trim().take(100)
        return try {
            if (explicitLocation.isNotEmpty() || isWeatherQuery(q)) {
                val place = explicitLocation.ifEmpty { extractWeatherLocation(q) }
                if (place.isNotEmpty()) {
                    try {
                        fetchWeather(place)?.let { return it }
                    } catch (_: Exception) {
                        // 天气服务不可用或找不到城市时继续走通用搜索。
                    }
                }
            }
            searchBing(q)
        } catch (e: IOException) {
            if (e.message?.contains("timeout", ignoreCase = true) == true || e.message?.contains("canceled", ignoreCase = true) == true) {
                JSONObject().put("ok", false).put("error", "联网查询超时或已取消。")
            } else {
                JSONObject().put("ok", false).put("error", "联网查询失败：${e.message ?: "未知错误"}")
            }
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("error", "联网查询失败：${e.message ?: "未知错误"}")
        }
    }
}