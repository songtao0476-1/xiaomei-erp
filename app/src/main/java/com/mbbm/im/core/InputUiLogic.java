package com.mbbm.im.core;

/**
 * v1.48.0 输入栏 UI 状态纯逻辑（可 JUnit 单测，不依赖 android 框架）。
 * 用于把「输入是否可发送」从 Activity 里剥离，避免空/纯空格时发送键仍高亮却无反馈。
 */
public final class InputUiLogic {
    private InputUiLogic() {
    }

    /** 文本非空且至少含一个非空白字符才允许发送。 */
    public static boolean canSend(CharSequence s) {
        if (s == null) return false;
        for (int i = 0; i < s.length(); i++) {
            if (!Character.isWhitespace(s.charAt(i))) return true;
        }
        return false;
    }
}
