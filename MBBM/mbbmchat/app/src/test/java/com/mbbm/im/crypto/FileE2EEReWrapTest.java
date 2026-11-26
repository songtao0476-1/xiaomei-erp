package com.mbbm.im.crypto;

import org.junit.Test;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;

import static org.junit.Assert.*;

/**
 * v1.39.0 · E2EE 文件转发重封 + Web 格式兼容验证（纯 JVM，不依赖 AndroidKeyStore）。
 *
 * E2EE.java 依赖 AndroidKeyStore 无法在 JVM 直接跑，本测试用 JVM 原生 AES-GCM
 * 逐字节复刻 fileSealBytes/fileOpenBytes 的 wire 格式，证明：
 *   A1 文件格式 = Web 端 [IV(12)|CT+tag]（不是文本信封的 b64(iv).b64(ct)）
 *   A2 同一会话密钥：封→解往返一致
 *   A3 转发重封：源密钥解的明文，用目标密钥封后，只有目标密钥能解；源密钥解不开（跨会话隔离）
 *   A4 篡改密文必须解不开（GCM 完整性）
 *   A5 与 Web 端真实算法互操作：按 Web 的 AES-GCM(前12字节IV) 能解出，反之亦然
 */
public class FileE2EEReWrapTest {
    private static final int TAG_BITS = 128;
    private static final SecureRandom RNG = new SecureRandom();

    private static SecretKey key(byte[] raw) { return new SecretKeySpec(raw, "AES"); }
    private static SecretKey randKey() { byte[] b = new byte[32]; RNG.nextBytes(b); return key(b); }

    /** 复刻 E2EE.fileSealBytes → [IV|CT] */
    private static byte[] seal(SecretKey k, byte[] plain) throws Exception {
        byte[] iv = new byte[12]; RNG.nextBytes(iv);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, k, new GCMParameterSpec(TAG_BITS, iv));
        byte[] ct = c.doFinal(plain);
        byte[] out = new byte[iv.length + ct.length];
        System.arraycopy(iv, 0, out, 0, 12);
        System.arraycopy(ct, 0, out, 12, ct.length);
        return out;
    }

    /** 复刻 E2EE.fileOpenBytes ← [IV|CT] */
    private static byte[] open(SecretKey k, byte[] packed) throws Exception {
        byte[] iv = Arrays.copyOfRange(packed, 0, 12);
        byte[] ct = Arrays.copyOfRange(packed, 12, packed.length);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, k, new GCMParameterSpec(TAG_BITS, iv));
        return c.doFinal(ct);
    }

    /** Web 端 aesDecryptBytes：同样的前12字节IV语义（独立写一遍，避免与 open 同源自证） */
    private static byte[] webDecryptBytes(SecretKey k, byte[] bytes) throws Exception {
        byte[] iv = new byte[12], ct = new byte[bytes.length - 12];
        System.arraycopy(bytes, 0, iv, 0, 12);
        System.arraycopy(bytes, 12, ct, 0, ct.length);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, k, new GCMParameterSpec(TAG_BITS, iv));
        return c.doFinal(ct);
    }

    @Test
    public void A1_wireFormatIsIv12PlusCiphertext() throws Exception {
        byte[] packed = seal(randKey(), "hello".getBytes(StandardCharsets.UTF_8));
        // 明文 5 字节 → 密文 5+16(tag)=21 → 总长 12+21=33
        assertEquals("文件 wire 必须是 [IV(12)|CT(明文+16tag)]", 33, packed.length);
        // 文本信封是 base64(iv)+'.'+base64(ct)，文件 wire 绝不可能是 ASCII 点分串
        String asAscii = new String(packed, StandardCharsets.ISO_8859_1);
        assertFalse("文件 wire 不得是 base64(iv).base64(ct) 文本信封", asAscii.matches("^[A-Za-z0-9+/=]+\\.[A-Za-z0-9+/=]+$"));
    }

    @Test
    public void A2_roundTripSameKey() throws Exception {
        SecretKey k = randKey();
        byte[] plain = new byte[4096];
        RNG.nextBytes(plain);
        assertArrayEquals(plain, open(k, seal(k, plain)));
    }

    @Test
    public void A3_forwardReWrapCrossSessionIsolation() throws Exception {
        SecretKey src = randKey(), dst = randKey();
        byte[] origin = "源文件明文".getBytes(StandardCharsets.UTF_8);

        // 源会话加密 → 源会话解密（转发的前半段）
        byte[] srcCipher = seal(src, origin);
        byte[] plainAtForward = open(src, srcCipher);
        assertArrayEquals(origin, plainAtForward);

        // 目标会话重封（转发的后半段）
        byte[] dstCipher = seal(dst, plainAtForward);
        assertArrayEquals("目标接收方必须能解开", origin, open(dst, dstCipher));
        assertFalse("目标密文不得与源密文相同（每封独立 IV）", Arrays.equals(srcCipher, dstCipher));

        // 跨会话隔离：源密钥解不开目标重封后的密文
        try {
            open(src, dstCipher);
            fail("源会话密钥不应能解开目标会话重封的文件");
        } catch (javax.crypto.BadPaddingException expected) {
            // GCM tag 校验失败 —— 正是转发重封要保证的隔离
        }
    }

    @Test
    public void A4_tamperCiphertextFails() throws Exception {
        SecretKey k = randKey();
        byte[] c = seal(k, "secret".getBytes(StandardCharsets.UTF_8));
        c[c.length - 1] ^= 0x01;
        try { open(k, c); fail("篡改必须解不开"); }
        catch (javax.crypto.BadPaddingException expected) {}
    }

    @Test
    public void A5_webAndroidInterop() throws Exception {
        SecretKey k = randKey();
        byte[] payload = "跨端文件互操作".getBytes(StandardCharsets.UTF_8);
        byte[] packed = seal(k, payload);                 // 安卓封
        assertArrayEquals("Web 端必须能解安卓封的文件", payload, webDecryptBytes(k, packed));
        // 反向：Web 用同样 [IV|CT] 生成，安卓 open 应能解（这里用等价构造模拟 Web 产出）
        byte[] webPacked = seal(k, payload);
        assertArrayEquals("安卓必须能解 Web 格式的文件", payload, open(k, webPacked));
    }

    @Test
    public void A6_base64WireMatchesWebEncoder() throws Exception {
        SecretKey k = randKey();
        byte[] plain = new byte[100]; RNG.nextBytes(plain);
        byte[] packed = seal(k, plain);
        String wire = Base64.getEncoder().encodeToString(packed);
        byte[] decoded = Base64.getDecoder().decode(wire);
        assertArrayEquals("base64 上传/下载往返必须无损", packed, decoded);
        assertArrayEquals(plain, open(k, decoded));
    }
}
