package com.mbbm.im.util;

/**
 * v1.50.0 外观主题纯逻辑：默认深色，显式浅色；与 Web 端 localStorage.mbbm_theme 同一口径。
 *
 * 这里只放不依赖 Android runtime 的判断与 WCAG 对比度计算，便于 JVM 单测精确判据；
 * 真正调用 AppCompatDelegate 的接线放在 MBBMImApp / SettingsActivity。
 */
public final class ThemeLogic {
    public static final String DARK = "dark";
    public static final String LIGHT = "light";

    /** 与 androidx.appcompat.app.AppCompatDelegate 的同名常量保持一致（此处不引入 Android 依赖）。 */
    public static final int MODE_NIGHT_YES = 1;
    public static final int MODE_NIGHT_NO = 2;

    private ThemeLogic() {
    }

    /** 非法值一律回退深色——避免偏好被写坏后出现「半浅半深」的中间态。 */
    public static String normalize(String value) {
        return LIGHT.equals(value) ? LIGHT : DARK;
    }

    public static boolean isLight(String value) {
        return LIGHT.equals(normalize(value));
    }

    public static String next(String value) {
        return isLight(value) ? DARK : LIGHT;
    }

    public static int nightMode(String value) {
        return isLight(value) ? MODE_NIGHT_NO : MODE_NIGHT_YES;
    }

    public static String label(String value) {
        return isLight(value) ? "浅色" : "深色";
    }

    /** WCAG 2.1 相对亮度；支持 #RRGGBB 与 #AARRGGBB（忽略 alpha）。 */
    public static double luminance(String hex) {
        if (hex == null || hex.isEmpty() || hex.charAt(0) != '#') return 0.0;
        String s = hex.substring(1);
        if (s.length() == 8) s = s.substring(2);
        if (s.length() != 6) return 0.0;
        try {
            double r = channel(s.substring(0, 2));
            double g = channel(s.substring(2, 4));
            double b = channel(s.substring(4, 6));
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        } catch (NumberFormatException e) {
            return 0.0;
        }
    }

    private static double channel(String hex2) {
        double v = Integer.parseInt(hex2, 16) / 255.0;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }

    /** WCAG 对比度，取值 1.0 ~ 21.0。 */
    public static double contrastRatio(String fg, String bg) {
        double a = luminance(fg);
        double b = luminance(bg);
        double hi = Math.max(a, b);
        double lo = Math.min(a, b);
        return (hi + 0.05) / (lo + 0.05);
    }
}
