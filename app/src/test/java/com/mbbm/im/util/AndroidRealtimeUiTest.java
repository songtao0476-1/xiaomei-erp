package com.mbbm.im.util;

import org.junit.Test;

import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;

/**
 * v1.42.0 安卓端接线判据：
 *   R3~R4 静态断言「逻辑真的接上」——单看纯函数绿不算绿；
 *   R5~R6 品牌色/对比度/字号直接读线上资源，防改版本不改界面。
 */
public class AndroidRealtimeUiTest {

    @Test
    public void R3_sseClientUsesSharedBackoffAndSilentDropDetection() {
        String sse = readSource("com/mbbm/im/net/SseClient.java");
        assertTrue("SSE 退避必须委托同一份实现", sse.contains("RealtimeLogic.nextBackoffMs(attempts - 1)"));
        assertTrue("SSE 读超时不能为 0（静默掉线检测）",
                sse.contains("c.setReadTimeout(RealtimeLogic.READ_TIMEOUT_MS)"));
        assertFalse("旧固定退避常量必须删除", sse.contains("RETRY_MS"));
        assertTrue("成功连接必须清零连续失败次数，否则整进程会永久停流",
                sse.contains("attempts = 0;"));
    }

    @Test
    public void R4_incomingMessageLeavesMainThreadAndCoalescesRefresh() {
        String repo = readSource("com/mbbm/im/repository/ChatRepository.java");
        String onEvent = methodBody(repo, "private void dispatchRealtimeEvent(String event, JSONObject data)");
        assertTrue("WS/SSE 必须共用同一事件分发（改名后判据仍定位到方法体，防「类里出现过即算接上」）",
                !onEvent.isEmpty());
        assertTrue("消息处理必须离开主线程（E2EE 解密 + SQLite 不能压 UI）",
                onEvent.contains("realtimeIncoming.execute(() -> handleIncoming(data))"));

        String incoming = methodBody(repo, "private void handleIncoming(JSONObject o)");
        assertTrue("气泡回调必须回主线程", incoming.contains("client.runOnUi(() -> uiListener.onNewMessage(m))"));
        assertTrue("突发消息必须合并会话列表刷新", incoming.contains("notifyListenersSoon()"));

        String soon = methodBody(repo, "private void notifyListenersSoon()");
        assertTrue("合并窗口必须取线上同一份常量", soon.contains("RealtimeLogic.NOTIFY_COALESCE_MS"));
    }

    @Test
    public void R5_brandTokensMatchDesignCardAndTextIsReadable() {
        String colors = readResource("values/colors.xml");
        assertEquals("品牌主色必须与桌面设计卡一致", "#C8102E", color(colors, "accent_red"));
        assertEquals("#E6304A", color(colors, "accent_red_light"));
        assertEquals("#A00D23", color(colors, "accent_red_dark"));
        assertEquals("#EDEFF2", color(colors, "text_primary"));
        assertTrue("次级文字在卡片上的对比度不足：" + color(colors, "text_dim"),
                contrast(color(colors, "text_dim"), color(colors, "bg_card")) >= 4.5);
        assertTrue("时间戳等弱文字在底色上的对比度不足：" + color(colors, "text_faint"),
                contrast(color(colors, "text_faint"), color(colors, "bg_dark")) >= 4.5);
    }

    @Test
    public void R6_layoutTypographyIsReadable() {
        String msg = readResource("layout/item_message.xml");
        assertTrue("气泡行距应上调到 3dp", msg.contains("android:lineSpacingExtra=\"3dp\""));
        assertTrue("消息时间应不小于 12sp", attrOfTagContaining(msg, "tv_time", "android:textSize").equals("12sp"));
        String conv = readResource("layout/item_conversation.xml");
        assertTrue("会话时间应不小于 12sp", attrOfTagContaining(conv, "tv_time", "android:textSize").equals("12sp"));
        assertTrue("未读角标应不小于 12sp", attrOfTagContaining(conv, "tv_unread", "android:textSize").equals("12sp"));
    }

    @Test
    public void R7_wsPrimaryWithSseFallbackSharesOneDispatcher() {
        String repo = readSource("com/mbbm/im/repository/ChatRepository.java");
        // 启动顺序：WS 优先，无 pin/握手失败才回退 SSE
        String start = methodBody(repo, "public void startRealtime()");
        assertTrue("实时流必须优先建 WS 客户端", start.contains("new com.mbbm.im.net.WsClient("));
        assertTrue("WS 地址须跟随 MbbmClient 的 baseUrl（自定义端点也正确）",
                start.contains("client.getBaseUrl()"));
        assertTrue("WS 握手失败必须回退 SSE（须定位到 onFallback 方法体，不能只认出现过）",
                methodBody(repo, "@Override public void onFallback()")
                        .contains("startSse(tk);"));
        assertTrue("无 pin 须直接走 SSE（无法拼 WS URL）", start.contains("startSse(tk)"));
        // 两通道共用一份事件分发与状态处理，不能各写一套导致行为漂移
        String sse = methodBody(repo, "private void startSse(String tk)");
        assertTrue("SSE 的 onEvent 必须委托共用分发", sse.contains("dispatchRealtimeEvent(event, data)"));
        assertTrue("SSE 的 onState 必须委托共用状态处理", sse.contains("onRealtimeState(connected)"));

        String ws = readSource("com/mbbm/im/net/WsClient.java");
        assertTrue("WS 必须复用帧解析纯逻辑", ws.contains("WsTransportLogic.parseFrame(msg)"));
        assertTrue("只有 hello 才算通道真活并清零失败计数",
                methodBody(ws, "public void onMessage(String msg)")
                        .contains("if (\"hello\".equals(f.type)) failures = 0;"));
        assertTrue("握手从未 open 必须回退 SSE，运行中断线留在 WS 退避",
                ws.contains("WsTransportLogic.shouldFallbackToSse(everOpened)"));
        assertTrue("退避须用同一份实现", ws.contains("RealtimeLogic.nextBackoffMs(failures)"));
        assertTrue("须有看门狗防 close 卡死永不重连", ws.contains("!c.isOpen()) onDown()"));
    }

    private static String color(String xml, String name) {
        String key = "<color name=\"" + name + "\">";
        int i = xml.indexOf(key);
        if (i < 0) return "";
        int s = i + key.length();
        int e = xml.indexOf('<', s);
        return e < 0 ? "" : xml.substring(s, e).trim();
    }

    /** 取含指定 id 的标签内某个属性值（标签内的属性可能跨行）。 */
    private static String attrOfTagContaining(String xml, String id, String attr) {
        int i = xml.indexOf("android:id=\"@+id/" + id + "\"");
        if (i < 0) return "";
        int s = xml.lastIndexOf('<', i);
        int e = xml.indexOf('>', i);
        if (s < 0 || e < 0) return "";
        String tag = xml.substring(s, e);
        int a = tag.indexOf(attr + "=\"");
        if (a < 0) return "";
        a += attr.length() + 2;
        int b = tag.indexOf('"', a);
        return b < 0 ? "" : tag.substring(a, b);
    }

    private static double lum(String hex) {
        if (hex == null || hex.length() != 7 || hex.charAt(0) != '#') return 0;
        double[] ch = new double[3];
        for (int i = 0; i < 3; i++) {
            int raw = Integer.parseInt(hex.substring(1 + i * 2, 3 + i * 2), 16);
            double v = raw / 255.0;
            ch[i] = v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        }
        return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    }

    private static double contrast(String fg, String bg) {
        double a = lum(fg), b = lum(bg);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    }

    private static String methodBody(String src, String signature) {
        int i = src.indexOf(signature);
        if (i < 0) return "";
        int b = src.indexOf('{', i);
        if (b < 0) return "";
        int depth = 0;
        for (int j = b; j < src.length(); j++) {
            char c = src.charAt(j);
            if (c == '{') depth++;
            else if (c == '}') {
                depth--;
                if (depth == 0) return src.substring(b, j + 1);
            }
        }
        return "";
    }

    private static String readSource(String rel) {
        return read("src/main/java/" + rel, "app/src/main/java/" + rel);
    }

    private static String readResource(String rel) {
        return read("src/main/res/" + rel, "app/src/main/res/" + rel);
    }

    private static String read(String... rels) {
        for (String r : rels) {
            java.io.File f = new java.io.File(r);
            if (f.exists()) {
                try {
                    return new String(java.nio.file.Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
                } catch (Exception ignored) {
                    return "";
                }
            }
        }
        return "";
    }
}
