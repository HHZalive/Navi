package com.navi.assistant.bridge

import android.content.ContentValues
import android.content.Context
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import com.navi.assistant.media.AttachmentHandler
import org.json.JSONObject
import java.io.File

/** 把渲染层生成的 data URL 图片保存到系统相册（Pictures/Navi），Android 9 及以下写入应用图片目录并触发媒体扫描。 */
object ImageSaver {
    fun save(context: Context, dataUrl: String, rawName: String): JSONObject {
        return try {
            val trimmed = dataUrl.trim()
            val comma = trimmed.indexOf(',')
            if (!trimmed.startsWith("data:image/", true) || comma < 0) return err("图片数据格式不正确。")
            val header = trimmed.substring(5, comma)
            val mime = header.substringBefore(';').lowercase()
            if (!header.contains("base64", true)) return err("图片数据不是 base64 编码。")
            val bytes = Base64.decode(trimmed.substring(comma + 1), Base64.DEFAULT)
            if (bytes.isEmpty()) return err("图片内容为空。")
            val ext = when (mime) {
                "image/jpeg", "image/jpg" -> "jpg"
                "image/png" -> "png"
                "image/webp" -> "webp"
                "image/gif" -> "gif"
                else -> "png"
            }
            var base = AttachmentHandler.sanitizeName(rawName.ifBlank { "navi-image" })
            val dot = base.lastIndexOf('.')
            if (dot > 0) base = base.substring(0, dot)
            if (base.isEmpty()) base = "navi-image"
            val name = "$base.$ext"

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val resolver = context.contentResolver
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, name)
                    put(MediaStore.Images.Media.MIME_TYPE, mime)
                    put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/Navi")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
                val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                    ?: return err("无法在系统相册中创建文件。")
                try {
                    resolver.openOutputStream(uri)?.use { it.write(bytes) } ?: return err("无法写入系统相册。")
                    val done = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
                    resolver.update(uri, done, null, null)
                } catch (e: Exception) {
                    try {
                        resolver.delete(uri, null, null)
                    } catch (_: Exception) {
                    }
                    return err("保存图片失败：${e.message ?: "写入错误"}")
                }
                return JSONObject().put("ok", true).put("path", "Pictures/Navi/$name")
            }

            val dir = File(context.getExternalFilesDir(Environment.DIRECTORY_PICTURES), "Navi")
            if (!dir.exists()) dir.mkdirs()
            val file = File(dir, name)
            file.writeBytes(bytes)
            try {
                MediaScannerConnection.scanFile(context, arrayOf(file.absolutePath), arrayOf(mime), null)
            } catch (_: Exception) {
            }
            JSONObject().put("ok", true).put("path", file.absolutePath)
        } catch (e: Exception) {
            err("保存图片失败：${e.message ?: "未知错误"}")
        }
    }

    private fun err(message: String): JSONObject = JSONObject().put("ok", false).put("error", message)
}