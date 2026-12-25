package com.navi.assistant.net

import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit

/** 网络基础设施：OkHttp 单例 + 明文 HTTP 守卫（只允许本机/局域网明文地址）。 */
object Net {

    private val cleartextGuard = Interceptor { chain ->
        val req = chain.request()
        val url = req.url
        if (!url.isHttps && !isPrivateHost(url.host)) {
            throw IOException("为确保安全，Android 版只允许对本机或局域网地址使用明文 http://（${url.host} 不是私有地址），请改用 https://。")
        }
        chain.proceed(req)
    }

    /** 对话流式请求：90 秒读空闲超时，避免上游收头后永久挂起；用户取消仍走 call.cancel()。 */
    val client: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(45, TimeUnit.SECONDS)
            .readTimeout(90, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .retryOnConnectionFailure(false)
            .addInterceptor(cleartextGuard)
            .build()
    }

    /** 非流式短请求（获取模型、测试连接、联网查询）。 */
    val shortClient: OkHttpClient by lazy {
        client.newBuilder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(25, TimeUnit.SECONDS)
            .build()
    }

    val searchClient: OkHttpClient by lazy {
        client.newBuilder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(14, TimeUnit.SECONDS)
            .build()
    }

    private val IPV4 = Regex("""^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$""")

    /** localhost / *.local / 127.0.0.0/8 / 10/8 / 172.16/12 / 192.168/16 / 169.254/16 / IPv6 回环与 ULA/链路本地。 */
    fun isPrivateHost(rawHost: String): Boolean {
        val host = rawHost.trim().lowercase().trimEnd('.')
        if (host.isEmpty()) return false
        if (host == "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true
        val m = IPV4.matchEntire(host)
        if (m != null) {
            val parts = m.groupValues.drop(1).map { it.toIntOrNull() ?: return false }
            if (parts.any { it !in 0..255 }) return false
            val (a, b) = parts[0] to parts[1]
            return a == 127 || a == 10 || (a == 172 && b in 16..31) || (a == 192 && b == 168) || (a == 169 && b == 254) || a == 0
        }
        if (host.contains(':')) {
            val h = host.removePrefix("[").removeSuffix("]")
            return h == "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80")
        }
        return false
    }

    fun isCleartext(baseUrl: String): Boolean = baseUrl.trim().startsWith("http://", ignoreCase = true)

    fun cleartextWarning(baseUrl: String): String =
        if (isCleartext(baseUrl)) "注意：这是明文 HTTP 连接，仅允许本机或局域网地址；只应在可信局域网使用。" else ""
}