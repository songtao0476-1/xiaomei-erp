package com.xiaomei.erp;

import android.app.Activity;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Color;

/**
 * 小莓ERP · 双主题设计系统
 *
 * 主题 id 与网页端 erp.mbbm.asia 完全一致（auto/dark/ocean/sunrise/forest/graphite/indigo/rose/contrast），
 * 通过 /api/me/prefs 做账号级同步 —— 手机与网页换肤自动一致，这是同类产品普遍缺失的能力。
 *
 * 体系划分：
 *   深色 Pro 系  → dark(暗夜红黑) / forest(翠绿自然) / graphite(石墨灰) / indigo(靛蓝夜) / contrast(高对比)
 *   浅色商务系  → ocean(商务蓝白) / sunrise(暖橙暖白) / rose(樱花粉白)
 *   auto        → 跟随系统深浅自动落位
 *
 * 调色板顺序（19 项）：
 *   0 bg  1 top  2 panel  3 panel2  4 panel3  5 line  6 line2
 *   7 accent  8 accentHi  9 accentDeep  10 txt  11 sub  12 dim
 *   13 green  14 amber  15 blue  16 ok  17 warn  18 danger
 */
public final class XTheme {

    public static final String[] IDS = {
        "auto", "dark", "ocean", "sunrise", "forest", "graphite", "indigo", "rose", "contrast"
    };
    /** 选择器显示名（含 emoji 前缀） */
    public static final String[] NAMES = {
        "跟随系统", "暗夜红黑 Pro", "商务蓝白", "暖橙暖白", "翠绿自然", "石墨灰", "靛蓝夜", "樱花粉白", "高对比"
    };
    /** 体系标签 */
    public static final String[] KINDS = {
        "自动", "深色", "浅色", "浅色", "深色", "深色", "深色", "浅色", "高对比"
    };

    private static final int[][] PAL = {
        null, // auto 运行时落位
        // dark —— 暗夜红黑 Pro：更深邃的底、更清晰的层次
        {0xFF07080B, 0xFF0B0D12, 0xFF12151C, 0xFF191D26, 0xFF212632, 0xFF232935, 0xFF323A4A,
         0xFFE53935, 0xFFFF5C55, 0xFF8E0016, 0xFFEEF1F7, 0xFF9BA3B4, 0xFF6A7284,
         0xFF34D399, 0xFFFBBF24, 0xFF60A5FA, 0xFF22C55E, 0xFFF59E0B, 0xFFEF4444},
        // ocean —— 商务蓝白
        {0xFFF5F7FB, 0xFFFFFFFF, 0xFFFFFFFF, 0xFFF7F9FC, 0xFFEEF2F8, 0xFFE5EAF2, 0xFFD2DAE6,
         0xFF2563EB, 0xFF3B82F6, 0xFF1D4ED8, 0xFF0F172A, 0xFF475569, 0xFF94A3B8,
         0xFF10B981, 0xFFF59E0B, 0xFF3B82F6, 0xFF16A34A, 0xFFD97706, 0xFFDC2626},
        // sunrise —— 暖橙暖白
        {0xFFFFF8F1, 0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFBF6, 0xFFFDF1E3, 0xFFF6E4CE, 0xFFEBD3B7,
         0xFFF97316, 0xFFFB923C, 0xFFC2410C, 0xFF1F1B16, 0xFF6B5D4F, 0xFFA89684,
         0xFF10B981, 0xFFEAB308, 0xFF3B82F6, 0xFF16A34A, 0xFFD97706, 0xFFDC2626},
        // forest —— 翠绿自然
        {0xFF0C1310, 0xFF101A15, 0xFF16241D, 0xFF1C2E24, 0xFF24382C, 0xFF26382E, 0xFF354B3D,
         0xFF22C55E, 0xFF4ADE80, 0xFF15803D, 0xFFE9F5EE, 0xFFA2BCA9, 0xFF7A9182,
         0xFF22C55E, 0xFFEAB308, 0xFF60A5FA, 0xFF22C55E, 0xFFEAB308, 0xFFEF4444},
        // graphite —— 石墨灰
        {0xFF0E1013, 0xFF131619, 0xFF191D22, 0xFF20252B, 0xFF282E35, 0xFF2C323A, 0xFF3A424B,
         0xFF3B7BE0, 0xFF5C93EA, 0xFF2557A8, 0xFFE7EAEF, 0xFF98A1AC, 0xFF6C757F,
         0xFF34D399, 0xFFFBBF24, 0xFF60A5FA, 0xFF22C55E, 0xFFF59E0B, 0xFFEF4444},
        // indigo —— 靛蓝夜
        {0xFF090D1B, 0xFF0F152D, 0xFF151C35, 0xFF1C2442, 0xFF242E52, 0xFF28325A, 0xFF364068,
         0xFF6366F1, 0xFF818CF8, 0xFF4338CA, 0xFFE9EBF7, 0xFFA3A9CB, 0xFF757B9D,
         0xFF34D399, 0xFFFBBF24, 0xFF60A5FA, 0xFF22C55E, 0xFFF59E0B, 0xFFF87171},
        // rose —— 樱花粉白
        {0xFFFFF5F8, 0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFF8FA, 0xFFFCE9EF, 0xFFF7DCE4, 0xFFEFC4D1,
         0xFFE11D48, 0xFFF43F5E, 0xFF9F1239, 0xFF2A1219, 0xFF6B4453, 0xFFA98A95,
         0xFF10B981, 0xFFF59E0B, 0xFF3B82F6, 0xFF16A34A, 0xFFD97706, 0xFFDC2626},
        // contrast —— 高对比无障碍
        {0xFFFFFFFF, 0xFF000000, 0xFFFFFFFF, 0xFFF2F2F2, 0xFFE6E6E6, 0xFF000000, 0xFF000000,
         0xFFB3001B, 0xFFD4001F, 0xFF7A0012, 0xFF000000, 0xFF1A1A1A, 0xFF4A4A4A,
         0xFF006100, 0xFF7A4B00, 0xFF0033A0, 0xFF006100, 0xFF7A4B00, 0xFFB3001B},
    };

    /** 当前生效主题 id（可能是 auto） */
    public String id = "auto";
    /** 实际落位后的调色板 id（auto 会解析成 dark / ocean） */
    public String effective = "dark";

    public int BG, TOP, PANEL, PANEL2, PANEL3, LINE, LINE2;
    public int ACC, ACC_HI, ACC_DEEP;
    public int TXT, SUB, DIM;
    public int GREEN, AMBER, BLUE, OK, WARN, DANGER;
    /** 是否浅色体系（决定状态栏图标、阴影强度、遮罩色） */
    public boolean light;

    /** 语义别名，让页面代码读起来更直白 */
    public int CARD, CARD2, ELEV, DIV, OVERLAY, RIPPLE, SCRIM;
    /** 主色渐变（KPI 大卡背景） */
    public int GRAD_FROM, GRAD_TO;
    /** 收入/支出、涨/跌（中国习惯：涨=红，跌=绿） */
    public int UP, DOWN;

    private XTheme() { }

    public static XTheme of(Context ctx, String wanted) {
        XTheme t = new XTheme();
        t.resolve(ctx, wanted);
        return t;
    }

    /** 归一化主题 id：非法值回落到 auto */
    public static String norm(String wanted) {
        if (wanted == null) return "auto";
        for (String s : IDS) if (s.equals(wanted)) return s;
        return "auto";
    }

    public static boolean isDarkId(Context ctx, String id) {
        String n = norm(id);
        if ("auto".equals(n)) return isSystemDark(ctx);
        int i = index(n);
        int[] p = PAL[i < 1 ? 1 : i];
        return luminance(p[0]) <= 140;
    }

    private static boolean isSystemDark(Context ctx) {
        int mask = ctx.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mask == Configuration.UI_MODE_NIGHT_YES;
    }

    private static int index(String id) {
        for (int i = 0; i < IDS.length; i++) if (IDS[i].equals(id)) return i;
        return 0;
    }

    private static double luminance(int c) {
        return 0.299 * Color.red(c) + 0.587 * Color.green(c) + 0.114 * Color.blue(c);
    }

    private void resolve(Context ctx, String wanted) {
        id = norm(wanted);
        String eff = id;
        if ("auto".equals(eff)) eff = isSystemDark(ctx) ? "dark" : "ocean";
        effective = eff;
        int k = index(eff);
        if (k < 1) k = 1;
        int[] p = PAL[k];

        BG = p[0]; TOP = p[1]; PANEL = p[2]; PANEL2 = p[3]; PANEL3 = p[4]; LINE = p[5]; LINE2 = p[6];
        ACC = p[7]; ACC_HI = p[8]; ACC_DEEP = p[9];
        TXT = p[10]; SUB = p[11]; DIM = p[12];
        GREEN = p[13]; AMBER = p[14]; BLUE = p[15]; OK = p[16]; WARN = p[17]; DANGER = p[18];

        light = luminance(BG) > 140;

        CARD = light ? PANEL : PANEL;
        CARD2 = light ? PANEL2 : PANEL2;
        // 深色下"抬升"= 更亮一档；浅色下靠边框而非阴影
        ELEV = light ? PANEL3 : PANEL3;
        DIV = light ? LINE : LINE;
        OVERLAY = light ? 0x14000000 : 0x33FFFFFF;
        RIPPLE = light ? 0x1F000000 : 0x33FFFFFF;
        SCRIM = light ? 0x66000000 : 0x99000000;

        // 渐变只用品牌强调色两档，保证任何主题下都协调
        GRAD_FROM = ACC;
        GRAD_TO = mix(ACC, ACC_DEEP, 0.72f);

        UP = ACC;
        DOWN = GREEN;
    }

    /** 主题显示名（含 id，便于调试与无障碍朗读） */
    public String label() { return NAMES[index(id)]; }
    public String kindLabel() {
        String k = KINDS[index(id)];
        return "auto".equals(id) ? ("跟随系统 · 当前" + (light ? "浅色" : "深色")) : k;
    }
    /** 供 UI 显示的副标题：当前实际落位的主题 */
    public String subtitle() {
        if (!"auto".equals(id)) return kindLabel();
        return "跟随系统 · 当前使用「" + NAMES[index(effective)] + "」";
    }

    // ==================== 颜色运算工具 ====================

    /** 线性混合 a→b，t∈[0,1] */
    public static int mix(int a, int b, float t) {
        if (t < 0) t = 0; if (t > 1) t = 1;
        int ar = Color.red(a), ag = Color.green(a), ab = Color.blue(a), aa = Color.alpha(a);
        int br = Color.red(b), bg = Color.green(b), bb = Color.blue(b), ba = Color.alpha(b);
        return Color.argb(
            Math.round(aa + (ba - aa) * t),
            Math.round(ar + (br - ar) * t),
            Math.round(ag + (bg - ag) * t),
            Math.round(ab + (bb - ab) * t));
    }

    /** 带透明度的颜色 */
    public static int alpha(int c, float a) {
        return Color.argb(Math.round(a * 255), Color.red(c), Color.green(c), Color.blue(c));
    }

    /** 主题相关的半透明强调色（用于 chip 底色、标签底、选中态） */
    public int accSoft() { return alpha(ACC, light ? 0.10f : 0.16f); }
    public int okSoft() { return alpha(OK, light ? 0.12f : 0.18f); }
    public int warnSoft() { return alpha(WARN, light ? 0.14f : 0.20f); }
    public int dangerSoft() { return alpha(DANGER, light ? 0.12f : 0.18f); }
    public int blueSoft() { return alpha(BLUE, light ? 0.12f : 0.18f); }
    /** 分隔线（比 line 更淡） */
    public int hairline() { return alpha(LINE2, light ? 0.7f : 0.85f); }
    /** 卡片阴影色 */
    public int shadow() { return light ? 0x1A0F172A : 0x66000000; }

    /**
     * 主题预览色卡：返回 {底色, 主色}，用于换肤面板里直观展示每个主题的观感。
     * 不需要构建完整主题实例，直接读原始调色板。
     */
    public static int[] swatchOf(String id, android.content.Context ctx) {
        String n = norm(id);
        int i = index(n);
        if ("auto".equals(n)) i = isSystemDark(ctx) ? index("dark") : index("ocean");
        if (i < 1) i = 1;
        return new int[]{PAL[i][0], PAL[i][7]};
    }

    /** 该主题是否为深色体系（供换肤面板标注） */
    public static boolean isDarkTheme(String id) {
        int i = index(norm(id));
        if (i < 1) return true;
        return luminance(PAL[i][0]) <= 140;
    }

    /** 把主题应用到 Activity 窗口（状态栏/导航栏/状态栏图标明暗） */
    public void applyChrome(Activity act) {
        try {
            act.getWindow().setStatusBarColor(TOP);
            act.getWindow().setNavigationBarColor(BG);
            if (android.os.Build.VERSION.SDK_INT >= 23) {
                android.view.View dv = act.getWindow().getDecorView();
                int f = dv.getSystemUiVisibility();
                f = light ? (f | android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR)
                          : (f & ~android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
                if (android.os.Build.VERSION.SDK_INT >= 26) {
                    f = light ? (f | android.view.View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR)
                              : (f & ~android.view.View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
                }
                dv.setSystemUiVisibility(f);
            }
        } catch (Exception ignore) { }
    }
}
