package com.mbbm.im.util;

/**
 * v1.43.0 WebSocket 实时通道的纯 Java 判定：无 Android/org.json 依赖，JVM 单测直接测线上同一份实现。
 *
 * 背景：安卓此前只用 SSE（/api/stream，后端 events 表轮询 ≈ POLL_MS）；Web 端已用
 * WS（/api/ws，Durable Object 毫秒级直推）并保留 SSE 回退。本类把 WS 通道的三个纯逻辑
 * 抽出，使「帧解析 / URL 构造 / 回退判定」可在 JVM 上确定性验证，不依赖真机网络。
 */
public final class WsTransportLogic {

    /** 一帧已解析的事件（与 SSE 同帧协议：event: ...\ndata: ...）。 */
    public static final class Frame {
        public final String type;
        public final String data;
        public Frame(String type, String data) { this.type = type; this.data = data; }
    }

    private WsTransportLogic() {}

    /**
     * 解析一帧文本，返回 null 表示无有效事件（心跳/非法帧/retry 指令）。
     * 容错：CRLF、data 前导空格、多 data 行按 \n 拼接、data 缺省视为 "null"。
     */
    public static Frame parseFrame(String text) {
        if (text == null) return null;
        String type = null;
        StringBuilder data = new StringBuilder();
        boolean hasData = false;
        String[] lines = text.split("\\r?\\n");
        for (String line : lines) {
            if (line.startsWith("event:")) {
                String v = line.substring(6).trim();
                if (!v.isEmpty()) type = v;
            } else if (line.startsWith("data:")) {
                String v = line.substring(5);
                if (!v.isEmpty() && v.charAt(0) == ' ') v = v.substring(1);
                if (data.length() > 0) data.append('\n');
                data.append(v);
                hasData = true;
            }
            // ': ping'、'retry:'、空行一律忽略
        }
        if (type == null) return null;
        return new Frame(type, hasData ? data.toString() : "null");
    }

    /**
     * 构造 WS URL：把 https 基址换 ws，附加经 URL 编码的 pin/token 查询参数。
     * 与 Web 端 StreamClient 的 `asWs(absUrl('/api/ws?' + q))` 语义一致。
     */
    public static String wsUrl(String base, String pin, String token) {
        String scheme = base.startsWith("https://") ? "wss://" : "ws://";
        String host = base.replaceFirst("^https?://", "");
        while (host.endsWith("/")) host = host.substring(0, host.length() - 1);
        return scheme + host + "/api/ws?pin=" + pct(pin) + "&token=" + pct(token);
    }

    /**
     * 握手失败（本会话从未收到 hello）即回退 SSE；运行中断线则留在 WS 走退避重连。
     * v1.44.0：判据从 everOpened 收紧为 everHelloed——HTTP upgrade 成功但服务端不发 hello，
     * 不是一条可用通道，不能把后续关闭误判为「运行中断线」而无限 WS 重连。
     */
    public static boolean shouldFallbackToSse(boolean everHelloed) {
        return !everHelloed;
    }

    /** URL 编码：非 ASCII 必须按 UTF-8 逐字节转义，不能把 char 值直接当码点写 %XX。 */
    private static String pct(String s) {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder();
        for (byte b : s.getBytes(java.nio.charset.StandardCharsets.UTF_8)) {
            int v = b & 0xFF;
            if ((v >= 'a' && v <= 'z') || (v >= 'A' && v <= 'Z') || (v >= '0' && v <= '9')
                    || v == '-' || v == '_' || v == '.' || v == '~') {
                sb.append((char) v);
            } else {
                sb.append('%').append(String.format("%02X", v));
            }
        }
        return sb.toString();
    }
}
