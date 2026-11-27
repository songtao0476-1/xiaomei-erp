package com.mbbm.im;

import android.app.Application;
import android.content.Context;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatDelegate;

import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.api.MisClient;
import com.mbbm.im.db.ChatStore;
import com.mbbm.im.ota.OtaUpdater;
import com.mbbm.im.util.Pref;
import com.mbbm.im.util.ThemeLogic;

import android.os.Handler;
import android.os.Looper;

/** 应用入口：持有全局 client / store 单例。 */
public class MBBMImApp extends Application {
    private MbbmClient client;
    private ChatStore store;
    private Handler misHeartbeatHandler;
    private static final long MIS_HEARTBEAT_INTERVAL = 30_000L; // 30s 心跳续命

    @Override
    public void onCreate() {
        super.onCreate();
        // v1.50.0 外观主题：必须在任何 Activity 创建前落地；默认深色（与既有视觉一致），
        // 只有显式偏好 light 才走 values-notnight 覆盖层。
        AppCompatDelegate.setDefaultNightMode(
                ThemeLogic.nightMode(Pref.get(this, Pref.K_THEME, ThemeLogic.DARK)));
        client = MbbmClient.get();
        store = new ChatStore(this);
        // 恢复服务器地址（兼容旧版本可能保存的 https/斜杠/裸域名等，该入口当前仅支持 HTTP）
        String srv = normalizeServerUrl(Pref.get(this, Pref.K_SERVER, "https://chat.mbbm.asia"));
        Pref.set(this, Pref.K_SERVER, srv);
        client.setBaseUrl(srv);
        String token = Pref.get(this, Pref.K_TOKEN, "");
        String pin = Pref.get(this, Pref.K_PIN, "");
        if (!token.isEmpty()) {
            client.setToken(token);
            client.setPin(pin);
        }

        // ---- MIS(BIS 网关)接入: 安卓设备经内核 MIS 网关注册 + 周期心跳 ----
        initMis();

        // ---- OTA 静默自检：启动后延迟触发，仅发现新版本时轻提示去「设置→检查更新」 ----
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            new Thread(() -> {
                OtaUpdater.UpdateInfo info = OtaUpdater.checkSync(MBBMImApp.this);
                if (info != null) {
                    // postDelayed 回调已在主线程，直接 Toast 即可
                    Toast.makeText(MBBMImApp.this,
                            "发现新版本 " + info.ver + "，请到「设置 → 检查更新」升级",
                            Toast.LENGTH_LONG).show();
                }
            }).start();
        }, 4000);
    }

    /** 初始化 MIS 客户端并启动周期心跳（还原黑莓 BIS: 设备统一经网关出网 + 收推）。
     *  对接模式由设置「MIS 对接」决定：云端(默认) 经 Cloudflare /api/mis/* 注册+心跳；
     *  局域网 经 UDP 网关(K_MIS_GATEWAY host:port, 缺省内置小莓 VM) 注册+收推。 */
    private void initMis() {
        MisClient mis = MisClient.get();
        mis.init(this);
        boolean cloud = !Pref.get(this, Pref.K_MIS_CLOUD, "1").equals("0"); // 默认云端
        mis.setCloudMode(cloud);
        if (!cloud) {
            // 局域网 UDP 模式: 优先 Pref 覆盖(生产经 mbos 隧道域名), 缺省用 MisClient 内置默认(局域网小莓 VM)
            String misHost = Pref.get(this, Pref.K_MIS_GATEWAY, "");
            if (!misHost.isEmpty()) {
                // 格式 "host:port", 解析后注入
                String[] hp = misHost.split(":");
                int port = (hp.length > 1) ? parseIntSafe(hp[1], MisClient.MIS_PORT) : MisClient.MIS_PORT;
                mis.setGateway(hp[0], port);
            }
        }
        // 首次注册(异步, 失败静默降级, 不阻塞主流程)；云端模式内部处理 uuid/密码持久化
        mis.register(null);
        // 周期心跳: Handler 循环每 30s 续命一次, 避免被内核 75 拍超时清理 / 云端会话过期
        misHeartbeatHandler = new Handler(Looper.getMainLooper());
        misHeartbeatHandler.postDelayed(new Runnable() {
            @Override
            public void run() {
                MisClient.get().heartbeat(null);
                if (misHeartbeatHandler != null) {
                    misHeartbeatHandler.postDelayed(this, MIS_HEARTBEAT_INTERVAL);
                }
            }
        }, MIS_HEARTBEAT_INTERVAL);
    }

    private static int parseIntSafe(String s, int def) {
        try { return Integer.parseInt(s.trim()); } catch (Exception e) { return def; }
    }

    public static MbbmClient client(Context c) {
        return ((MBBMImApp) c.getApplicationContext()).client;
    }

    public static ChatStore store(Context c) {
        return ((MBBMImApp) c.getApplicationContext()).store;
    }

    /** 规范化服务器地址：trim、去尾斜杠、空地址回默认、旧 www 配置切新服务器、裸域名补 https */
    private String normalizeServerUrl(String s) {
        if (s == null) return "https://chat.mbbm.asia";
        s = s.trim().replaceAll("/+$", "");
        if (s.isEmpty()) return "https://chat.mbbm.asia";
        String low = s.toLowerCase();
        if (low.equals("https://www.mbbm.asia") || low.startsWith("https://www.mbbm.asia/")) {
            return "https://chat.mbbm.asia";
        }
        if (!low.startsWith("http://") && !low.startsWith("https://")) {
            return "https://" + s;  // 裸域名默认补 https（安卓 9+ 禁明文 HTTP）
        }
        return s;
    }
}
