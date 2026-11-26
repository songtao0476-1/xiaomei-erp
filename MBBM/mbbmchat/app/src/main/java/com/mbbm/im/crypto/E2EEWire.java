package com.mbbm.im.crypto;

import java.security.SecureRandom;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * E2EE 文件字节 wire 格式的纯 Java 实现（无 Android 依赖，可被 JVM 单测直接调用）。
 *
 * 格式与 Web 端 aesEncryptBytes/aesDecryptBytes 逐字节对齐：
 *   [IV(12) | AES-256-GCM(CT + 128bit tag)]
 * 注意与文本信封 base64(iv).base64(ct) 不同——文件走二进制拼接，整串再 base64 上传。
 *
 * v1.40.0：从 E2EE.java 抽出真实实现，避免单测只能「复刻算法自证」的弱判据；
 * E2EE.fileSealBytes/fileOpenBytes 现在直接委托本类，测到的是线上同一份代码。
 */
public final class E2EEWire {
    public static final int IV_LEN = 12;
    public static final int TAG_BITS = 128;
    private static final SecureRandom RNG = new SecureRandom();

    private E2EEWire() {}

    /** 封包：[IV(12)|CT+tag]。 */
    public static byte[] seal(SecretKey key, byte[] plain) throws Exception {
        if (key == null || plain == null) throw new IllegalArgumentException("key/plain 不可为空");
        byte[] iv = new byte[IV_LEN];
        RNG.nextBytes(iv);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
        byte[] ct = c.doFinal(plain);
        byte[] out = new byte[IV_LEN + ct.length];
        System.arraycopy(iv, 0, out, 0, IV_LEN);
        System.arraycopy(ct, 0, out, IV_LEN, ct.length);
        return out;
    }

    /** 解包：仅接受 [IV(12)|CT+tag]；长度不足或 tag 不符必须抛异常（不得恒返回原文）。 */
    public static byte[] open(SecretKey key, byte[] packed) throws Exception {
        if (key == null || packed == null || packed.length <= IV_LEN) {
            throw new IllegalArgumentException("密文过短");
        }
        byte[] iv = new byte[IV_LEN];
        byte[] ct = new byte[packed.length - IV_LEN];
        System.arraycopy(packed, 0, iv, 0, IV_LEN);
        System.arraycopy(packed, IV_LEN, ct, 0, ct.length);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
        return c.doFinal(ct);
    }
}
