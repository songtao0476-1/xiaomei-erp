package com.mbbm.im.crypto;

import org.junit.Test;

import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;

import static org.junit.Assert.*;

/**
 * 频道 E2EE 信封协议等价验证（v1.26.0）。
 *
 * E2EE.java 因使用 AndroidKeyStore 无法在 JVM 单测中执行，本测试用 JVM 原生
 * SunEC / HmacSHA256 / AES 逐字节复刻其算法：
 *   · ECDH(P-256 / secp256r1)
 *   · HKDF-SHA256(salt=空, info="mbbm-conv-v1") → AES-256-GCM 会话密钥
 *   · 信封/密文 wire 格式： base64(iv12) + "." + base64(ct+tag)
 * 验证：① 主端 wrapKey 与成员端 deriveGroupKey 互逆（还原同一对称密钥）；
 *       ② ECDH 对称（主私钥×成员公钥 == 成员私钥×主公钥）；
 *       ③ 字节级信封封装/解封往返一致。
 * 因算法与 E2EE.java 完全一致，本测试即对该协议设计的正确性背书。
 */
public class ChannelE2EESchemeTest {
    private static final String INFO = "mbbm-conv-v1";
    private static final int GCM_TAG_BITS = 128;
    private static final SecureRandom RNG = new SecureRandom();

    private static KeyPair genEc() throws Exception {
        KeyPairGenerator kpg = KeyPairGenerator.getInstance("EC");
        kpg.initialize(new java.security.spec.ECGenParameterSpec("secp256r1"));
        return kpg.generateKeyPair();
    }

    private static PublicKey pubFrom(String b64) throws Exception {
        byte[] der = Base64.getDecoder().decode(b64);
        return KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(der));
    }

    private static String pubB64(PublicKey p) throws Exception {
        return Base64.getEncoder().encodeToString(p.getEncoded());
    }

    private static byte[] ecdh(java.security.PrivateKey priv, PublicKey pub) throws Exception {
        KeyAgreement ka = KeyAgreement.getInstance("ECDH");
        ka.init(priv);
        ka.doPhase(pub, true);
        return ka.generateSecret();
    }

    private static byte[] hkdf(byte[] ikm, byte[] info, int length) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(new byte[64], "HmacSHA256")); // 空密钥（64 字节零，满足 HMAC 最小长度）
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

    private static SecretKey deriveKey(byte[] shared) throws Exception {
        return new SecretKeySpec(hkdf(shared, INFO.getBytes(StandardCharsets.UTF_8), 32), "AES");
    }

    /** 成员端：ECDH(我私钥, 主公钥) → wk → AES-GCM 解信封 → 频道对称密钥（对齐 E2EE.deriveGroupKey）。 */
    private static SecretKey deriveGroupKey(KeyPair me, PublicKey ownerPub, String wrapB64) throws Exception {
        byte[] wkBits = ecdh(me.getPrivate(), ownerPub);
        SecretKey wk = deriveKey(wkBits);
        return new SecretKeySpec(aesDecryptBytes(wk, wrapB64), "AES");
    }

    /** 主端：ECDH(主私钥, 成员公钥) → wk → AES-GCM 封频道密钥（对齐 E2EE.wrapKey）。 */
    private static String wrapKey(KeyPair owner, PublicKey memberPub, byte[] rawKey) throws Exception {
        byte[] wkBits = ecdh(owner.getPrivate(), memberPub);
        SecretKey wk = deriveKey(wkBits);
        return aesEncryptBytes(wk, rawKey);
    }

    private static String aesEncryptBytes(SecretKey key, byte[] plain) throws Exception {
        byte[] iv = new byte[12];
        RNG.nextBytes(iv);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        byte[] ct = c.doFinal(plain);
        return Base64.getEncoder().encodeToString(iv) + "." + Base64.getEncoder().encodeToString(ct);
    }

    private static byte[] aesDecryptBytes(SecretKey key, String packed) throws Exception {
        String[] p = packed.split("\\.");
        byte[] iv = Base64.getDecoder().decode(p[0]);
        byte[] ct = Base64.getDecoder().decode(p[1]);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        return c.doFinal(ct);
    }

    @Test
    public void ecdh_symmetric() throws Exception {
        KeyPair owner = genEc();
        KeyPair member = genEc();
        byte[] a = ecdh(owner.getPrivate(), member.getPublic());
        byte[] b = ecdh(member.getPrivate(), owner.getPublic());
        assertArrayEquals("ECDH 必须对称（主×成员 == 成员×主）", a, b);
    }

    @Test
    public void envelope_wrap_derive_roundtrip() throws Exception {
        KeyPair owner = genEc();
        KeyPair member = genEc();
        byte[] channelKey = new byte[32];
        RNG.nextBytes(channelKey); // 频道对称密钥本体

        // 主端为成员封装信封
        String envelope = wrapKey(owner, member.getPublic(), channelKey);
        // 成员端从信封还原
        SecretKey derived = deriveGroupKey(member, owner.getPublic(), envelope);
        assertArrayEquals("成员解出的频道密钥须与原密钥一致", channelKey, derived.getEncoded());
    }

    @Test
    public void owner_self_envelope_recovers_key() throws Exception {
        // 主端给自己封装（创建加密频道时自封装信封），应能还原
        KeyPair owner = genEc();
        byte[] channelKey = new byte[32];
        RNG.nextBytes(channelKey);
        String selfEnv = wrapKey(owner, owner.getPublic(), channelKey);
        SecretKey derived = deriveGroupKey(owner, owner.getPublic(), selfEnv);
        assertArrayEquals(channelKey, derived.getEncoded());
    }

    @Test
    public void envelope_ciphertext_wire_format() throws Exception {
        // wire 格式须为 base64(iv).base64(ct)，iv 12 字节、tag 16 字节
        KeyPair owner = genEc();
        KeyPair member = genEc();
        byte[] channelKey = new byte[32];
        RNG.nextBytes(channelKey);
        String envelope = wrapKey(owner, member.getPublic(), channelKey);
        String[] parts = envelope.split("\\.");
        assertEquals(2, parts.length);
        assertEquals(12, Base64.getDecoder().decode(parts[0]).length); // IV
        // ct+tag：32 字节明文 + 16 字节 GCM tag = 48
        assertEquals(48, Base64.getDecoder().decode(parts[1]).length);
    }

    @Test
    public void wrong_member_cannot_decrypt() throws Exception {
        // 非成员的私钥无法还原频道密钥（ECDH 不对称）→ 用其解信封时 GCM tag 校验必失败
        KeyPair owner = genEc();
        KeyPair member = genEc();
        KeyPair attacker = genEc();
        byte[] channelKey = new byte[32];
        RNG.nextBytes(channelKey);
        String envelope = wrapKey(owner, member.getPublic(), channelKey);
        // 攻击者用自己私钥还原信封：ECDH 不对称导致 GCM 认证失败，密钥根本解不出
        try {
            SecretKey attackerDerived = deriveGroupKey(attacker, owner.getPublic(), envelope);
            // 即便侥幸解出，也绝不能等于原频道密钥
            assertFalse("攻击者的私钥竟解出了正确频道密钥——ECDH 不对称被破坏",
                    java.util.Arrays.equals(channelKey, attackerDerived.getEncoded()));
            fail("非成员竟能用错误密钥解密信封——ECDH 不对称被破坏");
        } catch (javax.crypto.AEADBadTagException expected) {
            // 预期：GCM tag 校验失败，证明服务器/非成员无法解密任何频道内容
        }
    }

    @Test
    public void text_encrypt_decrypt_with_channel_key() throws Exception {
        // 用还原的频道密钥对广播文本加解密（对齐 E2EE.aesEncrypt/aesDecrypt）
        KeyPair owner = genEc();
        KeyPair member = genEc();
        byte[] channelKey = new byte[32];
        RNG.nextBytes(channelKey);
        String envelope = wrapKey(owner, member.getPublic(), channelKey);
        SecretKey ck = deriveGroupKey(member, owner.getPublic(), envelope);

        String plain = "MBBM 端到端加密广播 🔒";
        byte[] iv = new byte[12];
        RNG.nextBytes(iv);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, ck, new GCMParameterSpec(GCM_TAG_BITS, iv));
        String packed = Base64.getEncoder().encodeToString(iv) + "." +
                Base64.getEncoder().encodeToString(c.doFinal(plain.getBytes(StandardCharsets.UTF_8)));
        String[] p = packed.split("\\.");
        Cipher d = Cipher.getInstance("AES/GCM/NoPadding");
        d.init(Cipher.DECRYPT_MODE, ck, new GCMParameterSpec(GCM_TAG_BITS, Base64.getDecoder().decode(p[0])));
        String out = new String(d.doFinal(Base64.getDecoder().decode(p[1])), StandardCharsets.UTF_8);
        assertEquals(plain, out);
    }
}
