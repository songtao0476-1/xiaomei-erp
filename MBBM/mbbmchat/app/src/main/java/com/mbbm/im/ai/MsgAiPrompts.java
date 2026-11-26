package com.mbbm.im.ai;

/**
 * v1.21.0 消息级小莓 AI：长按消息 → 翻译 / 润色 / 总结。
 * 纯 JVM 逻辑（无 Android 依赖），便于单测覆盖；ChatActivity 仅负责 UI 与网络调用。
 */
public final class MsgAiPrompts {

    private MsgAiPrompts() {}

    /** 是否含中文字符（用于翻译方向判定：中文→英文，否则→中文）。 */
    public static boolean containsCjk(String text) {
        if (text == null || text.isEmpty()) return false;
        return text.matches(".*[\\u4e00-\\u9fff].*");
    }

    /**
     * 根据模式生成发给小莓的提示词。
     * @param text 原消息文本（可为空）
     * @param mode translate / polish / summary
     */
    public static String buildPrompt(String text, String mode) {
        if (text == null) text = "";
        if ("translate".equals(mode)) {
            return containsCjk(text)
                    ? ("Please translate the following into natural, fluent English:\n" + text)
                    : ("请把以下内容翻译为简体中文：\n" + text);
        } else if ("polish".equals(mode)) {
            return "请在不改变原意的前提下，把下面这段话改写得更得体、通顺、自然，适合在即时聊天里发送"
                    + "（只输出改写后的内容，不要解释、不要加引号）：\n" + text;
        } else { // summary
            return "请用要点形式总结下面这段内容，控制在120字以内，保留关键信息：\n" + text;
        }
    }
}
