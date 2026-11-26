package com.mbbm.im.util;

import org.junit.Test;

import static org.junit.Assert.*;

/**
 * v1.44.0 WS 回调状态机判据：直接测线上同一份实现，覆盖 v1.43.0 静态断言漏掉的时序语义。
 */
public class WsChannelStateTest {

    @Test
    public void S1_openAloneIsNotAlive() {
        WsChannelState s = new WsChannelState();
        s.onNewSocket();
        s.onOpen();
        assertTrue("HTTP upgrade 成功但没 hello，关闭时必须回退 SSE", s.shouldFallbackOnClose());
        assertFalse("onOpen 不得把 everHelloed 置位", s.everHelloed());
    }

    @Test
    public void S2_helloReportsConnectedOncePerSocket() {
        WsChannelState s = new WsChannelState();
        s.onNewSocket();
        assertTrue("首条 hello 必须上报 connected（触发 catchUp）", s.onHello());
        assertFalse("同一连接重复 hello 不得重复补拉", s.onHello());
        assertTrue("收到 hello 后关闭应走运行中断线退避", !s.shouldFallbackOnClose());
    }

    @Test
    public void S3_reconnectHelloReportsConnectedAgain() {
        WsChannelState s = new WsChannelState();
        s.onNewSocket();
        assertTrue(s.onHello());
        s.onNewSocket(); // 重连了新 socket
        assertTrue("重连后再次收到 hello 必须重新上报 connected，否则断线消息不会被补拉", s.onHello());
    }

    @Test
    public void S4_resetClearsSessionMemoryForNewAccount() {
        WsChannelState s = new WsChannelState();
        s.onNewSocket();
        s.onHello();
        s.reset();
        assertTrue("换号后必须清空「曾经活过」记忆", s.shouldFallbackOnClose());
    }
}
