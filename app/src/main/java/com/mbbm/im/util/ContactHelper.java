package com.mbbm.im.util;

/** 添加联系人输入识别：4-8 位十六进制大写串视为直接 PIN，其余视为邀请码。 */
public final class ContactHelper {
    private ContactHelper() {}

    /** MBBM PIN 格式：4-8 位大写十六进制（与后端 PIN_RE=/^[A-F0-9]{4,8}$/ 一致）。 */
    public static boolean isPinFormat(String s) {
        if (s == null) return false;
        return s.matches("^[A-F0-9]{4,8}$");
    }
}
