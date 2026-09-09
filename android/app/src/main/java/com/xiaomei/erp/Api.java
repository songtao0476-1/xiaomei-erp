package com.xiaomei.erp;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** 小莓ERP系统 —— 云端 API 客户端（HttpURLConnection，零第三方依赖，后台线程调用） */
public class Api {
    public static final String BASE = BuildConfig.SERVER_BASE;
    private static final String PREF = "xiaomei_erp";
    private static String token;

    public static void saveSession(Context ctx, String t) {
        token = t;
        ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().putString("token", t).apply();
    }
    public static void clearSession(Context ctx) {
        token = null;
        ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().remove("token").apply();
    }
    public static String token(Context ctx) {
        if (token == null) token = ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString("token", null);
        return token;
    }
    // —— 当前账套上下文（SaaS 多账套）——
    public static void saveWorkspace(Context ctx, long wsid, String wsName, String role, boolean needSetup) {
        ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit()
            .putLong("wsid", wsid).putString("wsName", wsName).putString("role", role)
            .putBoolean("needSetup", needSetup).apply();
    }
    public static void clearWorkspace(Context ctx) {
        ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit()
            .remove("wsid").remove("wsName").remove("role").remove("needSetup").apply();
    }
    public static long wsid(Context ctx) { return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getLong("wsid", 0); }
    public static String wsName(Context ctx) { return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString("wsName", ""); }
    public static String role(Context ctx) { return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString("role", ""); }
    public static boolean needSetup(Context ctx) { return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getBoolean("needSetup", false); }

    /** 发起请求；method GET/POST；body 为 JSON 字符串或 null；返回解析后的 JSONObject */
    public static JSONObject call(Context ctx, String method, String path, String bodyJson) throws Exception {
        URL url = new URL(BASE + path);
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(15000);
        c.setReadTimeout(20000);
        c.setRequestProperty("Accept", "application/json");
        String t = token(ctx);
        if (t != null) c.setRequestProperty("Authorization", "Bearer " + t);
        if (bodyJson != null) {
            c.setRequestProperty("Content-Type", "application/json");
            c.setDoOutput(true);
            try (OutputStream os = c.getOutputStream()) {
                os.write(bodyJson.getBytes(StandardCharsets.UTF_8));
            }
        }
        int code = c.getResponseCode();
        InputStream is = code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream();
        StringBuilder sb = new StringBuilder();
        if (is != null) {
            try (BufferedReader r = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                String line;
                while ((line = r.readLine()) != null) sb.append(line);
            }
        }
        c.disconnect();
        String body = sb.toString();
        if (code == 401) throw new AuthException("登录已过期");
        JSONObject o;
        try {
            o = new JSONObject(body);
        } catch (Exception e) {
            throw new ApiException("HTTP " + code + " 异常响应");
        }
        if (code >= 400) {
            String msg = o.optString("error", "请求失败(" + code + ")");
            throw new ApiException(msg);
        }
        return o;
    }

    public static JSONObject get(Context ctx, String path) throws Exception { return call(ctx, "GET", path, null); }
    public static JSONObject post(Context ctx, String path, JSONObject body) throws Exception { return call(ctx, "POST", path, body.toString()); }
    public static JSONObject postNoBody(Context ctx, String path) throws Exception { return call(ctx, "POST", path, "{}"); }
    public static JSONObject put(Context ctx, String path, JSONObject body) throws Exception { return call(ctx, "PUT", path, body.toString()); }
    public static JSONObject del(Context ctx, String path) throws Exception { return call(ctx, "DELETE", path, null); }
    /** POST 且带可空 body */
    public static JSONObject postBody(Context ctx, String path, JSONObject body) throws Exception { return call(ctx, "POST", path, body == null ? null : body.toString()); }

    /** 解析任意 JSONObject 里的 id 字段 */
    public static long id(JSONObject o) { return o.optLong("id", o.optLong("tokenId", 0)); }
    public static JSONArray arr(JSONObject o) { return o.optJSONArray("rows"); }

    public static class ApiException extends Exception {
        public ApiException(String m) { super(m); }
    }
    public static class AuthException extends Exception {
        public AuthException(String m) { super(m); }
    }
}
