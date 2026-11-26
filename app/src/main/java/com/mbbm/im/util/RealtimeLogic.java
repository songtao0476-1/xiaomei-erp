package com.mbbm.im.util;

/**
 * v1.42.0 实时同步的纯 Java 判定：无 Android 依赖，JVM 单测直接测线上同一份实现。
 *
 * 背景：旧 SseClient 固定 2.5s 重连、40 次后永久停流；且读超时为 0，
 * 网络静默断开（无 FIN）时流会一直挂着，用户表现为「消息很久才来 / 再也不来」。
 */
public final class RealtimeLogic {
    /** 第一次重连等待：比旧固定 2.5s 更快恢复弱网闪断。 */
    public static final long RECONNECT_BASE_MS = 500L;
    /** 重连退避上限：避免长时间掉线时高频空转耗电。 */
    public static final long RECONNECT_MAX_MS = 8000L;
    /** SSE 读超时：服务端 `: ping` 约 2s 一发，15s 无字节即判静默掉线并重连。 */
    public static final int READ_TIMEOUT_MS = 15000;
    /** 突发消息的会话列表刷新合并窗口：多条消息只重排一次列表。 */
    public static final long NOTIFY_COALESCE_MS = 100L;

    private RealtimeLogic() {}

    /**
     * 第 attempt 次连续失败后的等待毫秒数（attempt 从 0 起）。
     * 500 → 1000 → 2000 → 4000 → 8000 → 8000…，夹逼在上限内。
     */
    public static long nextBackoffMs(int attempt) {
        if (attempt <= 0) return RECONNECT_BASE_MS;
        long v = RECONNECT_BASE_MS;
        for (int i = 0; i < attempt; i++) {
            if (v >= RECONNECT_MAX_MS) return RECONNECT_MAX_MS;
            v = Math.min(RECONNECT_MAX_MS, v * 2);
        }
        return v;
    }
}
