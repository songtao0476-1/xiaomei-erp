package com.mbbm.im.net;

import org.json.JSONObject;

import android.os.Handler;
import android.os.Looper;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * 实时推送客户端：消费后端 SSE 流（/api/stream）。
 *
 * 后端 worker.js 的 SSE 协议（chat.mbbm.asia）：
 *   - 连接即收到 `retry: 3000` + `event: hello` + 周期 `: ping` 心跳；
 *   - 事件经 events 表缓冲后逐条以 `event: <type>\ndata: <json>\n\n` 下发，
 *     类型含 message / receipt / delete / edit / presence / typing / react 等；
 *   - 鉴权复用 Bearer token（与 REST 一致）。
 *
 * 本客户端在后台线程逐行解析 SSE 帧，解析出的事件回抛主线程（SseListener），
 * 断线后按退避自动重连（封顶 MAX_ATTEMPTS，避免失控常驻）。替代原 4s 轮询，
 * 做到消息/回执/撤回/编辑 秒达，耗电与延迟双降（超越微信的轮询/pull 模型）。
 */
public class SseClient {
    public interface SseListener {
        /** 收到一个 SSE 事件（type 为事件名，data 为 JSON 负载）。在主线程回调。 */
        void onEvent(String type, JSONObject data);

        /** 连接状态变化（connected=true 表示流已建立）。在主线程回调。 */
        void onState(boolean connected);
    }

    private final String token;
    private final SseListener listener;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private volatile boolean running = false;
    private volatile HttpURLConnection conn;
    private Thread thread;
    private int attempts = 0;

    private static final int MAX_ATTEMPTS = 40;       // 重连次数封顶（约 40*2.5s ≈ 100s 后停止，避免失控）
    private static final long RETRY_MS = 2500;        // 重连退避

    public SseClient(String token, SseListener listener) {
        this.token = token;
        this.listener = listener;
    }

    /** 建立（或重连）SSE 流。已连接则幂等返回。 */
    public void connect() {
        if (running) return;
        if (token == null || token.isEmpty()) return;
        running = true;
        attempts = 0;
        thread = new Thread(this::loop, "sse-stream");
        thread.start();
    }

    /** 断开并停止重连。 */
    public void disconnect() {
        running = false;
        HttpURLConnection c = conn;
        conn = null;
        if (c != null) {
            try { c.disconnect(); } catch (Exception ignored) { /* 忽略 */ }
        }
        postState(false);
    }

    private void loop() {
        while (running && attempts < MAX_ATTEMPTS) {
            attempts++;
            try {
                openAndRead();
            } catch (Exception ignored) {
                // 连接异常：落到下方退避后重连
            }
            if (!running) break;
            try {
                Thread.sleep(RETRY_MS);
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
                break;
            }
        }
    }

    private void openAndRead() throws Exception {
        URL u = new URL(ApiClient.BASE + "/api/stream");
        HttpURLConnection c = (HttpURLConnection) u.openConnection();
        conn = c;
        c.setRequestMethod("GET");
        c.setConnectTimeout(15000);
        c.setReadTimeout(0); // 流常驻，靠后端 `: ping`（POLL_MS=2s）保活，不设读超时
        c.setRequestProperty("Authorization", "Bearer " + token);
        c.setRequestProperty("Accept", "text/event-stream");
        c.setRequestProperty("Cache-Control", "no-cache");
        int code = c.getResponseCode();
        if (code < 200 || code >= 300) {
            try { c.disconnect(); } catch (Exception ignored) { /* 忽略 */ }
            conn = null;
            postState(false);
            return;
        }
        postState(true);

        InputStream is = c.getInputStream();
        BufferedReader r = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
        String line;
        String eventType = "message";
        StringBuilder data = new StringBuilder();
        boolean hasData = false;
        while (running && (line = r.readLine()) != null) {
            if (line.isEmpty()) {
                // 空行：一帧结束，派发
                if (hasData) {
                    final String t = eventType;
                    final String d = data.toString();
                    postEvent(t, d);
                    eventType = "message";
                    data.setLength(0);
                    hasData = false;
                }
                continue;
            }
            if (line.startsWith(":")) continue; // 注释 / 服务端心跳（`: ping`）
            if (line.startsWith("event:")) {
                eventType = line.substring(6).trim();
            } else if (line.startsWith("data:")) {
                String v = line.substring(5);
                if (!v.isEmpty() && v.charAt(0) == ' ') v = v.substring(1);
                if (data.length() > 0) data.append('\n');
                data.append(v);
                hasData = true;
            }
            // `retry:` 等指令行忽略
        }
        try { c.disconnect(); } catch (Exception ignored) { /* 忽略 */ }
        conn = null;
        postState(false);
    }

    private void postEvent(final String type, final String data) {
        mainHandler.post(() -> {
            try {
                listener.onEvent(type, new JSONObject(data));
            } catch (Exception ignored) {
                // 非法 JSON 帧忽略
            }
        });
    }

    private void postState(final boolean connected) {
        mainHandler.post(() -> listener.onState(connected));
    }
}
