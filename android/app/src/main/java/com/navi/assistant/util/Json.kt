package com.navi.assistant.util

import org.json.JSONArray
import org.json.JSONObject

/** 常用 JSON 小工具，统一使用 Android 内置 org.json。 */

fun JSONObject.str(key: String, def: String = ""): String {
    if (!has(key) || isNull(key)) return def
    val v = opt(key)
    return if (v is String) v else def
}

fun JSONObject.objOrNull(key: String): JSONObject? {
    if (!has(key) || isNull(key)) return null
    return optJSONObject(key)
}

fun JSONObject.arrOrNull(key: String): JSONArray? {
    if (!has(key) || isNull(key)) return null
    return optJSONArray(key)
}

fun JSONObject.objects(key: String): List<JSONObject> {
    val arr = arrOrNull(key) ?: return emptyList()
    val out = ArrayList<JSONObject>(arr.length())
    for (i in 0 until arr.length()) {
        arr.optJSONObject(i)?.let { out.add(it) }
    }
    return out
}

fun JSONArray.objectList(): List<JSONObject> {
    val out = ArrayList<JSONObject>(length())
    for (i in 0 until length()) optJSONObject(i)?.let { out.add(it) }
    return out
}

fun JSONArray.stringList(): List<String> {
    val out = ArrayList<String>(length())
    for (i in 0 until length()) {
        if (isNull(i)) continue
        val v = opt(i)
        if (v is String) out.add(v)
    }
    return out
}

fun JSONObject.putNullOr(key: String, value: Any?) {
    put(key, value ?: JSONObject.NULL)
}

fun JSONObject.deepCopy(): JSONObject = JSONObject(toString())

fun JSONArray.deepCopy(): JSONArray = JSONArray(toString())