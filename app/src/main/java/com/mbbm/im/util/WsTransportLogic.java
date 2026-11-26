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
     * 握手失败（从未 open）即回退 SSE；运行中断线则留在 WS 走退避重连。
     * 与 Web 端 `onclose` 里 `if (!everOpen) openSse()` 同语义——避免把「误连/握手失败」
     * 误判为运行中断线而在两条通道间反复抖动。
     */
    public static boolean shouldFallbackToSse(boolean everOpened) {
        return !everOpened;
    }

    /** 最小 URL 编码（pin 为 HEX、token 为十六进制/字母数字，实际无需转义；仍按规范处理保留字符）。 */
    private static String pct(String s) {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
                    || c == '-' || c == '_' || c == '.' || c == '~') {
                sb.append(c);
            } else {
                sb.append('%').append(String.format("%02X", (int) c));
            }
        }
        return sb.toString();
    }
}
