package com.mbbm.im.util;

import org.junit.Test;

import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;

/**
 * v1.41.0 聊天端体验判据：
 *   U1~U3 直接调用线上纯 Java 实现（文件名消毒 / 多图下标 / E2EE 逐页判定）
 *   U4~U5 静态接线断言（防「逻辑写对了但没接上」）
 */
public class UxImprovementTest {

    @Test
    public void U1_safeFileNameSanitizesAndFallsBack() {
        assertEquals("file", UxLogic.safeFileName(null));
        assertEquals("file", UxLogic.safeFileName(""));
        assertEquals("file", UxLogic.safeFileName("   "));
        assertEquals("报告_最终版.pdf", UxLogic.safeFileName("报告/最终版.pdf"));
        assertEquals("a_b_c_d", UxLogic.safeFileName("a/b\\c:d"));
        assertEquals("报告 最终版.pdf", UxLogic.safeFileName(" 报告 最终版.pdf "));
        assertEquals("a_b", UxLogic.safeFileName("a*b"));
        assertEquals("a_b", UxLogic.safeFileName("a?b"));
        assertEquals("a_b", UxLogic.safeFileName("a\"b"));
        assertEquals("a_b", UxLogic.safeFileName("a<b"));
        assertEquals("a_b", UxLogic.safeFileName("a>b"));
        assertEquals("a_b", UxLogic.safeFileName("a|b"));
    }

    @Test
    public void U2_clampIndexHandlesEdges() {
        assertEquals(0, UxLogic.clampIndex(-5, 3));
        assertEquals(0, UxLogic.clampIndex(0, 3));
        assertEquals(2, UxLogic.clampIndex(99, 3));
        assertEquals(1, UxLogic.clampIndex(1, 3));
        assertEquals(0, UxLogic.clampIndex(7, 0));
        assertEquals(0, UxLogic.clampIndex(7, -2));
    }

    @Test
    public void U3_encIdAtPerPageAndSingleFallback() {
        String[] ids = {"m1", "", "m3"};
        assertEquals("m1", UxLogic.encIdAt(ids, 0, "single"));
        assertEquals("普通图必须返回空串而不是回退单图", "", UxLogic.encIdAt(ids, 1, "single"));
        assertEquals("m3", UxLogic.encIdAt(ids, 2, "single"));
        assertEquals("越界不回退单图（防串图）", "", UxLogic.encIdAt(ids, 9, "single"));
        assertEquals("短数组越界返回空", "", UxLogic.encIdAt(new String[]{"x"}, 3, "single"));
        assertEquals("空数组返回空", "", UxLogic.encIdAt(new String[0], 0, "single"));
        assertEquals("无多图数组才用单图 id", "single", UxLogic.encIdAt(null, 0, "single"));
        assertEquals("无单图 id 返回空串", "", UxLogic.encIdAt(null, 0, null));
    }

    @Test
    public void U4_uiWiringIsConnected() {
        String adapter = readClassSource("com/mbbm/im/adapter/MessageAdapter.java");
        assertTrue("Adapter 必须暴露文件打开监听", adapter.contains("setFileOpenListener"));
        assertTrue("一般文件气泡必须回调打开", adapter.contains("fileOpen.onFileOpen(m)"));
        assertTrue("VH 复用必须清掉旧文件点击", adapter.contains("vh.bubble.setOnClickListener(null)"));
        assertTrue("E2EE 语音点击必须有解密中反馈", adapter.contains("vh.btnVoicePlay.setText(\"…\")"));
        assertTrue("E2EE 语音失败必须有可见提示", adapter.contains("\"语音解密失败"));

        String act = readClassSource("com/mbbm/im/activity/ChatActivity.java");
        assertTrue("Activity 必须接上文件打开监听", act.contains("adapter.setFileOpenListener(this::openFile)"));
        assertTrue("API29+ 必须写入系统下载目录", act.contains("MediaStore.Downloads.EXTERNAL_CONTENT_URI"));
        assertTrue("低版本必须用 FileProvider 分享", act.contains("FileProvider.getUriForFile"));

        String viewer = readClassSource("com/mbbm/im/activity/ImageViewerActivity.java");
        assertTrue("看图器必须支持 E2EE 多图数组", viewer.contains("EXTRA_ENC_MSG_IDS"));
        // 必须限定在 saveCurrent 方法体内——load() 里也有同名字串，「出现过」会假绿。
        assertTrue("E2EE 图片保存必须走解密字节",
                methodBody(viewer, "private void saveCurrent()").contains("repo.openFileBytesById(encId)"));

        String repo = readClassSource("com/mbbm/im/repository/ChatRepository.java");
        assertTrue("打开文件时必须还原加密文件名",
                methodBody(repo, "public String openFileName(").contains("E2EE.aesDecrypt(ck, raw)"));
    }

    @Test
    public void U5_usesSharedPureLogic_notDuplicated() {
        String act = readClassSource("com/mbbm/im/activity/ChatActivity.java");
        assertTrue("文件名消毒必须委托同一份实现", act.contains("UxLogic.safeFileName(raw)"));
        assertTrue("多图下标必须委托同一份实现", act.contains("UxLogic.clampIndex(index, encIds.length)"));
        String viewer = readClassSource("com/mbbm/im/activity/ImageViewerActivity.java");
        assertTrue("E2EE 逐页判定必须委托同一份实现",
                viewer.contains("UxLogic.encIdAt(encIds, index, encMsgId)"));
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
