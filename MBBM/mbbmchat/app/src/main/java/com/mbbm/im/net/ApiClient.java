package com.mbbm.im.net;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

import com.mbbm.im.model.Moment;
import com.mbbm.im.model.MomentComment;
import com.mbbm.im.model.ScheduledMessage;

import org.webrtc.PeerConnection;

public final class ApiClient {
    public static final String BASE = "https://chat.mbbm.asia"; // production backend

    public static class ApiException extends Exception {
        public final int code;
        public final String bizCode;

        public ApiException(int code, String message, String bizCode) {
            super(message);
            this.code = code;
            this.bizCode = (bizCode == null) ? "" : bizCode;
        }

        public ApiException(int code, String message) {
            this(code, message, "");
        }
    }

    // ---- 小莓 AI 流式对话回调 ----
    public interface AiStream {
        void onStart();

        void onChunk(String delta);

        void onDone(String full);

        void onError(String msg);
    }

    private static String call(String method, String path, String token, JSONObject body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(BASE + path).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(15000);
        c.setReadTimeout(15000);
        c.setRequestProperty("Content-Type", "application/json");
        if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
        if (body != null) {
            c.setDoOutput(true);
            try (OutputStream os = c.getOutputStream()) {
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
        }
        int code = c.getResponseCode();
        InputStream is = (code >= 200 && code < 300) ? c.getInputStream() : c.getErrorStream();
        String txt;
        try (BufferedReader r = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String l;
            while ((l = r.readLine()) != null) sb.append(l);
            txt = sb.toString();
        }
        if (code < 200 || code >= 300) {
            String biz = "";
            try { JSONObject ej = new JSONObject(txt); biz = ej.optString("code", ""); } catch (Exception ignored) { /* 非 JSON 错误体 */ }
            throw new ApiException(code, txt, biz);
        }
        return txt;
    }

    private static String get(String path, String token) throws Exception {
        return call("GET", path, token, null);
    }

    private static String post(String path, String token, JSONObject body) throws Exception {
        return call("POST", path, token, body);
    }

    // ---- Cloudflare TURN 短期凭证（后端 /api/turn 实时生成，密钥服务端持有）----
    /** 纯解析：把后端 /api/turn 返回的 {iceServers:[{urls,username,credential}]} 转成可单测的结构。 */
    public static class IceServerSpec {
        public final List<String> urls;
        public final String username;
        public final String credential;
        public IceServerSpec(List<String> urls, String username, String credential) {
            this.urls = urls; this.username = username; this.credential = credential;
        }
    }
    public static List<IceServerSpec> parseTurnServers(JSONObject j) throws Exception {
        List<IceServerSpec> out = new ArrayList<>();
        JSONArray arr = j.optJSONArray("iceServers");
        if (arr == null) return out; // 空：后端未配置 Cloudflare TURN
        for (int i = 0; i < arr.length(); i++) {
            JSONObject s = arr.getJSONObject(i);
            List<String> urls = new ArrayList<>();
            Object uo = s.opt("urls");
            if (uo instanceof JSONArray) {
                JSONArray ua = (JSONArray) uo;
                for (int k = 0; k < ua.length(); k++) urls.add(ua.getString(k));
            } else if (uo instanceof String) {
                urls.add((String) uo);
            }
            if (urls.isEmpty()) continue;
            out.add(new IceServerSpec(urls, s.optString("username", ""), s.optString("credential", "")));
        }
        return out;
    }

    /** 取 Cloudflare TURN 短期凭证并转成 WebRTC IceServer 列表；未配置返回空列表（App 自动降级）。 */
    public static List<PeerConnection.IceServer> getTurnServers(String token) throws Exception {
        JSONObject j = new JSONObject(get("/api/turn", token));
        List<IceServerSpec> specs = parseTurnServers(j);
        List<PeerConnection.IceServer> out = new ArrayList<>();
        for (IceServerSpec spec : specs) {
            PeerConnection.IceServer.Builder b = PeerConnection.IceServer.builder(spec.urls);
            if (!spec.username.isEmpty()) b.setUsername(spec.username);
            if (!spec.credential.isEmpty()) b.setPassword(spec.credential);
            out.add(b.createIceServer());
        }
        return out;
    }

    public static JSONObject login(String pin, String pwd, String devId, String devName) throws Exception {
        JSONObject b = new JSONObject();
        b.put("pin", pin);
        b.put("password", pwd);
        if (devId != null) {
            b.put("device_id", devId);
            b.put("device_name", devName);
        }
        return new JSONObject(post("/api/login", null, b));
    }

    public static JSONObject register(String name, String pwd, String invite, String devId, String devName) throws Exception {
        JSONObject b = new JSONObject();
        b.put("name", name);
        b.put("password", pwd);
        if (invite != null && !invite.isEmpty()) b.put("invite", invite);
        if (devId != null) {
            b.put("device_id", devId);
            b.put("device_name", devName);
        }
        return new JSONObject(post("/api/register", null, b));
    }

    public static JSONObject me(String token) throws Exception {
        return new JSONObject(get("/api/me", token));
    }

    public static JSONObject conversations(String token) throws Exception {
        return new JSONObject(get("/api/conversations", token));
    }

    public static JSONObject directory(String token) throws Exception {
        return new JSONObject(get("/api/directory", token));
    }

    public static JSONObject history(String token, String myPin, String peer) throws Exception {
        return new JSONObject(get("/api/history?pin=" + myPin + "&peer=" + peer, token));
    }

    // ---- 群聊（v1.13.0）：群历史 / 群成员 / 发群消息 ----
    /** 群历史：GET /api/group/history?gid=<groupId>，返回 {messages:[...]}（msgToPublic 形态，发送者键为 from）。 */
    public static JSONObject groupHistory(String token, String gid) throws Exception {
        return new JSONObject(get("/api/group/history?gid=" + gid, token));
    }

    /** 群成员信息：POST /api/group/members {id}，返回 {group:{id,name,owner,members,ekeys}}。 */
    public static JSONObject groupMembers(String token, String id) throws Exception {
        JSONObject b = new JSONObject();
        b.put("id", id);
        return new JSONObject(post("/api/group/members", token, b));
    }

    /** 发群消息：POST /api/send {type:"group", groupId, text, enc:false}（可选 replyTo/replySnippet/forwarded/forwardFrom）。 */
    public static JSONObject groupSend(String token, String groupId, String text,
                                       String replyTo, String replySnippet,
                                       boolean forwarded, String forwardFrom) throws Exception {
        JSONObject b = new JSONObject();
        b.put("type", "group");
        b.put("groupId", groupId);
        b.put("text", text);
        b.put("enc", false);
        if (replyTo != null && !replyTo.isEmpty()) b.put("replyTo", replyTo);
        if (replySnippet != null && !replySnippet.isEmpty()) b.put("replySnippet", replySnippet);
        if (forwarded) {
            b.put("forwarded", true);
            if (forwardFrom != null && !forwardFrom.isEmpty()) b.put("forwardFrom", forwardFrom);
        }
        return new JSONObject(post("/api/send", token, b));
    }

    public static JSONObject send(String token, String toPin, String text) throws Exception {
        return send(token, toPin, text, "", "");
    }

    /** 转发：携带 forwarded + forwardFrom（来源说明），后端已支持持久化并回传。 */
    public static JSONObject send(String token, String toPin, String text,
                                  String replyTo, String replySnippet,
                                  boolean forwarded, String forwardFrom) throws Exception {
        JSONObject b = new JSONObject();
        b.put("to", toPin);
        b.put("text", text);
        b.put("enc", false);
        if (replyTo != null && !replyTo.isEmpty()) b.put("replyTo", replyTo);
        if (replySnippet != null && !replySnippet.isEmpty()) b.put("replySnippet", replySnippet);
        if (forwarded) b.put("forwarded", true);
        if (forwardFrom != null && !forwardFrom.isEmpty()) b.put("forwardFrom", forwardFrom);
        return new JSONObject(post("/api/send", token, b));
    }

    /** 引用回复：携带 replyTo(被引用消息 id) + replySnippet(引用片段)，后端已支持持久化。 */
    public static JSONObject send(String token, String toPin, String text,
                                  String replyTo, String replySnippet) throws Exception {
        JSONObject b = new JSONObject();
        b.put("to", toPin);
        b.put("text", text);
        b.put("enc", false);
        if (replyTo != null && !replyTo.isEmpty()) b.put("replyTo", replyTo);
        if (replySnippet != null && !replySnippet.isEmpty()) b.put("replySnippet", replySnippet);
        return new JSONObject(post("/api/send", token, b));
    }

    // ---- 定时消息：微信完全没有的原生能力 ----
    // 后端 /api/schedule 接受 sendAt(毫秒时间戳) + to + text + type，
    // 入库 scheduled_messages 后由 Cron 每分钟投递（前端无此功能，但安卓原生支持）。
    /** 定时消息（单聊）：原生能力，微信无。后端 /api/schedule 入库后由 Cron 投递。 */
    public static JSONObject scheduleSend(String token, String toPin, String text, long sendAtMillis) throws Exception {
        return scheduleSend(token, toPin, text, sendAtMillis, "", false);
    }

    /** 定时消息（兼容群聊）：isGroup=true 时 type=group 且带 groupId，否则单聊。后端已就绪。 */
    public static JSONObject scheduleSend(String token, String toPin, String text, long sendAtMillis, String groupId, boolean isGroup) throws Exception {
        return scheduleSend(token, toPin, text, sendAtMillis, groupId, isGroup, false, 0);
    }

    /**
     * v1.47.0 加密排期：E2EE 会话必须把密文与 enc=true 一起交给 worker。
     * worker /api/schedule 原生接受 enc 与按秒计的 burnAfter，无需改协议。
     */
    public static JSONObject scheduleSend(String token, String toPin, String text, long sendAtMillis,
                                          String groupId, boolean isGroup, boolean enc, long burnAfterSeconds) throws Exception {
        JSONObject b = new JSONObject();
        b.put("text", text);
        b.put("sendAt", sendAtMillis);
        if (enc) b.put("enc", true);
        if (burnAfterSeconds > 0) b.put("burnAfter", burnAfterSeconds);
        if (isGroup) {
            b.put("type", "group");
            b.put("groupId", groupId);
        } else {
            b.put("type", "direct");
            b.put("to", toPin);
        }
        return new JSONObject(post("/api/schedule", token, b));
    }

    /** 待发送列表：GET /api/scheduled → {scheduled:[...]}（微信无此管理界面）。 */
    public static List<ScheduledMessage> listScheduled(String token) throws Exception {
        JSONObject j = new JSONObject(get("/api/scheduled", token));
        return ScheduledMessage.fromJsonArray(j.optJSONArray("scheduled"));
    }

    /** 取消定时消息：POST /api/scheduled/cancel {id} → {ok}。 */
    public static boolean cancelScheduled(String token, String id) throws Exception {
        JSONObject b = new JSONObject();
        b.put("id", id);
        JSONObject j = new JSONObject(post("/api/scheduled/cancel", token, b));
        return j.optBoolean("ok", false);
    }

    // ---- 账号与安全：邀请码 + 改密码（后端 /api/invite + /api/set-password 已就绪，零改动） ----
    /** 我的邀请码：GET /api/invite → {inviteCode}（后端自动生成，首次访问即写库）。 */
    public static String getInviteCode(String token) throws Exception {
        JSONObject j = new JSONObject(get("/api/invite", token));
        return j.optString("inviteCode", "");
    }

    /** 重新生成邀请码：POST /api/invite → {inviteCode}。 */
    public static String regenerateInvite(String token) throws Exception {
        JSONObject j = new JSONObject(post("/api/invite", token, new JSONObject()));
        return j.optString("inviteCode", "");
    }

    /** 邀请码 → PIN 解析（登录用户）：GET /api/invite/resolve?code=XXX → {pin,name,color}（解析失败抛异常）。 */
    public static JSONObject resolveInviteCode(String token, String code) throws Exception {
        String q = "/api/invite/resolve?code=" + URLEncoder.encode(code, "UTF-8");
        return new JSONObject(get(q, token));
    }

    /** 修改密码：POST /api/set-password {password} → {ok}（后端吊销其他 token）。 */
    public static boolean setPassword(String token, String newPwd) throws Exception {
        JSONObject b = new JSONObject();
        b.put("password", newPwd);
        JSONObject j = new JSONObject(post("/api/set-password", token, b));
        return j.optBoolean("ok", false);
    }

    public static JSONObject deviceList(String token) throws Exception {
        return new JSONObject(get("/api/device/list", token));
    }

    public static JSONObject deviceBind(String token, String devId, String devName) throws Exception {
        JSONObject b = new JSONObject();
        b.put("device_id", devId);
        b.put("device_name", devName);
        return new JSONObject(post("/api/device/bind", token, b));
    }

    // ---- 表情回应（微信同款，但 MBBM 后端已原生支持，安卓补齐 UI）----
    // 后端 /api/message/react 接受 {id, emoji}；emoji=null 表示取消我的回应。
    // 返回 {ok, messageId, reactions:[{emoji, pins}]}（聚合结果，权威）。
    public static JSONObject react(String token, String messageId, String emoji) throws Exception {
        JSONObject b = new JSONObject();
        b.put("id", messageId);
        b.put("emoji", emoji == null ? JSONObject.NULL : emoji);
        return new JSONObject(post("/api/message/react", token, b));
    }

    // ---- 已读回执：标记某条消息我已读（后端 read_by 追加我的 pin）----
    public static void markRead(String token, String messageId) throws Exception {
        JSONObject b = new JSONObject();
        b.put("messageId", messageId);
        post("/api/read", token, b);
    }

    // ---- 撤回 / 删除：scope=all 双向撤回（限 2 分钟内、仅发送者），scope=self 仅自己这侧隐藏 ----
    public static JSONObject deleteMessage(String token, String messageId, String scope) throws Exception {
        JSONObject b = new JSONObject();
        b.put("id", messageId);
        b.put("scope", scope);
        return new JSONObject(post("/api/message/delete", token, b));
    }

    // ---- 主动焚毁单条消息：POST /api/message/burn {id}，服务端立即物理删除并推 burn 事件 ----
    // 权限：发送方 / 接收方 / 群成员均可焚毁自己会话内的该条（后端校验）。
    public static JSONObject burnMessage(String token, String messageId) throws Exception {
        JSONObject b = new JSONObject();
        b.put("id", messageId);
        return new JSONObject(post("/api/message/burn", token, b));
    }

    // ---- 编辑已发消息：仅发送者可编辑，后端保留编辑历史 ----
    public static JSONObject editMessage(String token, String messageId, String text) throws Exception {
        JSONObject b = new JSONObject();
        b.put("id", messageId);
        b.put("text", text);
        return new JSONObject(post("/api/message/edit", token, b));
    }

    // ---- 编辑历史查询：GET /api/message/<id>/edits，仅发送者/接收者可见（群聊限成员）----
    public static JSONObject getMessageEdits(String token, String messageId) throws Exception {
        return new JSONObject(get("/api/message/" + messageId + "/edits", token));
    }

    // ---- 加密频道广播（v1.20.0）：list/discover/create/subscribe/post/history ----
    /** 我拥有的 + 我订阅的频道：GET /api/channels → {owned:[...], subscribed:[...]}。 */
    public static JSONObject listChannels(String token) throws Exception {
        return new JSONObject(get("/api/channels", token));
    }

    /** 公开频道发现：GET /api/channel/discover → {channels:[...]}。 */
    public static JSONObject discoverChannels(String token) throws Exception {
        return new JSONObject(get("/api/channel/discover", token));
    }

    /** 创建频道：POST /api/channel/create {name,desc,enc,ekeys?} → {channel:{...}}。
     *  enc 频道需由主端生成对称密钥并自封装信封后随 ekeys 传入。 */
    public static JSONObject createChannel(String token, String name, String desc, boolean enc, org.json.JSONObject ekeys) throws Exception {
        JSONObject b = new JSONObject();
        b.put("name", name);
        b.put("desc", desc == null ? "" : desc);
        b.put("enc", enc);
        if (ekeys != null) b.put("ekeys", ekeys);
        return new JSONObject(post("/api/channel/create", token, b));
    }

    /** 创建频道（明文频道，无信封）。 */
    public static JSONObject createChannel(String token, String name, String desc, boolean enc) throws Exception {
        return createChannel(token, name, desc, enc, null);
    }

    /** 频道主为新成员分发密钥信封：POST /api/channel/{id}/ekeys {ekeys:{pin:envelope}}。 */
    public static JSONObject channelEkeys(String token, String cid, org.json.JSONObject ekeys) throws Exception {
        JSONObject b = new JSONObject();
        b.put("ekeys", ekeys);
        return new JSONObject(post("/api/channel/" + cid + "/ekeys", token, b));
    }

    /** 订阅频道：POST /api/channel/{id}/subscribe。 */
    public static JSONObject subscribeChannel(String token, String cid) throws Exception {
        return new JSONObject(post("/api/channel/" + cid + "/subscribe", token, new JSONObject()));
    }

    /** 退订频道：POST /api/channel/{id}/unsubscribe（频道主不可退）。 */
    public static JSONObject unsubscribeChannel(String token, String cid) throws Exception {
        return new JSONObject(post("/api/channel/" + cid + "/unsubscribe", token, new JSONObject()));
    }

    /** 频道广播历史：GET /api/channel/{id}/history → {messages:[...], channel:{...}}。 */
    public static JSONObject channelHistory(String token, String cid) throws Exception {
        return new JSONObject(get("/api/channel/" + cid + "/history", token));
    }

    /** 发布频道广播（仅频道主）：POST /api/channel/{id}/post {text,enc} → {message:{...}}。 */
    public static JSONObject postChannel(String token, String cid, String text, boolean enc) throws Exception {
        JSONObject b = new JSONObject();
        b.put("text", text);
        b.put("enc", enc);
        return new JSONObject(post("/api/channel/" + cid + "/post", token, b));
    }

    /** 拉黑成员（仅频道主）：POST /api/channel/{id}/ban {pin} → 同时吊销其 E2EE 信封。 */
    public static JSONObject banChannelMember(String token, String cid, String pin) throws Exception {
        JSONObject b = new JSONObject();
        b.put("pin", pin);
        return new JSONObject(post("/api/channel/" + cid + "/ban", token, b));
    }

    /** 解除拉黑（仅频道主）：POST /api/channel/{id}/unban {pin}。 */
    public static JSONObject unbanChannelMember(String token, String cid, String pin) throws Exception {
        JSONObject b = new JSONObject();
        b.put("pin", pin);
        return new JSONObject(post("/api/channel/" + cid + "/unban", token, b));
    }

    /** 转让频道主（仅频道主）：POST /api/channel/{id}/transfer {pin}（目标须为成员）。 */
    public static JSONObject transferChannelOwner(String token, String cid, String pin) throws Exception {
        JSONObject b = new JSONObject();
        b.put("pin", pin);
        return new JSONObject(post("/api/channel/" + cid + "/transfer", token, b));
    }

    /** 设置频道公告（仅频道主）：POST /api/channel/{id}/announce {text}（≤500字）。 */
    public static JSONObject setChannelAnnouncement(String token, String cid, String text) throws Exception {
        JSONObject b = new JSONObject();
        b.put("text", text == null ? "" : text);
        return new JSONObject(post("/api/channel/" + cid + "/announce", token, b));
    }

    /** 拉取频道最新元数据（含 owner/members/announcement/banned/ekeys）。 */
    public static JSONObject getChannelInfo(String token, String cid) throws Exception {
        return new JSONObject(get("/api/channel/" + cid, token));
    }

    // ---- 小莓 AI：流式对话 ----
    // 后端 /api/ai/chat 透传小莓大脑，返回「纯文本增量流」（已去 SSE 包装），
    // 因此客户端只需逐块读取 InputStream，无需解析 data: 帧。
    public static void aiChat(final String token, final List<JSONObject> messages, final AiStream cb) {
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                JSONObject b = new JSONObject();
                b.put("messages", new JSONArray(messages));
                b.put("web", true);
                b.put("stream", true);
                URL u = new URL(BASE + "/api/ai/chat");
                c = (HttpURLConnection) u.openConnection();
                c.setRequestMethod("POST");
                c.setConnectTimeout(20000);
                c.setReadTimeout(120000);
                c.setRequestProperty("Content-Type", "application/json");
                if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
                c.setDoOutput(true);
                try (OutputStream os = c.getOutputStream()) {
                    os.write(b.toString().getBytes(StandardCharsets.UTF_8));
                }
                int code = c.getResponseCode();
                if (code < 200 || code >= 300) {
                    cb.onError("HTTP " + code);
                    return;
                }
                InputStream is = c.getInputStream();
                BufferedReader r = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
                StringBuilder full = new StringBuilder();
                char[] buf = new char[256];
                int n;
                cb.onStart();
                while ((n = r.read(buf)) != -1) {
                    String delta = new String(buf, 0, n);
                    full.append(delta);
                    cb.onChunk(delta);
                }
                cb.onDone(full.toString());
            } catch (Exception e) {
                cb.onError(e.getMessage() == null ? "ai error" : e.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        }).start();
    }

    // ---- 小莓 AI：文生图 ----
    // 后端 /api/ai/image 返回 {image:'data:image/png;base64,...'}（auth-free）。
    public static String aiImage(String token, String prompt) throws Exception {
        JSONObject b = new JSONObject();
        b.put("prompt", prompt == null ? "" : prompt);
        b.put("size", "1024x1024");
        String txt = post("/api/ai/image", token, b);
        JSONObject j = new JSONObject(txt);
        if (j.has("image")) return j.getString("image");
        if (j.has("error")) throw new Exception(j.getString("error"));
        throw new Exception("no image returned");
    }

    // ---- 小莓 AI：智能回复（v1.38.0，3 条一键发送候选）----
    // 后端 /api/ai/autoreply 基于对方明文消息生成候选；客户端再做归一化去重，保证弹窗候选干净。
    public static List<String> aiAutoreply(String token, String text, String tone) throws Exception {
        JSONObject b = new JSONObject();
        b.put("text", text == null ? "" : text);
        if (tone != null && !tone.trim().isEmpty()) b.put("tone", tone.trim());
        JSONObject j = new JSONObject(post("/api/ai/autoreply", token, b));
        JSONArray arr = j.optJSONArray("suggestions");
        if (arr == null || arr.length() == 0) {
            if (j.has("error")) throw new Exception(j.getString("error"));
            throw new Exception("no suggestions");
        }
        List<String> raw = new java.util.ArrayList<>();
        for (int i = 0; i < arr.length(); i++) raw.add(arr.optString(i, ""));
        return com.mbbm.im.ai.AutoReplySuggester.normalize(raw);
    }

    // ---- 头像：下载（GET /api/avatar/<pin> 二进制）/ 上传（POST /api/avatar JSON base64）----
    public static byte[] getAvatar(String token, String pin) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(BASE + "/api/avatar/" + pin.toUpperCase()).openConnection();
        c.setRequestMethod("GET");
        c.setConnectTimeout(15000);
        c.setReadTimeout(15000);
        if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
        int code = c.getResponseCode();
        if (code == 404) throw new ApiException(404, "no avatar");
        if (code < 200 || code >= 300) throw new ApiException(code, "avatar http " + code);
        InputStream is = c.getInputStream();
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = is.read(buf)) != -1) bos.write(buf, 0, n);
        return bos.toByteArray();
    }

    public static JSONObject uploadAvatar(String token, String mime, String base64Data) throws Exception {
        JSONObject b = new JSONObject();
        b.put("mime", mime == null ? "image/png" : mime);
        b.put("data", base64Data);
        return new JSONObject(post("/api/avatar", token, b));
    }

    // ---- 朋友圈 Moments（v1.14.0，明文 enc:false，复用服务端透明加密；后端零改动）----
    /** 时间线：GET /api/moments?before=<ts>&limit=<n>，返回 moments 列表（momentToPublic 形态）。 */
    public static List<Moment> getMoments(String token, long before, int limit) throws Exception {
        String path = "/api/moments?before=" + before + "&limit=" + limit;
        return Moment.fromJsonArray(new JSONObject(get(path, token)).optJSONArray("moments"));
    }

    /** 增量：GET /api/moments/poll?since=<ts>，返回 since 之后的新动态。 */
    public static List<Moment> pollMoments(String token, long since) throws Exception {
        return Moment.fromJsonArray(new JSONObject(get("/api/moments/poll?since=" + since, token)).optJSONArray("moments"));
    }

    /** 详情：GET /api/moments/<id>。 */
    public static Moment getMoment(String token, String id) throws Exception {
        return Moment.fromJson(new JSONObject(get("/api/moments/" + id, token)).getJSONObject("moment"));
    }

    /** 发帖：POST /api/moments {enc:false, text, images:[{data(base64), mime}]}，viewers 省略（服务端=作者+好友）。 */
    public static Moment postMoment(String token, String text, List<String> imageBase64, List<String> mimeList) throws Exception {
        JSONObject b = new JSONObject();
        b.put("enc", false);
        b.put("text", text == null ? "" : text);
        JSONArray imgs = new JSONArray();
        int n = Math.min(imageBase64 == null ? 0 : imageBase64.size(), mimeList == null ? 0 : mimeList.size());
        for (int i = 0; i < n; i++) {
            JSONObject im = new JSONObject();
            im.put("data", imageBase64.get(i));
            im.put("mime", mimeList.get(i));
            imgs.put(im);
        }
        b.put("images", imgs);
        return Moment.fromJson(new JSONObject(post("/api/moments", token, b)).getJSONObject("moment"));
    }

    /** 删除：DELETE /api/moments/<id>（限作者，服务端校验）。 */
    public static void deleteMoment(String token, String id) throws Exception {
        call("DELETE", "/api/moments/" + id, token, null);
    }

    /** 切换点赞：POST /api/moments/<id>/like，返回最新 liked 状态。 */
    public static boolean likeMoment(String token, String id) throws Exception {
        return new JSONObject(post("/api/moments/" + id + "/like", token, new JSONObject())).optBoolean("liked", false);
    }

    /** 评论：POST /api/moments/<id>/comment {text}，返回新建评论。 */
    public static MomentComment commentMoment(String token, String id, String text) throws Exception {
        JSONObject b = new JSONObject();
        b.put("text", text == null ? "" : text);
        return MomentComment.fromJson(new JSONObject(post("/api/moments/" + id + "/comment", token, b)).getJSONObject("comment"));
    }

    /** 拉取朋友圈图片文件：GET /api/files/<id>（公开展示路由，Bearer 鉴权亦可）。 */
    public static byte[] getFile(String token, String id) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(BASE + "/api/files/" + id).openConnection();
        c.setRequestMethod("GET");
        c.setConnectTimeout(15000);
        c.setReadTimeout(15000);
        if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
        int code = c.getResponseCode();
        if (code < 200 || code >= 300) throw new ApiException(code, "file http " + code);
        InputStream is = c.getInputStream();
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = is.read(buf)) != -1) bos.write(buf, 0, n);
        return bos.toByteArray();
    }
}
