package com.mbbm.im.crypto;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.io.ByteArrayOutputStream;
import java.security.KeyFactory;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.X509EncodedKeySpec;

import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * MBBM 端到端加密（E2EE）—— 与 Web 端 public/app.js 逐字节对齐的协议实现：
 *   · 密钥协商：ECDH(P-256 / secp256r1)
 *   · 密钥派生：HKDF-SHA256（salt=空, info="mbbm-conv-v1"）→ AES-256-GCM 会话密钥
 *   · 单聊：ECDH(我的私钥, 对方公钥) → 会话密钥
 *   · 群聊：ECDH(我的私钥, 群主公钥) → 包装密钥 wk；AES-GCM 解 ekeys 信封 → 群对称密钥
 *   · 私钥存于 AndroidKeyStore（不可导出）；公钥以 SPKI(base64) 上传服务器供对方取用
 *   · 密文 wire 格式： base64(iv12) + "." + base64(ct+tag)
 * 服务端仅做「公钥目录 + 密文转发」，不持有任何解密密钥，故服务器（含管理员）无法读取明文。
 */
public final class E2EE {
    private static final String KS = "AndroidKeyStore";
    private static final String ALIAS_PREFIX = "mbbm_e2ee_";
    private static final String INFO = "mbbm-conv-v1"; // 必须与 Web 端完全一致
    private static final int GCM_TAG_BITS = 128;
    private static final SecureRandom RNG = new SecureRandom();

    private E2EE() {}

    private static String alias(String pin) { return ALIAS_PREFIX + pin; }

    /** 确保本机密钥对存在（按 pin 持久化于 Keystore）。返回 true 表示本次新生成，false 表示复用已有。 */
    public static boolean ensureKeyPair(Context ctx, String pin) throws Exception {
        KeyStore ks = KeyStore.getInstance(KS);
        ks.load(null);
        String al = alias(pin);
        if (!ks.containsAlias(al)) {
            KeyPairGenerator kpg = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KS);
            kpg.initialize(new KeyGenParameterSpec.Builder(al, KeyProperties.PURPOSE_AGREE_KEY)
                    .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .build());
            kpg.generateKeyPair();
            return true;
        }
        return false;
    }

    /** 取本机已存在密钥对的 SPKI base64 公钥（上传用）。 */
    public static String getPublicKeyB64(String pin) throws Exception {
        KeyStore ks = KeyStore.getInstance(KS);
        ks.load(null);
        PublicKey pub = ks.getCertificate(alias(pin)).getPublicKey();
        return Base64.encodeToString(pub.getEncoded(), Base64.NO_WRAP); // SPKI DER → base64
    }

    private static PrivateKey privateKey(String pin) throws Exception {
        KeyStore ks = KeyStore.getInstance(KS);
        ks.load(null);
        return (PrivateKey) ks.getKey(alias(pin), null);
    }

    /** 从 SPKI base64 导入对方 EC 公钥。 */
    public static PublicKey importPeerPub(String pubB64) throws Exception {
        byte[] der = Base64.decode(pubB64, Base64.NO_WRAP);
        KeyFactory kf = KeyFactory.getInstance("EC");
        return kf.generatePublic(new X509EncodedKeySpec(der));
    }

    /** ECDH(P-256) → 32 字节共享秘密（x 坐标）。 */
    private static byte[] ecdh(PrivateKey myPriv, PublicKey peerPub) throws Exception {
        KeyAgreement ka = KeyAgreement.getInstance("ECDH");
        ka.init(myPriv);
        ka.doPhase(peerPub, true);
        return ka.generateSecret();
    }

    /** HKDF-SHA256 (RFC 5869)：extract(salt=空) + expand(info="mbbm-conv-v1") → 32 字节。 */
    private static byte[] hkdf(byte[] ikm, byte[] info, int length) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(new byte[0], "HmacSHA256")); // PRK = HMAC("", IKM)
        byte[] prk = mac.doFinal(ikm);
        mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(prk, "HmacSHA256"));
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] t = new byte[0];
        int i = 1;
        while (out.size() < length) {
            mac.update(t);
            mac.update(info);
            mac.update((byte) i);
            t = mac.doFinal();
            int take = Math.min(t.length, length - out.size());
            out.write(t, 0, take);
            i++;
        }
        return out.toByteArray();
    }

    private static SecretKey deriveKey(byte[] sharedSecret) throws Exception {
        byte[] keyBytes = hkdf(sharedSecret, INFO.getBytes(java.nio.charset.StandardCharsets.UTF_8), 32);
        return new SecretKeySpec(keyBytes, "AES");
    }

    /** 单聊会话密钥：ECDH(我, 对方) → HKDF → AES-256-GCM。 */
    public static SecretKey deriveDirectKey(String pin, String peerPubB64) throws Exception {
        return deriveKey(ecdh(privateKey(pin), importPeerPub(peerPubB64)));
    }

    /** 群会话密钥：ECDH(我, 群主) → wk；AES-GCM 解 ekeys 信封 → 群对称密钥(raw 32 字节)。 */
    public static SecretKey deriveGroupKey(String pin, String wrapB64, String ownerPubB64) throws Exception {
        byte[] wkBits = ecdh(privateKey(pin), importPeerPub(ownerPubB64));
        SecretKey wk = deriveKey(wkBits);
        byte[] raw = aesDecryptBytes(wk, wrapB64);
        return new SecretKeySpec(raw, "AES");
    }

    /** 文本加密：对齐 Web aesEncrypt → base64(iv).base64(ct+tag)。 */
    public static String aesEncrypt(SecretKey key, String plain) throws Exception {
        byte[] iv = new byte[12];
        RNG.nextBytes(iv);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        byte[] ct = c.doFinal(plain.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        return Base64.encodeToString(iv, Base64.NO_WRAP) + "." + Base64.encodeToString(ct, Base64.NO_WRAP);
    }

    /** 文本解密：对齐 Web aesDecrypt。失败由调用方捕获并标记「🔒 无法解密」。 */
    public static String aesDecrypt(SecretKey key, String packed) throws Exception {
        String[] parts = packed.split("\\.");
        byte[] iv = Base64.decode(parts[0], Base64.NO_WRAP);
        byte[] ct = Base64.decode(parts[1], Base64.NO_WRAP);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        byte[] pt = c.doFinal(ct);
        return new String(pt, java.nio.charset.StandardCharsets.UTF_8);
    }

    /** 字节级解密（群密钥信封）：对齐 Web aesDecryptBytes。 */
    public static byte[] aesDecryptBytes(SecretKey key, String packed) throws Exception {
        String[] parts = packed.split("\\.");
        byte[] iv = Base64.decode(parts[0], Base64.NO_WRAP);
        byte[] ct = Base64.decode(parts[1], Base64.NO_WRAP);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        return c.doFinal(ct);
    }

    /** E2EE 文件字节加密（对齐 Web 端 aesEncryptBytes）：返回原始字节 [IV(12) | CT+tag]。
     *  🔴 与 aesEncryptBytes 的 base64(iv).base64(ct) 信封格式不同——文件走二进制拼接，
     *  调用方再把整串做 base64 作为 fileData 上传；Web 端下载后直接对原始字节解密。
     *  v1.39.0：修「安卓 E2EE 文件假加密」——此前发送端把明文 base64 直接上传，
     *  只带 enc:true，服务端按 E2EE 原样存明文，跨端文件既泄密又互解不开。 */
    public static byte[] fileSealBytes(SecretKey key, byte[] plain) throws Exception {
        byte[] iv = new byte[12];
        RNG.nextBytes(iv);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        byte[] ct = c.doFinal(plain);
        byte[] out = new byte[iv.length + ct.length];
        System.arraycopy(iv, 0, out, 0, iv.length);
        System.arraycopy(ct, 0, out, iv.length, ct.length);
        return out;
    }

    /** E2EE 文件字节解密（对齐 Web 端 aesDecryptBytes）：入参为 [IV(12)|CT+tag] 原始字节。 */
    public static byte[] fileOpenBytes(SecretKey key, byte[] packed) throws Exception {
        if (packed == null || packed.length <= 12) throw new IllegalArgumentException("密文过短");
        byte[] iv = new byte[12];
        byte[] ct = new byte[packed.length - 12];
        System.arraycopy(packed, 0, iv, 0, 12);
        System.arraycopy(packed, 12, ct, 0, ct.length);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        return c.doFinal(ct);
    }

    /** 生成 32 字节随机对称密钥（频道/群密钥本体）。 */
    public static byte[] genRandomKey() {
        byte[] k = new byte[32];
        RNG.nextBytes(k);
        return k;
    }

    /** 字节级加密（封装密钥信封用）：AES-GCM(wk, raw) → base64(iv).base64(ct)。 */
    public static String aesEncryptBytes(SecretKey key, byte[] plain) throws Exception {
        byte[] iv = new byte[12];
        RNG.nextBytes(iv);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        byte[] ct = c.doFinal(plain);
        return Base64.encodeToString(iv, Base64.NO_WRAP) + "." + Base64.encodeToString(ct, Base64.NO_WRAP);
    }

    /** 频道主为某成员封装密钥信封：ECDH(主私钥, 成员公钥) → wk；AES-GCM 加密频道对称密钥(raw 32 字节) → 信封串。
     *  与 deriveGroupKey 互为逆运算（ECDH 对称），成员端用 deriveGroupKey(成员私钥, 主公钥, 信封) 还原同一密钥。 */
    public static String wrapKey(String pin, String peerPubB64, byte[] rawKey) throws Exception {
        byte[] wkBits = ecdh(privateKey(pin), importPeerPub(peerPubB64));
        SecretKey wk = deriveKey(wkBits);
        return aesEncryptBytes(wk, rawKey);
    }
}
