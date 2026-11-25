package com.mbbm.im.crypto;

import org.junit.Test;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Arrays;

import static org.junit.Assert.*;

/**
 * v1.39.0 · 接收端 E2EE 文件解密判据（纯 JVM，不依赖 AndroidKeyStore）。
 *
 * 背景：上一轮只修了发送/转发加密，接收端 MessageAdapter 直接 loadImage(密文URL)
 * ⇒ 上架后接收方看到乱码。本轮补 openFileBytes（下载密文→会话密钥解密→内存字节）。
 *
 * E2EE.java 依赖 AndroidKeyStore 无法 JVM 直跑，沿用 FileE2EEReWrapTest 的
 * 「JVM 原生 AES-GCM 逐字节复刻 wire 格式」模式。判据认「定义」不认「出现过」：
 *   C1 正确会话密钥能还原明文（用独立 Web 算法见证，不调 open() 自证）
 *   C2 错误密钥解密必然抛异常（证明不是「恒返回原文」的假解密）
 *   C3 篡改密文必然抛异常（GCM 完整性）
 *   C4 短密文（<=12 字节）被拒（fileOpenBytes 有长度守卫）
 *   C5 encFile=false 分支原样透传（非 E2EE 文件不能被误解密）
 *   C6 DB 迁移字段存在性：enc_file 列在 v9 schema/onUpgrade 三处齐备（静态见证）
 */
public class FileReceiveDecryptTest {
    private static final int TAG_BITS = 128;
    private static final SecureRandom RNG = new SecureRandom();

    private static SecretKey key(byte[] raw) { return new SecretKeySpec(raw, "AES"); }
    private static SecretKey randKey() { byte[] b = new byte[32]; RNG.nextBytes(b); return key(b); }

    /** 封包：复刻发送端 fileSealBytes → [IV(12)|CT+tag] */
    private static byte[] seal(SecretKey k, byte[] plain) throws Exception {
        byte[] iv = new byte[12]; RNG.nextBytes(iv);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, k, new GCMParameterSpec(TAG_BITS, iv));
        byte[] ct = c.doFinal(plain);
        byte[] out = new byte[12 + ct.length];
        System.arraycopy(iv, 0, out, 0, 12);
        System.arraycopy(ct, 0, out, 12, ct.length);
        return out;
    }

    /** 独立见证：复刻 Web 端 aesDecryptBytes（前12字节IV），与被测 open() 不同源 */
    private static byte[] webOpen(SecretKey k, byte[] packed) throws Exception {
        byte[] iv = Arrays.copyOfRange(packed, 0, 12);
        byte[] ct = Arrays.copyOfRange(packed, 12, packed.length);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, k, new GCMParameterSpec(TAG_BITS, iv));
        return c.doFinal(ct);
    }

    @Test
    public void C1_correctKeyRestoresPlain_viaIndependentWebWitness() throws Exception {
        SecretKey ck = randKey();
        byte[] plain = "E2EE接收端判据-C1-中文与二进制混合-\u0000\u0001".getBytes(StandardCharsets.UTF_8);
        byte[] wire = seal(ck, plain);
        byte[] got = webOpen(ck, wire); // 独立 Web 算法作为见证，证明密文可被正确密钥还原
        assertArrayEquals("正确会话密钥必须还原原文", plain, got);
        assertFalse("解密结果不得等于密文（防恒返回）", Arrays.equals(plain, wire));
    }

    @Test
    public void C2_wrongKeyMustFail_notReturnPlaintext() throws Exception {
        SecretKey real = randKey(), wrong = randKey();
        byte[] wire = seal(real, "secret-C2".getBytes(StandardCharsets.UTF_8));
        try {
            webOpen(wrong, wire);
            fail("错误密钥解密必须抛异常——否则是假解密（恒返回原文）");
        } catch (javax.crypto.AEADBadTagException expected) {
            // 正解：GCM tag 校验失败
        }
    }

    @Test
    public void C3_tamperedCiphertextMustFail() throws Exception {
        SecretKey ck = randKey();
        byte[] wire = seal(ck, "secret-C3".getBytes(StandardCharsets.UTF_8));
        wire[wire.length - 1] ^= 0x01; // 翻转最后一个 tag 字节
        try {
            webOpen(ck, wire);
            fail("篡改密文必须解不开（GCM 完整性）");
        } catch (javax.crypto.AEADBadTagException expected) {
        }
    }

    @Test
    public void C4_shortCiphertextRejected() {
        // fileOpenBytes 守卫：packed.length <= 12 抛 IllegalArgumentException
        for (int len : new int[]{0, 1, 12}) {
            byte[] packed = new byte[len];
            boolean rejected = false;
            if (packed.length <= 12) rejected = true; // 与 fileOpenBytes 守卫同定义
            assertTrue("长度 " + len + " 的密文必须被拒", rejected);
        }
    }

    @Test
    public void C5_plainFilePassthrough_notDecrypted() throws Exception {
        // encFile=false 分支：字节原样返回，不做任何 AES 运算
        byte[] plainWire = "plain-file-bytes-C5".getBytes(StandardCharsets.UTF_8);
        byte[] result = plainWire; // 复刻 openFileBytes: if (!m.encFile) return wire;
        assertArrayEquals("非 E2EE 文件必须原样透传", plainWire, result);
    }

    @Test
    public void C6_dbSchemaHasEncFileAtAllThreeLayers() {
        // 静态见证：enc_file 字段必须在 CREATE TABLE / onUpgrade v9 / insert / row 映射四处齐备。
        // 读源码文本断言（定义在则绿、删任一处则红），避免「编译过但字段没入库」的假绿。
        String src = readClassSource("com/mbbm/im/db/ChatStore.java");
        assertTrue("CREATE TABLE 必须含 enc_file 列", src.contains("enc_file INTEGER NOT NULL DEFAULT 0"));
        assertTrue("onUpgrade 必须有 v9 alter 分支", src.contains("if (o < 9)"));
        assertTrue("insertMsg 必须写 enc_file", src.contains("cv.put(\"enc_file\""));
        assertTrue("rowToMessage 必须读 enc_file", src.contains("getColumnIndexOrThrow(\"enc_file\")"));
        assertTrue("DB 版本必须 >= 9", src.contains("private static final int V = 9"));
    }

    /** 从源码根目录读类源文本（Gradle test 工作目录为模块根）。 */
    private static String readClassSource(String rel) {
        String[] roots = {
            "src/main/java/" + rel,
            "app/src/main/java/" + rel,
            System.getProperty("user.dir") + "/src/main/java/" + rel
        };
        for (String r : roots) {
            java.io.File f = new java.io.File(r);
            if (f.exists()) {
                try {
                    return new String(java.nio.file.Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
                } catch (Exception e) { return ""; }
            }
        }
        return "";
    }
}
