package com.mbbm.im.core;

/**
 * 半年未登录自动注销（不可逆）纯逻辑，与后端 worker.js 的 IDLE_DEREG_DAYS 同源。
 * 仅做展示判定，无 Android 依赖，便于单测。
 */
public final class IdleDereg {
    public static final int IDLE_DEREG_DAYS = 180;
    public static final int NEAR_THRESHOLD = 30;
    private static final long DAY = 86400_000L;

    /** 距自动注销剩余天数（基于最后活跃 ms 与当前 ms）。与 worker.js daysLeftFor 对齐：Math.ceil(remain/Day)。 */
    public static int daysLeft(long lastActiveMs, long nowMs) {
        long remain = IDLE_DEREG_DAYS * DAY - (nowMs - lastActiveMs);
        return Math.max(0, (int) Math.ceil((double) remain / DAY));
    }

    /** 是否临近注销（≤30天），UI 红色脉冲提醒。 */
    public static boolean isNear(int daysLeft) {
        return daysLeft >= 0 && daysLeft <= NEAR_THRESHOLD;
    }
}
