package com.mbbm.im.ota;

import android.content.Context;
import android.os.Environment;
import android.util.Log;

import com.mbbm.im.BuildConfig;
import com.mbbm.im.util.Pref;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;

/**
 * MBBM 应用商店 OTA 自检：
 * 拉取 https://dl.mbbm.asia/apps.json，找到本应用（name 含「聊天」且 platform 含 Android）的条目，
 * 用语义化版本比较本地 BuildConfig.VERSION_NAME 与远程 ver，远程更新则返回下载信息。
 *
 * 下载经系统 DownloadManager 落到公共 Download 目录，下载完成由 OtaDownloadReceiver 广播触发安装。
 */
public class OtaUpdater {
    private static final String TAG = "OtaUpdater";
    public static final String STORE_JSON = "https://dl.mbbm.asia/apps.json";

    /** 远程最新条目信息；无更新/检查失败返回 null。 */
    public static class UpdateInfo {
        public String ver;   // 远程版本串，如 v1.7.29
        public String file;  // 远程文件名（商店 R2 key）
        public String name;
        public long size;    // 字节
        public String url;   // 完整下载 URL
    }

    /** 同步检查更新（网络请求，必须在后台线程调用）。 */
    public static UpdateInfo checkSync(Context ctx) {
        try {
            String json = httpGet(STORE_JSON);
            JSONObject root = new JSONObject(json);
            JSONArray apps = root.optJSONArray("apps");
            if (apps == null) return null;
            for (int i = 0; i < apps.length(); i++) {
                JSONObject o = apps.optJSONObject(i);
                if (o == null) continue;
                String name = o.optString("name", "");
                String platform = o.optString("platform", "");
                // 匹配本应用：商店条目名为「MBBM 聊天」（含「聊天」），且为 Android 平台
                if (name.contains("聊天") && platform.toLowerCase().contains("android")) {
                    String remoteVer = o.optString("ver", "");
                    String file = o.optString("file", "");
                    if (remoteVer.isEmpty() || file.isEmpty()) return null;
                    if (isNewer(remoteVer, BuildConfig.VERSION_NAME)) {
                        UpdateInfo u = new UpdateInfo();
                        u.ver = remoteVer;
                        u.file = file;
                        u.name = name;
                        u.size = o.optLong("size", 0);
                        u.url = "https://dl.mbbm.asia/" + URLEncoder.encode(file, "UTF-8");
                        return u;
                    }
                    return null; // 找到匹配条目但本地已是最新
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "checkSync failed: " + e.getMessage());
        }
        return null;
    }

    /** 启动下载（入队 DownloadManager，并记住 downloadId 供广播接收器匹配）。 */
    public static long startDownload(android.content.Context ctx, UpdateInfo u) {
        android.app.DownloadManager dm =
                (android.app.DownloadManager) ctx.getSystemService(Context.DOWNLOAD_SERVICE);
        android.app.DownloadManager.Request req =
                new android.app.DownloadManager.Request(android.net.Uri.parse(u.url));
        req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, u.file);
        req.setMimeType("application/vnd.android.package-archive");
        req.setTitle("MBBM 聊天 更新 " + u.ver);
        req.setDescription("正在下载更新包…");
        req.setNotificationVisibility(
                android.app.DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        long id = dm.enqueue(req);
        Pref.setLong(ctx, Pref.K_OTA_DL_ID, id);
        return id;
    }

    // ---------------- 版本比较 ----------------

    private static boolean isNewer(String remote, String local) {
        int[] r = parseVer(remote);
        int[] l = parseVer(local);
        int n = Math.max(r.length, l.length);
        for (int i = 0; i < n; i++) {
            int rv = i < r.length ? r[i] : 0;
            int lv = i < l.length ? l[i] : 0;
            if (rv != lv) return rv > lv;
        }
        return false;
    }

    private static int[] parseVer(String s) {
        if (s == null) s = "";
        s = s.trim().replaceAll("^[vV]", ""); // 去前导 v
        String[] parts = s.split("[.\\-]");
        ArrayList<Integer> list = new ArrayList<>();
        for (String p : parts) {
            // 取每段开头的数字（容忍 v1.7.29 / 1.7.28 / 2.4 等）
            try {
                String num = p.replaceAll("\\D.*$", "");
                if (!num.isEmpty()) list.add(Integer.parseInt(num));
            } catch (Exception ignored) {
            }
        }
        int[] a = new int[list.size()];
        for (int i = 0; i < a.length; i++) a[i] = list.get(i);
        return a;
    }

    // ---------------- 网络 ----------------

    private static String httpGet(String urlStr) throws Exception {
        URL u = new URL(urlStr);
        HttpURLConnection conn = (HttpURLConnection) u.openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(10000);
        conn.setRequestProperty("Accept", "application/json");
        int code = conn.getResponseCode();
        InputStream is = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
        if (is == null) throw new Exception("empty response");
        BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        String line;
        while ((line = br.readLine()) != null) sb.append(line);
        br.close();
        if (code < 200 || code >= 300) throw new Exception("HTTP " + code);
        return sb.toString();
    }

    /** 字节数转易读文本（供 UI 展示）。 */
    public static String formatSize(long bytes) {
        if (bytes <= 0) return "未知大小";
        String[] units = {"B", "KB", "MB", "GB"};
        int i = 0;
        double v = bytes;
        while (v >= 1024 && i < units.length - 1) {
            v /= 1024.0;
            i++;
        }
        return String.format("%.1f %s", v, units[i]);
    }
}
