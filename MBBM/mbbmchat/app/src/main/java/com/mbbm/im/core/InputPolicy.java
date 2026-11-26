package com.mbbm.im.core;

/**
 * 回车发送策略（纯逻辑，可 JUnit 单测）。
 * 使用字面量常量避免依赖 android 框架类，便于在 JVM 单元测试中验证：
 *   IME_ACTION_SEND = 2, IME_ACTION_DONE = 6, IME_NULL = 0, KEYCODE_ENTER = 66
 */
public final class InputPolicy {
    public static final int IME_ACTION_SEND = 2;
    public static final int IME_ACTION_DONE = 6;
    public static final int IME_NULL = 0;
    public static final int KEYCODE_ENTER = 66;

    private InputPolicy() {
    }

    /** 是否应触发发送：软键盘回车按键或 actionSend/actionDone 动作。 */
    public static boolean isSendAction(int imeAction, int keyCode) {
        if (imeAction == IME_ACTION_SEND) return true;
        if (imeAction == IME_ACTION_DONE) return true;
        if (keyCode == KEYCODE_ENTER) return true;
        return false;
    }
}
