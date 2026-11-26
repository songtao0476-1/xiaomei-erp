package com.mbbm.im.repository;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;

import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.crypto.E2EE;
import com.mbbm.im.db.ChatStore;
import com.mbbm.im.model.Conversation;
import com.mbbm.im.model.Message;
import com.mbbm.im.model.User;
import com.mbbm.im.model.Channel;
import com.mbbm.im.model.ChannelMsg;
import com.mbbm.im.net.ApiClient;
import com.mbbm.im.net.SseClient;
import com.mbbm.im.util.Pref;
import com.mbbm.im.util.RealtimeLogic;

import org.json.JSONObject;
import org.json.JSONArray;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

import javax.crypto.SecretKey;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 协调层：串联 集群 API（MbbmClient）+ 本地缓存（ChatStore）+ UI 刷新。
 * 登录后拉取 bootstrap、按需拉历史、SSE 实时收消息；与桌面/Mac/QNAP 同走集群，消息多端同步。
 * 端到端加密（E2EE）与 Web 端 public/app.js 协议一致：ECDH(P-256)+HKDF→AES-256-GCM，
 * 服务器只转发密文、不持有解密密钥，故服务器（含管理员）无法读取明文。
 */
public class ChatRepository {
    private static ChatRepository inst;
    private final Context ctx;
    private final MbbmClient client;
    private final ChatStore store;

    public User me;
    public List<User> contacts = new ArrayList<>();
    public List<MbbmClient.GroupInfo> groups = new ArrayList<>();

    /** 频道缓存（含 ekeys/owner/enc），用于 E2EE 信封派生与分发。 */
    private final Map<String, Channel> channelCache = new HashMap<>();
    /** 我创建的加密频道：原始对称密钥（内存态；重启后可从自身信封重派生）。 */
    private final Map<String, byte[]> channelOwnKeys = new HashMap<>();

    private final Set<OnDataChanged> listeners = new HashSet<>();
    private volatile ChatListener chatListener;
    private ChannelListener channelListener;
    private volatile String currentChatKey;

    // v1.42.0 实时同步响应：
    // ① SSE 回调默认在主线程，旧实现把 E2EE 解密 + SQLite 写入都压在主线程，突发消息会卡住气泡动画与滚动；
    //    改用单线程按顺序处理，既离开主线程又不打乱事件顺序。
    private final ExecutorService realtimeIncoming = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "sse-incoming");
        t.setDaemon(true);
        return t;
    });
    // ② 突发多条消息时会话列表不需要每条都重排，合并到一帧内一次通知。
    private final Handler uiHandler = new Handler(Looper.getMainLooper());
    private final Object notifyLock = new Object();
    private boolean notifyPending = false;

    /** 频道广播实时回调（ChannelActivity 注册，接收 channel_message 推送）。 */
    public interface ChannelListener {
        void onChannelMessage(String channelId, ChannelMsg msg);

        /** 频道元数据变更（owner/announcement/banned 等 SSE 推送后回调，供 UI 即时刷新）。default 以兼容旧实现。 */
        default void onChannelMeta(String channelId, Channel ch) {
        }
    }

    public void setChannelListener(ChannelListener l) { channelListener = l; }
    /** 打开会话时、执行 markRead 之前捕获的首条未读消息 id（用于未读分隔线定位）。 */
    public String firstUnreadIdAtOpen = null;

    // ---- E2EE 状态 ----
    private final Map<String, SecretKey> convKeys = new HashMap<>();   // 会话密钥缓存
    private final Map<String, String> pubkeyCache = new HashMap<>();   // pin -> 公钥(SPKI base64)
    private final Object cryptoLock = new Object();
    private boolean e2eeReady = false;
    private long pendingTtl = 0; // 下次发送使用的阅后即焚时长（毫秒）
    public void setBurnTtl(long ttl) { pendingTtl = ttl; }

    // ---- 实时流：v1.44.0 WS 优先（DO 毫秒级直推），握手失败回退 SSE，且单通道互斥 ----
    private com.mbbm.im.net.WsClient wsClient;
    private SseClient sseClient;
    private boolean sseWasConnected = false;
    private boolean sseFallbackChosen = false;   // 回退后同一进程不再重启 WS，防双通道重复投递
    private String realtimeFingerprint = "";     // token|pin|baseUrl 变化即重建通道，防换号串号

    /** 本次进程是否已做过一次 bootstrap（warmupSession 幂等用，避免进入主界面重复全量刷新）。
     *  同一进程内仅首次登录/冷启动触发一次全量拉取，其后依赖 SSE 增量同步。 */
    private boolean bootstrapped = false;

    public interface OnDataChanged {
        void onChanged();
    }

    /**
     * v1.39.0 接收端 E2EE 文件字节来源：下载密文 → 会话密钥解密 → 返回内存明文。
     * 零明文落盘（不写临时文件）；调用方负责展示生命周期。
     * 需在后台线程调用（含网络下载）。
     */
    public byte[] openFileBytes(Message m) throws Exception {
        if (m == null || (m.fileUrl == null || m.fileUrl.isEmpty())) {
            throw new IllegalArgumentException("empty file url");
        }
        byte[] wire = download(m.fileUrl);
        if (!m.encFile) return wire; // 明文文件（非 E2EE）原样返回
        SecretKey ck = getConvKey(m.convKey(client.getPin()));
        if (ck == null) throw new IllegalStateException("会话密钥不可用，无法解密文件");
        return E2EE.fileOpenBytes(ck, wire);
    }

    /** v1.39.0：看图器按消息 id 取解密字节（从本地库定位密文来源，零明文落盘）。 */
    public byte[] openFileBytesById(String msgId) throws Exception {
        Message m = store.getMessageById(msgId);
        if (m == null) throw new IllegalArgumentException("消息不存在: " + msgId);
        return openFileBytes(m);
    }

    /** v1.41.0：按 id 取消息元信息（看图器 E2EE 保存时取原始 mime，避免一律存成 jpeg）。 */
    public Message findMessageById(String id) {
        return store.getMessageById(id);
    }

    /** v1.41.0：E2EE 会话下 fileName 本身是密文，打开前用发送方同一会话密钥还原可读名。 */
    public String openFileName(Message m) {
        if (m == null) return "file";
        String raw = m.fileName;
        if (!m.encFile || raw == null || raw.isEmpty()) {
            return (raw == null || raw.isEmpty()) ? "file" : raw;
        }
        try {
            SecretKey ck = getConvKey(m.convKey(client.getPin()));
            if (ck != null) return E2EE.aesDecrypt(ck, raw);
        } catch (Exception ignored) {
        }
        return "加密文件";
    }

    public interface ChatListener {
        void onNewMessage(Message m);

        void onReceipt(String messageId);

        void onTyping(String from, boolean isTyping);

        void onRecalled(String id);

        /** \u5bf9\u65b9\u622a\u5c4f\u544a\u8b66\uff08default\uff1a\u65e7\u5b9e\u73b0\u7c7b\u65e0\u9700\u6539\u52a8\uff09\u3002 */
        default void onScreenshotAlert(String from, boolean isGroup) {
        }

        /** 发送失败：v1.46.0 起保留气泡并标红「点击重发」（default：旧实现类无需改动）。 */
        default void onMessageFailed(String id) {
        }

        /** 重发中：把失败气泡恢复为「发送中」（default：旧实现类无需改动）。 */
        default void onMessageResending(String id) {
        }

        /** 发送成功：用真实消息替换 UI 中的「发送中」临时气泡（default：旧实现类无需改动）。 */
        default void onMessageSucceeded(String tmpId, Message real) {
        }

        /** 表情回应更新（来自 SSE react 事件或本地操作）：messageId + 本地格式 {emoji:count} JSON。 */
        default void onReactions(String messageId, String reactionsJson) {
        }
    }

    public static ChatRepository get(Context c) {
        if (inst == null) inst = new ChatRepository(c.getApplicationContext());
        return inst;
    }

    private ChatRepository(Context c) {
        ctx = c.getApplicationContext();
        client = MbbmClient.get();
        store = new ChatStore(ctx);
    }

    public MbbmClient client() {
        return client;
    }

    public ChatStore store() {
        return store;
    }

    public void addListener(OnDataChanged l) {
        listeners.add(l);
    }

    public void removeListener(OnDataChanged l) {
        listeners.remove(l);
    }

    private void notifyListeners() {
        for (OnDataChanged l : listeners) l.onChanged();
    }

    /** SSE 高频事件专用：100ms 内的多条消息/回执只触发一次会话列表重排（仍在主线程通知 UI）。 */
    private void notifyListenersSoon() {
        synchronized (notifyLock) {
            if (notifyPending) return;
            notifyPending = true;
            uiHandler.postDelayed(() -> {
                synchronized (notifyLock) { notifyPending = false; }
                notifyListeners();
            }, RealtimeLogic.NOTIFY_COALESCE_MS);
        }
    }

    // ---------------- 登录 / 引导 ----------------

    public void login(String pin, String pw, MbbmClient.Callback<User> cb) {
        client.runInBg(() -> {
            try {
                // 设备-PIN 自动绑定：注入本机设备上下文，服务端据此登记/复用设备
                client.setDeviceContext(
                        com.mbbm.im.util.DeviceUtil.getDeviceId(ctx),
                        com.mbbm.im.util.DeviceUtil.getDeviceName(ctx),
                        com.mbbm.im.util.DeviceUtil.getDeviceModel(),
                        com.mbbm.im.util.DeviceUtil.getDeviceOs());
                User me = client.login(pin, pw);
                Pref.set(ctx, Pref.K_TOKEN, client.getToken());
                Pref.set(ctx, Pref.K_PIN, client.getPin());
                Pref.set(ctx, Pref.K_NAME, me.name);
                Pref.set(ctx, Pref.K_COLOR, me.color);
                cacheDevices(client.getMyDevices()); // 缓存已绑设备清单（供「我的设备」离线展示）
                this.me = me;
                registerE2EE(); // 生成/上传本机 E2EE 密钥对
                client.runOnUi(() -> cb.onResult(me));
            } catch (Exception e) {
                client.runOnUi(() -> cb.onError(e));
            }
        });
    }

    /** 将设备清单缓存到本地（JSON），「我的设备」页离线可读。 */
    private void cacheDevices(List<MbbmClient.DeviceInfo> list) {
        try {
            org.json.JSONArray arr = new org.json.JSONArray();
            for (MbbmClient.DeviceInfo d : list) {
                org.json.JSONObject o = new org.json.JSONObject();
                o.put("id", d.id);
                o.put("name", d.name);
                o.put("model", d.model);
                o.put("current", d.current);
                o.put("lastSeen", d.lastSeen);
                arr.put(o);
            }
            Pref.set(ctx, Pref.K_DEVICES, arr.toString());
        } catch (Exception ignored) {}
    }

    /** 读取本地缓存的设备清单（离线兜底）。 */
    public List<MbbmClient.DeviceInfo> getCachedDevices() {
        List<MbbmClient.DeviceInfo> list = new ArrayList<>();
        String raw = Pref.get(ctx, Pref.K_DEVICES, "");
        if (raw.isEmpty()) return list;
        try {
            org.json.JSONArray arr = new org.json.JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                org.json.JSONObject o = arr.getJSONObject(i);
                MbbmClient.DeviceInfo d = new MbbmClient.DeviceInfo();
                d.id = o.optString("id", "");
                d.name = o.optString("name", d.id);
                d.model = o.optString("model", "");
                d.current = o.optBoolean("current", false);
                d.lastSeen = o.optLong("lastSeen", 0);
                list.add(d);
            }
        } catch (Exception ignored) {}
        return list;
    }

    public void loadBootstrap(MbbmClient.Callback<MbbmClient.Bootstrap> cb) {
        client.runInBg(() -> {
            try {
                MbbmClient.Bootstrap bs = client.bootstrap();
                this.me = bs.me;
                this.contacts = bs.contacts;
                this.groups = bs.groups;
                for (User u : contacts) store.upsertPeer(u);
                primeCrypto(); // 填充公钥缓存 + 预派生群密钥
                client.runOnUi(() -> {
                    if (cb != null) cb.onResult(bs);
                    notifyListeners();
                });
            } catch (Exception e) {
                client.runOnUi(() -> {
                    if (cb != null) cb.onError(e);
                });
            }
        });
    }

    /** 登录后生成（或复用）本机 E2EE 密钥对；仅在「本机首次生成」时才上传公钥，
     *  避免每次登录都覆盖服务端 pubkey 而破坏其它端（如 Web）的 E2EE 互通。 */
    private void registerE2EE() {
        try {
            boolean fresh = E2EE.ensureKeyPair(ctx, client.getPin());
            if (fresh) {
                try {
                    client.putPubKey(E2EE.getPublicKeyB64(client.getPin()));
                } catch (Exception ignored) {
                }
            }
            synchronized (cryptoLock) {
                e2eeReady = true;
            }
        } catch (Exception e) {
            synchronized (cryptoLock) {
                e2eeReady = false;
            }
        }
    }

    /** 填充公钥缓存，并预派生所有群的会话密钥（避免收消息热路径再走网络）。 */
    private void primeCrypto() {
        synchronized (cryptoLock) {
            for (User u : contacts) {
                if (u.pubkey != null && !u.pubkey.isEmpty()) pubkeyCache.put(u.pin.toUpperCase(), u.pubkey);
            }
            String myPin = client.getPin();
            myPin = (myPin == null) ? "" : myPin.toUpperCase();
            for (MbbmClient.GroupInfo g : groups) {
                String wrap = g.ekeys.get(myPin);
                if (wrap == null || wrap.isEmpty()) continue;
                try {
                    String ownerPub = pubkeyCache.get(g.owner.toUpperCase());
                    if (ownerPub == null || ownerPub.isEmpty()) {
                        ownerPub = client.lookupPub(g.owner); // 后台调用，安全
                        if (ownerPub != null && !ownerPub.isEmpty()) pubkeyCache.put(g.owner.toUpperCase(), ownerPub);
                    }
                    if (ownerPub != null && !ownerPub.isEmpty()) {
                        convKeys.put("g:" + g.id, E2EE.deriveGroupKey(myPin, wrap, ownerPub));
                    }
                } catch (Exception ignored) {
                }
            }
        }
    }

    /**
     * 取得会话密钥（带缓存）；返回 null 表示对方/群未启用 E2EE，调用方应降级为明文。
     * 仅基于已缓存的数据计算（公钥缓存与群密钥已在 primeCrypto 预派生），不触网，可在 UI 线程安全调用。
     */
    private SecretKey getConvKey(String key) {
        synchronized (cryptoLock) {
            SecretKey k = convKeys.get(key);
            if (k != null) return k;
            if (!e2eeReady) return null;
            try {
                if (key.startsWith("d:")) {
                    String peer = key.substring(2).toUpperCase();
                    String peerPub = pubkeyCache.get(peer);
                    if (peerPub != null && !peerPub.isEmpty()) {
                        k = E2EE.deriveDirectKey(client.getPin(), peerPub);
                        convKeys.put(key, k);
                    }
                }
                // 群密钥已在 primeCrypto 预派生；此处不再触网兜底
            } catch (Exception ignored) {
            }
            return k;
        }
    }

    /** 按群 ID 查找内存群信息（全局搜索解析会话名用）。 */
    public MbbmClient.GroupInfo getGroup(String gid) {
        if (gid == null) return null;
        for (MbbmClient.GroupInfo g : groups) if (g.id.equals(gid)) return g;
        return null;
    }

    // ========== 频道 E2EE（v1.26.0）：密钥信封派生 / 分发 / 吊销 ==========

    /** 缓存频道（含 ekeys/owner/enc）并预派生本机频道对称密钥到 convKeys["c:"+id]。
     *  频道主额外把频道原始对称密钥存入 channelOwnKeys，供后续为新成员封装信封。 */
    public void cacheChannel(Channel c) {
        if (c == null || c.id == null || c.id.isEmpty()) return;
        synchronized (cryptoLock) {
            channelCache.put(c.id.toUpperCase(), c);
            if (c.enc) deriveChannelKey(c);
        }
    }

    /** 从频道信封派生本机会话密钥；若我是频道主，顺带缓存原始对称密钥。 */
    private void deriveChannelKey(Channel c) {
        if (!c.enc) return;
        String myPin = (client.getPin() == null) ? "" : client.getPin().toUpperCase();
        String wrap = c.ekeys.get(myPin);
        if (wrap == null || wrap.isEmpty()) return;
        try {
            String ownerPub = pubkeyCache.get(c.owner.toUpperCase());
            if (ownerPub == null || ownerPub.isEmpty()) {
                ownerPub = client.lookupPub(c.owner);
                if (ownerPub != null && !ownerPub.isEmpty()) pubkeyCache.put(c.owner.toUpperCase(), ownerPub);
            }
            if (ownerPub != null && !ownerPub.isEmpty()) {
                SecretKey ck = E2EE.deriveGroupKey(myPin, wrap, ownerPub);
                convKeys.put("c:" + c.id, ck);
                if (c.mine && ck.getEncoded() != null) channelOwnKeys.put(c.id.toUpperCase(), ck.getEncoded());
            }
        } catch (Exception ignored) {
        }
    }

    /** 取频道对称密钥（UI 线程安全；null 表示未启用 E2EE，调用方应降级明文）。 */
    public SecretKey getChannelKey(String cid) {
        if (cid == null) return null;
        synchronized (cryptoLock) {
            return convKeys.get("c:" + cid.toUpperCase());
        }
    }

    /** SSE `channel` 事件分发：subscribe（主为新成员发信封）/ ekeys（成员重派生）/ owner / announcement / banned（吊销）。 */
    private void handleChannelEvent(JSONObject d) {
        String action = d.optString("action", "");
        String cid = d.optString("channelId", "").toUpperCase();
        if (cid.isEmpty()) return;
        if ("subscribe".equals(action)) {
            final Channel ch = channelCache.get(cid);
            final String memberPin = d.optString("pin", "").toUpperCase();
            if (ch != null && ch.mine && !memberPin.isEmpty()) {
                client.runInBg(() -> issueChannelEnvelope(ch, memberPin));
            }
        } else if ("ekeys".equals(action)) {
            final Channel ch = channelCache.get(cid);
            if (ch != null) deriveChannelKey(ch); // 信封已更新，重派生本机密钥
        } else if ("owner".equals(action)) {
            // 转让频道主：更新缓存的 owner / mine
            final Channel ch = channelCache.get(cid);
            if (ch != null) {
                String newOwner = d.optString("owner", "").toUpperCase();
                if (!newOwner.isEmpty()) {
                    ch.owner = newOwner;
                    ch.mine = ch.isOwner(client.getPin());
                }
                final Channel snap = ch;
                client.runOnUi(() -> { if (channelListener != null) channelListener.onChannelMeta(cid, snap); });
            }
        } else if ("announcement".equals(action)) {
            // 公告变更
            final Channel ch = channelCache.get(cid);
            if (ch != null) {
                ch.announcement = d.optString("announcement", "");
                final Channel snap = ch;
                client.runOnUi(() -> { if (channelListener != null) channelListener.onChannelMeta(cid, snap); });
            }
        } else if ("banned".equals(action)) {
            // 拉黑：更新缓存成员/黑名单，并吊销其频道密钥；若被拉黑的是我，标记已从频道移除
            final Channel ch = channelCache.get(cid);
            final String target = d.optString("pin", "").toUpperCase();
            if (ch != null && !target.isEmpty()) {
                ch.members.remove(target);
                if (!ch.banned.contains(target)) ch.banned.add(target);
                if (target.equals((client.getPin() == null ? "" : client.getPin().toUpperCase()))) {
                    synchronized (cryptoLock) { convKeys.remove("c:" + cid); }
                }
                final Channel snap = ch;
                client.runOnUi(() -> { if (channelListener != null) channelListener.onChannelMeta(cid, snap); });
            } else {
                synchronized (cryptoLock) { convKeys.remove("c:" + cid); }
                channelCache.remove(cid);
            }
        }
    }

    /** 取缓存的频道元数据（ChannelManageActivity 读取 members/banned/owner 用）。 */
    public Channel getCachedChannel(String cid) {
        if (cid == null) return null;
        synchronized (cryptoLock) {
            return channelCache.get(cid.toUpperCase());
        }
    }

    /** 频道主为新订阅成员生成并分发密钥信封（ECDH(主私钥,成员公钥) 封装频道对称密钥）。 */
    private void issueChannelEnvelope(Channel ch, String memberPin) {
        try {
            byte[] raw = channelOwnKeys.get(ch.id.toUpperCase());
            if (raw == null) {
                // 重启后内存丢失：从自身信封重派生
                String myPin = (client.getPin() == null) ? "" : client.getPin().toUpperCase();
                String ownWrap = ch.ekeys.get(myPin);
                if (ownWrap == null || ownWrap.isEmpty()) return;
                String ownerPub = pubkeyCache.get(ch.owner.toUpperCase());
                if (ownerPub == null || ownerPub.isEmpty()) {
                    ownerPub = client.lookupPub(ch.owner);
                    if (ownerPub != null && !ownerPub.isEmpty()) pubkeyCache.put(ch.owner.toUpperCase(), ownerPub);
                }
                if (ownerPub == null || ownerPub.isEmpty()) return;
                SecretKey ck = E2EE.deriveGroupKey(myPin, ownWrap, ownerPub);
                raw = ck.getEncoded();
                if (raw == null) return;
                channelOwnKeys.put(ch.id.toUpperCase(), raw);
            }
            String memberPub = client.lookupPub(memberPin);
            if (memberPub == null || memberPub.isEmpty()) return;
            String envelope = E2EE.wrapKey(client.getPin(), memberPub, raw);
            org.json.JSONObject ek = new org.json.JSONObject();
            ek.put(memberPin, envelope);
            ApiClient.channelEkeys(client.getToken(), ch.id, ek);
        } catch (Exception ignored) {
        }
    }

    /** 若消息为端到端加密，则用本地私钥解密为明文（本地信任域存明文）。 */
    private void decryptIfNeeded(Message m) {
        if (!m.enc) return;
        try {
            SecretKey ck = getConvKey(m.convKey(client.getPin()));
            if (ck != null) m.text = E2EE.aesDecrypt(ck, m.text);
            else m.text = "🔒 无法解密";
        } catch (Exception e) {
            m.text = "🔒 无法解密";
        }
    }

    /** 收到他人新消息时短振动提示。 */
    private void vibrate() {
        try {
            Vibrator v;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm == null) return;
                v = vm.getDefaultVibrator();
            } else {
                v = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (v == null || !v.hasVibrator()) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                v.vibrate(VibrationEffect.createOneShot(120, VibrationEffect.DEFAULT_AMPLITUDE));
            } else {
                v.vibrate(120);
            }
        } catch (Exception ignored) {
        }
    }

    /**
     * \u4e0a\u62a5\u672c\u673a\u622a\u5c4f\uff0c\u8ba9\u4f1a\u8bdd\u5bf9\u7aef\u6536\u5230\u9707\u52a8\u63d0\u9192\u3002\u5931\u8d25\u9759\u9ed8\uff08\u4e0d\u5f71\u54cd\u672c\u673a\u4f7f\u7528\uff09\u3002
     */
    public void notifyScreenshot(String convKey, boolean isGroup) {
        client.runInBg(() -> {
            try {
                client.notifyScreenshot(convKey, isGroup);
            } catch (Exception ignored) {
            }
        });
    }

    /** 启动实时流（v1.44.0：WS 优先走 Durable Object 毫秒级直推，握手失败回退 SSE）。幂等。
     *  凭据/baseUrl 变化即重建通道；回退后同一进程保持 SSE 单通道，避免双通道重复投递。 */
    public void startRealtime() {
        final String tk = client.getToken();
        if (tk == null || tk.isEmpty()) return;
        final String pin = client.getPin();
        final String base = client.getBaseUrl();
        final String fp = tk + "|" + (pin == null ? "" : pin) + "|" + (base == null ? "" : base);
        if (!fp.equals(realtimeFingerprint)) {
            realtimeFingerprint = fp;
            stopRealtimeClients(); // 换号/换服务器：旧 token 的通道必须立刻停掉
        }
        if (sseFallbackChosen) { startSse(tk); return; }
        if (wsClient != null) { wsClient.connect(); return; }
        if (sseClient != null) { sseClient.connect(); return; }
        if (pin == null || pin.isEmpty()) { startSse(tk); return; } // 无 pin 无法建 WS URL，直接 SSE

        wsClient = new com.mbbm.im.net.WsClient(base, pin, tk,
                new com.mbbm.im.net.WsClient.WsListener() {
                    @Override public void onEvent(String type, JSONObject data) { dispatchRealtimeEvent(type, data); }
                    @Override public void onState(boolean connected) { onRealtimeState(connected); }
                    @Override public void onFallback() { fallbackToSse(tk); }
                });
        wsClient.connect();
    }

    /** WS 判定不可用：停掉并丢弃 WS 实例，本进程后续只走 SSE。 */
    private void fallbackToSse(String tk) {
        sseFallbackChosen = true;
        com.mbbm.im.net.WsClient old = wsClient;
        wsClient = null;
        if (old != null) old.disconnect();
        startSse(tk);
    }

    /** SSE 回退通道（WS 握手失败 / 无 pin）：与 WS 共用同一事件分发与状态处理。幂等。 */
    private void startSse(String tk) {
        if (sseClient != null) { sseClient.connect(); return; }
        // v1.44.0：自定义服务器必须连自己的 /api/stream，不能拿它的 token 去连官方域名。
        sseClient = new SseClient(client.getBaseUrl(), tk, new SseClient.SseListener() {
            @Override public void onEvent(String event, JSONObject data) { dispatchRealtimeEvent(event, data); }
            @Override public void onState(boolean connected) { onRealtimeState(connected); }
        });
        sseClient.connect();
    }

    /** 退出登录/换号时停止实时流，防旧账号事件继续投递到新会话。 */
    public void stopRealtime() {
        stopRealtimeClients();
        realtimeFingerprint = "";
        sseFallbackChosen = false;
        sseWasConnected = false;
    }

    private void stopRealtimeClients() {
        com.mbbm.im.net.WsClient w = wsClient;
        wsClient = null;
        if (w != null) w.disconnect();
        SseClient s = sseClient;
        sseClient = null;
        if (s != null) s.disconnect();
    }

    /** WS / SSE 两条通道共用的连接状态处理：从断线恢复时补拉遗漏消息与会话摘要。 */
    private void onRealtimeState(boolean connected) {
        if (connected && !sseWasConnected && currentChatKey != null) {
            try { catchUp(currentChatKey); } catch (Exception ignored) { /* 追赶失败不影响流 */ }
        }
        if (connected && !sseWasConnected) {
            catchUpConversations();
        }
        sseWasConnected = connected;
    }

    /** WS / SSE 两条通道共用的事件分发（与 v1.42.0 单线程模型一致：message 落 realtimeIncoming）。 */
    private void dispatchRealtimeEvent(String event, JSONObject data) {
        if (data == null) return;
        if ("message".equals(event)) {
            // 解密 + 落库放到单线程池（保序），UI 回抛由 handleIncoming 自己负责
            realtimeIncoming.execute(() -> handleIncoming(data));
        } else if ("receipt".equals(event)) {
            String mid = data.optString("messageId", "");
            String type = data.optString("type", "");
            if ("read".equals(type) && !mid.isEmpty()) {
                store.markReadById(mid);
                store.markStatus(mid, Message.STATUS_READ); // 对方已读 → 双勾变红
                if (chatListener != null) chatListener.onReceipt(mid);
                notifyListenersSoon();
            }
        } else if ("typing".equals(event)) {
            String from = data.optString("from", "");
            boolean isTyping = data.optBoolean("isTyping", false);
            if (chatListener != null) chatListener.onTyping(from, isTyping);
        } else if ("delete".equals(event)) {
            String mid = data.optString("id", "");
            if (!mid.isEmpty()) {
                store.markRecalled(mid);
                if (chatListener != null) chatListener.onRecalled(mid);
                notifyListenersSoon();
            }
        } else if ("burn".equals(event)) {
            String mid = data.optString("id", "");
            if (!mid.isEmpty()) {
                store.deleteMsg(mid);
                if (chatListener != null) chatListener.onRecalled(mid);
                notifyListenersSoon();
            }
        } else if ("react".equals(event)) {
            String mid = data.optString("messageId", "");
            if (!mid.isEmpty()) {
                org.json.JSONArray rarr = data.optJSONArray("reactions");
                org.json.JSONObject jo = new org.json.JSONObject();
                if (rarr != null) for (int i = 0; i < rarr.length(); i++) {
                    org.json.JSONObject x = rarr.optJSONObject(i);
                    if (x == null) continue;
                    String em = x.optString("emoji", "");
                    org.json.JSONArray pins = x.optJSONArray("pins");
                    int cnt = pins != null ? pins.length() : 0;
                    if (!em.isEmpty() && cnt > 0) { try { jo.put(em, cnt); } catch (Exception ignored) {} }
                }
                String json = jo.length() > 0 ? jo.toString() : "";
                store.markReactions(mid, json);
                if (chatListener != null) chatListener.onReactions(mid, json);
                notifyListenersSoon();
            }
        } else if ("screenshot_alert".equals(event)) {
            String from = data.optString("from", "");
            boolean g = data.optBoolean("isGroup", false);
            if (chatListener != null) chatListener.onScreenshotAlert(from, g);
        } else if ("device_command".equals(event)) {
            com.mbbm.im.security.AntiTheftManager.handle(ctx, data);
        } else if ("device_report".equals(event)) {
            notifyAntiTheftReport(data);
        } else if ("contact-added".equals(event) || "group".equals(event)) {
            loadBootstrap(null);
        } else if ("call-invite".equals(event)) {
            handleCallInvite(data);
        } else if ("call-answer".equals(event) || "call-ice".equals(event)
                || "call-reject".equals(event) || "call-hangup".equals(event)) {
            // 1:1 通话信令（answer/ice/reject/hangup）转发给当前活跃的通话页
            com.mbbm.im.call.CallBus.get().deliver(event, data);
        } else if ("presence".equals(event)) {
            handlePresence(data);
        } else if ("conv-settings".equals(event)) {
            // 其它设备的会话置顶/免打扰变更 → 实时同步到本端（避免「网页版改了、安卓无感」的设置不同步）
            String peer = data.optString("peer", "").toUpperCase().trim();
            if (!peer.isEmpty()) {
                boolean g = peer.startsWith("G:");
                String key = (g ? "g:" : "d:") + (peer.indexOf(':') >= 0 ? peer.substring(peer.indexOf(':') + 1) : peer);
                if (data.has("pinned")) store.setPinned(key, data.optBoolean("pinned"));
                if (data.has("muted")) store.setMuted(key, data.optBoolean("muted"));
                notifyListenersSoon(); // 会话列表重排（置顶优先 / 免打扰标记）
            }
        } else if ("channel".equals(event)) {
            handleChannelEvent(data);
        } else if ("channel_message".equals(event)) {
            // 频道广播实时推送：{channelId, channelName, message:{...}}
            JSONObject msgObj = data.optJSONObject("message");
            String cid = data.optString("channelId", "");
            if (msgObj != null && channelListener != null) {
                ChannelMsg cm = ChannelMsg.fromJson(msgObj);
                cm.channelId = cid;
                channelListener.onChannelMessage(cid, cm);
            }
        }
    }

    /** 登录态预热（v1.29.0 登录提速核心）：已持有 token 时调用，幂等。
     *  ① 确保 SSE 实时连接建立（热登录 / 冷启动统一入口）；
     *  ② 后台并行拉一次 bootstrap（contacts/groups + 群密钥预热），同进程仅首次触发一次，
     *     后续依赖 SSE 增量。此方法不阻塞调用线程（bootstrap 内部已自行起后台线程）。
     *  UI 先行：进入主界面不再等 bootstrap 网络往返，列表即时渲染本地缓存、数据就绪后 notifyListeners 自动刷新。 */
    public void warmupSession() {
        String tk = client.getToken();
        if (tk == null || tk.isEmpty()) return;
        startRealtime(); // 幂等：已有实例则只确保 connect
        boolean needBootstrap;
        synchronized (cryptoLock) {
            needBootstrap = !bootstrapped;
            if (needBootstrap) bootstrapped = true;
        }
        if (needBootstrap) {
            loadBootstrap(null);
        }
    }

    /** 来电（1:1）：拉起来电页；若本机已在通话则自动拒接。与 Web 端 onCallInvite 行为一致。 */
    private void handleCallInvite(JSONObject d) {
        String from = d.optString("from", "");
        String callId = d.optString("callId", "");
        String media = d.optString("media", "audio");
        if (from.isEmpty() || callId.isEmpty()) return;
        // 群通话走 SFU（WebSocket），不经由 SSE call-invite；群 mesh 邀请在安卓端暂不直接处理
        if (!d.optString("groupId", "").isEmpty()) return;
        if (com.mbbm.im.call.CallBus.get().isActive()) {
            // 忙线：自动拒接，避免界面冲突
            try {
                client.postCall(new JSONObject()
                        .put("type", "reject").put("callId", callId)
                        .put("media", media).put("to", from));
            } catch (Exception ignored) {
            }
            return;
        }
        try {
            Intent it = new Intent(ctx, com.mbbm.im.call.CallActivity.class);
            it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            it.putExtra("mode", "direct");
            it.putExtra("peer", from);
            it.putExtra("media", media);
            it.putExtra("role", "callee");
            it.putExtra("callId", callId);
            it.putExtra("sdp", d.optString("sdp", ""));
            ctx.startActivity(it);
        } catch (Exception ignored) {
        }
    }

    /** 联系人实时在线状态变化（来自 SSE presence 推送，后端 /api/status 触发）。更新内存联系人并刷新会话列表。 */
    private void handlePresence(JSONObject d) {
        String pin = d.optString("pin", "").toUpperCase();
        if (pin.isEmpty()) return;
        boolean online = d.optBoolean("online", false);
        String status = d.optString("status", "");
        String pm = d.optString("personalMsg", "");
        for (User u : contacts) {
            if (u.pin != null && u.pin.equalsIgnoreCase(pin)) {
                u.online = online;
                if (!status.isEmpty()) u.status = status;
                if (!pm.isEmpty()) u.personalMsg = pm;
                break;
            }
        }
        notifyListenersSoon();
    }

    /** 阅后即焚：到期从本地删除（不触网）。多端各自倒计时，互不影响。 */
    private void scheduleBurn(Message m) {
        if (m == null || m.ttl <= 0) return;
        if (m.burnAt == 0) m.burnAt = System.currentTimeMillis() + m.ttl;
        store.markBurnAt(m.id, m.burnAt);
        final String id = m.id;
        final long delay = Math.max(0, m.burnAt - System.currentTimeMillis());
        client.runInBg(() -> {
            try { Thread.sleep(delay); } catch (InterruptedException ignored) {}
            store.deleteMsg(id);
            client.runOnUi(() -> notifyListeners());
        });
    }

    /** 失主控制台收到丢失设备回传的位置/照片/状态，转发本地广播供 UI 监听。 */
    private void notifyAntiTheftReport(JSONObject data) {
        try {
            Intent i = new Intent("com.mbbm.im.ANTITHEFT_REPORT");
            i.putExtra("data", data.toString());
            ctx.sendBroadcast(i);
        } catch (Exception ignored) {}
    }

    private void handleIncoming(JSONObject o) {
        Message m = new Message();
        m.id = o.optString("id", "");
        m.from = o.optString("from", "");
        m.to = o.optString("to", "");
        m.groupId = o.optString("groupId", "");
        m.text = o.optString("text", "");
        m.ts = o.optLong("ts", System.currentTimeMillis());
        m.mine = client.getPin() != null && client.getPin().equalsIgnoreCase(m.from);
        m.enc = o.optBoolean("enc", false);
        m.burnAt = o.optLong("burnAt", 0);
        if (m.burnAt > 0) m.ttl = m.burnAt - System.currentTimeMillis();
        // 群@提及（被@的 PIN 列表）
        org.json.JSONArray atArr = o.optJSONArray("atList");
        if (atArr != null) for (int i = 0; i < atArr.length(); i++) m.atList.add(atArr.optString(i));
        // v1.14.0：转发 / 编辑 / 群发送者名
        m.senderName = o.optString("senderName", "");
        m.forwarded = o.optBoolean("forwarded", false);
        m.forwardFrom = o.optString("forwardFrom", "");
        m.edited = o.optBoolean("edited", false);
        m.read = false;
        String conv = m.convKey(client.getPin());
        decryptIfNeeded(m); // 解密后才入库（本地存明文）；纯本地运算，不触网
        store.insertMsg(m, conv);
        if (m.ttl > 0) scheduleBurn(m);
        boolean isNewFromOther = !m.mine;
        final ChatListener uiListener = chatListener;
        if (conv.equals(currentChatKey) && uiListener != null) {
            // 本方法跑在 sse-incoming 单线程池：只有 UI 回调回主线程，解密/落库/标已读都留在后台。
            client.runOnUi(() -> uiListener.onNewMessage(m));
            store.markRead(conv);
            if (!m.mine) {
                final String rid = m.id;
                client.runInBg(() -> { try { client.readMessage(rid); } catch (Exception ignored) {} });
            }
        }
        notifyListenersSoon();
        // 免打扰会话：除非被@，否则静默（不振动）
        boolean atMe = m.atList != null && !m.atList.isEmpty() && client.getPin() != null
                && m.atList.contains(client.getPin().toUpperCase());
        if (isNewFromOther && !(store.isMuted(conv) && !atMe)) vibrate();
    }

    // ---------------- 会话列表 ----------------

    public List<Conversation> getConversations() {
        List<Conversation> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        // 联系人单聊
        for (User u : contacts) {
            String key = "d:" + u.pin;
            seen.add(key);
            Conversation c = buildConv(key, u.pin, u.name, u.color, false, u.online);
            c.status = u.status;
            c.personalMsg = u.personalMsg;
            out.add(c);
        }
        // 群聊
        for (MbbmClient.GroupInfo g : groups) {
            String key = "g:" + g.id;
            seen.add(key);
            out.add(buildConv(key, g.id, g.name, "#E53935", true, true));
        }
        // 本地出现过的会话（含非联系人）
        for (String key : store.distinctConvs()) {
            if (seen.contains(key)) continue;
            seen.add(key);
            String pin = key.startsWith("d:") ? key.substring(2) : key;
            boolean isGroup = key.startsWith("g:");
            out.add(buildConv(key, pin, pin, null, isGroup, false));
        }
        Collections.sort(out, (a, b) -> {
            if (a.pinned != b.pinned) return a.pinned ? -1 : 1;
            return Long.compare(b.lastTs, a.lastTs);
        });
        return out;
    }

    private Conversation buildConv(String key, String pin, String title, String color, boolean isGroup, boolean online) {
        Conversation c = new Conversation();
        c.key = key;
        c.peerPin = isGroup ? null : pin;
        c.groupId = isGroup ? pin : null;
        c.title = title;
        c.color = color;
        c.isGroup = isGroup;
        c.online = online;
        Message last = store.lastMessage(key);
        if (last != null) {
            c.lastText = previewOf(last);
            c.lastTs = last.ts;
        }
        c.unread = store.unreadCount(key);
        c.draft = store.getDraft(key);
        c.pinned = store.isPinned(key);
        c.muted = store.isMuted(key);
        return c;
    }

    /** 会话列表最后一条消息的预览文案（处理撤回 / 图片 / 加密）。 */
    private String previewOf(Message m) {
        if (m.recalled) {
            return m.mine ? "你撤回了一条消息" : "对方撤回了一条消息";
        }
        String prefix = m.mine ? "我: " : "";
        if ("file".equals(m.kind)) {
            if (m.mime.startsWith("image/")) return prefix + "[图片]";
            return prefix + "[" + (m.fileName.isEmpty() ? "文件" : m.fileName) + "]";
        }
        if ("voice".equals(m.kind)) return prefix + "[语音]";
        if (m.enc) return prefix + "[加密消息]";
        return prefix + (m.text != null ? m.text : "");
    }

    public String getDraft(String key) {
        return store.getDraft(key);
    }

    public void setDraft(String key, String text) {
        if (text == null || text.trim().isEmpty()) store.clearDraft(key);
        else store.setDraft(key, text);
    }

    public void markRead(String key) {
        store.markRead(key);
    }

    public void deleteConversation(String key) {
        store.deleteConversation(key);
    }

    /** 设置/取消会话置顶。 */
    public void setPinned(String key, boolean pinned) {
        store.setPinned(key, pinned);
    }

    // ---------------- 置顶 / 免打扰（云同步） ----------------

    /** 从云端拉取所有会话的置顶/免打扰设置，写入本地库（离线兜底）。完成后 notifyListeners 触发列表刷新。 */
    public void syncConvSettings() {
        client.runInBg(() -> {
            try {
                List<MbbmClient.ConversationEx> list = client.conversations();
                for (MbbmClient.ConversationEx c : list) {
                    if (c.key == null || c.key.isEmpty()) continue;
                    store.setPinned(c.key, c.pinned);
                    store.setMuted(c.key, c.muted);
                }
                client.runOnUi(this::notifyListeners);
            } catch (Exception ignored) {
                // 网络失败静默（本地兜底仍生效）
            }
        });
    }

    /** 设置某会话置顶/免打扰：先写本地兜底，再推云端（云为权威源）。 */
    public void setConvSettings(String key, boolean pinned, boolean muted, MbbmClient.Callback<Boolean> cb) {
        store.setPinned(key, pinned);
        store.setMuted(key, muted);
        String peer = (key != null && key.length() > 2) ? key.substring(2) : ""; // d:PIN→PIN, g:GID→GID
        final String fpeer = peer;
        client.runInBg(() -> {
            try {
                client.setConvSettings(fpeer, pinned, muted);
                client.runOnUi(() -> {
                    if (cb != null) cb.onResult(true);
                    notifyListeners();
                });
            } catch (Exception e) {
                client.runOnUi(() -> {
                    if (cb != null) cb.onError(e);
                    notifyListeners();
                });
            }
        });
    }

    // ---------------- 表情回应（云同步） ----------------

    /** 对某条消息做表情回应（emoji=null 表示取消本人回应）。后端聚合后回写本地并广播给 ChatListener。 */
    public void reactMessage(String id, String emoji, MbbmClient.Callback<String> cb) {
        client.runInBg(() -> {
            try {
                String json = client.reactMessage(id, emoji);
                store.markReactions(id, json);
                client.runOnUi(() -> {
                    if (chatListener != null) chatListener.onReactions(id, json);
                    notifyListeners();
                    if (cb != null) cb.onResult(json);
                });
            } catch (Exception e) {
                client.runOnUi(() -> {
                    if (cb != null) cb.onError(e);
                });
            }
        });
    }

    public void clearDraft(String key) {
        store.clearDraft(key);
    }

    public List<User> getContacts() {
        // v1.29.0 空窗兜底：bootstrap 尚未返回（热登录去串行化 / 冷启动实时预热期间）时，
        // 内存 contacts 为空 → 回退本地 store 已缓存的联系人（历史上次 bootstrap 的 upsertPeer），
        // 避免「联系人」页短暂空白；bootstrap 就绪后 notifyListeners 会用最新数据覆盖。
        List<User> cur = contacts;
        if (cur != null && !cur.isEmpty()) return new ArrayList<>(cur);
        try {
            List<User> local = store.getPeers();
            if (local != null && !local.isEmpty()) return local;
        } catch (Exception ignored) {
        }
        return new ArrayList<>();
    }

    /** 按 PIN 查找联系人（聊天页展示在线状态/个性签名）。bootstrap 未就绪时回退本地 peers 兜底。 */
    public User getContact(String pin) {
        if (pin == null) return null;
        String p = pin.toUpperCase();
        for (User u : contacts) if (u.pin != null && u.pin.equalsIgnoreCase(p)) return u;
        try {
            for (User u : store.getPeers()) if (u.pin != null && u.pin.equalsIgnoreCase(p)) return u;
        } catch (Exception ignored) {
        }
        return null;
    }

    // ---------------- 打开 / 发送 ----------------

    public void openConversation(String key, ChatListener l, MbbmClient.Callback<List<Message>> cb) {
        currentChatKey = key;
        chatListener = l;
        client.runInBg(() -> {
            try {
                List<Message> list;
                if (key.startsWith("g:")) {
                    list = client.groupHistory(key.substring(2));
                } else {
                    list = client.history(key.substring(2));
                }
                for (Message m : list) {
                    decryptIfNeeded(m); // 历史加密消息解密后入库
                    store.insertMsg(m, key);
                    if (m.ttl > 0) scheduleBurn(m);
                }
                // 在 markRead 之前捕获首条未读（对方发来、read=0）消息 id，供未读分隔线定位
                firstUnreadIdAtOpen = null;
                for (Message m : list) {
                    if (!m.mine && !m.read) {
                        firstUnreadIdAtOpen = m.id;
                        break;
                    }
                }
                store.markRead(key);
                // 上报已读：让发送方看到消息已读（双勾）。仅当确有未读时上报，避免刷新抖动。
                if (firstUnreadIdAtOpen != null) {
                    try {
                        if (key.startsWith("g:")) client.readGroup(key.substring(2));
                        else client.readTo(key.substring(2));
                    } catch (Exception ignored) {}
                }
                client.runOnUi(() -> {
                    if (cb != null) cb.onResult(list);
                    notifyListeners();
                });
            } catch (Exception e) {
                // 网络失败也返回本地缓存
                List<Message> local = store.getMessages(key);
                client.runOnUi(() -> {
                    if (cb != null) cb.onResult(local);
                });
            }
        });
    }

    public void closeChat() {
        currentChatKey = null;
        chatListener = null;
    }

    /** 断线重连后补拉当前会话历史（防止断连期间的消息丢失）。 */
    private void catchUp(String key) {
        client.runInBg(() -> {
            try {
                List<Message> list = key.startsWith("g:")
                        ? client.groupHistory(key.substring(2))
                        : client.history(key.substring(2));
                for (Message m : list) {
                    decryptIfNeeded(m);
                    store.insertMsg(m, key);
                    if (m.ttl > 0) scheduleBurn(m);
                }
                client.runOnUi(() -> notifyListeners());
            } catch (Exception ignored) {}
        });
    }

    /** SSE 重连成功后：拉取云端会话摘要（/api/conversations），把断线期间其它会话缺失的
     *  last 预览消息落库（幂等 CONFLICT_IGNORE），并同步置顶/免打扰与未读红点，
     *  恢复「断线期间的消息与会话」在列表中的可见性。仅补摘要，全文由进入会话时 history 拉取。
     *  后台线程执行、幂等、失败静默（SSE 仍保活，恢复后进会话再补全文）。 */
    public void catchUpConversations() {
        client.runInBg(() -> {
            try {
                List<MbbmClient.ConversationEx> list = client.conversations();
                if (list == null || list.isEmpty()) return;
                for (MbbmClient.ConversationEx c : list) {
                    if (c.key == null || c.key.isEmpty()) continue;
                    store.setPinned(c.key, c.pinned);
                    store.setMuted(c.key, c.muted);
                    if (c.last == null || c.last.id == null || c.last.id.isEmpty()) continue;
                    Message m = new Message();
                    m.id = c.last.id;
                    m.ts = c.last.ts;
                    m.mine = c.last.mine;
                    m.read = c.last.mine || c.unread <= 0; // 非本人最后一条且云端有未读 → 红点
                    m.enc = c.last.enc;
                    if (c.isGroup) {
                        m.groupId = c.peer;
                    } else {
                        m.from = c.last.mine ? client.getPin() : c.peer;
                        m.to = c.last.mine ? c.peer : client.getPin();
                    }
                    if (m.enc) {
                        // E2EE 预览：摘要缺少发送者/群密钥上下文，直接用占位避免列表乱码；
                        // 打开会话后由 history 完整解密覆盖。
                        m.text = "[加密消息]";
                    } else {
                        m.text = c.last.text == null ? "" : c.last.text;
                    }
                    store.insertMsg(m, c.key);
                }
                client.runOnUi(() -> notifyListeners());
            } catch (Exception ignored) {
                // 补拉失败静默（SSE 仍保活；进入会话时 history 会再补全文）
            }
        });
    }

    /** 当前会话是否启用端到端加密（用于 UI 显示 🔒 标记）。 */
    public boolean isConvEncrypted(String key) {
        return getConvKey(key) != null;
    }

    /**
     * v1.47.0 定时发送密封：复用会话密钥，E2EE 会话必须产出密文；
     * 加密异常向上传播（fail-closed），调用方必须取消排期而非明文兜底。
     */
    public com.mbbm.im.util.ScheduleE2EELogic.Sealed sealForSchedule(String key, String plain) throws Exception {
        SecretKey ck = getConvKey(key);
        if (ck == null) {
            return com.mbbm.im.util.ScheduleE2EELogic.seal(plain, null, false);
        }
        // fail-closed：加密失败直接抛给调用方，绝不退回明文（会落 D1 并进每日备份）。
        String cipher = E2EE.aesEncrypt(ck, plain);
        return com.mbbm.im.util.ScheduleE2EELogic.seal(plain, cipher, true);
    }

    /** 取用并清零阅后即焚时长（定时发送专用，防跨消息污染）。 */
    public long consumeBurnTtl() {
        long ttl = pendingTtl;
        pendingTtl = 0;
        return ttl;
    }

    /** 发送文本消息（无引用）。 */
    public void send(String key, String text, MbbmClient.Callback<Message> cb) {
        sendText(key, text, null, null, null, null, null, cb);
    }

    /** 发送文本消息（带引用回复 + 群@提及；联后端跨端同步）。 */
    public void send(String key, String text, String replyToId, String replyToSender, String replyToText,
                     java.util.List<String> atList, MbbmClient.Callback<Message> cb) {
        sendText(key, text, replyToId, replyToSender, replyToText, atList, null, cb);
    }

    /** 兼容旧调用（无群@）。 */
    public void send(String key, String text, String replyToId, String replyToSender, String replyToText,
                     MbbmClient.Callback<Message> cb) {
        send(key, text, replyToId, replyToSender, replyToText, null, cb);
    }

    /**
     * v1.46.0：重发失败的文本消息。
     * 复用原 tmpId 作为 clientId —— 服务端 /api/send 按 (from_pin, clientId) 幂等，
     * 即使首次请求其实已落库（只是响应丢失），重发也只返回原消息，不会产生双份。
     */
    public void resendFailed(String key, String tmpId, MbbmClient.Callback<Message> cb) {
        if (tmpId == null || !tmpId.startsWith("tmp_")) {
            if (cb != null) cb.onError(new IllegalArgumentException("只能重发本地临时消息"));
            return;
        }
        Message tmp = store.getMessageById(tmpId);
        if (tmp == null || tmp.status != Message.STATUS_FAILED) {
            if (cb != null) cb.onError(new IllegalStateException("消息已发送或不存在，无需重发"));
            return;
        }
        if (!"text".equals(tmp.kind)) {
            if (cb != null) cb.onError(new IllegalStateException("附件消息请删除后重新发送"));
            return;
        }
        store.markStatus(tmpId, Message.STATUS_SENDING);
        client.runOnUi(() -> {
            if (chatListener != null) chatListener.onMessageResending(tmpId);
        });
        sendText(key, tmp.text, tmp.replyToId, tmp.replyToSender, tmp.replyToText, tmp.atList, tmpId, cb);
    }

    /**
     * 文本发送统一实现。reuseTmpId != null 表示重发（沿用原临时行与幂等键，不再插新行）。
     * v1.46.0 三条硬约束：fail-closed 加密、clientId 幂等、失败保留 FAILED 而非删除。
     */
    private void sendText(String key, String text, String replyToId, String replyToSender, String replyToText,
                          java.util.List<String> atList, String reuseTmpId, MbbmClient.Callback<Message> cb) {
        if (text == null || text.trim().isEmpty()) return;
        final String tmpId = reuseTmpId != null ? reuseTmpId : com.mbbm.im.util.SendReliabilityLogic.newTmpId();
        // 阅后即焚只作用于紧接着的一条消息：取用后立即清零，防跨会话/跨发送路径污染。
        final long ttl = pendingTtl;
        pendingTtl = 0;
        if (reuseTmpId == null) {
            Message tmp = new Message();
            tmp.id = tmpId;
            tmp.from = client.getPin();
            tmp.mine = true;
            tmp.ts = System.currentTimeMillis();
            tmp.text = text;
            tmp.replyToId = replyToId != null ? replyToId : "";
            tmp.replyToSender = replyToSender != null ? replyToSender : "";
            tmp.replyToText = replyToText != null ? replyToText : "";
            if (atList != null) tmp.atList.addAll(atList);
            if (key.startsWith("g:")) tmp.groupId = key.substring(2);
            else tmp.to = key.substring(2);
            store.insertMsg(tmp, key);
            if (chatListener != null) chatListener.onNewMessage(tmp);
            notifyListeners();
        }
        final String replyTo = replyToId != null ? replyToId : "";
        final String replySnippet = replyToText != null ? replyToText : "";
        client.runInBg(() -> {
            try {
                boolean enc = false;
                String payload = text;
                SecretKey ck = getConvKey(key);
                if (ck != null) {
                    // fail-closed：加密失败必须走失败分支（保留 FAILED 可重发），
                    // 绝不能静默改成明文——UI 已显示 🔒，对方收到明文等于泄密。
                    payload = E2EE.aesEncrypt(ck, text);
                    enc = true;
                }
                Message real = key.startsWith("g:")
                        ? client.sendGroup(payload, key.substring(2), enc, ttl, replyTo, replySnippet, atList, tmpId)
                        : client.send(payload, key.substring(2), enc, ttl, replyTo, replySnippet, atList, tmpId);
                if (!com.mbbm.im.util.SendReliabilityLogic.isUsableResult(real)) {
                    throw new IllegalStateException("服务端未返回有效消息，保留本地消息待重发");
                }
                real.enc = enc;
                real.ttl = ttl;
                if (ttl > 0) scheduleBurn(real);
                real.status = Message.STATUS_DELIVERED; // 服务端已接收 → 已送达（单勾）
                real.replyToId = replyTo;
                real.replyToSender = replyToSender != null ? replyToSender : "";
                real.replyToText = replySnippet;
                decryptIfNeeded(real); // 自己发出的加密消息，本地也解密为明文显示
                store.deleteMsg(tmpId);
                store.insertMsg(real, key);
                store.markStatus(real.id, Message.STATUS_DELIVERED);
                client.runOnUi(() -> {
                    if (chatListener != null) chatListener.onMessageSucceeded(tmpId, real);
                    if (cb != null) cb.onResult(real);
                    notifyListeners();
                });
            } catch (Exception e) {
                // v1.46.0：失败不再删本地消息——否则输入框已清空、气泡被移除，用户彻底丢消息。
                store.markStatus(tmpId, Message.STATUS_FAILED);
                client.runOnUi(() -> {
                    if (chatListener != null) chatListener.onMessageFailed(tmpId);
                    notifyListeners();
                    if (cb != null) cb.onError(e);
                });
            }
        });
    }

    /** 发送文件/图片/语音消息（带引用回复元数据）。 */
    public void sendFile(String key, String base64Data, String mime, String fileName,
                         String replyToId, String replyToSender, String replyToText,
                         MbbmClient.Callback<Message> cb) {
        if (base64Data == null || base64Data.isEmpty()) return;
        String tmpId = com.mbbm.im.util.SendReliabilityLogic.newTmpId();
        Message tmp = new Message();
        tmp.id = tmpId;
        tmp.mine = true;
        tmp.ts = System.currentTimeMillis();
        tmp.kind = "file";
        tmp.fileName = fileName;
        tmp.mime = mime;
        tmp.status = Message.STATUS_SENDING;
        tmp.replyToId = replyToId != null ? replyToId : "";
        tmp.replyToSender = replyToSender != null ? replyToSender : "";
        tmp.replyToText = replyToText != null ? replyToText : "";
        if (key.startsWith("g:")) tmp.groupId = key.substring(2);
        else tmp.to = key.substring(2);
        store.insertMsg(tmp, key);
        if (chatListener != null) chatListener.onNewMessage(tmp);
        notifyListeners();

        client.runInBg(() -> {
            try {
                SecretKey ck = getConvKey(key);
                boolean enc = ck != null;
                // v1.39.0：E2EE 会话下必须自己用会话密钥加密文件字节（Web [IV|CT] 格式）与文件名，
                // 服务端对 encFile=true 只做密文透传。修此前"只标 enc:true 却上传明文"的假加密。
                String wireData = base64Data;
                String wireName = fileName;
                boolean encFile = false;
                if (enc) {
                    byte[] plain = android.util.Base64.decode(base64Data, android.util.Base64.NO_WRAP);
                    byte[] sealed = E2EE.fileSealBytes(ck, plain);
                    wireData = android.util.Base64.encodeToString(sealed, android.util.Base64.NO_WRAP);
                    wireName = E2EE.aesEncrypt(ck, fileName);
                    encFile = true;
                }
                Message real = key.startsWith("g:")
                        ? client.sendFile(null, key.substring(2), wireData, mime, wireName, "", enc, true, encFile, tmpId)
                        : client.sendFile(key.substring(2), null, wireData, mime, wireName, "", enc, false, encFile, tmpId);
                if (!com.mbbm.im.util.SendReliabilityLogic.isUsableResult(real)) {
                    throw new IllegalStateException("服务端未返回有效消息，保留本地消息待重发");
                }
                real.enc = enc;
                real.encFile = encFile;
                real.status = Message.STATUS_DELIVERED;
                real.replyToId = tmp.replyToId;
                real.replyToSender = tmp.replyToSender;
                real.replyToText = tmp.replyToText;
                decryptIfNeeded(real);
                store.deleteMsg(tmpId);
                store.insertMsg(real, key);
                store.markStatus(real.id, Message.STATUS_DELIVERED);
                client.runOnUi(() -> {
                    if (chatListener != null) chatListener.onMessageSucceeded(tmpId, real);
                    if (cb != null) cb.onResult(real);
                    notifyListeners();
                });
            } catch (Exception e) {
                // v1.46.0：失败不再删本地消息，保留 FAILED 态供用户查看/重发。
                store.markStatus(tmpId, Message.STATUS_FAILED);
                client.runOnUi(() -> {
                    if (chatListener != null) chatListener.onMessageFailed(tmpId);
                    notifyListeners();
                    if (cb != null) cb.onError(e);
                });
            }
        });
    }

    /** 转发消息到目标会话（文件/语音会下载后重新上传，文本直接转发）。 */
    public void forward(String targetKey, Message src, MbbmClient.Callback<Message> cb) {
        // 转发来源标签：本地展示「↪ 转发自 X」
        final String label = src.mine ? "我"
                : ((src.senderName != null && !src.senderName.isEmpty()) ? src.senderName
                : (src.from != null ? src.from : ""));
        final MbbmClient.Callback<Message> done = new MbbmClient.Callback<Message>() {
            @Override
            public void onResult(Message m) {
                if (m != null) {
                    m.forwarded = true;
                    m.forwardFrom = label;
                    store.markForwarded(m.id, label);
                }
                if (cb != null) cb.onResult(m);
            }

            @Override
            public void onError(Exception e) {
                if (cb != null) cb.onError(e);
            }
        };
        if ("file".equals(src.kind) || "voice".equals(src.kind)) {
            client.runInBg(() -> {
                try {
                    byte[] data;
                    if (src.localPath != null && !src.localPath.isEmpty()) {
                        data = readAll(new FileInputStream(new File(src.localPath)));
                    } else {
                        data = download(src.fileUrl);
                    }
                    String mime = (src.mime == null || src.mime.isEmpty())
                            ? (src.kind.equals("voice") ? "audio/amr" : "application/octet-stream") : src.mime;
                    String fname = (src.fileName == null || src.fileName.isEmpty()) ? "file" : src.fileName;
                    // v1.39.0 转发重封：先解密源会话密文得到明文，再交给 sendFile 用目标会话密钥重新加密。
                    // 源消息的会话键由它自己的 from/to/groupId 决定，绝不能拿目标会话键去解源密文。
                    if (src.enc && src.encFile) {
                        String srcKey = src.convKey(client.getPin());
                        SecretKey srcCk = getConvKey(srcKey);
                        if (srcCk == null) throw new IllegalStateException("源会话密钥不可用，无法转发 E2EE 文件");
                        data = E2EE.fileOpenBytes(srcCk, data);
                        try { fname = E2EE.aesDecrypt(srcCk, fname); } catch (Exception ignored) {}
                    }
                    String b64 = android.util.Base64.encodeToString(data, android.util.Base64.NO_WRAP);
                    sendFile(targetKey, b64, mime, fname, new MbbmClient.Callback<Message>() {
                        @Override
                        public void onResult(Message m) {
                            client.runOnUi(() -> done.onResult(m));
                        }

                        @Override
                        public void onError(Exception e) {
                            client.runOnUi(() -> {
                                if (cb != null) cb.onError(e);
                            });
                        }
                    });
                } catch (Exception e) {
                    client.runOnUi(() -> {
                        if (cb != null) cb.onError(e);
                    });
                }
            });
        } else {
            send(targetKey, src.text, null, null, null, done);
        }
    }

    private byte[] download(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setDoInput(true);
        c.setConnectTimeout(15000);
        c.setReadTimeout(15000);
        c.connect();
        return readAll(c.getInputStream());
    }

    private static byte[] readAll(InputStream is) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
        is.close();
        return bos.toByteArray();
    }

    /** 发送语音消息（kind=voice，本地文件优先播放）。 */
    public void sendVoice(String key, String base64Data, int dur, String localPath,
                          String replyToId, String replyToSender, String replyToText,
                          MbbmClient.Callback<Message> cb) {
        if (base64Data == null || base64Data.isEmpty()) return;
        String tmpId = com.mbbm.im.util.SendReliabilityLogic.newTmpId();
        Message tmp = new Message();
        tmp.id = tmpId;
        tmp.mine = true;
        tmp.ts = System.currentTimeMillis();
        tmp.kind = "voice";
        tmp.voiceDur = dur;
        tmp.localPath = localPath != null ? localPath : "";
        tmp.fileName = "voice.amr";
        tmp.mime = "audio/amr";
        tmp.status = Message.STATUS_SENDING;
        tmp.replyToId = replyToId != null ? replyToId : "";
        tmp.replyToSender = replyToSender != null ? replyToSender : "";
        tmp.replyToText = replyToText != null ? replyToText : "";
        if (key.startsWith("g:")) tmp.groupId = key.substring(2);
        else tmp.to = key.substring(2);
        store.insertMsg(tmp, key);
        if (chatListener != null) chatListener.onNewMessage(tmp);
        notifyListeners();

        client.runInBg(() -> {
            try {
                SecretKey ck = getConvKey(key);
                boolean enc = ck != null;
                // v1.40.0：修「语音假加密」——此前只标 enc:true 却把明文语音上传（服务端文件体透传）。
                // 与 v1.39.0 文件口径一致：会话密钥封包 [IV|CT] + 文件名加密 + encFile=true。
                String wireData = base64Data;
                String wireName = "voice.amr";
                boolean encFile = false;
                if (enc) {
                    byte[] plain = android.util.Base64.decode(base64Data, android.util.Base64.NO_WRAP);
                    byte[] sealed = E2EE.fileSealBytes(ck, plain);
                    wireData = android.util.Base64.encodeToString(sealed, android.util.Base64.NO_WRAP);
                    wireName = E2EE.aesEncrypt(ck, "voice.amr");
                    encFile = true;
                }
                Message real = key.startsWith("g:")
                        ? client.sendFile(null, key.substring(2), wireData, "audio/amr", wireName, "", enc, true, encFile, tmpId)
                        : client.sendFile(key.substring(2), null, wireData, "audio/amr", wireName, "", enc, false, encFile, tmpId);
                if (!com.mbbm.im.util.SendReliabilityLogic.isUsableResult(real)) {
                    throw new IllegalStateException("服务端未返回有效消息，保留本地消息待重发");
                }
                real.enc = enc;
                real.encFile = encFile;
                real.status = Message.STATUS_DELIVERED;
                real.kind = "voice";
                real.voiceDur = dur;
                real.localPath = tmp.localPath;
                real.replyToId = tmp.replyToId;
                real.replyToSender = tmp.replyToSender;
                real.replyToText = tmp.replyToText;
                decryptIfNeeded(real);
                store.deleteMsg(tmpId);
                store.insertMsg(real, key);
                store.markStatus(real.id, Message.STATUS_DELIVERED);
                client.runOnUi(() -> {
                    if (chatListener != null) chatListener.onMessageSucceeded(tmpId, real);
                    if (cb != null) cb.onResult(real);
                    notifyListeners();
                });
            } catch (Exception e) {
                // v1.46.0：失败不再删本地消息，保留 FAILED 态供用户查看/重发。
                store.markStatus(tmpId, Message.STATUS_FAILED);
                client.runOnUi(() -> {
                    if (chatListener != null) chatListener.onMessageFailed(tmpId);
                    notifyListeners();
                    if (cb != null) cb.onError(e);
                });
            }
        });
    }

    public void addContact(String pin, MbbmClient.Callback<Void> cb) {
        client.runInBg(() -> {
            try {
                client.addContact(pin);
                loadBootstrap(null);
                client.runOnUi(() -> {
                    if (cb != null) cb.onResult(null);
                });
            } catch (Exception e) {
                client.runOnUi(() -> {
                    if (cb != null) cb.onError(e);
                });
            }
        });
    }

    /** 智能添加好友：4-8 位十六进制 PIN 直接添加；否则当作邀请码解析成 PIN 再添加。
     *  对应微信「搜号码/扫码添加」——MBBM 自托管网络里粘贴对方邀请码即互加，无需中央匹配。 */
    public void addContactSmart(String input, MbbmClient.Callback<Void> cb) {
        String s = input == null ? "" : input.trim().toUpperCase();
        if (com.mbbm.im.util.ContactHelper.isPinFormat(s)) {
            addContact(s, cb);
            return;
        }
        client.runInBg(() -> {
            try {
                org.json.JSONObject info = com.mbbm.im.net.ApiClient.resolveInviteCode(client.getToken(), s);
                String pin = info == null ? "" : info.optString("pin", "");
                if (pin.isEmpty()) throw new Exception("邀请码无效或已失效");
                client.addContact(pin);
                loadBootstrap(null);
                client.runOnUi(() -> { if (cb != null) cb.onResult(null); });
            } catch (Exception e) {
                client.runOnUi(() -> { if (cb != null) cb.onError(e); });
            }
        });
    }

    // ---------------- 撤回 / 文件 / 输入态 ----------------

    /** 撤回一条消息（本人 2 分钟内）。本地先标记，再通知服务端广播。 */
    public void revoke(String id, MbbmClient.Callback<Boolean> cb) {
        client.runInBg(() -> {
            try {
                client.recallMessage(id);
                store.markRecalled(id);
                client.runOnUi(() -> {
                    if (cb != null) cb.onResult(true);
                    notifyListeners();
                });
            } catch (Exception e) {
                client.runOnUi(() -> {
                    if (cb != null) cb.onError(e);
                });
            }
        });
    }

    /** 仅删除自己这侧（服务端标记隐藏，重拉历史不再显示；不影响对方）。 */
    public void deleteSelf(String id, MbbmClient.Callback<Boolean> cb) {
        client.runInBg(() -> {
            try {
                client.deleteMessage(id, false);
                store.deleteMsg(id);
                client.runOnUi(() -> {
                    if (cb != null) cb.onResult(true);
                    notifyListeners();
                });
            } catch (Exception e) {
                client.runOnUi(() -> { if (cb != null) cb.onError(e); });
            }
        });
    }

    /** 编辑本人消息（撤回并改写）。enc 沿用原消息是否端到端加密。 */
    public void editMessage(String id, String text, boolean enc, MbbmClient.Callback<Message> cb) {
        client.runInBg(() -> {
            try {
                Message m = client.editMessage(id, text, enc);
                store.deleteMsg(id);
                store.insertMsg(m, m.convKey(client.getPin()));
                client.runOnUi(() -> {
                    if (cb != null) cb.onResult(m);
                    notifyListeners();
                });
            } catch (Exception e) {
                client.runOnUi(() -> { if (cb != null) cb.onError(e); });
            }
        });
    }

    // ---------------- 小莓 AI / 全局搜索 / 群管理 / 资料 ----------------
    /** 全局消息搜索（服务端跨会话，仅明文）。 */
    public void searchGlobal(String q, MbbmClient.Callback<List<Message>> cb) {
        client.runInBg(() -> {
            try {
                List<Message> r = client.search(q);
                client.runOnUi(() -> { if (cb != null) cb.onResult(r); });
            } catch (Exception e) {
                client.runOnUi(() -> { if (cb != null) cb.onError(e); });
            }
        });
    }

    /** 群重命名（群主）。 */
    public void renameGroup(String gid, String name, MbbmClient.Callback<Boolean> cb) {
        client.runInBg(() -> {
            try {
                client.renameGroup(gid, name);
                client.runOnUi(() -> { if (cb != null) cb.onResult(true); });
            } catch (Exception e) {
                client.runOnUi(() -> { if (cb != null) cb.onError(e); });
            }
        });
    }

    /** 退出群聊（成员，群主不可退）。 */
    public void leaveGroup(String gid, MbbmClient.Callback<Boolean> cb) {
        client.runInBg(() -> {
            try {
                client.leaveGroup(gid);
                client.runOnUi(() -> { if (cb != null) cb.onResult(true); });
            } catch (Exception e) {
                client.runOnUi(() -> { if (cb != null) cb.onError(e); });
            }
        });
    }

    /** 修改个人昵称。 */
    public void setProfileName(String name, MbbmClient.Callback<User> cb) {
        client.runInBg(() -> {
            try {
                User u = client.setProfileName(name);
                if (u != null) {
                    me = u;
                    Pref.set(ctx, Pref.K_NAME, u.name);
                }
                client.runOnUi(() -> { if (cb != null) cb.onResult(u); });
            } catch (Exception e) {
                client.runOnUi(() -> { if (cb != null) cb.onError(e); });
            }
        });
    }

    /** 上传头像（原始图片字节）。 */
    public void uploadAvatar(byte[] data, String mime, MbbmClient.Callback<Boolean> cb) {
        client.runInBg(() -> {
            try {
                client.uploadAvatar(data, mime);
                client.runOnUi(() -> { if (cb != null) cb.onResult(true); });
            } catch (Exception e) {
                client.runOnUi(() -> { if (cb != null) cb.onError(e); });
            }
        });
    }

    /** 设置我的在线状态与个性签名（available/away/busy + ≤120 字签名）。 */
    public void setStatus(String status, String personalMsg, MbbmClient.Callback<User> cb) {
        client.runInBg(() -> {
            try {
                User u = client.setStatus(status, personalMsg);
                if (u != null) me = u;
                client.runOnUi(() -> { if (cb != null) cb.onResult(u); });
            } catch (Exception e) {
                client.runOnUi(() -> { if (cb != null) cb.onError(e); });
            }
        });
    }

    /** AI 文生图：返回 PNG 的 base64 数据。 */
    public void aiImage(String prompt, MbbmClient.Callback<String> cb) {
        client.runInBg(() -> {
            try {
                String b64 = client.aiImage(prompt);
                client.runOnUi(() -> { if (cb != null) cb.onResult(b64); });
            } catch (Exception e) {
                client.runOnUi(() -> { if (cb != null) cb.onError(e); });
            }
        });
    }

    /** 全量备份导出：返回完整 JSON 文本（需服务端 BACKUP_KEY 校验）。 */
    public void exportBackup(String key, MbbmClient.Callback<String> cb) {
        client.runInBg(() -> {
            try {
                String json = client.exportBackup(key);
                client.runOnUi(() -> { if (cb != null) cb.onResult(json); });
            } catch (Exception e) {
                client.runOnUi(() -> { if (cb != null) cb.onError(e); });
            }
        });
    }

    /** 发送文件/图片消息（base64Data 为文件字节 base64）。 */
    public void sendFile(String key, String base64Data, String mime, String fileName,
                         MbbmClient.Callback<Message> cb) {
        if (base64Data == null || base64Data.isEmpty()) return;
        String tmpId = com.mbbm.im.util.SendReliabilityLogic.newTmpId();
        Message tmp = new Message();
        tmp.id = tmpId;
        tmp.mine = true;
        tmp.ts = System.currentTimeMillis();
        tmp.kind = "file";
        tmp.fileName = fileName;
        tmp.mime = mime;
        tmp.status = Message.STATUS_SENDING;
        if (key.startsWith("g:")) tmp.groupId = key.substring(2);
        else tmp.to = key.substring(2);
        store.insertMsg(tmp, key);
        if (chatListener != null) chatListener.onNewMessage(tmp);
        notifyListeners();

        client.runInBg(() -> {
            try {
                SecretKey ck = getConvKey(key);
                boolean enc = ck != null;
                String wireData = base64Data;
                String wireName = fileName;
                boolean encFile = false;
                if (enc) {
                    byte[] plain = android.util.Base64.decode(base64Data, android.util.Base64.NO_WRAP);
                    byte[] sealed = E2EE.fileSealBytes(ck, plain);
                    wireData = android.util.Base64.encodeToString(sealed, android.util.Base64.NO_WRAP);
                    wireName = E2EE.aesEncrypt(ck, fileName);
                    encFile = true;
                }
                Message real = key.startsWith("g:")
                        ? client.sendFile(null, key.substring(2), wireData, mime, wireName, "", enc, true, encFile, tmpId)
                        : client.sendFile(key.substring(2), null, wireData, mime, wireName, "", enc, false, encFile, tmpId);
                if (!com.mbbm.im.util.SendReliabilityLogic.isUsableResult(real)) {
                    throw new IllegalStateException("服务端未返回有效消息，保留本地消息待重发");
                }
                real.enc = enc;
                real.encFile = encFile;
                real.status = Message.STATUS_DELIVERED;
                decryptIfNeeded(real);
                store.deleteMsg(tmpId);
                store.insertMsg(real, key);
                store.markStatus(real.id, Message.STATUS_DELIVERED);
                client.runOnUi(() -> {
                    if (chatListener != null) chatListener.onMessageSucceeded(tmpId, real);
                    if (cb != null) cb.onResult(real);
                    notifyListeners();
                });
            } catch (Exception e) {
                // v1.46.0：失败不再删本地消息，保留 FAILED 态供用户查看/重发。
                store.markStatus(tmpId, Message.STATUS_FAILED);
                client.runOnUi(() -> {
                    if (chatListener != null) chatListener.onMessageFailed(tmpId);
                    notifyListeners();
                    if (cb != null) cb.onError(e);
                });
            }
        });
    }

    private long lastTypingSent = 0;

    /** 通知对方「正在输入」（限频 2.5s，停止时发一次 false）。 */
    public void notifyTyping(String key, boolean isTyping) {
        long now = System.currentTimeMillis();
        if (isTyping && now - lastTypingSent < 2500) return;
        lastTypingSent = now;
        String to = key.startsWith("g:") ? null : key.substring(2);
        String gid = key.startsWith("g:") ? key.substring(2) : null;
        client.runInBg(() -> {
            try {
                client.sendTyping(to, gid, isTyping);
            } catch (Exception ignored) {
            }
        });
    }
}
