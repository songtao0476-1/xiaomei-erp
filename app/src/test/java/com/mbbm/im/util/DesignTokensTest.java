package com.mbbm.im.util;

import org.junit.Test;

import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;

/**
 * v1.49.0 设计令牌体系判据。
 *
 * 设计水准提升不是「加几个 color 名字」就算数——必须证明：
 *   T1 令牌值与桌面设计卡 @mbbm-tokens 逐项一致（单一真源，改色三处同步）；
 *   T2 字号 / 圆角 / 间距阶梯完整且值正确；
 *   T3 核心页面的语义色（错误红 / 链接蓝 / 在线绿 / 边框 / 表面）走令牌而非硬编码；
 *   T4 已收敛的硬编码在核心页面确实清零（防回流）。
 * 每条都定位到具体文件与属性，避免「类里出现过即算接上」的假绿。
 */
public class DesignTokensTest {

    private static final String RES = "app/src/main/res/";

    @Test
    public void T1_semanticColorsMatchDesignCard() {
        String c = read("values/colors.xml");
        // 品牌三色沿用 v1.42 既有断言，这里复核新增语义色逐值对齐设计卡
        assertEquals("surface", "#16191E", color(c, "surface"));
        assertEquals("surface-2", "#15181D", color(c, "surface_2"));
        assertEquals("elevated", "#23272D", color(c, "elevated"));
        assertEquals("border", "#3A4048", color(c, "border"));
        assertEquals("border-soft", "#24282E", color(c, "border_soft"));
        assertEquals("muted", "#8C939C", color(c, "muted"));
        assertEquals("on-primary", "#FFFFFF", color(c, "on_primary"));
        assertEquals("success", "#3A9C61", color(c, "success"));
        assertEquals("warn", "#B07C1E", color(c, "warn"));
        assertEquals("danger", "#E6304A", color(c, "danger"));
        assertEquals("icon-tint", "#C9CED6", color(c, "icon_tint"));
        assertEquals("primary-strong", "#A00D23", color(c, "primary_strong"));
        assertFalse("link 令牌须存在（正文链接色）", color(c, "link").isEmpty());
    }

    @Test
    public void T2_sizeLadderComplete() {
        String d = read("values/dimens.xml");
        String[] fs = {"11sp", "12sp", "13sp", "15sp", "18sp", "22sp", "30sp"};
        String[] fsNames = {"fs_xs", "fs_sm", "fs_md", "fs_lg", "fs_xl", "fs_2xl", "fs_3xl"};
        for (int i = 0; i < fs.length; i++) {
            assertEquals("字号阶梯 " + fsNames[i], fs[i], dimen(d, fsNames[i]));
        }
        String[] r = {"8dp", "12dp", "16dp", "22dp"};
        String[] rNames = {"r_sm", "r_md", "r_lg", "r_xl"};
        for (int i = 0; i < r.length; i++) {
            assertEquals("圆角阶梯 " + rNames[i], r[i], dimen(d, rNames[i]));
        }
        String[] sp = {"4dp", "8dp", "12dp", "16dp", "24dp", "32dp"};
        String[] spNames = {"sp_1", "sp_2", "sp_3", "sp_4", "sp_5", "sp_6"};
        for (int i = 0; i < sp.length; i++) {
            assertEquals("间距阶梯 " + spNames[i], sp[i], dimen(d, spNames[i]));
        }
    }

    @Test
    public void T3_coreScreensUseSemanticTokens() {
        // 错误红 → danger
        assertTrue("@我 标记须走 danger", tag(read("layout/item_message.xml"), "tv_atme")
                .contains("@color/danger"));
        assertTrue("多选删除须走 danger", tag(read("layout/activity_chat.xml"), "btn_sel_delete")
                .contains("@color/danger"));
        assertTrue("朋友圈删除须走 danger", read("layout/item_moment.xml").contains("@color/danger"));
        // 链接蓝 → link
        assertTrue("气泡链接色须走 link", tag(read("layout/item_message.xml"), "tv_bubble")
                .contains("android:textColorLink=\"@color/link\""));
        // 在线绿 → success
        assertTrue("会话在线点须走 success", tag(read("layout/item_conversation.xml"), "dot_online")
                .contains("@color/success"));
        assertTrue("联系人在线点须走 success", tag(read("layout/item_contact.xml"), "dot_online")
                .contains("@color/success"));
        // 边框 / 表面 → 令牌
        assertTrue("输入框默认边框须走 border_soft",
                read("drawable/bg_edittext.xml").contains("@color/border_soft"));
        assertTrue("chip 表面须走 elevated", read("drawable/bg_chip.xml").contains("@color/elevated"));
        assertTrue("chip 边框须走 border", read("drawable/bg_chip.xml").contains("@color/border"));
        assertTrue("chip 圆角须走阶梯 r_md",
                read("drawable/bg_chip.xml").contains("@dimen/r_md"));
    }

    @Test
    public void T4_noLegacyHardcodesInCoreScreens() {
        String[] files = {
                "layout/item_message.xml", "layout/activity_chat.xml", "layout/item_moment.xml",
                "layout/activity_moments.xml", "layout/fragment_moments.xml",
                "layout/activity_channel.xml", "layout/item_channel.xml",
                "layout/activity_compose_moment.xml", "layout/item_conversation.xml",
                "layout/item_contact.xml",
                "drawable/bg_edittext.xml", "drawable/bg_date_pill.xml", "drawable/bg_chip.xml",
                "drawable/bg_drawer_item.xml", "drawable/bg_sel_on.xml",
        };
        String[] legacy = {
                "#E53935", "#FF6B6B", "#4FA3FF", "#39D353", "#2A2D34", "#33373F", "#23262E",
        };
        for (String f : files) {
            String text = read(f);
            assertFalse("核心页面 " + f + " 缺文件（判据空跑）", text.isEmpty());
            for (String hex : legacy) {
                assertFalse("核心页面 " + f + " 仍有硬编码 " + hex + "，未收敛到语义令牌",
                        text.contains(hex));
            }
        }
    }

    private static String tagOf(String xml, String id) {
        String key = "@+id/" + id;
        int i = xml.indexOf(key);
        if (i < 0) return "";
        int slash = xml.indexOf("/>", i);
        int gt = xml.indexOf('>', i);
        int j = (slash >= 0 && (gt < 0 || slash < gt)) ? slash : gt;
        return j < 0 ? "" : xml.substring(i, j + 1);
    }

    private static String tag(String xml, String id) {
        return tagOf(xml, id);
    }

    private static String color(String xml, String name) {
        return attr(xml, "color", name);
    }

    private static String dimen(String xml, String name) {
        return attr(xml, "dimen", name);
    }

    private static String attr(String xml, String type, String name) {
        String key = "<" + type + " name=\"" + name + "\">";
        int i = xml.indexOf(key);
        if (i < 0) return "";
        int e = xml.indexOf("</" + type + ">", i);
        return e < 0 ? "" : xml.substring(i + key.length(), e).trim();
    }

    private static String read(String rel) {
        String[] roots = {"app/src/main/res/", "src/main/res/"};
        for (String root : roots) {
            java.io.File f = new java.io.File(root + rel);
            if (f.isFile()) {
                try {
                    return new String(java.nio.file.Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
                } catch (Exception ignored) {
                    return "";
                }
            }
        }
        return "";
    }
}
