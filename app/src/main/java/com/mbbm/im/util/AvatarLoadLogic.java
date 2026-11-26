package com.mbbm.im.util;

/**
 * v1.45.0 头像异步回写判据（纯 Java，可 JVM 单测）。
 *
 * RecyclerView 复用同一个 ImageView 时，旧 PIN 的网络响应可能晚于新 PIN 到达。
 * 回写前必须比对「发起请求的 PIN」与「View 当前期望的 PIN」，否则会出现 A 的头像闪到 B 的行上。
 */
public final class AvatarLoadLogic {

    private AvatarLoadLogic() {
    }

    /** 写进 ImageView keyed tag 的值，避免占用 ImageLoader 的 tag_image_url。 */
    public static String tagFor(String pin) {
        return pin == null ? "" : "avatar:" + pin;
    }

    /** 异步结果是否允许回写到当前 View。 */
    public static boolean shouldApply(String requestPin, Object currentTag) {
        if (requestPin == null || requestPin.isEmpty() || currentTag == null) return false;
        return tagFor(requestPin).equals(currentTag);
    }
}
