package com.mbbm.im.call;

import android.content.Context;

import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.net.ApiClient;
import com.mbbm.im.util.Pref;

import org.json.JSONArray;
import org.json.JSONObject;
import org.webrtc.PeerConnection;

import java.util.ArrayList;
import java.util.List;

/**
 * 通话相关配置：SFU 信令地址 + ICE（STUN/TURN）服务器。
 * 与 Web 端（MBBM-Chat-CF/public/app.js 的 SFU_WS_URL / ICE_SERVERS）保持一致。
 *
 * 红线：只增不改 —— 不修改既有协议，仅在客户端按需注入配置。
 */
public final class CallConfig {

    private CallConfig() {}

    /** SFU WebSocket 信令地址（可在设置里用 sfu_url 覆盖，默认走 Cloudflare 隧道）。 */
    public static String getSfuUrl(Context c) {
        String v = Pref.get(c, "sfu_url", "");
        return v.isEmpty() ? "wss://sfu.mbbm.asia" : v;
    }

    /** 组装 ICE 服务器列表：公共 STUN + 可选自建 TURN（turn_cfg 由设置注入）+ MBBM 自带 TURN 兜底。 */
    public static List<PeerConnection.IceServer> getIceServers(Context c) {
        List<PeerConnection.IceServer> list = new ArrayList<>();
        list.add(PeerConnection.IceServer.builder("stun:stun.l.google.com:19302").createIceServer());
        // Cloudflare TURN（全球 anycast 中继，优先于住宅兜底；通话发起时已后台预热）
        List<PeerConnection.IceServer> cf = peekCfTurn();
        if (cf != null) list.addAll(cf);
        String t = Pref.get(c, "turn_cfg", "");
        if (!t.isEmpty()) {
            try {
                JSONObject o = new JSONObject(t);
                JSONArray urls = o.optJSONArray("urls");
                String user = o.optString("username", "");
                String cred = o.optString("credential", "");
                if (urls != null) {
                    for (int i = 0; i < urls.length(); i++) {
                        PeerConnection.IceServer.Builder b =
                                PeerConnection.IceServer.builder(urls.getString(i));
                        if (!user.isEmpty()) b.setUsername(user);
                        if (!cred.isEmpty()) b.setPassword(cred);
                        list.add(b.createIceServer());
                    }
                }
            } catch (Exception ignored) {
            }
        }
        // MBBM 自带 TURN 兜底（局域网 IPv4 + 公网 IPv6；对称 NAT / 严格防火墙场景自动启用）
        addTurn(list, "turn:192.168.0.110:3478?transport=udp");
        addTurn(list, "turn:[240e:318:1701:e300:3996:bef4:4924:3e08]:3478?transport=udp");
        addTurn(list, "turns:[240e:318:1701:e300:3996:bef4:4924:3e08]:5349?transport=tcp");
        return list;
    }

    // ---- Cloudflare TURN 短期凭证缓存（后端 /api/turn 下发，密钥服务端持有）----
    private static volatile List<PeerConnection.IceServer> sCfTurn = null;
    private static volatile long sCfTurnExpire = 0;
    private static final long CF_TURN_TTL_MS = 12L * 3600 * 1000; // 凭证最长 24h，缓存 12h 足够

    /** 同步读取已缓存的 Cloudflare TURN（未预热/过期返回 null，调用方自动降级）。 */
    private static List<PeerConnection.IceServer> peekCfTurn() {
        if (sCfTurn != null && System.currentTimeMillis() < sCfTurnExpire) return sCfTurn;
        return null;
    }

    /** 后台刷新 Cloudflare TURN 短期凭证：从后端 /api/turn 拉取并写入缓存。失败静默降级。 */
    public static void refreshCfTurn(Context c) {
        new Thread(() -> {
            try {
                String token = MbbmClient.get().getToken();
                if (token == null || token.isEmpty()) return;
                List<PeerConnection.IceServer> servers = ApiClient.getTurnServers(token);
                if (servers != null && !servers.isEmpty()) {
                    sCfTurn = servers;
                    sCfTurnExpire = System.currentTimeMillis() + CF_TURN_TTL_MS;
                }
            } catch (Exception ignored) {
            }
        }).start();
    }

    private static final String TURN_USER = "mbbm";
    private static final String TURN_CRED = "0ce09b57db43d7f07a3978c2db648935ffc59f530cea6275d61c91129f98f374";
    private static void addTurn(List<PeerConnection.IceServer> list, String url) {
        list.add(PeerConnection.IceServer.builder(url)
                .setUsername(TURN_USER).setPassword(TURN_CRED).createIceServer());
    }
}
