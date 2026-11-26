package com.mbbm.im.util;

import org.junit.Test;

import static org.junit.Assert.*;

/**
 * v1.42.0 实时同步响应判据：直接调线上同一份纯 Java 实现。
 */
public class RealtimeLogicTest {

    @Test
    public void R1_backoffStartsAt500msAndCapsAt8s() {
        assertEquals("闪断后第一次应比旧固定 2.5s 更快", 500L, RealtimeLogic.nextBackoffMs(0));
        assertEquals(1000L, RealtimeLogic.nextBackoffMs(1));
        assertEquals(2000L, RealtimeLogic.nextBackoffMs(2));
        assertEquals(4000L, RealtimeLogic.nextBackoffMs(3));
        assertEquals(8000L, RealtimeLogic.nextBackoffMs(4));
        assertEquals("退避必须夹逼在上限，不能无限增长", 8000L, RealtimeLogic.nextBackoffMs(9));
        assertEquals("attempt<=0 也走基础值", 500L, RealtimeLogic.nextBackoffMs(-3));
    }

    @Test
    public void R2_timeoutsAreSaneForAlwaysOnStream() {
        assertTrue("读超时不能为 0，否则静默掉线永远不重连", RealtimeLogic.READ_TIMEOUT_MS > 0);
        assertTrue("后端约 2s 一次 ping，15s 足够判静默掉线",
                RealtimeLogic.READ_TIMEOUT_MS >= 5000 && RealtimeLogic.READ_TIMEOUT_MS <= 15000);
        assertEquals(8000L, RealtimeLogic.RECONNECT_MAX_MS);
        assertTrue("会话列表合并窗口要大于 0 且不能长到感觉不到刷新",
                RealtimeLogic.NOTIFY_COALESCE_MS > 0 && RealtimeLogic.NOTIFY_COALESCE_MS <= 200);
    }
}
