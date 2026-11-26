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
import java.util.ArrayList;
import java.util.List;
import java.util.zip.GZIPInputStream;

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
        ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit()
            .remove("token").remove("me_email").remove("me_wsName").remove("me_industry").remove("me_role").apply();
    }
    public static String token(Context ctx) {
        if (token == null) token = ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString("token", null);
        return token;
    }
    /** 网络可达性：有可用网络即视为在线（WiFi/移动数据/以太网任一），供离线判断复用 */
    public static boolean isOnline(Context ctx) {
        try {
            android.net.ConnectivityManager cm =
                (android.net.ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            android.net.NetworkInfo ni = cm.getActiveNetworkInfo();
            return ni != null && ni.isConnected();
        } catch (Exception e) { return false; }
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
    // —— /api/me 轻量缓存（v1.14.0 冷启动首屏提速：先渲染缓存，后台刷新真实数据）——
    public static void saveMeCache(Context ctx, String email, String wsName, String industry, String role) {
        ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit()
            .putString("me_email", email == null ? "" : email)
            .putString("me_wsName", wsName == null ? "" : wsName)
            .putString("me_industry", industry == null ? "" : industry)
            .putString("me_role", role == null ? "" : role)
            .apply();
    }
    public static String meEmail(Context ctx) { return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString("me_email", ""); }
    public static String meWsName(Context ctx) { return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString("me_wsName", ""); }
    public static String meIndustry(Context ctx) { return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString("me_industry", ""); }
    public static String meRole(Context ctx) { return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString("me_role", ""); }
    public static long wsid(Context ctx) { return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getLong("wsid", 0); }
    public static String wsName(Context ctx) { return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString("wsName", ""); }
    public static String role(Context ctx) { return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString("role", ""); }
    public static boolean needSetup(Context ctx) { return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getBoolean("needSetup", false); }

    /** 发起请求；method GET/POST；body 为 JSON 字符串或 null；返回解析后的 JSONObject
     *  v1.14.0 性能优化：gzip 响应压缩 / 收紧超时 / GET 幂等重试 1 次（网络抖动容错）。 */
    public static JSONObject call(Context ctx, String method, String path, String bodyJson) throws Exception {
        try {
            return callOnce(ctx, method, path, bodyJson);
        } catch (Exception e) {
            // 仅对幂等 GET 重试 1 次（连接失败/超时等瞬时故障），POST 不重试避免重复提交
            if ("GET".equals(method) && !(e instanceof AuthException) && !(e instanceof ApiException)) {
                try { Thread.sleep(400); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); }
                return callOnce(ctx, method, path, bodyJson);
            }
            throw e;
        }
    }

    private static JSONObject callOnce(Context ctx, String method, String path, String bodyJson) throws Exception {
        try {
            return callOnce0(ctx, method, path, bodyJson);
        } catch (Exception e) {
            android.util.Log.e("XMERP-API", "FAIL " + method + " " + path, e);
            throw e;
        }
    }
    private static JSONObject callOnce0(Context ctx, String method, String path, String bodyJson) throws Exception {
        URL url = new URL(BASE + path);
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(10000);
        c.setReadTimeout(15000);
        c.setRequestProperty("Accept", "application/json");
        c.setRequestProperty("Accept-Encoding", "gzip");
        c.setRequestProperty("Connection", "keep-alive");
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
        String enc = c.getContentEncoding();
        if (is != null && enc != null && enc.toLowerCase(java.util.Locale.ROOT).contains("gzip")) {
            is = new GZIPInputStream(is);
        }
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
            // v3.104：把整份错误对象（含 credit_exceeded 的额度/未结/超限合计）一并带出，
            // 否则 ScreenOrder/ScreenPurchase 只能看到「credit_exceeded」六个字，既无法展示明细也无法强制通过。
            throw new ApiException(msg, o);
        }
        denull(o);
        return o;
    }

    /**
     * 把 JSON 里的 null 归一为空串。
     *
     * org.json 的 {@code optString(k,"")} 对「存在但值为 null」的键会返回**字面量 "null"**，
     * 于是界面上就冒出「UT测试-客户甲 · null」这种脏字符串（machine_no / customer_name
     * 等可空列都会中招）。逐个调用点补判断既漏又臭，这里在唯一解析入口一次性抹平：
     * 对 optXX(k, def) 而言 null 与 "" 行为完全一致（都取默认值），
     * 且全 App 没有任何 isNull() 依赖，因此该转换是安全的。
     */
    private static void denull(JSONObject o) throws Exception {
        if (o == null) return;
        java.util.List<String> keys = new java.util.ArrayList<>();
        java.util.Iterator<String> it = o.keys();
        while (it.hasNext()) keys.add(it.next());
        for (String k : keys) {
            Object v = o.opt(k);
            if (v == null) continue;
            if (v == JSONObject.NULL) { o.put(k, ""); continue; }
            if (v instanceof JSONObject) denull((JSONObject) v);
            else if (v instanceof JSONArray) denull((JSONArray) v);
        }
    }

    private static void denull(JSONArray a) throws Exception {
        if (a == null) return;
        for (int i = 0; i < a.length(); i++) {
            Object v = a.opt(i);
            if (v == null) continue;
            if (v == JSONObject.NULL) { a.put(i, ""); continue; }
            if (v instanceof JSONObject) denull((JSONObject) v);
            else if (v instanceof JSONArray) denull((JSONArray) v);
        }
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

    /**
     * v3.99 确认类接口的「回执体检」。
     *
     * 后端把「件未回写 / 未随货迁仓 / 库存缺口」这类**不阻断单据但必须让人知道**的情况放在
     * warnings[] 或 serials.warnings[] 里。安卓过去一律 postNoBody 把回执丢掉，界面只显示
     * 「已确认」—— 用户以为整机件都处理好了，实际它们还挂在「在库」、能被再卖一次。
     *
     * 返回可直接 toast 的一句话（最多拼两条，其余给总数）；无告警返回 null。
     */
    public static String receiptWarn(JSONObject r) {
        if (r == null) return null;
        List<String> out = new ArrayList<>();
        collectWarn(r.optJSONArray("warnings"), out);
        JSONObject ser = r.optJSONObject("serials");
        if (ser != null) {
            collectWarn(ser.optJSONArray("warnings"), out);
            int shortage = ser.optInt("shortage", 0);
            if (shortage > 0) out.add("有 " + shortage + " 件未登记序列号（未随货 / 未回写）");
            int unverified = ser.optInt("unverified", 0);
            if (unverified > 0) out.add("有 " + unverified + " 件状态未能核对");
        }
        if (out.isEmpty()) return null;
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < out.size() && i < 2; i++) {
            if (i > 0) sb.append("；");
            sb.append(out.get(i));
        }
        if (out.size() > 2) sb.append(" 等 ").append(out.size()).append(" 项提示");
        return sb.toString();
    }

    /** warnings 既可能是纯字符串，也可能是 {code,count} 结构化告警（借出/归还用结构化码） */
    private static void collectWarn(JSONArray arr, List<String> out) {
        if (arr == null) return;
        for (int i = 0; i < arr.length(); i++) {
            Object o = arr.opt(i);
            if (o instanceof String) {
                String s = (String) o;
                if (!s.isEmpty()) out.add(s);
            } else if (o instanceof JSONObject) {
                JSONObject j = (JSONObject) o;
                String code = j.optString("code", "");
                int n = j.optInt("count", 0);
                String txt;
                switch (code) {
                    case "serial_auto_picked": txt = "已按下单顺序代选 " + n + " 件，请核对实物"; break;
                    case "serial_shortage":    txt = "有 " + n + " 件未登记序列号"; break;
                    case "serial_exists":      txt = "有 " + n + " 件序列号已存在，已跳过"; break;
                    case "serial_unverified":  txt = "有 " + n + " 件状态未能核对"; break;
                    default:                   txt = code.isEmpty() ? "" : (code + (n > 0 ? "（" + n + " 件）" : ""));
                }
                if (!txt.isEmpty()) out.add(txt);
            }
        }
    }

    public static class ApiException extends Exception {
        /** v3.104：携带后端返回的错误详情对象（如信用超限的 party_name/limit/due/after），供 UI 展示与强制通过 */
        public JSONObject body;
        public ApiException(String m) { super(m); }
        public ApiException(String m, JSONObject body) { super(m); this.body = body; }
    }
    public static class AuthException extends Exception {
        public AuthException(String m) { super(m); }
    }

    /**
     * v3.104：判断异常是否为「信用额度超限」业务拦截。
     * 后端 confirm 在超额且未强制时返回 HTTP 400 + {error:'credit_exceeded', party_name, limit, due, order_total, after}。
     * 此前安卓既不会展示明细、也没有强制通过入口，等于在手机端把这套风控彻底绕过 —— 与 Web 行为不一致。
     */
    public static boolean isCreditExceeded(Exception e) {
        if (!(e instanceof ApiException)) return false;
        JSONObject b = ((ApiException) e).body;
        return b != null && "credit_exceeded".equals(b.optString("error"));
    }
}
