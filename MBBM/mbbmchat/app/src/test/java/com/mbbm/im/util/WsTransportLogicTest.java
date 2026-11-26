package com.mbbm.im.util;

import org.junit.Test;

import static org.junit.Assert.*;

/**
 * v1.43.0 WS 通道判据：直接测线上同一份纯 Java 解析/URL/回退逻辑（不依赖真机网络）。
 */
public class WsTransportLogicTest {

    @Test
    public void W1_parseFrameHandlesSseFrameProtocol() {
        WsTransportLogic.Frame f = WsTransportLogic.parseFrame(
                "event: message\ndata: {\"id\":\"m1\",\"text\":\"hi\"}\n\n");
        assertNotNull("DO 帧必须能解析（与 SSE 同协议）", f);
        assertEquals("message", f.type);
        assertEquals("{\"id\":\"m1\",\"text\":\"hi\"}", f.data);
    }

    @Test
    public void W2_parseFrameHandlesHelloAndMultiDataAndCrLf() {
        WsTransportLogic.Frame hello = WsTransportLogic.parseFrame(
                "event: hello\r\ndata: {\"pin\":\"ABCD1234\",\"transport\":\"ws\"}\r\n\r\n");
        assertNotNull(hello);
        assertEquals("hello", hello.type);
        assertEquals("{\"pin\":\"ABCD1234\",\"transport\":\"ws\"}", hello.data);

        WsTransportLogic.Frame multi = WsTransportLogic.parseFrame(
                "event: typing\ndata: line1\ndata: line2\n");
        assertNotNull(multi);
        assertEquals("typing", multi.type);
        assertEquals("多 data 行须按 \\n 拼接", "line1\nline2", multi.data);
    }

    @Test
    public void W3_parseFrameRejectsNoise() {
        assertNull("心跳注释帧无事件名，应忽略", WsTransportLogic.parseFrame(": ping\n\n"));
        assertNull("retry 指令帧应忽略", WsTransportLogic.parseFrame("retry: 3000\n\n"));
        assertNull("空帧应忽略", WsTransportLogic.parseFrame(""));
        assertNull("null 输入应忽略", WsTransportLogic.parseFrame(null));
        WsTransportLogic.Frame noData = WsTransportLogic.parseFrame("event: hello\n");
        assertNotNull(noData);
        assertEquals("data 缺省须给合法 JSON，避免 new JSONObject 解析异常", "null", noData.data);
    }

    @Test
    public void W4_wsUrlUsesWssAndEncodesAuthParams() {
        String url = WsTransportLogic.wsUrl("https://chat.mbbm.asia", "ABCD1234", "tok+en/=x");
        assertTrue("https 基址必须换成 wss", url.startsWith("wss://chat.mbbm.asia/api/ws?"));
        assertTrue("必须带 pin 查询参数", url.contains("pin=ABCD1234"));
        assertTrue("token 保留字符须 URL 编码（+→%2B /→%2F =→%3D）",
                url.contains("token=tok%2Ben%2F%3Dx"));
        String http = WsTransportLogic.wsUrl("http://10.0.0.5:8787", "P", "T");
        assertTrue("http 基址换 ws（本地联调用）", http.startsWith("ws://10.0.0.5:8787/api/ws?"));
    }

    @Test
    public void W5_fallbackOnlyWhenNeverHelloed() {
        assertTrue("本会话从未收到 hello 必须回退 SSE（含只 upgrade 不发 hello）",
                WsTransportLogic.shouldFallbackToSse(false));
        assertFalse("收到 hello 后的运行中断线应留在 WS 走退避重连，不误切 SSE",
                WsTransportLogic.shouldFallbackToSse(true));
    }

    @Test
    public void W6_wsUrlPercentEncodesNonAsciiAsUtf8() {
        String url = WsTransportLogic.wsUrl("https://chat.mbbm.asia", "中", "T");
        assertTrue("非 ASCII 必须按 UTF-8 逐字节转义，不能把 char 值直接写 %XX：" + url,
                url.contains("pin=%E4%B8%AD"));
    }
}
