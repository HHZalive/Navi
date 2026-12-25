package com.navi.assistant.ocr

import android.graphics.Bitmap
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import com.google.mlkit.vision.text.japanese.JapaneseTextRecognizerOptions
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/**
 * 本地 OCR：ML Kit Text Recognition v2（bundled 版，中文 / 日文 / 拉丁模型随 APK 打包，不依赖 Google Play services 下载模型）。
 * 一次识别并行调用三个模型，取识别文本最长的一份（混排时由覆盖最全的模型胜出），按行拼接输出。
 */
class OcrEngine {
    private val chinese: TextRecognizer by lazy { TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build()) }
    private val japanese: TextRecognizer by lazy { TextRecognition.getClient(JapaneseTextRecognizerOptions.Builder().build()) }
    private val latin: TextRecognizer by lazy { TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS) }

    /** 返回按行组织的识别文字；识别失败时返回空串（不阻断对话）。 */
    suspend fun recognize(bitmap: Bitmap): String = coroutineScope {
        val image = InputImage.fromBitmap(bitmap, 0)
        val engines = listOf(chinese, japanese, latin)
        val texts = engines.map { engine ->
            async {
                try {
                    recognizeOnce(engine, image)
                } catch (_: Throwable) {
                    ""
                }
            }
        }.awaitAll()
        texts.maxByOrNull { it.trim().length }?.trim() ?: ""
    }

    private suspend fun recognizeOnce(engine: TextRecognizer, image: InputImage): String =
        suspendCancellableCoroutine { cont ->
            engine.process(image)
                .addOnSuccessListener { result: Text ->
                    if (cont.isActive) cont.resume(joinLines(result))
                }
                .addOnFailureListener {
                    if (cont.isActive) cont.resume("")
                }
        }

    private fun joinLines(result: Text): String {
        val sb = StringBuilder()
        for (block in result.textBlocks) {
            for (line in block.lines) {
                val t = line.text.trim()
                if (t.isEmpty()) continue
                if (sb.isNotEmpty()) sb.append('\n')
                sb.append(t)
            }
        }
        return sb.toString()
    }
}