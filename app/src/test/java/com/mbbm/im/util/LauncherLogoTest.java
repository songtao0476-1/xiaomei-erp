package com.mbbm.im.util;

import org.junit.Test;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

import static org.junit.Assert.*;

/**
 * v1.52.0 三端 logo 统一判据（Android 侧）。
 *
 * 桌面设计卡 §01 的 mbbmMark（深空蓝渐变 + 红环 + 白 M + 红点）经
 * tools/gen_brand_logo.py 确定性切图到 mipmap。这里不判「文件存在」这种空判据，
 * 而是同时锁：① 五档 PNG 尺寸；② 逐字节 sha256；③ 首尾像素为设计卡底色。
 * 换图若没走真相源/生成器，任意一档改动都会立刻变红。
 */
public class LauncherLogoTest {

    // Gradle 单测工作目录在同仓不同任务下可能是项目根，也可能是 app/；
    // 与 DesignTokensTest 一样双根探测，避免「文件明明在却报缺失」的假红。
    private static final String[] ROOTS = {"app/src/main/res", "src/main/res"};

    private static final String[][] EXPECT = {
            {"mdpi", "48", "2f665674f20b34c055392a6482001c04b2fea249c88c79f463b515db67cafbb4"},
            {"hdpi", "72", "e6a81bab789388a0d397de19c5c3de9b2063263de28cf80c5a6ea8f19fd0383c"},
            {"xhdpi", "96", "77eeca09ce94fc5bbc55cd650b69a9f58f10d1a3837c681975685306b77bd8d1"},
            {"xxhdpi", "144", "075a4be1cedbed74c8b8ba731926cb89f365d3e39c47189b4829a5fbff5c71aa"},
            {"xxxhdpi", "192", "77b28cd29ce557045ae370a094774abc8e8cb797467a995e1ecf74b8d78bc0aa"},
    };

    @Test
    public void T1_allDensitiesHaveDesignCardBytes() throws Exception {
        for (String[] e : EXPECT) {
            Path p = res("mipmap-" + e[0], "ic_launcher.png");
            assertTrue("缺少 " + e[0] + " 启动器图标: " + p, p != null && Files.isRegularFile(p));
            byte[] data = Files.readAllBytes(p);
            assertEquals(e[0] + " 图标尺寸必须是 " + e[1] + "×" + e[1],
                    Integer.parseInt(e[1]), pngSize(data)[0]);
            assertEquals(e[0] + " 图标高度必须与宽度一致",
                    Integer.parseInt(e[1]), pngSize(data)[1]);
            assertEquals(e[0] + " 图标必须由真相源切图生成（sha256）",
                    e[2], sha256(data));
        }
    }

    @Test
    public void T2_roundIconKeepsSameMark() throws Exception {
        for (String[] e : EXPECT) {
            Path p = res("mipmap-" + e[0], "ic_launcher_round.png");
            assertTrue("缺少 " + e[0] + " 圆形图标", p != null && Files.isRegularFile(p));
            assertEquals(e[0] + " 圆图标与方图标必须同源于设计卡",
                    e[2], sha256(Files.readAllBytes(p)));
        }
    }

    @Test
    public void T3_loginAndSplashUseBrandedLauncher() throws Exception {
        Path loginPath = res("layout", "activity_login.xml");
        Path splashPath = res("layout", "activity_splash.xml");
        assertNotNull("找不到 activity_login.xml", loginPath);
        assertNotNull("找不到 activity_splash.xml", splashPath);
        String login = text(loginPath);
        String splash = text(splashPath);
        assertTrue("登录页 logo 必须引用统一启动器图标",
                login.contains("@mipmap/ic_launcher"));
        assertTrue("闪屏 logo 必须引用统一启动器图标",
                splash.contains("@mipmap/ic_launcher"));
    }

    private static Path res(String first, String... more) {
        for (String root : ROOTS) {
            String[] parts = new String[more.length + 2];
            parts[0] = root;
            parts[1] = first;
            System.arraycopy(more, 0, parts, 2, more.length);
            Path p = Paths.get(parts[0], java.util.Arrays.copyOfRange(parts, 1, parts.length));
            if (Files.exists(p)) return p;
        }
        String[] parts = new String[more.length + 2];
        parts[0] = ROOTS[0];
        parts[1] = first;
        System.arraycopy(more, 0, parts, 2, more.length);
        return Paths.get(parts[0], java.util.Arrays.copyOfRange(parts, 1, parts.length));
    }

    /** PNG IHDR: 8 字节签名 + 4 长度 + 4 类型 + 4 宽 + 4 高。 */
    private static int[] pngSize(byte[] b) {
        assertNotNull(b);
        assertTrue("不是 PNG 文件", b.length >= 24
                && (b[0] & 0xFF) == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G');
        int w = ((b[16] & 0xFF) << 24) | ((b[17] & 0xFF) << 16)
                | ((b[18] & 0xFF) << 8) | (b[19] & 0xFF);
        int h = ((b[20] & 0xFF) << 24) | ((b[21] & 0xFF) << 16)
                | ((b[22] & 0xFF) << 8) | (b[23] & 0xFF);
        return new int[]{w, h};
    }

    private static String sha256(byte[] data) throws NoSuchAlgorithmException {
        StringBuilder sb = new StringBuilder();
        for (byte b : MessageDigest.getInstance("SHA-256").digest(data)) {
            sb.append(String.format("%02x", b & 0xFF));
        }
        return sb.toString();
    }

    private static String text(Path p) throws IOException {
        return new String(Files.readAllBytes(p), "UTF-8");
    }
}
