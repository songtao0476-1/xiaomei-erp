package com.mbbm.im.net;

import android.os.Handler;
import android.os.Looper;

import com.mbbm.im.util.RealtimeLogic;
import com.mbbm.im.util.WsChannelState;
import com.mbbm.im.util.WsTransportLogic;

import org.java_websocket.client.WebSocketClient;
import org.java_websocket.handshake.ServerHandshake;
import org.json.JSONObject;

import java.net.URI;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * v1.44.0 WebSocket 实时通道（Durable Object 毫秒级直推，优先于 SSE）。
 *
 * 协议与 SSE 完全相同（后端 hub.send 发 `event: <type>\ndata: <json>\n\n`），
 * 因此上层事件分发可与 SseClient 共用一份，仅传输层不同。
 *
 * 关键语义（对齐 Web 端 StreamClient 已验证行为）：
 *  - 握手从未收到 hello 即判定传输不可用 → 回调 onFallback()，由上层切 SSE；
 *  - 只有收到服务端 `hello` 才把 failures 清零、上报 connected、才算「通道真的活」；
 *    每次重连都会重新上报一次 connected，让上层能补拉断线期间的消息；
 *  - 运行中断线走 RealtimeLogic 退避重连；
 *  - 看门狗每 2s 查 isOpen()：半开连接（close 握手卡住）时主动 closeConnection + 清槽，
 *    否则重连任务会被 `ws == null` 守卫永久挡住；
 *  - 收到任何事件（含 hello）都回调 onEvent，由上层统一分发。
 */
public class WsClient {
    public interface WsListener {
        void onEvent(String type, JSONObject data);   // 主线程
        void onState(boolean connected);              // 主线程
        void onFallback();                            // 主线程：WS 不可用，请上层切 SSE
    }

    private final String url;
    private final WsListener listener;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final WsChannelState channelState = new WsChannelState();
    private final AtomicInteger failures = new AtomicInteger(0);

    private ScheduledExecutorService watchdog = Executors.newSingleThreadScheduledExecutor();
    private volatile boolean running = false;
    private volatile WebSocketClient ws;

    public WsClient(String base, String pin, String token, WsListener listener) {
        this.url = WsTransportLogic.wsUrl(base, pin, token);
        this.listener = listener;
    }

    /** 供单测/日志核对实际连接 URL（不打印 token 全文）。 */
    public String getUrl() { return url; }

    public void connect() {
        if (running) return;
        if (watchdog.isShutdown()) watchdog = Executors.newSingleThreadScheduledExecutor();
        running = true;
        failures.set(0);
        channelState.reset();
        openOnce();
        watchdog.scheduleWithFixedDelay(this::check, 2000, 2000, TimeUnit.MILLISECONDS);
    }

    public void disconnect() {
        running = false;
        WebSocketClient c = ws;
        ws = null;
        if (c != null) { try { c.closeBlocking(); } catch (Exception ignored) {} }
        try { watchdog.shutdownNow(); } catch (Exception ignored) {}
        postState(false);
    }

    private void openOnce() {
        try {
            final WebSocketClient[] holder = new WebSocketClient[1];
            holder[0] = new WebSocketClient(new URI(url)) {
                @Override
                public void onOpen(ServerHandshake h) {
                    // v1.44.0：upgrade 成功不等于通道可用，状态机里明确 no-op。
                    channelState.onOpen();
                }

                @Override
                public void onMessage(String msg) {
                    WsTransportLogic.Frame f = WsTransportLogic.parseFrame(msg);
                    if (f == null) return;
                    if ("hello".equals(f.type)) {
                        failures.set(0);
                        // v1.44.0：hello 必须上报 connected，否则断线重连后 catchUp 永不触发。
                        if (channelState.onHello()) postState(true);
                    }
                    postEvent(f.type, f.data);
                }

                @Override
                public void onClose(int code, String reason, boolean remote) {
                    // 看门狗已强制收尾的旧 socket 可能迟到 onClose：只认当前槽位，防重复退避。
                    if (ws != holder[0]) return;
                    ws = null;
                    onDown();
                }

                @Override
                public void onError(Exception ex) {
                    // 由 onClose 统一处理退避，避免重复触发
                }
            };
            channelState.onNewSocket();
            ws = holder[0];
            ws.connect();
        } catch (Exception e) {
            // URI 非法等：按「从未 hello」处理，回退 SSE
            running = false;
            postFallback();
        }
    }

    private void onDown() {
        if (!running) return;
        postState(false);
        if (channelState.shouldFallbackOnClose()) {
            running = false;
            postFallback();
            return;
        }
        // 运行中断线：退避重连
        final long delay = RealtimeLogic.nextBackoffMs(failures.get());
        failures.set(Math.min(failures.get() + 1, 20));
        watchdog.schedule(() -> { if (running && ws == null) openOnce(); },
                delay, TimeUnit.MILLISECONDS);
    }

    /** 看门狗：close 握手卡住时 isOpen() 已 false 但 onClose 未到 → 主动收尾并重连。 */
    private void check() {
        if (!running) return;
        WebSocketClient c = ws;
        if (c != null && !c.isOpen()) {
            try { c.closeConnection(1006, "watchdog stale socket"); } catch (Exception ignored) { /* 忽略 */ }
            if (ws == c) ws = null;
            onDown();
        }
    }

    private void postEvent(final String type, final String data) {
        mainHandler.post(() -> {
            try { listener.onEvent(type, new JSONObject(data)); }
            catch (Exception ignored) { /* 非法 JSON 帧忽略 */ }
        });
    }

    private void postState(final boolean connected) {
        mainHandler.post(() -> listener.onState(connected));
    }

    private void postFallback() {
        mainHandler.post(() -> {
            try { listener.onFallback(); } catch (Exception ignored) {}
        });
    }
}
