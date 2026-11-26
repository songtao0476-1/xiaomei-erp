package com.mbbm.im.api;

import android.content.Context;
import android.os.Build;

import com.mbbm.im.util.DeviceUtil;
import com.mbbm.im.util.Pref;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Random;
import java.util.UUID;

/**
 * MIS 客户端：还原黑莓 BIS 的「设备经运营商网关联网」语义。
 *
 * <p>MBBM-OS 内核里的 mis_svc(pid=29) 是 BIS 网关，监听 UDP 9000，接收四类操作：
 *   'R' 注册/心跳  'P' 联网代理  'U' 推送  'F' 联邦锚点
 * 本类封装安卓端经 UDP 向 MIS 网关注册本机 + 周期心跳 + 出网代理请求。
 *
 * <p>包格式（与内核 net_svc 的 MIS_UDP_PORT 分发严格对齐）：
 *   byte[0]      = op ('R'/'P'/'U'/'F')
 *   byte[1..]    = payload
 *   payload 末 3 字节 = PIN(小端, 与内核 MIS_AUTH_PIN 一致, 鉴权防未授权接入)
 *   注册 payload = name(16) + type(1) + uuid(8) + ip(4, 内核强制覆盖为真实源 IP)
 *
 * <p>纯 Java，无二进制资源，与 MBBM 红黑主题/网络层共存。
 */
public class MisClient {
    // ---- 协议常量（与内核 mis_svc / net_svc 对齐）----
    public static final int MIS_PORT = 9000;
    public static final int DEV_ANDROID = 1;
    public static final int DEV_MAC = 2;
    public static final int DEV_QNAP = 3;
    public static final int DEV_KERNEL_VM = 0;

    private static final byte OP_REG = 'R';   // 注册/心跳
    private static final byte OP_PROXY = 'P'; // 联网代理
    private static final byte OP_PUSH = 'U';  // 推送
    private static final byte OP_FED = 'F';   // 联邦锚点

    // ---- 云端 MIS（v1.37.0）：与网页端同契约，经 Cloudflare 出网，独立鉴权体系 ----
    /** 云端 MIS 服务基址（与 net.ApiClient.BASE 一致，字面量避免类依赖以便 JVM 单测）。 */
    public static final String CLOUD_BASE = "https://chat.mbbm.asia";
    public static final String CLOUD_REGISTER = "/api/mis/register";   // 免鉴权 POST {name,type,uuid,password} -> {pin,token,...}
    public static final String CLOUD_HEARTBEAT = "/api/mis/heartbeat"; // Bearer token POST -> {ok,online,terminals,ts}
    public static final String CLOUD_LOGOUT = "/api/mis/logout";       // Bearer token POST -> 注销本终端
    public static final int CLOUD_TYPE_ANDROID = 1;                    // type=1 Android（网页端=3）
    public static final int CLOUD_NAME_MAX = 40;                       // name="安卓-"+Build.MODEL 前 40 字符
    public static final String CLOUD_NAME_PREFIX = "安卓-";

    // MIS 网关默认 PIN（与内核 MIS_AUTH_PIN=0xA1B2C3 一致；生产经构建/配置覆盖）
    private int authPin = 0x00A1B2C3 & 0xFFFFFF;

    private static MisClient inst;
    private String gatewayHost = "192.168.0.130"; // 默认小莓 VM 局域网地址；生产可经 Cloudflare mbos 隧道域名
    private int gatewayPort = MIS_PORT;
    private DatagramSocket sock;
    private Context appCtx;
    private String cachedDeviceId, cachedName;
    private boolean cloudMode = true; // 默认云端：经 Cloudflare MIS 终端云注册/心跳；false=局域网 UDP

    public interface MisCallback {
        void onResult(boolean ok, String msg);
    }

    public static MisClient get() {
        if (inst == null) inst = new MisClient();
        return inst;
    }

    /** 设置 MIS 网关地址（局域网 VM IP 或 Cloudflare mbos 隧道域名经 UDP 暴露时）。 */
    public void setGateway(String host, int port) {
        if (host != null && !host.isEmpty()) this.gatewayHost = host;
        if (port > 0) this.gatewayPort = port;
    }

    /** 覆盖鉴权 PIN（生产环境由配置注入，勿硬编码到客户端二进制）。 */
    public void setAuthPin(int pin) {
        this.authPin = pin & 0xFFFFFF;
    }

    /** 切换 MIS 对接模式：true=云端(/api/mis/* via Cloudflare)，false=局域网 UDP 网关。 */
    public void setCloudMode(boolean cloud) {
        this.cloudMode = cloud;
    }

    public boolean isCloudMode() {
        return cloudMode;
    }

    // ---------------- 云端纯函数（JVM 可单测，不触 Android API） ----------------

    /** 云端终端名："安卓-"+机型，截断至前 40 字符。 */
    public static String buildCloudName(String model) {
        String m = (model == null) ? "" : model.trim();
        if (m.isEmpty()) m = "Android";
        String name = CLOUD_NAME_PREFIX + m;
        return name.length() > CLOUD_NAME_MAX ? name.substring(0, CLOUD_NAME_MAX) : name;
    }

    /** 生成云端终端持久化 uuid（32 位 hex）。 */
    public static String genCloudUuid() {
        return UUID.randomUUID().toString().replace("-", "").toUpperCase();
    }

    /** 生成云端终端本地密码（8 位随机 hex，仅存本机，不落服务器）。 */
    public static String genCloudPassword() {
        final String HEX = "0123456789abcdef";
        Random r = new Random();
        StringBuilder sb = new StringBuilder(8);
        for (int i = 0; i < 8; i++) sb.append(HEX.charAt(r.nextInt(16)));
        return sb.toString();
    }

    /** 注册请求体：{name,type,uuid,password}（与网页端 /api/mis/register 契约一致）。 */
    public static String buildRegisterBody(String name, int type, String uuid, String password) {
        try {
            JSONObject b = new JSONObject();
            b.put("name", name == null ? "" : name);
            b.put("type", type);
            b.put("uuid", uuid == null ? "" : uuid);
            b.put("password", password == null ? "" : password);
            return b.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    /** 注册响应解析结果（纯数据，服务端 /api/mis/register 返回 {pin,token,...} 或含 error）。 */
    public static class CloudSession {
        public final String pin;
        public final String token;
        public final String error;
        public CloudSession(String pin, String token, String error) {
            this.pin = pin;
            this.token = token;
            this.error = error;
        }
    }

    /** 解析注册响应 JSON 字符串 -> pin/token（失败时 error 非空）。 */
    public static CloudSession parseRegisterResp(String respBody) {
        try {
            JSONObject j = new JSONObject(respBody);
            String pin = j.optString("pin", "");
            String token = j.optString("token", "");
            String err = j.optString("error", "");
            if (j.has("error")) return new CloudSession("", "", err);
            if (pin.isEmpty() || token.isEmpty()) {
                return new CloudSession("", "", "注册响应缺少 pin/token: " + respBody);
            }
            return new CloudSession(pin, token, "");
        } catch (Exception e) {
            return new CloudSession("", "", "解析注册响应失败: " + e.getMessage());
        }
    }

    /** HTTP 401 表示终端会话失效，需用本地缓存密码重新换会话。 */
    public static boolean isAuthFailure(int httpCode) {
        return httpCode == 401;
    }

    /** 心跳决策：无本地 token 或 401 失效时需重新注册换会话。 */
    public static boolean needsReRegister(String cachedToken, int httpCode) {
        return cachedToken == null || cachedToken.isEmpty() || isAuthFailure(httpCode);
    }

    public void init(Context ctx) {
        this.appCtx = ctx.getApplicationContext();
        this.cachedDeviceId = DeviceUtil.getDeviceId(ctx);
        this.cachedName = DeviceUtil.getDeviceName(ctx);
        try {
            if (sock == null || sock.isClosed()) sock = new DatagramSocket();
        } catch (Exception ignored) {
        }
    }

    // ---------------- 包构造 ----------------

    /** 构造注册/心跳包：op='R' + name16 + type1 + uuid8 + ip4(0,内核覆盖) + pin3(LE)。 */
    private byte[] buildRegPacket(String name, int devType, String uuid, int pin) {
        byte[] p = new byte[1 + 16 + 1 + 8 + 4 + 3];
        int i = 0;
        p[i++] = OP_REG;
        // name(16) 截断/补零
        byte[] nb = name.getBytes(StandardCharsets.UTF_8);
        int nlen = Math.min(nb.length, 16);
        System.arraycopy(nb, 0, p, i, nlen);
        i += 16;
        p[i++] = (byte) (devType & 0xFF);
        // uuid(8): 取 deviceId 前 8 字节(hex)
        byte[] ub = hexToBytes(uuid, 8);
        System.arraycopy(ub, 0, p, i, 8);
        i += 8;
        // ip(4) 预留, 内核强制覆盖为真实源 IP
        i += 4;
        // pin(3, LE)
        p[i++] = (byte) (pin & 0xFF);
        p[i++] = (byte) ((pin >> 8) & 0xFF);
        p[i++] = (byte) ((pin >> 16) & 0xFF);
        return p;
    }

    /** 构造代理请求包：op='P' + dip4 + dport2 + payload + pin3(LE)。 */
    private byte[] buildProxyPacket(int dip, int dport, byte[] payload, int pin) {
        int plen = Math.min(payload != null ? payload.length : 0, 220);
        byte[] p = new byte[1 + 4 + 2 + plen + 3];
        int i = 0;
        p[i++] = OP_PROXY;
        p[i++] = (byte) ((dip >> 24) & 0xFF);
        p[i++] = (byte) ((dip >> 16) & 0xFF);
        p[i++] = (byte) ((dip >> 8) & 0xFF);
        p[i++] = (byte) (dip & 0xFF);
        p[i++] = (byte) ((dport >> 8) & 0xFF);
        p[i++] = (byte) (dport & 0xFF);
        if (plen > 0) System.arraycopy(payload, 0, p, i, plen);
        i += plen;
        p[i++] = (byte) (pin & 0xFF);
        p[i++] = (byte) ((pin >> 8) & 0xFF);
        p[i++] = (byte) ((pin >> 16) & 0xFF);
        return p;
    }

    // ---------------- 发送 ----------------

    private void send(byte[] pkt, MisCallback cb) {
        try {
            if (sock == null || sock.isClosed()) sock = new DatagramSocket();
            InetAddress addr = InetAddress.getByName(gatewayHost);
            DatagramPacket dp = new DatagramPacket(pkt, pkt.length, addr, gatewayPort);
            sock.send(dp);
            if (cb != null) cb.onResult(true, "sent " + pkt.length + "B -> " + gatewayHost + ":" + gatewayPort);
        } catch (Exception e) {
            if (cb != null) cb.onResult(false, e.getMessage());
        }
    }

    /** 注册本机到 MIS（首次或重注册）：云端 POST /api/mis/register，局域网 UDP 网关直发。 */
    public void register(MisCallback cb) {
        if (cloudMode) {
            registerCloud(cb);
            return;
        }
        if (appCtx == null) { if (cb != null) cb.onResult(false, "not init"); return; }
        String name = cachedName != null ? cachedName : DeviceUtil.getDeviceName(appCtx);
        String uuid = cachedDeviceId != null ? cachedDeviceId : DeviceUtil.getDeviceId(appCtx);
        byte[] pkt = buildRegPacket(name, DEV_ANDROID, uuid, authPin);
        send(pkt, cb);
    }

    /** 心跳续命：云端 POST /api/mis/heartbeat(带 Bearer token)，局域网 UDP 同注册包。建议每 30s。 */
    public void heartbeat(MisCallback cb) {
        if (cloudMode) {
            heartbeatCloud(cb);
            return;
        }
        register(cb);
    }

    /** 注销本终端：云端 POST /api/mis/logout 并清空本地凭据；局域网模式无操作。 */
    public void logout(MisCallback cb) {
        if (cloudMode) {
            logoutCloud(cb);
        } else if (cb != null) {
            cb.onResult(false, "局域网模式不支持登出");
        }
    }

    // ---------------- 云端实现（HttpURLConnection，复用 ApiClient 工具风格，无新依赖） ----------------

    /** 私有实现：post 请求返回 HTTP 状态码，响应体写入 outBody。 */
    private static int postCloudRaw(String base, String path, String token, String body, StringBuilder outBody) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(base + path).openConnection();
        c.setRequestMethod("POST");
        c.setConnectTimeout(15000);
        c.setReadTimeout(15000);
        c.setRequestProperty("Content-Type", "application/json");
        if (token != null && !token.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + token);
        c.setDoOutput(true);
        try (OutputStream os = c.getOutputStream()) {
            os.write((body == null ? "{}" : body).getBytes(StandardCharsets.UTF_8));
        }
        int code = c.getResponseCode();
        InputStream is = (code >= 200 && code < 300) ? c.getInputStream() : c.getErrorStream();
        try (BufferedReader r = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String l;
            while ((l = r.readLine()) != null) sb.append(l);
            if (outBody != null) outBody.append(sb);
        }
        c.disconnect();
        return code;
    }

    /** 云端注册：免鉴权 POST /api/mis/register（uuid/密码首启生成并持久化），成功后缓存 pin/token。
     *  幂等：服务端按 uuid 复用/更新终端，重登亦走此路径换新会话。 */
    private void registerCloud(final MisCallback cb) {
        if (appCtx == null) { if (cb != null) cb.onResult(false, "not init"); return; }
        String uuid = Pref.get(appCtx, Pref.K_MIS_UUID, "");
        if (uuid.isEmpty()) {
            uuid = genCloudUuid();
            Pref.set(appCtx, Pref.K_MIS_UUID, uuid);
        }
        String pwd = Pref.get(appCtx, Pref.K_MIS_PASSWORD, "");
        if (pwd.isEmpty()) {
            pwd = genCloudPassword();
            Pref.set(appCtx, Pref.K_MIS_PASSWORD, pwd);
        }
        String name = buildCloudName(Build.MODEL);
        final String body = buildRegisterBody(name, CLOUD_TYPE_ANDROID, uuid, pwd);
        final String fUuid = uuid, fName = name;
        new Thread(() -> {
            try {
                StringBuilder resp = new StringBuilder();
                postCloudRaw(CLOUD_BASE, CLOUD_REGISTER, null, body, resp);
                CloudSession s = parseRegisterResp(resp.toString());
                if (!s.error.isEmpty()) {
                    if (cb != null) cb.onResult(false, s.error);
                    return;
                }
                Pref.set(appCtx, Pref.K_MIS_PIN, s.pin);
                Pref.set(appCtx, Pref.K_MIS_TOKEN, s.token);
                if (cb != null) cb.onResult(true, "云端已注册 " + fName + " pin=" + s.pin + " (" + fUuid + ")");
            } catch (Exception e) {
                if (cb != null) cb.onResult(false, e.getMessage());
            }
        }).start();
    }

    /** 云端心跳：POST /api/mis/heartbeat Bearer token；若无 token 或 401 失效则用本地缓存密码重新注册换会话。 */
    private void heartbeatCloud(final MisCallback cb) {
        if (appCtx == null) { if (cb != null) cb.onResult(false, "not init"); return; }
        final Context ctx = appCtx;
        new Thread(() -> {
            try {
                String token = Pref.get(ctx, Pref.K_MIS_TOKEN, "");
                if (token.isEmpty()) {
                    registerCloud(cb);
                    return;
                }
                StringBuilder resp = new StringBuilder();
                int code = postCloudRaw(CLOUD_BASE, CLOUD_HEARTBEAT, token, "{}", resp);
                if (needsReRegister(token, code)) {
                    // 会话失效(401)或异常：清旧 token，用本地缓存密码重新注册换会话
                    Pref.set(ctx, Pref.K_MIS_TOKEN, "");
                    registerCloud(cb);
                    return;
                }
                if (code >= 200 && code < 300) {
                    if (cb != null) {
                        String extra = resp.toString();
                        String hint = extra.length() > 120 ? extra.substring(0, 120) : extra;
                        cb.onResult(true, "云端心跳 ok(code=" + code + ") " + hint);
                    }
                } else if (cb != null) {
                    cb.onResult(false, "云端心跳失败 code=" + code + " " + resp);
                }
            } catch (Exception e) {
                if (cb != null) cb.onResult(false, e.getMessage());
            }
        }).start();
    }

    /** 云端登出：POST /api/mis/logout Bearer token，成功/静默清空本地凭据（同一终端可再注册）。 */
    private void logoutCloud(final MisCallback cb) {
        if (appCtx == null) { if (cb != null) cb.onResult(false, "not init"); return; }
        final Context ctx = appCtx;
        new Thread(() -> {
            try {
                String token = Pref.get(ctx, Pref.K_MIS_TOKEN, "");
                if (!token.isEmpty()) {
                    StringBuilder resp = new StringBuilder();
                    postCloudRaw(CLOUD_BASE, CLOUD_LOGOUT, token, "{}", resp);
                }
                Pref.set(ctx, Pref.K_MIS_TOKEN, "");
                Pref.set(ctx, Pref.K_MIS_PIN, "");
                Pref.set(ctx, Pref.K_MIS_UUID, "");
                Pref.set(ctx, Pref.K_MIS_PASSWORD, "");
                if (cb != null) cb.onResult(true, "云端已登出");
            } catch (Exception e) {
                // 登出即使网络失败也清理本地凭据，避免残留会话
                Pref.set(ctx, Pref.K_MIS_TOKEN, "");
                Pref.set(ctx, Pref.K_MIS_PIN, "");
                Pref.set(ctx, Pref.K_MIS_UUID, "");
                Pref.set(ctx, Pref.K_MIS_PASSWORD, "");
                if (cb != null) cb.onResult(false, "登出异常已清理本地凭据: " + e.getMessage());
            }
        }).start();
    }

    /** 经 MIS 网关代理出网（还原 BIS：设备统一经运营商网关出网）。
     *  dip/dport 为目标地址, payload 为出网数据; 回执由 MIS 异步经 MIS_PUSH 下行, 此处不阻塞等待。 */
    public void proxy(int dip, int dport, byte[] payload, MisCallback cb) {
        byte[] pkt = buildProxyPacket(dip, dport, payload, authPin);
        send(pkt, cb);
    }

    public void close() {
        try { if (sock != null) sock.close(); } catch (Exception ignored) {
        }
    }

    // ---------------- 工具 ----------------

    private static byte[] hexToBytes(String hex, int wantBytes) {
        byte[] out = new byte[wantBytes];
        if (hex == null) return out;
        String h = hex.replace("-", "").toUpperCase();
        for (int i = 0; i < wantBytes; i++) {
            int hi = i * 2, lo = i * 2 + 1;
            int b = 0;
            if (hi < h.length()) b |= Character.digit(h.charAt(hi), 16) << 4;
            if (lo < h.length()) b |= Character.digit(h.charAt(lo), 16);
            out[i] = (byte) b;
        }
        return out;
    }

    /** 生成 8 字节 uuid（取随机 UUID 前 8 字节 hex），供非安卓上下文测试。 */
    public static String genUuid8() {
        String u = UUID.randomUUID().toString().replace("-", "").toUpperCase();
        return u.substring(0, 16); // 8 字节 = 16 hex
    }
}
