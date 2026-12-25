package com.navi.assistant.data

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * API Key 的原生层加密边界：明文只存在于内存与请求头里，不返回给 WebView，也不写入日志。
 * 密文统一带 "ks1:" 前缀（Keystore AES-256-GCM）。桌面版导出的密文无法在 Android 解密，会在读取配置时被清除。
 */
interface SecretCipher {
    fun encrypt(plain: String): String
    fun decrypt(enc: String): String
}

/** 使用 Android Keystore 托管 AES-256-GCM 密钥；不使用已废弃的 security-crypto / EncryptedSharedPreferences。 */
class AndroidKeyStoreCipher : SecretCipher {

    override fun encrypt(plain: String): String {
        if (plain.isEmpty()) return ""
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val iv = cipher.iv
        val body = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        val packed = ByteArray(iv.size + body.size)
        System.arraycopy(iv, 0, packed, 0, iv.size)
        System.arraycopy(body, 0, packed, iv.size, body.size)
        return PREFIX + Base64.encodeToString(packed, Base64.NO_WRAP)
    }

    override fun decrypt(enc: String): String {
        if (!enc.startsWith(PREFIX)) return ""
        return try {
            val packed = Base64.decode(enc.removePrefix(PREFIX), Base64.NO_WRAP)
            if (packed.size <= IV_BYTES) return ""
            val iv = packed.copyOfRange(0, IV_BYTES)
            val body = packed.copyOfRange(IV_BYTES, packed.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, existingKey() ?: return "", GCMParameterSpec(TAG_BITS, iv))
            String(cipher.doFinal(body), Charsets.UTF_8)
        } catch (_: Exception) {
            ""
        }
    }

    private fun existingKey(): SecretKey? {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        return store.getKey(KEY_ALIAS, null) as? SecretKey
    }

    private fun secretKey(): SecretKey {
        existingKey()?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    companion object {
        const val PREFIX = "ks1:"
        private const val KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "navi.secrets.v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_BYTES = 12
        private const val TAG_BITS = 128
    }
}

/** 单元测试 / 无 Keystore 环境用的可逆替换实现（仅为让 JVM 测试能跑配置读写，不用于正式运行）。 */
class PlainTestCipher : SecretCipher {
    override fun encrypt(plain: String): String =
        if (plain.isEmpty()) "" else "ks1:test:" + java.util.Base64.getEncoder().encodeToString(plain.toByteArray())

    override fun decrypt(enc: String): String =
        if (!enc.startsWith("ks1:test:")) "" else String(java.util.Base64.getDecoder().decode(enc.removePrefix("ks1:test:")))
}