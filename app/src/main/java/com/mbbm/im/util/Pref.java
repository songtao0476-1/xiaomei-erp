package com.mbbm.im.util;

import android.content.Context;
import android.content.SharedPreferences;

/** 轻量偏好存储（服务器地址 / 登录态）。 */
public class Pref {
    private static final String SP = "mbbm_im_pref";
    public static final String K_SERVER = "server";
    public static final String K_PIN = "pin";
    public static final String K_TOKEN = "token";
    public static final String K_NAME = "name";
    public static final String K_COLOR = "color";

    // ---- 丢失防护（反盗） ----
    public static final String K_ANTITHEFT = "antitheft_enabled";   // 总开关（默认关）
    public static final String K_ANTITHEFT_ADMIN = "antitheft_admin"; // 是否已激活设备管理员

    // ---- 设备标识（设备-PIN 自动绑定） ----
    public static final String K_DEVICE_ID = "device_id";        // 本机稳定设备 UUID
    public static final String K_DEVICE_NAME = "device_name";    // 本机友好名（首次生成）
    public static final String K_DEVICES = "devices_cache";      // 已绑设备列表缓存（JSON）
    public static final String K_DEV_UNLOCKED = "dev_options_unlocked"; // 隐藏设置是否已解锁

    // ---- 聊天界面 ----
    public static final String K_CHAT_BG = "chat_bg"; // 聊天背景：0=纯黑 1=霓虹渐变 2=深空蓝

    // ---- 外观主题（v1.50.0，与 Web 端 localStorage.mbbm_theme 口径一致）----
    public static final String K_THEME = "mbbm_theme"; // "dark"(默认) / "light"

    // ---- MIS(BIS 网关) ----
    public static final String K_MIS_GATEWAY = "mis_gateway"; // 格式 "host:port", 缺省用 MisClient 内置默认
    public static final String K_MIS_CLOUD = "mis_cloud";      // "1"=云端(Cloudflare chat.mbbm.asia /api/mis/*)  "0"=局域网 UDP，默认云端
    public static final String K_MIS_PIN = "mis_cloud_pin";    // 云端服务端分配的终端 PIN
    public static final String K_MIS_TOKEN = "mis_cloud_token";// 云端终端会话 token（独立鉴权体系）
    public static final String K_MIS_UUID = "mis_cloud_uuid";  // 云端终端持久化 32 位 hex（首次生成，与聊天设备 ID 解耦）
    public static final String K_MIS_PASSWORD = "mis_cloud_password"; // 首登本机随机生成的终端密码（不落服务器，仅用于 401 后换会话）

    // ---- OTA 更新（MBBM 应用商店） ----
    public static final String K_OTA_DL_ID = "ota_download_id"; // 最近一次 OTA 下载任务 id

    private static SharedPreferences sp(Context c) {
        return c.getSharedPreferences(SP, Context.MODE_PRIVATE);
    }

    public static void set(Context c, String k, String v) {
        if (v == null) v = "";
        sp(c).edit().putString(k, v).apply();
    }

    public static String get(Context c, String k, String d) {
        String v = sp(c).getString(k, null);
        return v != null ? v : d;
    }

    public static void setLong(Context c, String k, long v) {
        sp(c).edit().putLong(k, v).apply();
    }

    public static long getLong(Context c, String k, long d) {
        return sp(c).getLong(k, d);
    }

    public static void clear(Context c) {
        sp(c).edit().clear().apply();
    }
}
