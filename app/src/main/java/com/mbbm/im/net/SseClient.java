package com.mbbm.im.net;

import org.json.JSONObject;

import com.mbbm.im.util.RealtimeLogic;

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

    private final String streamUrl;
    private final String token;
    private final SseListener listener;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private volatile boolean running = false;
    private volatile HttpURLConnection conn;
    private Thread thread;
    private int attempts = 0;

    // v1.42.0：连续失败次数只在「一次成功连接」后清零。旧实现整个进程累计 40 次后永久停流，
    // 用户表现为 App 还开着但消息再也不来；改退避后单次失败序列最长约 40*8s，成功后恢复满血。
    private static final int MAX_ATTEMPTS = 40;

    /** 兼容旧调用：默认官方端点。 */
    public SseClient(String token, SseListener listener) {
        this(ApiClient.BASE, token, listener);
    }

    /** v1.44.0：SSE 回退必须跟随自定义服务器 baseUrl，不能用 token 去连官方域名。 */
    public SseClient(String base, String token, SseListener listener) {
        String b = (base == null || base.isEmpty()) ? ApiClient.BASE : base;
        while (b.endsWith("/")) b = b.substring(0, b.length() - 1);
        this.streamUrl = b + "/api/stream";
        this.token = token;
        this.listener = listener;
    }

    /** 建立（或重连）SSE 流。已连接或旧线程尚在收尾则幂等返回，防双 SSE 线程。 */
    public void connect() {
        if (running) return;
        if (thread != null && thread.isAlive()) return;
        if (token == null || token.isEmpty()) return;
        running = true;
        attempts = 0;
        thread = new Thread(this::loop, "sse-stream");
        thread.start();
    }

    /** 断开并停止重连。 */
    public void disconnect() {
        running = false;
        Thread t = thread;
        thread = null;
        if (t != null && t != Thread.currentThread()) t.interrupt();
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
                Thread.sleep(RealtimeLogic.nextBackoffMs(attempts - 1));
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
                break;
            }
        }
    }

    private void openAndRead() throws Exception {
        URL u = new URL(streamUrl);
        HttpURLConnection c = (HttpURLConnection) u.openConnection();
        conn = c;
        c.setRequestMethod("GET");
        c.setConnectTimeout(15000);
        // v1.42.0：后端约 2s 一次 `: ping`。读超时为 0 会把「静默掉线（无 FIN）」误当成长连接，
        // 消息从此不再到达；15s 无字节即抛超时，走退避重连 + 服务端 events 缓冲补推。
        c.setReadTimeout(RealtimeLogic.READ_TIMEOUT_MS);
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
        // 连上了就清零连续失败次数：否则偶发闪断累计到上限后本进程再也不重连。
        attempts = 0;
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
