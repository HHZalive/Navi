package com.navi.assistant

import com.navi.assistant.chat.AndroidTools
import com.navi.assistant.chat.WebSearch
import com.navi.assistant.media.AttachmentHandler
import com.navi.assistant.media.TextDecode
import com.navi.assistant.ocr.OcrEngine
import com.navi.assistant.screen.ScreenIntent
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.charset.Charset

class WebSearchAndTextTest {

    @get:Rule
    val tmp = TemporaryFolder()

    @Test
    fun weatherHelpersAndQueryDetection() {
        assertEquals("晴", WebSearch.weatherText(0))
        assertEquals("小雨", WebSearch.weatherText("61"))
        assertTrue(WebSearch.weatherText(12345).contains("天气代码 12345"))
        assertEquals("天气代码 null", WebSearch.weatherText(null))

        assertTrue(WebSearch.isWeatherQuery("广州今天天气怎么样"))
        assertTrue(WebSearch.isWeatherQuery("Will it rain in Tokyo tomorrow?"))
        assertFalse(WebSearch.isWeatherQuery("帮我写一段快速排序代码"))

        assertEquals("北京", WebSearch.extractWeatherLocation("帮我查一下北京明天的天气"))
        assertEquals("上海", WebSearch.extractWeatherLocation("上海未来一周天气预报"))
        assertTrue(WebSearch.extractWeatherLocation("What's the weather in Tokyo?").contains("Tokyo"))
    }

    @Test
    fun htmlDecodeAndStrip() {
        assertEquals("<b>A & B's \"x\" 中文 ", WebSearch.decodeHtml("&lt;b&gt;A &amp; B&#39;s &quot;x&quot; &#x4e2d;&#25991;&nbsp;"))
        assertEquals("Hello 世界 x", WebSearch.stripHtml("<p>Hello <b>世界</b></p>\n<i>x</i>"))
        assertEquals("", WebSearch.stripHtml(null))
        assertEquals("", WebSearch.decodeHtml(null))
    }

    @Test
    fun textDecodeHandlesUtf8Utf16AndGb18030() {
        assertEquals("中文测试 hello", TextDecode.decode("中文测试 hello".toByteArray(Charsets.UTF_8)))
        val bomUtf16 = byteArrayOf(0xFF.toByte(), 0xFE.toByte()) + "测试".toByteArray(Charsets.UTF_16LE)
        assertEquals("测试", TextDecode.decode(bomUtf16))
        val gbk = "中文测试".toByteArray(Charset.forName("GB18030"))
        assertEquals("中文测试", TextDecode.decode(gbk))
        assertTrue(TextDecode.looksBinary(byteArrayOf(1, 2, 0, 3)))
        assertFalse(TextDecode.looksBinary("正常文本\n第二行".toByteArray(Charsets.UTF_8)))
    }

    @Test
    fun attachmentStaticHelpers() {
        assertEquals("jpg", AttachmentHandler.extOf("Photo.JPG"))
        assertEquals("", AttachmentHandler.extOf("README"))
        assertTrue(AttachmentHandler.isImageExt("png"))
        assertTrue(AttachmentHandler.isImageExt("webp"))
        assertFalse(AttachmentHandler.isImageExt("txt"))
        assertTrue(AttachmentHandler.isTextExt("md"))
        assertTrue(AttachmentHandler.isTextExt("json"))
        assertFalse(AttachmentHandler.isTextExt("bin"))
        assertEquals("a_b_c_.txt", AttachmentHandler.sanitizeName("a/b:c?.txt"))
        assertEquals("file", AttachmentHandler.sanitizeName("  ...  "))
        assertEquals("512B", AttachmentHandler.formatSize(512))
        assertEquals("2.0KB", AttachmentHandler.formatSize(2048))
        assertEquals("1.5MB", AttachmentHandler.formatSize(1572864))
    }

    @Test
    fun attachmentPermissionsSandboxAndInspect() = runBlocking {
        val dataDir = tmp.newFolder("attachments")
        val handler = AttachmentHandler(dataDir, OcrEngine())
        handler.init()
        val root = handler.pickedRoot
        val inner = File(root, "abcd1234/note.txt")
        inner.parentFile.mkdirs()
        inner.writeText("hello Android\n第二行", Charsets.UTF_8)
        val outside = File(dataDir, "outside.txt").apply { writeText("secret") }
        val sibling = File(root.parentFile, "picked-evil/x.txt")
        sibling.parentFile.mkdirs()
        sibling.writeText("evil")

        // 先写索引再重新 init，模拟 importUri 的登记结果
        val canonical = inner.canonicalPath
        val index = JSONObject()
            .put(canonical, JSONObject().put("name", "note.txt").put("addedAt", System.currentTimeMillis()))
        File(dataDir, "attachments/picked-index.json").writeText(index.toString())
        val h = AttachmentHandler(dataDir, OcrEngine()).apply { init() }
        assertEquals(canonical, h.pickedRoot.canonicalPath + "/abcd1234/note.txt")

        // 只允许应用沙盒中通过选择器导入的附件，不访问系统文件目录
        assertTrue(h.checkReadable(outside.canonicalPath)!!.contains("Android 沙盒限制"))
        assertTrue(h.checkReadable(sibling.canonicalPath)!!.contains("Android 沙盒限制"))
        assertNull(h.checkReadable(canonical))

        // 未登记索引的文件被拒绝
        val unindexed = File(root, "abcd1234/other.txt").apply { writeText("x") }
        assertTrue(h.checkReadable(unindexed.canonicalPath)!!.contains("已过期或被清理"))

        // inspect：返回条目并报告沙盒外文件错误
        val inspected = h.inspect(listOf(canonical, outside.canonicalPath))
        assertTrue(inspected.getBoolean("ok"))
        val atts = inspected.getJSONArray("attachments")
        assertEquals(1, atts.length())
        val att = atts.getJSONObject(0)
        assertEquals("note.txt", att.getString("name"))
        assertEquals("text", att.getString("kind"))
        assertTrue(att.getString("summary").contains("文本"))
        assertTrue(inspected.getJSONArray("errors").length() >= 1)

        // buildPayload：文本块包含 [附件] 与内容
        val payload = h.buildPayload(listOf(canonical))
        assertEquals(1, payload.files.length())
        assertEquals("text", payload.files.getJSONObject(0).getString("kind"))
        assertTrue(payload.blocks.isNotEmpty())
        val block = payload.blocks.first()
        assertTrue(block.contains("[附件]"))
        assertTrue(block.contains("note.txt"))
        assertTrue(block.contains("hello Android"))
        assertTrue(block.contains("第二行"))
        assertTrue(payload.images.isEmpty())
        assertTrue(payload.errors.isEmpty())
    }

    @Test
    fun screenIntentDetectsExplicitScreenRequests() {
        assertTrue(ScreenIntent.requestsScreen("帮我看看这个界面写了什么"))
        assertTrue(ScreenIntent.requestsScreen("现在屏幕上有什么"))
        assertTrue(ScreenIntent.requestsScreen("Take a screenshot please"))
        assertTrue(ScreenIntent.requestsScreen("读一下这个窗口"))
        assertFalse(ScreenIntent.requestsScreen("1+1等于几"))
        assertFalse(ScreenIntent.requestsScreen("把这段文字翻译成英文"))
        assertFalse(ScreenIntent.requestsScreen("   "))
    }

    @Test
    fun declaredToolsMatchImplementedSubset() {
        val webSearch = JSONObject().put("type", "function").put("function", JSONObject().put("name", "web_search").put("description", "联网搜索").put("parameters", JSONObject().put("type", "object").put("properties", JSONObject())))
        val withoutAutomation = AndroidTools.build(webSearch, desktopAllowed = true, automationAvailable = false)!!
        assertEquals(1, withoutAutomation.length())
        assertEquals("web_search", withoutAutomation.getJSONObject(0).getJSONObject("function").getString("name"))

        val withAutomation = AndroidTools.build(webSearch, desktopAllowed = true, automationAvailable = true)!!
        val names = (0 until withAutomation.length()).map { withAutomation.getJSONObject(it).getJSONObject("function").getString("name") }.toSet()
        assertEquals(
            setOf(
                "web_search", "desktop_observe", "desktop_windows", "desktop_invoke", "desktop_set_value",
                "desktop_type", "desktop_click", "desktop_scroll", "desktop_launch", "desktop_wait",
            ),
            names
        )
        // 不声明桌面版才有、Android 未实现的工具
        for (unsupported in listOf("desktop_screenshot", "desktop_key", "desktop_drag", "desktop_move", "desktop_focus", "navi_send_image")) {
            assertFalse("must not declare $unsupported", names.contains(unsupported))
        }
        assertNull(AndroidTools.build(null, false, false))

        // 每个工具定义都必须带 parameters.type=object
        for (i in 0 until withAutomation.length()) {
            val fn = withAutomation.getJSONObject(i).getJSONObject("function")
            assertEquals("object", fn.getJSONObject("parameters").getString("type"))
        }
        assertEquals("联网查询", AndroidTools.label("web_search"))
    }

    @Test
    fun webSearchIsIndependentOfExperimentalOperationSwitch() {
        val webSearch = JSONObject().put("type", "function").put("function", JSONObject().put("name", "web_search"))
        for (cc in listOf(false, true)) {
            val allowed = AndroidTools.desktopAllowed(cc)
            assertEquals(cc, allowed)
            val arr = AndroidTools.build(webSearch, allowed, true)!!
            val names = (0 until arr.length()).map { arr.getJSONObject(it).getJSONObject("function").getString("name") }.toSet()
            assertTrue("web_search must always be present", names.contains("web_search"))
            assertEquals(cc, names.any { it.startsWith("desktop_") })
        }
        // 无障碍未连接时即使允许操作手机也只下发 web_search
        val noA11y = AndroidTools.build(webSearch, desktopAllowed = true, automationAvailable = false)!!
        assertEquals(1, noA11y.length())
        assertEquals("web_search", noA11y.getJSONObject(0).getJSONObject("function").getString("name"))
        // 未打开“允许操作手机”时即使无障碍已连接也只下发 web_search
        val off = AndroidTools.build(webSearch, desktopAllowed = false, automationAvailable = true)!!
        assertEquals(1, off.length())
    }
}