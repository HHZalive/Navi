package com.navi.assistant.media

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import com.navi.assistant.ocr.OcrEngine
import com.navi.assistant.util.str
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.Charset
import java.nio.charset.CodingErrorAction
import java.util.Base64
import java.util.UUID
import kotlin.math.max
import kotlin.math.roundToInt

data class ImagePart(val name: String, val mime: String, val base64: String)

class AttachmentPayload(
    val files: JSONArray,
    val blocks: List<String>,
    val images: List<ImagePart>,
    val errors: List<String>,
)

data class ImportOutcome(val path: String? = null, val displayName: String? = null, val error: String? = null)

/** 文本解码：BOM → 严格 UTF-8 → GB18030（GBK 超集）→ UTF-8 容错替换。 */
object TextDecode {
    fun decode(bytes: ByteArray): String {
        if (bytes.isEmpty()) return ""
        if (bytes.size >= 3 && bytes[0] == 0xEF.toByte() && bytes[1] == 0xBB.toByte() && bytes[2] == 0xBF.toByte()) {
            return String(bytes, 3, bytes.size - 3, Charsets.UTF_8)
        }
        if (bytes.size >= 2 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xFE.toByte()) {
            return String(bytes, 2, bytes.size - 2, Charsets.UTF_16LE)
        }
        if (bytes.size >= 2 && bytes[0] == 0xFE.toByte() && bytes[1] == 0xFF.toByte()) {
            return String(bytes, 2, bytes.size - 2, Charsets.UTF_16BE)
        }
        strict(bytes, Charsets.UTF_8)?.let { return it }
        try {
            strict(bytes, Charset.forName("GB18030"))?.let { return it }
        } catch (_: Exception) {
        }
        return String(bytes, Charsets.UTF_8)
    }

    private fun strict(bytes: ByteArray, charset: Charset): String? = try {
        val decoder = charset.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
        decoder.decode(ByteBuffer.wrap(bytes)).toString()
    } catch (_: CharacterCodingException) {
        null
    } catch (_: Exception) {
        null
    }

    fun looksBinary(bytes: ByteArray): Boolean {
        if (bytes.isEmpty()) return false
        if (bytes.size >= 2 && ((bytes[0] == 0xFF.toByte() && bytes[1] == 0xFE.toByte()) || (bytes[0] == 0xFE.toByte() && bytes[1] == 0xFF.toByte()))) return false
        val n = minOf(bytes.size, 4096)
        var nul = 0
        for (i in 0 until n) if (bytes[i] == 0.toByte()) nul += 1
        return nul > n / 20
    }
}

/**
 * 附件处理：仅接受通过系统文件选择器选中并复制到 filesDir/navi/attachments/picked 的沙盒文件。
 * 上限对齐桌面：一次最多 8 个、单文件 24MB、单文件文本 18000 字、整轮 36000 字；
 * 图片长边 ≤ 2000px、压缩到 ≤ 1900KB，保留 EXIF 方向（解码时旋转校正）。
 */
class AttachmentHandler(private val dataDir: File, private val ocr: OcrEngine) {

    val pickedRoot: File = File(dataDir, "attachments/picked")
    private val indexFile: File = File(dataDir, "attachments/picked-index.json")
    private val lock = Any()
    private var index: JSONObject = JSONObject()

    private data class Entry(val path: String, val restricted: Boolean, val tree: String, val addedAt: Long)

    fun init() {
        pickedRoot.mkdirs()
        synchronized(lock) {
            index = loadIndex()
            pruneExpiredLocked()
            saveIndexLocked()
        }
    }

    /* ----------------------------- 选中文件导入 ----------------------------- */

    /**
     * 把 SAF 返回的 content:// 复制到应用私有沙盒，返回可直接交给附件处理器的虚拟路径。
     * restrictedTree 非空表示当前权限为“限制区域”，只接受该目录树下的文件。
     */
    fun importUri(resolver: ContentResolver, uri: Uri, restrictedTree: String?): ImportOutcome {
        return try {
            if (restrictedTree != null && !isUriUnderTree(uri, restrictedTree)) {
                return ImportOutcome(error = "“限制区域”权限下只能选择已授权文件夹里的文件。")
            }
            var displayName = ""
            var declaredSize = -1L
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (nameIdx >= 0) displayName = cursor.getString(nameIdx) ?: ""
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) declaredSize = cursor.getLong(sizeIdx)
                }
            }
            if (declaredSize > MAX_FILE_BYTES) return ImportOutcome(error = "文件 ${displayName.ifEmpty { "所选文件" }} 超过 24MB 上限，未添加。")
            val safeName = sanitizeName(displayName.ifEmpty { uri.lastPathSegment ?: "file" })
            val token = UUID.randomUUID().toString().replace("-", "").take(8)
            val dir = File(pickedRoot, token)
            if (!dir.mkdirs()) return ImportOutcome(error = "无法创建附件缓存目录。")
            val dest = File(dir, safeName)
            var total = 0L
            resolver.openInputStream(uri)?.use { input ->
                FileOutputStream(dest).use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > MAX_FILE_BYTES) {
                            out.close()
                            dest.delete()
                            dir.delete()
                            return ImportOutcome(error = "文件 $safeName 超过 24MB 上限，未添加。")
                        }
                        out.write(buf, 0, n)
                    }
                    out.flush()
                    out.fd.sync()
                }
            } ?: run {
                dir.delete()
                return ImportOutcome(error = "无法读取所选文件。")
            }
            val canonical = dest.canonicalPath
            val entry = JSONObject()
            entry.put("restricted", restrictedTree != null)
            entry.put("tree", restrictedTree ?: "")
            entry.put("name", safeName)
            entry.put("addedAt", System.currentTimeMillis())
            synchronized(lock) {
                index.put(canonical, entry)
                saveIndexLocked()
            }
            ImportOutcome(path = canonical, displayName = safeName)
        } catch (e: Exception) {
            ImportOutcome(error = "读取所选文件失败：${e.message ?: "未知错误"}")
        }
    }

    fun clearPickedForTests() {
        synchronized(lock) {
            index = JSONObject()
            pickedRoot.deleteRecursively()
            pickedRoot.mkdirs()
            saveIndexLocked()
        }
    }

    private fun loadIndex(): JSONObject = try {
        if (indexFile.exists()) JSONObject(indexFile.readText()) else JSONObject()
    } catch (_: Exception) {
        JSONObject()
    }

    private fun saveIndexLocked() {
        try {
            indexFile.parentFile?.mkdirs()
            indexFile.writeText(index.toString(), Charsets.UTF_8)
        } catch (_: Exception) {
        }
    }

    private fun pruneExpiredLocked() {
        val cutoff = System.currentTimeMillis() - PICK_RETENTION_MS
        val keys = index.keys().asSequence().toList()
        for (k in keys) {
            val entry = index.optJSONObject(k) ?: continue
            val f = File(k)
            if (!f.exists() || entry.optLong("addedAt", 0) < cutoff) {
                index.remove(k)
                if (!f.exists() || f.canonicalPath.startsWith(pickedRoot.canonicalPath + File.separator)) {
                    try {
                        f.parentFile?.deleteRecursively()
                    } catch (_: Exception) {
                    }
                }
            }
        }
    }

    /* ----------------------------- 权限校验 ----------------------------- */

    /**
     * 返回 null 表示允许读取；否则返回给用户看的拒绝原因。原生层强制：与权限三档和限制区域目录绑定。
     */
    fun checkReadable(path: String, permissionMode: String, allowedDirectory: String): String? {
        if (permissionMode == "chat") return "当前权限为“仅限聊天”，不能读取文件。"
        val canonical = try {
            File(path).canonicalPath
        } catch (_: Exception) {
            return "文件路径无效。"
        }
        val rootPrefix = pickedRoot.canonicalPath + File.separator
        if (!canonical.startsWith(rootPrefix)) return "Android 沙盒限制：只能读取通过附件选择器选中的文件。"
        val f = File(canonical)
        if (!f.exists() || !f.isFile) return "文件不存在或已过期，请重新选择。"
        val entry = synchronized(lock) { index.optJSONObject(canonical) }
        if (entry == null) return "文件已过期或被清理，请重新选择。"
        if (permissionMode == "restricted") {
            if (!entry.optBoolean("restricted", false) || entry.str("tree") != allowedDirectory) {
                return "“限制区域”权限下只能读取从已授权文件夹里选中的文件。"
            }
        }
        return null
    }

    /* ----------------------------- 附件检查（给前端） ----------------------------- */

    fun inspect(paths: List<String>, permissionMode: String, allowedDirectory: String): JSONObject {
        val attachments = JSONArray()
        val errors = JSONArray()
        if (permissionMode == "chat") {
            val msg = "当前权限为“仅限聊天”，不能读取文件，请先在设置中放开权限。"
            errors.put(msg)
            return JSONObject().put("ok", false).put("error", msg).put("attachments", attachments).put("errors", errors)
        }
        val seen = HashSet<String>()
        for (raw in paths) {
            if (attachments.length() >= MAX_FILES) {
                errors.put("一次最多添加 $MAX_FILES 个附件。")
                break
            }
            val path = raw.trim()
            if (path.isEmpty()) continue
            val deny = checkReadable(path, permissionMode, allowedDirectory)
            if (deny != null) {
                errors.put(deny)
                continue
            }
            val file = File(path)
            if (!seen.add(file.canonicalPath)) continue
            try {
                attachments.put(inspectOne(file))
            } catch (e: Exception) {
                errors.put("读取 ${file.name} 失败：${e.message ?: "未知错误"}")
            }
        }
        return JSONObject().put("ok", true).put("attachments", attachments).put("errors", errors)
    }

    private fun inspectOne(file: File): JSONObject {
        val name = file.name
        val ext = extOf(name)
        val out = JSONObject()
        out.put("path", file.canonicalPath)
        out.put("name", name)
        out.put("ext", ext)
        out.put("size", file.length())
        if (isImageExt(ext)) {
            val (w, h) = imageDimensions(file)
            out.put("kind", "image")
            out.put("width", w)
            out.put("height", h)
            out.put("summary", "图片 · ${w}×${h} · ${formatSize(file.length())}")
            val thumb = try {
                decodeOriented(file, 220)?.let { bmp ->
                    val baos = java.io.ByteArrayOutputStream()
                    bmp.compress(Bitmap.CompressFormat.JPEG, 72, baos)
                    bmp.recycle()
                    "data:image/jpeg;base64," + Base64.getEncoder().encodeToString(baos.toByteArray())
                }
            } catch (_: Throwable) {
                null
            }
            if (thumb != null) out.put("thumbDataUrl", thumb)
            return out
        }
        val head = readHead(file, 512 * 1024)
        val textual = isTextExt(ext) || (!TextDecode.looksBinary(head) && head.isNotEmpty() && isSniffableText(ext))
        if (textual) {
            val text = TextDecode.decode(head)
            val lines = if (text.isEmpty()) 0 else text.count { it == '\n' } + 1
            out.put("kind", "text")
            out.put("chars", text.length)
            out.put("lines", lines)
            out.put("previewText", text.take(400))
            val more = if (file.length() > head.size) "（预览前 512KB）" else ""
            out.put("summary", "文本 · ${text.length} 字$more · ${formatSize(file.length())}")
            return out
        }
        out.put("kind", "binary")
        out.put("summary", "文件 · ${ext.ifEmpty { "未知类型" }} · ${formatSize(file.length())}")
        return out
    }

    /* ----------------------------- 发送给模型 ----------------------------- */

    suspend fun buildPayload(paths: List<String>, permissionMode: String, allowedDirectory: String): AttachmentPayload =
        withContext(Dispatchers.IO) {
            val filesMeta = JSONArray()
            val blocks = ArrayList<String>()
            val images = ArrayList<ImagePart>()
            val errors = ArrayList<String>()
            var textBudget = MAX_TOTAL_TEXT
            var selected = 0
            for (raw in paths) {
                if (selected >= MAX_FILES) {
                    errors.add("一次最多发送 $MAX_FILES 个附件，多出的已忽略。")
                    break
                }
                val path = raw.trim()
                val deny = checkReadable(path, permissionMode, allowedDirectory)
                if (deny != null) {
                    errors.add(deny)
                    continue
                }
                val file = File(path)
                val name = file.name
                val ext = extOf(name)
                selected += 1
                val meta = JSONObject().put("name", name).put("size", file.length()).put("auto", false)
                if (isImageExt(ext)) {
                    meta.put("kind", "image")
                    val part = prepareImage(file)
                    if (part == null) {
                        errors.add("读取图片 $name 失败，可能不是受支持的图片格式。")
                        meta.put("kind", "binary")
                        filesMeta.put(meta)
                        continue
                    }
                    val block = buildImageOcrBlock(file, name, part)
                    if (block != null) {
                        if (textBudget > 0) {
                            val clipped = clipBlock(block, textBudget)
                            blocks.add(clipped.text)
                            textBudget -= clipped.used
                        }
                    }
                    images.add(part)
                } else {
                    val head = readHead(file, 512 * 1024)
                    val textual = isTextExt(ext) || (!TextDecode.looksBinary(head) && head.isNotEmpty() && isSniffableText(ext))
                    if (textual) {
                        meta.put("kind", "text")
                        var text = TextDecode.decode(head)
                        var truncated = file.length() > head.size
                        if (text.length > MAX_TEXT_PER_FILE) {
                            text = text.take(MAX_TEXT_PER_FILE)
                            truncated = true
                        }
                        val clipped = clipBlock(text, minOf(textBudget, MAX_TEXT_PER_FILE + 200))
                        val body = buildString {
                            append("[本地文件]\n文件名：").append(name).append('\n')
                            append("类型：文本（").append(text.length).append(" 字").append(if (truncated) "，已截断" else "").append("）\n")
                            append("内容：\n").append(clipped.text)
                        }
                        if (textBudget > 0) {
                            blocks.add(body)
                            textBudget -= clipped.used
                        } else {
                            blocks.add("[本地文件]\n文件名：$name\n（已达到本轮 $MAX_TOTAL_TEXT 字的文本上限，未包含该文件内容。）")
                        }
                        meta.put("chars", text.length)
                    } else {
                        meta.put("kind", "binary")
                        val block = "[本地文件]\n文件名：$name\n类型：二进制文件（${ext.ifEmpty { "未知类型" }}，${formatSize(file.length())}）\n说明：Android 首版暂不支持解析此类型的二进制内容，只能确认文件存在与大小。"
                        if (textBudget > 0 && block.length <= textBudget) {
                            blocks.add(block)
                            textBudget -= block.length
                        }
                    }
                }
                filesMeta.put(meta)
            }
            AttachmentPayload(filesMeta, blocks, images, errors)
        }

    private data class ClippedText(val text: String, val used: Int)

    private fun clipBlock(text: String, budget: Int): ClippedText {
        if (budget <= 0) return ClippedText("（已达到本轮 $MAX_TOTAL_TEXT 字的文本上限，后续内容未包含。）", 0)
        if (text.length <= budget) return ClippedText(text, text.length)
        val cut = text.take(maxOf(0, budget - 24)) + "\n…（已达本轮文字上限，后续内容未包含）"
        return ClippedText(cut, budget)
    }

    private suspend fun buildImageOcrBlock(file: File, name: String, part: ImagePart): String? {
        return try {
            val bmp = decodeOriented(file, 1600) ?: return null
            val text = ocr.recognize(bmp).trim()
            bmp.recycle()
            if (text.isEmpty()) return null
            val clipped = if (text.length > 8000) text.take(8000) + "\n…（OCR 文字过长已截断）" else text
            "[图片 OCR]\n文件名：$name\n识别文字（ML Kit 本地 OCR，可能有个别错字）：\n$clipped"
        } catch (_: Throwable) {
            null
        }
    }

    /** 把已有 Bitmap（如读屏截图）编码为受大小限制的图片附件，绕过文件重新解码。 */
    fun encodeBitmap(bitmap: Bitmap, name: String): ImagePart {
        val (bytes, mime) = encodeUnderLimit(bitmap, preferPng = false)
        return ImagePart(name, mime, Base64.getEncoder().encodeToString(bytes))
    }

    private fun prepareImage(file: File): ImagePart? {
        val bmp = decodeOriented(file, MAX_IMAGE_EDGE) ?: return null
        try {
            val ext = extOf(file.name)
            val preferPng = (ext == "png" || ext == "webp") && bmp.hasAlpha()
            val (bytes, mime) = encodeUnderLimit(bmp, preferPng)
            return ImagePart(file.name, mime, Base64.getEncoder().encodeToString(bytes))
        } finally {
            bmp.recycle()
        }
    }

    private fun encodeUnderLimit(source: Bitmap, preferPng: Boolean): Pair<ByteArray, String> {
        if (preferPng) {
            val baos = java.io.ByteArrayOutputStream()
            source.compress(Bitmap.CompressFormat.PNG, 100, baos)
            if (baos.size() <= MAX_IMAGE_BYTES) return baos.toByteArray() to "image/png"
        }
        var current = source
        var scaled: Bitmap? = null
        try {
            for (round in 0..6) {
                for (q in intArrayOf(86, 78, 70, 62, 54)) {
                    val baos = java.io.ByteArrayOutputStream()
                    current.compress(Bitmap.CompressFormat.JPEG, q, baos)
                    if (baos.size() <= MAX_IMAGE_BYTES) return baos.toByteArray() to "image/jpeg"
                }
                val next = Bitmap.createScaledBitmap(
                    current,
                    (current.width * 0.82).roundToInt().coerceAtLeast(16),
                    (current.height * 0.82).roundToInt().coerceAtLeast(16),
                    true
                )
                if (next !== current) {
                    if (scaled != null && scaled !== source) scaled.recycle()
                    scaled = next
                    current = next
                }
            }
            val baos = java.io.ByteArrayOutputStream()
            current.compress(Bitmap.CompressFormat.JPEG, 50, baos)
            return baos.toByteArray() to "image/jpeg"
        } finally {
            if (scaled != null && scaled !== source) {
                try {
                    scaled.recycle()
                } catch (_: Exception) {
                }
            }
        }
    }

    /* ----------------------------- 位图工具 ----------------------------- */

    fun imageDimensions(file: File): Pair<Int, Int> {
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.absolutePath, opts)
        var w = max(0, opts.outWidth)
        var h = max(0, opts.outHeight)
        val orientation = readOrientation(file)
        if (orientation == ExifInterface.ORIENTATION_ROTATE_90 || orientation == ExifInterface.ORIENTATION_ROTATE_270 ||
            orientation == ExifInterface.ORIENTATION_TRANSPOSE || orientation == ExifInterface.ORIENTATION_TRANSVERSE
        ) {
            val t = w; w = h; h = t
        }
        return w to h
    }

    private fun readOrientation(file: File): Int = try {
        file.inputStream().use { ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL) }
    } catch (_: Throwable) {
        ExifInterface.ORIENTATION_NORMAL
    }

    /** 解码并按 EXIF 方向旋转校正，长边不超过 maxEdge（采样解码控制内存）。 */
    fun decodeOriented(file: File, maxEdge: Int): Bitmap? {
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.absolutePath, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
            var sample = 1
            while (max(bounds.outWidth / sample, bounds.outHeight / sample) > maxEdge) sample *= 2
            val opts = BitmapFactory.Options().apply {
                inSampleSize = sample
                inPreferredConfig = Bitmap.Config.ARGB_8888
            }
            var bmp = BitmapFactory.decodeFile(file.absolutePath, opts) ?: return null
            val orientation = readOrientation(file)
            val matrix = Matrix()
            when (orientation) {
                ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
                ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
                ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
                ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
                ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
                ExifInterface.ORIENTATION_TRANSPOSE -> { matrix.postRotate(90f); matrix.postScale(-1f, 1f) }
                ExifInterface.ORIENTATION_TRANSVERSE -> { matrix.postRotate(-90f); matrix.postScale(-1f, 1f) }
            }
            if (!matrix.isIdentity) {
                val rotated = Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, matrix, true)
                if (rotated !== bmp) {
                    bmp.recycle()
                    bmp = rotated
                }
            }
            val longest = max(bmp.width, bmp.height)
            if (longest > maxEdge) {
                val scale = maxEdge.toFloat() / longest
                val scaled = Bitmap.createScaledBitmap(
                    bmp,
                    (bmp.width * scale).roundToInt().coerceAtLeast(1),
                    (bmp.height * scale).roundToInt().coerceAtLeast(1),
                    true
                )
                if (scaled !== bmp) {
                    bmp.recycle()
                    bmp = scaled
                }
            }
            bmp
        } catch (_: Throwable) {
            null
        }
    }

    private fun readHead(file: File, limit: Int): ByteArray {
        return try {
            file.inputStream().use { input ->
                val buf = ByteArray(minOf(limit.toLong(), max(0L, file.length())).toInt())
                var off = 0
                while (off < buf.size) {
                    val n = input.read(buf, off, buf.size - off)
                    if (n < 0) break
                    off += n
                }
                if (off == buf.size) buf else buf.copyOf(off)
            }
        } catch (_: Exception) {
            ByteArray(0)
        }
    }

    companion object {
        const val MAX_FILES = 8
        const val MAX_FILE_BYTES = 24L * 1024 * 1024
        const val MAX_TEXT_PER_FILE = 18000
        const val MAX_TOTAL_TEXT = 36000
        const val MAX_IMAGE_EDGE = 2000
        const val MAX_IMAGE_BYTES = 1900 * 1024
        private const val PICK_RETENTION_MS = 7L * 24 * 3600 * 1000

        private val IMAGE_EXTS = setOf("png", "jpg", "jpeg", "webp", "bmp", "gif", "heic", "heif")
        private val TEXT_EXTS = setOf(
            "txt", "md", "markdown", "json", "jsonl", "csv", "tsv", "log", "yaml", "yml", "xml", "html", "htm", "css",
            "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "java", "kt", "kts", "c", "h", "cpp", "hpp", "cs", "go", "rs",
            "rb", "php", "sh", "bash", "zsh", "bat", "ps1", "ini", "cfg", "conf", "toml", "env", "sql", "srt", "vtt", "properties", "tex"
        )
        private val SNIFF_EXTS = setOf("", "dat", "tmp", "text", "rtf")

        fun extOf(name: String): String {
            val idx = name.lastIndexOf('.')
            return if (idx <= 0 || idx == name.length - 1) "" else name.substring(idx + 1).lowercase()
        }

        fun isImageExt(ext: String): Boolean = IMAGE_EXTS.contains(ext)
        fun isTextExt(ext: String): Boolean = TEXT_EXTS.contains(ext)
        private fun isSniffableText(ext: String): Boolean = SNIFF_EXTS.contains(ext)

        fun sanitizeName(name: String): String {
            val cleaned = name.replace(Regex("[\\\\/:*?\"<>|\\x00-\\x1f]"), "_").trim().trim('.')
            val base = cleaned.ifEmpty { "file" }
            if (base.length <= 120) return base
            val ext = extOf(base)
            return if (ext.isEmpty()) base.take(120) else base.take(120 - ext.length - 1) + "." + ext
        }

        fun formatSize(bytes: Long): String = when {
            bytes >= 1024 * 1024 -> String.format("%.1fMB", bytes / 1024.0 / 1024.0)
            bytes >= 1024 -> String.format("%.1fKB", bytes / 1024.0)
            else -> "${bytes}B"
        }

        /** SAF 目录树包含判断：文档 URI 的 documentId 等于树根 id，或以“树根 id + 分隔符”开头。 */
        fun isUriUnderTree(uri: Uri, treeUriString: String): Boolean {
            return try {
                val treeUri = Uri.parse(treeUriString)
                val treeId = DocumentsContract.getTreeDocumentId(treeUri)
                val docId = DocumentsContract.getDocumentId(uri)
                isDocumentIdUnderTree(treeId, docId)
            } catch (_: Exception) {
                false
            }
        }

        /** 纯字符串判断文档是否在 SAF 目录树下：兼容卷根目录（treeId 以冒号结尾，如 primary:）与普通子目录边界。 */
        fun isDocumentIdUnderTree(treeId: String, docId: String): Boolean {
            if (treeId.isEmpty() || docId.isEmpty()) return false
            if (treeId.endsWith(":")) return docId.startsWith(treeId) && docId.length > treeId.length
            val base = treeId.trimEnd('/')
            return docId == base || docId.startsWith("$base/")
        }
    }
}