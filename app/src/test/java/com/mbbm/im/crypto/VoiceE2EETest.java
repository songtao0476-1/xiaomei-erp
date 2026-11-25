package com.mbbm.im.crypto;

import com.mbbm.im.util.BytesMediaSource;

import org.junit.Test;

import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;

import static org.junit.Assert.*;

/**
 * v1.40.0 · 语音 E2EE 闭环判据。
 *
 * 背景：sendVoice 在 E2EE 会话下只标 enc=true，却调用 8 参数 sendFile 上传明文语音
 * （encFile 默认 false，服务端文件体透传）——与 v1.39.0 已修的文件假加密同类。
 *
 * 判据认「真实实现 + 独立见证」，不认复刻算法自证：
 *   V1~V4 直接调用线上同一份 E2EEWire（E2EE.fileSealBytes/fileOpenBytes 委托它）
 *   V5    直接调用线上 BytesMediaSource 的 readAt/size/close
 *   V6~V8 静态源码断言：发送接线 / 接收接线 / 委托关系（防编译过但没接上）
 */
public class VoiceE2EETest {
    private static final SecureRandom RNG = new SecureRandom();

    private static SecretKey randKey() {
        byte[] b = new byte[32];
        RNG.nextBytes(b);
        return new SecretKeySpec(b, "AES");
    }

    /** 独立见证：直接按 Web 端定义 [IV(12)|CT] 解包，不调用被测 open()。 */
    private static byte[] webOpen(SecretKey k, byte[] packed) throws Exception {
        byte[] iv = new byte[12];
        byte[] ct = new byte[packed.length - 12];
        System.arraycopy(packed, 0, iv, 0, 12);
        System.arraycopy(packed, 12, ct, 0, ct.length);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, k, new GCMParameterSpec(128, iv));
        return c.doFinal(ct);
    }

    @Test
    public void V1_realWireSealOpenRoundTrip_viaIndependentWebWitness() throws Exception {
        SecretKey ck = randKey();
        byte[] pcm = "E2EE语音判据-V1-\u0000\u0001-中文".getBytes(StandardCharsets.UTF_8);
        byte[] wire = E2EEWire.seal(ck, pcm);
        assertEquals("封包必须带 12 字节 IV", pcm.length + 12 + 16, wire.length);
        assertArrayEquals("独立 Web 算法必须能还原真实封包", pcm, webOpen(ck, wire));
        assertArrayEquals("被测 open 必须还原真实封包", pcm, E2EEWire.open(ck, wire));
    }

    @Test
    public void V2_wrongKeyMustFail_notReturnPlaintext() throws Exception {
        SecretKey real = randKey(), wrong = randKey();
        byte[] wire = E2EEWire.seal(real, "voice-V2".getBytes(StandardCharsets.UTF_8));
        try {
            E2EEWire.open(wrong, wire);
            fail("错误会话密钥必须抛 AEADBadTagException——否则是假解密");
        } catch (AEADBadTagException expected) {
            // GCM tag 校验失败
        }
    }

    @Test
    public void V3_tamperedCipherMustFail() throws Exception {
        SecretKey ck = randKey();
        byte[] wire = E2EEWire.seal(ck, "voice-V3".getBytes(StandardCharsets.UTF_8));
        wire[wire.length - 1] ^= 0x01;
        try {
            E2EEWire.open(ck, wire);
            fail("篡改密文必须失败（GCM 完整性）");
        } catch (AEADBadTagException expected) {
        }
    }

    @Test
    public void V4_shortCipherRejectedByRealImplementation() {
        for (int len : new int[]{0, 1, 12}) {
            try {
                E2EEWire.open(randKey(), new byte[len]);
                fail("长度 " + len + " 的密文必须被真实实现拒绝");
            } catch (IllegalArgumentException expected) {
                // 长度守卫
            } catch (Exception other) {
                fail("短密文应被 IllegalArgumentException 拒绝，实际: " + other.getClass());
            }
        }
    }

    @Test
    public void V5_bytesMediaSourceRealReadAtBoundariesAndClose() {
        byte[] pcm = new byte[]{1, 2, 3, 4, 5, 6, 7};
        BytesMediaSource src = new BytesMediaSource(pcm);
        assertEquals(7L, src.size());

        byte[] out = new byte[3];
        assertEquals("首段读 3 字节", 3, src.readAt(0, out, 0, 3));
        assertArrayEquals(new byte[]{1, 2, 3}, out);
        assertEquals("跨偏移读 2 字节", 2, src.readAt(4, out, 1, 2));
        assertArrayEquals(new byte[]{1, 5, 6}, out);
        assertEquals("尾段不足时返回剩余长度", 1, src.readAt(6, out, 0, 3));
        assertEquals(7, out[0]);
        assertEquals("EOF 返回 -1", -1, src.readAt(7, out, 0, 3));
        assertEquals("size=0 返回 -1", -1, src.readAt(0, out, 0, 0));
        try {
            src.readAt(0, out, 2, 3);
            fail("buffer 区间越界必须抛异常");
        } catch (IndexOutOfBoundsException expected) {
        }
        src.close();
        assertTrue("close 后标志必须置位", src.isClosed());
        assertEquals("close 后 size=0", 0L, src.size());
        assertEquals("close 后读返回 -1", -1, src.readAt(0, out, 0, 3));
    }

    @Test
    public void V6_sendVoiceWiringEncryptsBytesAndSetsEncFile() {
        String src = readClassSource("com/mbbm/im/repository/ChatRepository.java");
        String body = methodBody(src, "public void sendVoice(");
        assertFalse("必须找到 sendVoice 方法体", body.isEmpty());
        assertTrue("必须用会话密钥封包语音字节", body.contains("E2EE.fileSealBytes(ck, plain)"));
        assertTrue("单聊 sendFile 必须带 encFile 参数", body.contains("enc, false, encFile"));
        assertTrue("群聊 sendFile 必须带 encFile 参数", body.contains("enc, true, encFile"));
        assertTrue("回执必须写回 encFile 标记", body.contains("real.encFile = encFile"));
        assertFalse("不得保留旧 8 参数明文上传路径", body.contains("\"\", enc, false)"));
        assertFalse("不得保留旧 8 参数明文上传路径", body.contains("\"\", enc, true)"));
    }

    @Test
    public void V7_receiveWiringUsesBytePlaybackForEncVoice() {
        String src = readClassSource("com/mbbm/im/adapter/MessageAdapter.java");
        String body = methodBody(src, "private void bindVoice(");
        assertFalse("必须找到 bindVoice 方法体", body.isEmpty());
        assertTrue("E2EE 语音必须走解密字节分支", body.contains("m.encFile && fileBytes != null"));
        assertTrue("解密字节必须交给内存播放器", body.contains("VoicePlayer.toggleBytes("));
        String player = readClassSource("com/mbbm/im/util/VoicePlayer.java");
        assertTrue("播放器必须实现 MediaDataSource 字节源", player.contains("new android.media.MediaDataSource()"));
        assertTrue("MediaDataSource 抽象方法名是 getSize 不是 size", player.contains("public long getSize()"));
        assertFalse("字节播放路径不得写临时文件", player.contains("toggleBytes") && player.contains("FileOutputStream"));
    }

    @Test
    public void V8_publicE2EE_delegatesToSameTestedWire() {
        String src = readClassSource("com/mbbm/im/crypto/E2EE.java");
        assertTrue("fileSealBytes 必须委托 E2EEWire.seal",
                methodBody(src, "public static byte[] fileSealBytes(").contains("E2EEWire.seal"));
        assertTrue("fileOpenBytes 必须委托 E2EEWire.open",
                methodBody(src, "public static byte[] fileOpenBytes(").contains("E2EEWire.open"));
    }

    private static String methodBody(String src, String signature) {
        int i = src.indexOf(signature);
        if (i < 0) return "";
        int b = src.indexOf('{', i);
        if (b < 0) return "";
        int depth = 0;
        for (int j = b; j < src.length(); j++) {
            char c = src.charAt(j);
            if (c == '{') depth++;
            else if (c == '}') {
                depth--;
                if (depth == 0) return src.substring(b, j + 1);
            }
        }
        return "";
    }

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
                } catch (Exception e) {
                    return "";
                }
            }
        }
        return "";
    }
}
