package com.mbbm.im.core;

/**
 * 端侧翻译辅助（纯逻辑，可 JUnit 单测）。
 * 用于在 E2EE 会话里判断「这条消息是否需要自动翻译」——原文不替换、译文仅本地展示不存储。
 * 这是微信没有的「收到即显译文」能力。
 */
public final class TranslateHelper {
    private TranslateHelper() {
    }

    /** 是否含足够的中日韩文字，判定为「母语内容」无需翻译。 */
    public static boolean isLikelyChinese(String text) {
        if (text == null || text.isEmpty()) return false;
        int cjk = 0, total = 0;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (Character.isWhitespace(c) || Character.isISOControl(c)) continue;
            total++;
            if (c >= 0x4E00 && c <= 0x9FFF) cjk++;        // CJK 统一表意（汉字）
            else if (c >= 0x3400 && c <= 0x4DBF) cjk++;   // 扩展 A（汉字）
        }
        if (total == 0) return false;
        return (double) cjk / total >= 0.34;
    }

    /** 是否需要端侧翻译：非中文、且含真实字母（非纯数字 / 符号 / URL / emoji）。 */
    public static boolean needTranslate(String text) {
        if (text == null || text.trim().isEmpty()) return false;
        if (isLikelyChinese(text)) return false;
        String t = text.trim();
        if (t.startsWith("http://") || t.startsWith("https://")) return false;
        // 去掉数字 / 空白 / 标点后，若仍无任何字母，则不必翻译
        boolean hasLetter = false;
        for (int i = 0; i < t.length(); i++) {
            if (Character.isLetter(t.charAt(i))) { hasLetter = true; break; }
        }
        return hasLetter;
    }
}
