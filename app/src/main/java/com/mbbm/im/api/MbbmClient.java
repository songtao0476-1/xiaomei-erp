package com.mbbm.im.api;

import android.os.Handler;
import android.os.Looper;

import com.mbbm.im.model.Message;
import com.mbbm.im.model.User;
import com.mbbm.im.util.SendReliabilityLogic;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * MBBM 集群同步客户端：对接 mbbm-main 的 REST + SSE 接口。
 * 所有请求与桌面 SPA / Mac / QNAP 客户端走同一套 API，消息天然多端同步。
 *
 * 接口契约（来自 mbbm-main/server.js）：
 *   POST /api/login          {pin,password}      -> {pin,token,name,color,status}
 *   GET  /api/bootstrap?pin= -> {me,contacts,groups}
 *   GET  /api/history?pin=&peer=   -> {messages[]}
 *   GET  /api/group/history?gid=&pin= -> {messages[]}
 *   POST /api/send           {text,to | type:group,groupId} -> {message}
 *   POST /api/read           {messageId | to | groupId}
 *   GET  /api/unread         -> {threads,total}
 *   POST /api/contact        {contact}
 *   GET  /api/stream?token=  (SSE: hello/message/receipt/...)
 */
public class MbbmClient {
    private static MbbmClient inst;
    private String baseUrl = "https://chat.mbbm.asia";
    private String token;
    private String pin;
    private final Handler ui = new Handler(Looper.getMainLooper());

    public interface Callback<T> {
        void onResult(T t);

        void onError(Exception e);
    }

    public interface StreamListener {
        void onEvent(String event, JSONObject data);

        void onError(Exception e);
    }

    // ---------------- 设备绑定（设备-PIN 自动绑定 / 单 PIN 5 台上限） ----------------

    /** 已绑设备信息（服务端返回）。 */
    public static class DeviceInfo {
        public String id;
        public String name;
        public String model;
        public boolean current;   // 是否本机
        public long lastSeen;     // 最近活跃（毫秒，0 表示未知）
    }

    /** 非 2xx 业务错误：携带 HTTP code 与响应体，便于上层区分设备上限等场景。 */
    public static class ApiError extends Exception {
        public final int code;
        public final String body;
        public ApiError(int code, String body) {
            super("HTTP " + code + ": " + body);
            this.code = code;
            this.body = body;
        }
    }

    /** 设备数已达上限（单 PIN 5 台）异常：携带服务端返回的设备清单与上限值。 */
    public static class DeviceLimitException extends Exception {
        public final int max;
        public final List<DeviceInfo> devices;
        public DeviceLimitException(int max, List<DeviceInfo> devices) {
            super("该 PIN 已绑定 " + max + " 台设备，达到上限。请先在「我的设备」中解绑一台后再登录。");
            this.max = max;
            this.devices = devices;
        }
    }

    private List<DeviceInfo> myDevices = new ArrayList<>();
    public List<DeviceInfo> getMyDevices() { return myDevices; }

    public static MbbmClient get() {
        if (inst == null) inst = new MbbmClient();
        return inst;
    }

    public void setBaseUrl(String u) {
        if (u == null || u.isEmpty()) return;
        baseUrl = u.trim().replaceAll("/+$", "");
    }

    public String getBaseUrl() {
        return baseUrl;
    }

    public void setToken(String t) {
        token = t;
    }

    public String getToken() {
        return token;
    }

    public void setPin(String p) {
        pin = p;
    }

    public String getPin() {
        return pin;
    }

    public void runInBg(Runnable r) {
        new Thread(r).start();
    }

    public void runOnUi(Runnable r) {
        ui.post(r);
    }

    // ---------------- REST ----------------

    private JSONObject request(String method, String path, JSONObject body) throws Exception {
        URL u = new URL(baseUrl + path);
        HttpURLConnection conn = (HttpURLConnection) u.openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(10000);
        conn.setRequestProperty("Accept", "application/json");
        if (token != null && !token.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + token);
        if (body != null) {
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
        }
        int code = conn.getResponseCode();
        InputStream is = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
        String resp = is == null ? "" : new String(readAll(is), StandardCharsets.UTF_8);
        if (code < 200 || code >= 300) {
            throw new ApiError(code, resp);
        }
        return resp.isEmpty() ? new JSONObject() : new JSONObject(resp);
    }

    /** 原始文本请求（小莓 AI 流式文本回包，非 JSON）。 */
    private String requestText(String method, String path, String body) throws Exception {
        URL u = new URL(baseUrl + path);
        HttpURLConnection conn = (HttpURLConnection) u.openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(30000);
        conn.setRequestProperty("Accept", "text/plain");
        if (token != null && !token.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + token);
        if (body != null) {
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body.getBytes(StandardCharsets.UTF_8));
            }
        }
        int code = conn.getResponseCode();
        InputStream is = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
        String resp = is == null ? "" : new String(readAll(is), StandardCharsets.UTF_8);
        if (code < 200 || code >= 300) throw new ApiError(code, resp);
        return resp;
    }

    /** 原始字节上传（头像图片，Content-Type 由调用方指定）。 */
    private String requestBytes(String method, String path, byte[] data, String contentType) throws Exception {
        URL u = new URL(baseUrl + path);
        HttpURLConnection conn = (HttpURLConnection) u.openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(30000);
        if (token != null && !token.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + token);
        conn.setDoOutput(true);
        conn.setRequestProperty("Content-Type", contentType);
        conn.setFixedLengthStreamingMode(data.length);
        try (OutputStream os = conn.getOutputStream()) {
            os.write(data);
        }
        int code = conn.getResponseCode();
        InputStream is = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
        String resp = is == null ? "" : new String(readAll(is), StandardCharsets.UTF_8);
        if (code < 200 || code >= 300) throw new ApiError(code, resp);
        return resp;
    }

    /** 解析设备清单（服务端返回的 devices 数组，标记本机）。 */
    private List<DeviceInfo> parseDevices(JSONArray arr, String currentId) {
        List<DeviceInfo> list = new ArrayList<>();
        if (arr == null) return list;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o == null) continue;
            DeviceInfo d = new DeviceInfo();
            d.id = o.optString("id", "");
            d.name = o.optString("name", d.id);
            d.model = o.optString("model", "");
            d.current = d.id.equalsIgnoreCase(currentId);
            d.lastSeen = o.optLong("lastSeen", 0);
            list.add(d);
        }
        return list;
    }

    /** 登录：成功后写入 token / pin，并缓存已绑设备清单（用于「我的设备」）。
     *  请求体附带本机设备标识（deviceId/name/model/os），服务端据此自动绑定；
     *  若单 PIN 已达 5 台上限，服务端返回 403 device_limit，抛出 DeviceLimitException。 */
    public User login(String pin, String password) throws Exception {
        JSONObject b = new JSONObject();
        b.put("pin", pin.toUpperCase());
        b.put("password", password);
        // 设备-PIN 自动绑定：上报本机身份（deviceId 由调用方经 setDeviceContext 注入）
        if (deviceId != null && !deviceId.isEmpty()) {
            b.put("deviceId", deviceId);
            b.put("deviceName", deviceName != null ? deviceName : "");
            b.put("deviceModel", deviceModel != null ? deviceModel : "");
            b.put("deviceOs", deviceOs != null ? deviceOs : "");
        }
        JSONObject r;
        try {
            r = request("POST", "/api/login", b);
        } catch (ApiError e) {
            if (e.code == 403 && e.body != null && e.body.contains("device_limit")) {
                int max = 5;
                List<DeviceInfo> devs = new ArrayList<>();
                try {
                    JSONObject o = new JSONObject(e.body);
                    max = o.optInt("max", 5);
                    devs = parseDevices(o.optJSONArray("devices"), deviceId);
                } catch (Exception ignored) {}
                throw new DeviceLimitException(max, devs);
            }
            throw e;
        }
        this.pin = r.optString("pin", pin.toUpperCase());
        this.token = r.optString("token", "");
        myDevices = parseDevices(r.optJSONArray("devices"), deviceId);
        User me = new User(this.pin, r.optString("name", this.pin));
        me.color = r.optString("color", "");
        me.status = r.optString("status", "available");
        return me;
    }

    /** 登录前注入本机设备上下文（由 ChatRepository 在调用 login 前设置）。 */
    private String deviceId, deviceName, deviceModel, deviceOs;
    public void setDeviceContext(String id, String name, String model, String os) {
        this.deviceId = id; this.deviceName = name; this.deviceModel = model; this.deviceOs = os;
    }

    /** 连接探测：向 /api/login 发探测请求，返回 HTTP 状态码（401 也代表服务器可达，仅凭证无关）。
     *  抛出 IOException 等代表网络不可达。供登录页「测试连接」诊断使用。 */
    public int probe() throws Exception {
        try {
            request("POST", "/api/login", new JSONObject().put("pin", "00000000").put("password", "__probe__"));
            return 200;
        } catch (IOException e) {
            String m = e.getMessage();
            if (m != null && m.contains("401")) return 401; // 地址可达，仅凭证问题
            throw e;
        }
    }

    public static class Bootstrap {
        public User me;
        public List<User> contacts = new ArrayList<>();
        public List<GroupInfo> groups = new ArrayList<>();
    }

    public static class GroupInfo {
        public String id;
        public String name;
        public String owner;
        public List<String> members = new ArrayList<>();
        public Map<String, String> ekeys = new HashMap<>(); // 群密钥信封：pin -> AES-GCM(群主派生wk, 群密钥)
    }

    public Bootstrap bootstrap() throws Exception {
        JSONObject r = request("GET", "/api/bootstrap?pin=" + enc(pin), null);
        Bootstrap bs = new Bootstrap();
        JSONObject meO = r.optJSONObject("me");
        if (meO != null) {
            bs.me = new User(meO.optString("pin", pin), meO.optString("name", pin));
            bs.me.color = meO.optString("color", "");
            bs.me.status = meO.optString("status", "available");
        } else {
            bs.me = new User(pin, pin);
        }
        JSONArray cs = r.optJSONArray("contacts");
        if (cs != null) {
            for (int i = 0; i < cs.length(); i++) {
                JSONObject o = cs.getJSONObject(i);
                User u = new User(o.optString("pin"), o.optString("name", o.optString("pin")));
                u.color = o.optString("color", "");
                u.status = o.optString("status", "");
                u.online = o.optBoolean("online", false);
                u.personalMsg = o.optString("personalMsg", "");
                u.pubkey = o.optString("pubkey", "");
                bs.contacts.add(u);
            }
        }
        JSONArray gs = r.optJSONArray("groups");
        if (gs != null) {
            for (int i = 0; i < gs.length(); i++) {
                JSONObject o = gs.getJSONObject(i);
                GroupInfo g = new GroupInfo();
                g.id = o.optString("id");
                g.name = o.optString("name", g.id);
                g.owner = o.optString("owner");
                JSONArray ms = o.optJSONArray("members");
                if (ms != null) for (int j = 0; j < ms.length(); j++) g.members.add(ms.getString(j));
                JSONObject ek = o.optJSONObject("ekeys");
                if (ek != null) {
                    java.util.Iterator<String> it = ek.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        g.ekeys.put(k.toUpperCase(), ek.optString(k));
                    }
                }
                bs.groups.add(g);
            }
        }
        return bs;
    }

    public List<Message> history(String peer) throws Exception {
        JSONObject r = request("GET", "/api/history?pin=" + enc(pin) + "&peer=" + enc(peer), null);
        return parseMessages(r.optJSONArray("messages"));
    }

    public List<Message> groupHistory(String gid) throws Exception {
        JSONObject r = request("GET", "/api/group/history?gid=" + enc(gid) + "&pin=" + enc(pin), null);
        return parseMessages(r.optJSONArray("messages"));
    }

    /** 发送单聊消息；enc=true 时 text 为端到端密文（服务端透明转发）。burnAfter 入参为毫秒，请求按秒发送。 */
    public Message send(String text, String to, boolean enc, long burnAfter, String replyTo, String replySnippet, List<String> atList) throws Exception {
        return send(text, to, enc, burnAfter, replyTo, replySnippet, atList, null);
    }

    /** v1.46.0：clientId 是服务端幂等键，重发必须复用同一值，否则弱网重试会产生重复消息。 */
    public Message send(String text, String to, boolean enc, long burnAfter, String replyTo, String replySnippet, List<String> atList, String clientId) throws Exception {
        JSONObject b = new JSONObject();
        b.put("text", text);
        b.put("to", to.toUpperCase());
        b.put("enc", enc);
        if (burnAfter > 0) b.put("burnAfter", SendReliabilityLogic.toServerBurnSeconds(burnAfter));
        if (replyTo != null && !replyTo.isEmpty()) b.put("replyTo", replyTo);
        if (replySnippet != null && !replySnippet.isEmpty()) b.put("replySnippet", replySnippet);
        if (atList != null && !atList.isEmpty()) b.put("atList", new JSONArray(atList));
        if (clientId != null && !clientId.isEmpty()) b.put("clientId", clientId);
        JSONObject r = request("POST", "/api/send", b);
        return parseMessage(r.optJSONObject("message"));
    }

    public Message send(String text, String to, boolean enc, long burnAfter) throws Exception {
        return send(text, to, enc, burnAfter, null, null, null);
    }

    public Message send(String text, String to, boolean enc) throws Exception {
        return send(text, to, enc, 0, null, null, null);
    }

    public Message sendGroup(String text, String gid, boolean enc, long burnAfter, String replyTo, String replySnippet, List<String> atList) throws Exception {
        return sendGroup(text, gid, enc, burnAfter, replyTo, replySnippet, atList, null);
    }

    /** v1.46.0：群聊同样携带幂等键；服务端按 (from_pin, clientId) 去重。 */
    public Message sendGroup(String text, String gid, boolean enc, long burnAfter, String replyTo, String replySnippet, List<String> atList, String clientId) throws Exception {
        JSONObject b = new JSONObject();
        b.put("text", text);
        b.put("type", "group");
        b.put("groupId", gid);
        b.put("enc", enc);
        if (burnAfter > 0) b.put("burnAfter", SendReliabilityLogic.toServerBurnSeconds(burnAfter));
        if (replyTo != null && !replyTo.isEmpty()) b.put("replyTo", replyTo);
        if (replySnippet != null && !replySnippet.isEmpty()) b.put("replySnippet", replySnippet);
        if (atList != null && !atList.isEmpty()) b.put("atList", new JSONArray(atList));
        if (clientId != null && !clientId.isEmpty()) b.put("clientId", clientId);
        JSONObject r = request("POST", "/api/send", b);
        return parseMessage(r.optJSONObject("message"));
    }

    public Message sendGroup(String text, String gid, boolean enc, long burnAfter) throws Exception {
        return sendGroup(text, gid, enc, burnAfter, null, null, null);
    }

    public Message sendGroup(String text, String gid, boolean enc) throws Exception {
        return sendGroup(text, gid, enc, 0, null, null, null);
    }

    /** 上传本机 E2EE 公钥（SPKI base64），供对方取用。 */
    public void putPubKey(String pubB64) throws Exception {
        JSONObject b = new JSONObject();
        b.put("pubkey", pubB64);
        request("PUT", "/api/e2ee/pubkey", b);
    }

    /** 兜底取某 PIN 的公钥（当 bootstrap 未携带时）。 */
    public String lookupPub(String pin) throws Exception {
        JSONObject r = request("GET", "/api/lookup?pin=" + enc(pin), null);
        JSONObject u = r.optJSONObject("user");
        return u != null ? u.optString("pubkey", "") : "";
    }

    public void readMessage(String id) throws Exception {
        JSONObject b = new JSONObject();
        b.put("messageId", id);
        request("POST", "/api/read", b);
    }

    /** 会话级批量已读（direct）：服务端将所有对方发来的未读置已读，并向发送方推送已读回执。
     *  修复：旧实现走 POST /api/read {to:peer}（该接口仅支持单条 messageId，请求被服务端忽略），
     *  导致对端收不到「已读」回执、服务端未读计数不回落的跨端不同步。 */
    public void readTo(String peer) throws Exception {
        JSONObject b = new JSONObject();
        b.put("peer", peer.toUpperCase());
        request("POST", "/api/read/batch", b);
    }

    /** 会话级批量已读（group）：同上，把所有未读群消息置已读并广播已读回执给群成员。 */
    public void readGroup(String gid) throws Exception {
        JSONObject b = new JSONObject();
        b.put("groupId", gid);
        request("POST", "/api/read/batch", b);
    }

    public void addContact(String contactPin) throws Exception {
        JSONObject b = new JSONObject();
        b.put("contact", contactPin.toUpperCase());
        request("POST", "/api/contact", b);
    }

    /** 删除/撤回消息。
     *  recall=true：撤回（双向消失），仅发送者本人 2 分钟内有效，服务端 scope=all；
     *  recall=false：仅删除自己这侧（scope=self），不通知对方。与 Web 端语义一致。 */
    public void deleteMessage(String id, boolean recall) throws Exception {
        JSONObject b = new JSONObject();
        b.put("id", id);
        b.put("scope", recall ? "all" : "self");
        request("POST", "/api/message/delete", b);
    }
    /** 兼容旧调用：默认仅删除自己这侧。 */
    public void deleteMessage(String id) throws Exception {
        deleteMessage(id, false);
    }
    /** 撤回本人 2 分钟内的消息（双向）。 */
    public void recallMessage(String id) throws Exception {
        deleteMessage(id, true);
    }

    /** 发送「正在输入」状态（单聊 to / 群聊 gid）。 */
    public void sendTyping(String to, String gid, boolean isTyping) throws Exception {
        JSONObject b = new JSONObject();
        b.put("isTyping", isTyping);
        if (gid != null && !gid.isEmpty()) b.put("groupId", gid.toUpperCase());
        else if (to != null && !to.isEmpty()) b.put("to", to.toUpperCase());
        request("POST", "/api/typing", b);
    }

    /** 发送文件/图片消息（fileData 为 base64）。返回带 file 字段的消息。 */
    public Message sendFile(String to, String gid, String base64Data, String mime, String fileName,
                            String text, boolean enc, boolean isGroup) throws Exception {
        return sendFile(to, gid, base64Data, mime, fileName, text, enc, isGroup, false);
    }

    /** v1.39.0：encFile=true 表示 fileData 已由客户端用会话密钥加密（Web 格式 [IV|CT] 的 base64），
     *  文件名亦为 aesEncrypt 密文；服务端据此不再对文件名做 srvEncrypt，也不写明文 name。 */
    public Message sendFile(String to, String gid, String base64Data, String mime, String fileName,
                            String text, boolean enc, boolean isGroup, boolean encFile) throws Exception {
        return sendFile(to, gid, base64Data, mime, fileName, text, enc, isGroup, encFile, null);
    }

    /** v1.46.0：附件发送同样携带幂等键，失败保留后可安全重发而不产生第二条。 */
    public Message sendFile(String to, String gid, String base64Data, String mime, String fileName,
                            String text, boolean enc, boolean isGroup, boolean encFile, String clientId) throws Exception {
        JSONObject b = new JSONObject();
        b.put("type", "file");
        b.put("fileData", base64Data);
        b.put("mime", mime);
        b.put("fileName", fileName);
        if (text != null && !text.isEmpty()) b.put("text", text);
        b.put("enc", enc);
        if (encFile) b.put("encFile", true);
        if (isGroup) b.put("groupId", gid);
        else b.put("to", to.toUpperCase());
        if (clientId != null && !clientId.isEmpty()) b.put("clientId", clientId);
        JSONObject r = request("POST", "/api/send", b);
        return parseMessage(r.optJSONObject("message"));
    }

    public JSONObject unread() throws Exception {
        return request("GET", "/api/unread", null);
    }

    /** 丢失设备执行反盗命令后，回传位置/照片/状态给同 PIN 在线设备（失主控制台）。 */
    /**
     * \u4e0a\u62a5\u672c\u673a\u622a\u5c4f\u4e8b\u4ef6\uff0c\u670d\u52a1\u7aef\u5411\u4f1a\u8bdd\u5bf9\u7aef\u63a8\u9001 screenshot_alert\u3002
     *
     * @param convKey \u4f1a\u8bdd\u6807\u8bc6\uff08\u5bf9\u65b9 PIN \u6216\u7fa4 ID\uff09
     * @param isGroup \u662f\u5426\u7fa4\u804a
     */
    /** 发送通话信令（1:1 语音/视频），服务端经 SSE 转发给对端。与 Web 端 POST /api/call 一致。
     *  事件类型 type ∈ {invite, answer, ice, reject, hangup}；其余字段随类型而定。 */
    public JSONObject postCall(JSONObject body) throws Exception {
        return request("POST", "/api/call", body);
    }

    public void notifyScreenshot(String convKey, boolean isGroup) throws Exception {
        JSONObject b = new JSONObject();
        b.put("conv", convKey == null ? "" : convKey);
        b.put("isGroup", isGroup);
        b.put("ts", System.currentTimeMillis());
        request("POST", "/api/screenshot/notify", b);
    }

    public void reportAntiTheft(String type, JSONObject data) throws Exception {
        JSONObject b = new JSONObject();
        b.put("type", type);
        b.put("data", data);
        request("POST", "/api/antitheft/report", b);
    }

    // ---------------- 小莓 AI（聊天内联，代理 xiaomei /api/ai/chat） ----------------
    /** 文本对话：messages 为 [{role,content}], web=true 启用联网。返回小莓逐字文本（整段读取）。 */
    public String aiChat(List<JSONObject> messages, boolean web) throws Exception {
        JSONObject b = new JSONObject();
        JSONArray arr = new JSONArray();
        for (JSONObject m : messages) arr.put(m);
        b.put("messages", arr);
        if (web) b.put("web", true);
        b.put("stream", false);
        return requestText("POST", "/api/ai/chat", b.toString());
    }

    /** 文生图：返回 PNG 的 base64 数据（不含 data: 前缀）。后端返回 {ok,image:'data:image/png;base64,...'}。 */
    public String aiImage(String prompt) throws Exception {
        JSONObject b = new JSONObject();
        b.put("prompt", prompt);
        String txt = requestText("POST", "/api/ai/image", b.toString());
        try {
            JSONObject r = new JSONObject(txt);
            String img = r.optString("image", "");
            if (img.startsWith("data:")) {
                int c = img.indexOf(",");
                if (c >= 0) return img.substring(c + 1);
            }
            return img;
        } catch (Exception e) {
            return txt; // 兜底：若直接返回 base64
        }
    }

    /** 全量备份导出（X-Backup-Key 校验；消息密文原样导出，不含运行时表）。返回完整 JSON 文本。 */
    public String exportBackup(String key) throws Exception {
        String url = "/api/backup/export" + (key != null && !key.isEmpty() ? ("?key=" + enc(key)) : "");
        return requestText("GET", url, null);
    }

    // ---------------- 全局消息搜索（服务端跨会话，仅明文） ----------------
    public List<Message> search(String q) throws Exception {
        JSONObject r = request("GET", "/api/search?q=" + enc(q), null);
        JSONArray ms = r.optJSONArray("messages");
        List<Message> out = new ArrayList<>();
        if (ms != null) for (int i = 0; i < ms.length(); i++) out.add(parseMessage(ms.optJSONObject(i)));
        return out;
    }

    // ---------------- 群管理：重命名（群主）/ 退出（成员） ----------------
    public void renameGroup(String id, String name) throws Exception {
        JSONObject b = new JSONObject();
        b.put("id", id);
        b.put("name", name);
        request("POST", "/api/group/rename", b);
    }

    public void leaveGroup(String id) throws Exception {
        JSONObject b = new JSONObject();
        b.put("id", id);
        request("POST", "/api/group/leave", b);
    }

    // ---------------- 个人资料：改名 / 头像 ----------------
    /** 修改昵称；返回更新后的 User（含剩余次数）。 */
    public User setProfileName(String name) throws Exception {
        JSONObject b = new JSONObject();
        b.put("name", name);
        JSONObject r = request("POST", "/api/profile/name", b);
        JSONObject me = r.optJSONObject("me");
        if (me != null) {
            User u = new User(pin, me.optString("name", name));
            u.color = me.optString("color", "");
            u.status = me.optString("status", "");
            return u;
        }
        return null;
    }

    /** 上传头像（原始图片字节，服务端存 avatars/<pin>）。 */
    public void uploadAvatar(byte[] data, String mime) throws Exception {
        requestBytes("POST", "/api/avatar", data, mime);
    }

    /** 设置我的在线状态与个性签名。status ∈ {available,away,busy}，personalMsg ≤120 字（null 表示不改）。 */
    public User setStatus(String status, String personalMsg) throws Exception {
        JSONObject b = new JSONObject();
        if (status != null) b.put("status", status);
        if (personalMsg != null) b.put("personalMsg", personalMsg);
        JSONObject r = request("POST", "/api/status", b);
        JSONObject me = r.optJSONObject("me");
        if (me != null) {
            User u = new User(pin, me.optString("name", ""));
            u.status = me.optString("status", "available");
            u.personalMsg = me.optString("personalMsg", "");
            return u;
        }
        return null;
    }

    // ---------------- 会话列表（服务端未读 + 最后消息预览） ----------------
    public static class ConvPreview {
        public String id;
        public String text;
        public long ts;
        public boolean mine;
        public boolean enc;
    }
    public static class ConversationEx {
        public String key;
        public boolean isGroup;
        public String peer;     // 单聊对方 PIN 或群 ID
        public int unread;
        public boolean pinned;
        public boolean muted;
        public ConvPreview last;
    }
    public List<ConversationEx> conversations() throws Exception {
        JSONObject r = request("GET", "/api/conversations", null);
        List<ConversationEx> list = new ArrayList<>();
        JSONArray arr = r.optJSONArray("conversations");
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                ConversationEx c = new ConversationEx();
                c.key = o.optString("key", "");
                c.isGroup = "group".equals(o.optString("type", ""));
                c.peer = o.optString("peer", "");
                c.unread = o.optInt("unread", 0);
                c.pinned = o.optBoolean("pinned", false);
                c.muted = o.optBoolean("muted", false);
                JSONObject last = o.optJSONObject("last");
                if (last != null) {
                    c.last = new ConvPreview();
                    c.last.id = last.optString("id", "");
                    c.last.text = last.optString("text", "");
                    c.last.ts = last.optLong("ts", 0);
                    c.last.mine = pin != null && pin.equalsIgnoreCase(last.optString("from", ""));
                    c.last.enc = last.optBoolean("enc", false);
                }
                list.add(c);
            }
        }
        return list;
    }

    // ---------------- 会话置顶 / 免打扰 ----------------

    /** 拉取某会话的置顶/免打扰设置。 */
    public org.json.JSONObject getConvSettings(String peer) throws Exception {
        return request("GET", "/api/conv/settings?peer=" + enc(peer), null);
    }

    /** 设置某会话的置顶/免打扰（peer 为对方 PIN 或群 ID）。 */
    public void setConvSettings(String peer, boolean pinned, boolean muted) throws Exception {
        JSONObject b = new JSONObject();
        b.put("peer", peer.toUpperCase());
        b.put("pinned", pinned);
        b.put("muted", muted);
        request("POST", "/api/conv/settings", b);
    }

    // ---------------- 消息表情回应 ----------------

    /** 表情回应：emoji=null 表示取消本人回应。返回本地格式 {emoji:count} JSON 字符串。 */
    public String reactMessage(String id, String emoji) throws Exception {
        JSONObject b = new JSONObject();
        b.put("id", id);
        if (emoji == null) b.put("emoji", JSONObject.NULL);
        else b.put("emoji", emoji);
        JSONObject r = request("POST", "/api/message/react", b);
        return reactionsArrayToLocal(r.optJSONArray("reactions"));
    }

    /** 后端聚合 [{emoji, pins:[pin...]}] → 本地 {emoji: count} JSON 字符串。 */
    private static String reactionsArrayToLocal(org.json.JSONArray arr) {
        org.json.JSONObject jo = new org.json.JSONObject();
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                org.json.JSONObject x = arr.optJSONObject(i);
                if (x == null) continue;
                String em = x.optString("emoji", "");
                org.json.JSONArray pins = x.optJSONArray("pins");
                int cnt = pins != null ? pins.length() : 0;
                if (!em.isEmpty() && cnt > 0) {
                    try { jo.put(em, cnt); } catch (Exception ignored) {}
                }
            }
        }
        return jo.length() > 0 ? jo.toString() : "";
    }

    // ---------------- 群成员管理（群主） ----------------
    public void addGroupMembers(String gid, List<String> pins) throws Exception {
        JSONObject b = new JSONObject();
        b.put("id", gid);
        JSONArray a = new JSONArray();
        for (String p : pins) a.put(p.toUpperCase());
        b.put("add", a);
        request("POST", "/api/group/members", b);
    }
    public void removeGroupMember(String gid, String pin) throws Exception {
        JSONObject b = new JSONObject();
        b.put("id", gid);
        b.put("pin", pin.toUpperCase());
        request("DELETE", "/api/group/members", b);
    }
    public void transferGroup(String gid, String pin) throws Exception {
        JSONObject b = new JSONObject();
        b.put("id", gid);
        b.put("to", pin.toUpperCase());
        request("POST", "/api/group/transfer", b);
    }

    /** 拉取本人所在群（含成员/群主），供群成员管理界面使用。复用 bootstrap 返回。 */
    public List<GroupInfo> getGroups() throws Exception {
        return bootstrap().groups;
    }

    // ---------------- 消息编辑（撤回并改写） ----------------
    public Message editMessage(String id, String text, boolean enc) throws Exception {
        JSONObject b = new JSONObject();
        b.put("id", id);
        b.put("text", text);
        b.put("enc", enc);
        JSONObject r = request("POST", "/api/message/edit", b);
        return parseMessage(r.optJSONObject("message"));
    }

    // ---------------- 朋友圈 Moments ----------------
    public static class MomentComment {
        public String id;
        public String from;
        public String fromName;
        public String color;
        public String text;
        public long ts;
    }
    public static class Moment {
        public String id;
        public String author;
        public String authorName;
        public String authorAvatar;
        public String authorColor;
        public String text;
        public List<String> images = new ArrayList<>();
        public long ts;
        public List<MomentComment> comments = new ArrayList<>();
        public List<String> likes = new ArrayList<>();
        public int likeCount;
        public boolean likedByMe;
    }
    public List<Moment> moments(long before) throws Exception {
        List<Moment> list = new ArrayList<>();
        JSONObject r = request("GET", "/api/moments" + (before > 0 ? ("?before=" + before) : ""), null);
        JSONArray arr = r.optJSONArray("moments");
        if (arr != null) for (int i = 0; i < arr.length(); i++) list.add(parseMoment(arr.optJSONObject(i)));
        return list;
    }
    public Moment createMoment(String text, List<String> imageB64) throws Exception {
        JSONObject b = new JSONObject();
        b.put("text", text == null ? "" : text);
        if (imageB64 != null && !imageB64.isEmpty()) {
            JSONArray a = new JSONArray();
            for (String d : imageB64) a.put(d);
            b.put("images", a);
        }
        JSONObject r = request("POST", "/api/moments", b);
        return parseMoment(r.optJSONObject("moment"));
    }
    public boolean likeMoment(String id) throws Exception {
        JSONObject r = request("POST", "/api/moments/" + id + "/like", null);
        return r.optBoolean("liked", false);
    }
    public MomentComment commentMoment(String id, String text) throws Exception {
        JSONObject b = new JSONObject();
        b.put("text", text);
        JSONObject r = request("POST", "/api/moments/" + id + "/comment", b);
        return parseMomentComment(r.optJSONObject("comment"));
    }
    public void deleteMoment(String id) throws Exception {
        request("DELETE", "/api/moments/" + id, null);
    }
    private Moment parseMoment(JSONObject o) {
        Moment m = new Moment();
        if (o == null) return m;
        m.id = o.optString("id", "");
        m.author = o.optString("author", "");
        m.authorName = o.optString("authorName", m.author);
        m.authorAvatar = o.optString("authorAvatar", "");
        m.authorColor = o.optString("authorColor", "");
        m.text = o.optString("text", "");
        m.ts = o.optLong("ts", 0);
        JSONArray imgs = o.optJSONArray("images");
        if (imgs != null) for (int i = 0; i < imgs.length(); i++) { JSONObject im = imgs.optJSONObject(i); if (im != null) m.images.add(baseUrl + im.optString("url", "")); }
        JSONArray cs = o.optJSONArray("comments");
        if (cs != null) for (int i = 0; i < cs.length(); i++) m.comments.add(parseMomentComment(cs.optJSONObject(i)));
        JSONArray ls = o.optJSONArray("likes");
        if (ls != null) for (int i = 0; i < ls.length(); i++) m.likes.add(ls.optString(i));
        m.likeCount = o.optInt("likeCount", m.likes.size());
        m.likedByMe = o.optBoolean("likedByMe", false);
        return m;
    }
    private MomentComment parseMomentComment(JSONObject o) {
        MomentComment c = new MomentComment();
        if (o == null) return c;
        c.id = o.optString("id", "");
        c.from = o.optString("from", "");
        c.fromName = o.optString("fromName", c.from);
        c.color = o.optString("color", "");
        c.text = o.optString("text", "");
        c.ts = o.optLong("ts", 0);
        return c;
    }

    // ---------------- 设备清单 / 解绑（「我的设备」管理） ----------------

    /** 拉取本 PIN 已绑设备清单（标记本机）。服务端不支持时回退本地缓存。 */
    public List<DeviceInfo> listDevices() throws Exception {
        JSONObject r = request("GET", "/api/devices?pin=" + enc(pin), null);
        List<DeviceInfo> list = parseDevices(r.optJSONArray("devices"), deviceId);
        if (!list.isEmpty()) myDevices = list;
        return list;
    }

    /** 解绑指定设备（本机或远端）。 */
    public void unbindDevice(String targetDeviceId) throws Exception {
        JSONObject b = new JSONObject();
        b.put("pin", pin.toUpperCase());
        b.put("deviceId", targetDeviceId);
        request("POST", "/api/device/unbind", b);
    }

    // ---------------- SSE 实时流 ----------------

    private volatile boolean streaming = false;

    public void startStream(final StreamListener l) {
        if (streaming) return;
        streaming = true;
        runInBg(() -> {
            try {
                URL u = new URL(baseUrl + "/api/stream?token=" + enc(token));
                HttpURLConnection conn = (HttpURLConnection) u.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(0);
                BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
                String line;
                StringBuilder dataBuf = new StringBuilder();
                String event = null;
                while ((line = br.readLine()) != null) {
                    if (line.startsWith("event:")) {
                        event = line.substring(6).trim();
                    } else if (line.startsWith("data:")) {
                        dataBuf.append(line.substring(5).trim());
                    } else if (line.isEmpty()) {
                        if (event != null && dataBuf.length() > 0) {
                            final String ev = event;
                            final String data = dataBuf.toString();
                            runOnUi(() -> {
                                try {
                                    l.onEvent(ev, new JSONObject(data));
                                } catch (JSONException ignored) {
                                }
                            });
                        }
                        event = null;
                        dataBuf.setLength(0);
                    }
                }
                br.close();
                streaming = false;
            } catch (Exception e) {
                streaming = false;
                runOnUi(() -> l.onError(e));
            }
        });
    }

    public boolean isStreaming() {
        return streaming;
    }

    // ---------------- helpers ----------------

    private List<Message> parseMessages(JSONArray arr) {
        List<Message> list = new ArrayList<>();
        if (arr == null) return list;
        for (int i = 0; i < arr.length(); i++) {
            try {
                list.add(parseMessage(arr.getJSONObject(i)));
            } catch (JSONException ignored) {
            }
        }
        return list;
    }

    private Message parseMessage(JSONObject o) {
        Message m = new Message();
        if (o == null) return m;
        m.id = o.optString("id", "");
        m.from = o.optString("from", "");
        m.to = o.optString("to", "");
        m.groupId = o.optString("groupId", "");
        m.text = o.optString("text", "");
        m.ts = o.optLong("ts", 0);
        m.mine = pin != null && pin.equalsIgnoreCase(m.from);
        m.enc = o.optBoolean("enc", false);
        m.burnAt = o.optLong("burnAt", 0);
        m.read = true; // 历史/下发消息默认视为已读（已读回执另由 /api/read 同步给发送方）
        // 引用回复（后端 replyTo / replySnippet）
        m.replyToId = o.optString("replyTo", "");
        m.replyToText = o.optString("replySnippet", "");
        // 群@提及（后端 atList：被@的 PIN 列表）
        try {
            org.json.JSONArray al = o.optJSONArray("atList");
            if (al != null) for (int i = 0; i < al.length(); i++) m.atList.add(al.optString(i));
        } catch (Exception ignored) {}
        // 表情回应：后端聚合 [{emoji, pins:[pin...]}] → 本地 {emoji: count}
        m.reactions = reactionsArrayToLocal(o.optJSONArray("reactions"));
        // 已读详情：后端 read 数组（已读成员 PIN 列表），群聊用于「谁已读」
        try {
            org.json.JSONArray rd = o.optJSONArray("read");
            if (rd != null) for (int i = 0; i < rd.length(); i++) m.readBy.add(rd.optString(i));
        } catch (Exception ignored) {}
        // v1.14.0：转发 / 编辑 / 群发送者名
        m.senderName = o.optString("senderName", "");
        m.forwarded = o.optBoolean("forwarded", false);
        m.forwardFrom = o.optString("forwardFrom", "");
        m.edited = o.optBoolean("edited", false);
        // 消息类型（text / file）
        m.kind = "file".equals(o.optString("type", "")) ? "file" : "text";
        JSONObject f = o.optJSONObject("file");
        if (f != null && !f.optString("url", "").isEmpty()) {
            m.kind = "file";
            String url = f.optString("url", "");
            String q = "";
            if (token != null && !token.isEmpty()) {
                try { q = "?token=" + enc(token); } catch (Exception ignored) { q = ""; }
            }
            m.fileUrl = baseUrl + url + q;
            m.fileName = f.optString("name", "");
            m.mime = f.optString("mime", "");
            m.fileSize = f.optLong("size", 0);
            // v1.39.0：服务端返回 encFile=true 时文件内容/文件名都是会话密钥密文，需本地解密后展示
            m.encFile = o.optBoolean("encFile", false) || f.optBoolean("encFile", false);
        }
        // 我方消息的发送状态（基于服务端 delivered / read 数组）
        if (m.mine) {
            boolean d = o.optJSONArray("delivered") != null && o.optJSONArray("delivered").length() > 0;
            boolean r = o.optJSONArray("read") != null && o.optJSONArray("read").length() > 0;
            if (!m.groupId.isEmpty()) {
                m.status = d ? Message.STATUS_DELIVERED : Message.STATUS_SENDING; // 群不显示已读双勾
            } else {
                m.status = r ? Message.STATUS_READ : (d ? Message.STATUS_DELIVERED : Message.STATUS_SENDING);
            }
        }
        return m;
    }

    private String enc(String s) throws Exception {
        return URLEncoder.encode(s == null ? "" : s, "UTF-8");
    }

    private static byte[] readAll(InputStream is) throws IOException {
        java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
        return bos.toByteArray();
    }
}
