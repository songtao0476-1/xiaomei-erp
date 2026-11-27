package com.mbbm.im.util;

import org.junit.Test;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.Assert.*;

/**
 * v1.50.0 浅色主题判据。
 *
 * 深色真源 values/colors.xml 保持原样，浅色只走 values-notnight 覆盖层；
 * 因此这里既要证明浅色值对齐设计卡，也要证明深色真源没被误改。
 * 每条断言都定位到具体文件/属性，避免「类里出现过 setDefaultNightMode 就算接上」的假绿。
 */
public class LightThemeTest {

    private static final String RES = "app/src/main/res/";
    private static final Pattern COLOR = Pattern.compile("<color name=\"([^\"]+)\">([^<]+)</color>");
    private static final Pattern BOOL = Pattern.compile("<bool name=\"([^\"]+)\">([^<]+)</bool>");

    @Test
    public void T1_lightTokensMatchDesignCard() {
        String c = read("values-notnight/colors.xml");
        assertFalse("浅色覆盖层缺文件（判据空跑）", c.isEmpty());
        assertEquals("浅色 bg_black", "#E8EAED", color(c, "bg_black"));
        assertEquals("浅色 bg_dark", "#F3F4F6", color(c, "bg_dark"));
        assertEquals("浅色 bg_card", "#FFFFFF", color(c, "bg_card"));
        assertEquals("浅色 accent_red", "#B00D24", color(c, "accent_red"));
        assertEquals("浅色 accent_red_light", "#C8102E", color(c, "accent_red_light"));
        assertEquals("浅色 accent_red_dark", "#8E0A1D", color(c, "accent_red_dark"));
        assertEquals("浅色 text_primary", "#14171A", color(c, "text_primary"));
        assertEquals("浅色 text_dim", "#4C525A", color(c, "text_dim"));
        assertEquals("浅色 text_faint", "#5C636B", color(c, "text_faint"));
        assertEquals("浅色 surface", "#FFFFFF", color(c, "surface"));
        assertEquals("浅色 surface_2", "#DDE0E4", color(c, "surface_2"));
        assertEquals("浅色 elevated", "#D6DAE0", color(c, "elevated"));
        assertEquals("浅色 border", "#D2D6DB", color(c, "border"));
        assertEquals("浅色 border_soft", "#E3E6E9", color(c, "border_soft"));
        assertEquals("浅色 muted", "#5C636B", color(c, "muted"));
        assertEquals("浅色 on_primary", "#FFFFFF", color(c, "on_primary"));
        assertEquals("浅色 success", "#2A7448", color(c, "success"));
        assertEquals("浅色 warn", "#85600F", color(c, "warn"));
        assertEquals("浅色 danger", "#B00D24", color(c, "danger"));
        assertEquals("浅色 link", "#0B57D0", color(c, "link"));
        assertEquals("浅色 icon_tint", "#3A4048", color(c, "icon_tint"));
        assertEquals("浅色 primary_strong", "#8E0A1D", color(c, "primary_strong"));
    }

    @Test
    public void T2_coverageCompleteAndDarkSourceUntouched() {
        String dark = read("values/colors.xml");
        String light = read("values-notnight/colors.xml");
        Set<String> darkNames = names(dark, COLOR);
        Set<String> lightNames = names(light, COLOR);
        assertFalse("深色真源缺文件（判据空跑）", darkNames.isEmpty());
        for (String n : darkNames) {
            assertTrue("浅色覆盖层缺令牌 " + n + "（会留深色块）", lightNames.contains(n));
        }
        assertEquals("桌面图标不随主题变色", "#0A0B0E", color(dark, "ic_launcher_background"));
        assertEquals("桌面图标不随主题变色", "#0A0B0E", color(light, "ic_launcher_background"));
        // 深色真源是既有 235 单测的断言基础，不能被浅色改动带着跑偏
        assertEquals("深色真源被污染", "#C8102E", color(dark, "accent_red"));
        assertEquals("深色真源被污染", "#EDEFF2", color(dark, "text_primary"));
        assertEquals("深色真源被污染", "#16191E", color(dark, "surface"));
        assertEquals("深色真源被污染", "#C9CED6", color(dark, "icon_tint"));
    }

    @Test
    public void T3_bothThemesMeetContrast() {
        String d = read("values/colors.xml");
        String l = read("values-notnight/colors.xml");
        assertTrue("浅色正文对比度不足 4.5",
                ThemeLogic.contrastRatio(color(l, "text_primary"), color(l, "bg_black")) >= 4.5);
        assertTrue("浅色次级文字对比度不足 4.5",
                ThemeLogic.contrastRatio(color(l, "text_dim"), color(l, "bg_card")) >= 4.5);
        assertTrue("浅色弱文字对比度不足 4.5",
                ThemeLogic.contrastRatio(color(l, "text_faint"), color(l, "surface")) >= 4.5);
        assertTrue("浅色品牌按钮文字对比度不足 4.5",
                ThemeLogic.contrastRatio(color(l, "on_primary"), color(l, "accent_red")) >= 4.5);
        assertTrue("浅色图标对比度不足 3.0",
                ThemeLogic.contrastRatio(color(l, "icon_tint"), color(l, "surface")) >= 3.0);
        assertTrue("深色正文对比度不足 4.5",
                ThemeLogic.contrastRatio(color(d, "text_primary"), color(d, "bg_black")) >= 4.5);
        assertTrue("深色图标对比度不足 3.0",
                ThemeLogic.contrastRatio(color(d, "icon_tint"), color(d, "surface")) >= 3.0);
    }

    @Test
    public void T4_statusBarFollowsTheme() {
        assertEquals("深色状态栏标志", "false", bool(read("values/bools.xml"), "light_status_bar"));
        assertEquals("浅色状态栏标志", "true", bool(read("values-notnight/bools.xml"), "light_status_bar"));
        String themes = read("values/themes.xml");
        assertTrue("主题须引用状态栏 bool 令牌", themes.contains("android:windowLightStatusBar\">@bool/light_status_bar"));
        assertFalse("状态栏标志不得写死 false", themes.contains("android:windowLightStatusBar\">false"));
    }

    @Test
    public void T5_themeLogicIsPureAndDeterministic() {
        assertEquals("非法主题回退深色", ThemeLogic.DARK, ThemeLogic.normalize(null));
        assertEquals("非法主题回退深色", ThemeLogic.DARK, ThemeLogic.normalize(""));
        assertEquals("非法主题回退深色", ThemeLogic.DARK, ThemeLogic.normalize("weird"));
        assertEquals("浅色主题识别", ThemeLogic.LIGHT, ThemeLogic.normalize("light"));
        assertEquals("主题切换 dark→light", ThemeLogic.LIGHT, ThemeLogic.next(ThemeLogic.DARK));
        assertEquals("主题切换 light→dark", ThemeLogic.DARK, ThemeLogic.next(ThemeLogic.LIGHT));
        assertEquals("深色 nightMode", 1, ThemeLogic.nightMode(ThemeLogic.DARK));
        assertEquals("浅色 nightMode", 2, ThemeLogic.nightMode(ThemeLogic.LIGHT));
        assertEquals("深色标签", "深色", ThemeLogic.label(ThemeLogic.DARK));
        assertEquals("浅色标签", "浅色", ThemeLogic.label(ThemeLogic.LIGHT));
        assertEquals("WCAG 黑白对比度", 21.0, ThemeLogic.contrastRatio("#000000", "#FFFFFF"), 0.01);
    }

    @Test
    public void T6_themeIsWiredAtRuntime() {
        String app = readJava("com/mbbm/im/MBBMImApp.java");
        assertTrue("MBBMImApp 接线 setDefaultNightMode", app.contains("AppCompatDelegate.setDefaultNightMode"));
        assertTrue("MBBMImApp 接线 nightMode", app.contains("ThemeLogic.nightMode"));
        assertTrue("MBBMImApp 读取主题偏好", app.contains("Pref.K_THEME"));

        String settings = readJava("com/mbbm/im/activity/SettingsActivity.java");
        assertTrue("设置页主题切换入口", settings.contains("ThemeLogic.next"));
        assertTrue("设置页即时生效", settings.contains("recreate()"));
        assertTrue("设置页持久化主题偏好", settings.contains("Pref.K_THEME"));

        String pref = readJava("com/mbbm/im/util/Pref.java");
        assertTrue("主题偏好键存在", pref.contains("K_THEME = \"mbbm_theme\""));
    }

    @Test
    public void T7_noLightTextOnDarkSurfacesOrWhiteIconsOnLight() {
        File dir = new File("src/main/res/drawable");
        if (!dir.isDirectory()) dir = new File(RES + "drawable");
        File[] icons = dir.listFiles((d, n) -> n.startsWith("ic_") && n.endsWith(".xml"));
        assertNotNull("图标目录不可读（判据空跑）", icons);
        int checked = 0;
        for (File f : icons) {
            String t = text(f);
            if (!t.contains("#E8E8E8") && !t.contains("@color/icon_tint")) continue;
            checked++;
            assertFalse("图标仍有浅底白线 " + f.getName(), t.contains("#E8E8E8"));
            assertTrue("图标须走主题令牌 " + f.getName(), t.contains("@color/icon_tint"));
        }
        assertTrue("图标判据样本不足（判据空跑）", checked >= 13);

        String[] javaFiles = {
                "com/mbbm/im/activity/SettingsActivity.java",
                "com/mbbm/im/activity/LoginActivity.java",
                "com/mbbm/im/activity/ChannelActivity.java",
                "com/mbbm/im/activity/ChatActivity.java",
                "com/mbbm/im/adapter/ConversationAdapter.java",
                "com/mbbm/im/adapter/MessageAdapter.java",
        };
        String[] lightInks = {"0xFFE8E8E8", "0xFFE8EAED", "0xFF9AA0AE", "0xFF9AA0A6", "0xFFB0B3BC"};
        for (String rel : javaFiles) {
            String t = readJava(rel);
            assertFalse("动态色判据文件缺失 " + rel, t.isEmpty());
            // 气泡本体刻意跨主题保持深底/红底配浅字，只有气泡内文字允许浅色墨
            String[] lines = t.split("\n");
            for (String line : lines) {
                if (rel.endsWith("MessageAdapter.java") && line.contains("vh.bubble.setTextColor")) continue;
                for (String ink : lightInks) {
                    assertFalse("浅底白字残留 " + rel + " " + ink, line.contains(ink));
                }
            }
        }
        assertTrue("引用块底色须主题化", read("drawable/bg_quote.xml").contains("@color/quote_bg"));
        assertTrue("日期药丸底色须主题化", read("drawable/bg_date_pill.xml").contains("@color/date_pill_bg"));
        assertTrue("发送禁用态须主题化", read("drawable/bg_send.xml").contains("@color/send_disabled"));
    }

    private static Set<String> names(String xml, Pattern p) {
        Set<String> out = new HashSet<String>();
        Matcher m = p.matcher(xml);
        while (m.find()) out.add(m.group(1));
        return out;
    }

    private static String bool(String xml, String name) {
        Matcher m = BOOL.matcher(xml);
        while (m.find()) if (m.group(1).equals(name)) return m.group(2).trim();
        return "";
    }

    private static String color(String xml, String name) {
        Matcher m = COLOR.matcher(xml);
        while (m.find()) if (m.group(1).equals(name)) return m.group(2).trim();
        return "";
    }

    private static String readJava(String rel) {
        File f = new File("src/main/java/" + rel);
        return f.isFile() ? text(f) : read("app/src/main/java/" + rel);
    }

    private static String text(File f) {
        try {
            return new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "";
        }
    }

    private static String read(String rel) {
        String[] roots = {"app/src/main/res/", "src/main/res/", ""};
        for (String root : roots) {
            File f = new File(root + rel);
            if (f.isFile()) return text(f);
        }
        return "";
    }
}
