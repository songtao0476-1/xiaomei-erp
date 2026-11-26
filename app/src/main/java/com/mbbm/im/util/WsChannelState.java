package com.mbbm.im.util;

/**
 * v1.44.0 WebSocket 回调状态机（纯 Java，JVM 单测直接测线上同一份实现）。
 *
 * v1.43.0 曾把「TCP upgrade 成功（onOpen）」当成通道活过的证据，导致两类真实故障：
 *  1. 服务端只完成 upgrade 却不发 hello 就关闭 → 永远走 WS 退避，不回退 SSE；
 *  2. hello 没上报 connected → ChatRepository 的断线补拉（catchUp）从不触发。
 *
 * 本类把状态收敛为：onOpen 不改变「是否活过」；只有 hello 才算活。
 * everHelloed 为会话级粘滞量，决定「握手失败是否回退 SSE」；
 * helloReportedForCurrentSocket 为连接级量，保证每次重连只上报一次 connected，
 * 既让断线恢复能补拉，又不会对同一条连接重复补拉。
 */
public final class WsChannelState {
    private boolean everHelloed = false;
    private boolean helloReportedForCurrentSocket = false;

    public void reset() {
        everHelloed = false;
        helloReportedForCurrentSocket = false;
    }

    /** 新 socket 开始握手：重置本连接的 hello 上报标记。 */
    public void onNewSocket() {
        helloReportedForCurrentSocket = false;
    }

    /** 明确无操作：open 只代表 HTTP upgrade 成功，不代表 Durable Object 通道可用。 */
    public void onOpen() {
        // 故意不置 everHelloed；防把「只 upgrade 不发 hello」误判为运行中断线。
    }

    /**
     * 收到 hello：标记会话已活过；返回 true 表示本连接首次上报 connected。
     */
    public boolean onHello() {
        everHelloed = true;
        if (helloReportedForCurrentSocket) return false;
        helloReportedForCurrentSocket = true;
        return true;
    }

    /** 连接关闭时是否应回退 SSE（仅当本会话从未收到过 hello）。 */
    public boolean shouldFallbackOnClose() {
        return WsTransportLogic.shouldFallbackToSse(everHelloed);
    }

    public boolean everHelloed() {
        return everHelloed;
    }
}
