package com.mbbm.im.ime;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * 小莓输入法引擎（安卓端增强层）
 *
 * 对接小莓大脑统一端点 /api/ime（三端共用协议）：
 *   - POST /api/ime      {pinyin, context?, limit?} -> {candidates:[{word,score,source}], cloud:[...]}
 *   - POST /api/ime/learn {word, pinyin?, pin?}      -> 用户词频上报（跨端同步）
 *   - GET  /api/ime/cloud?pin=                        -> 云词拉取
 *
 * 本地兜底：无网/超时降级到内置高频词库，保证离线可用。
 * 用户词频经 SharedPreferences 本地缓存，提交时上报小莓大脑（pin 维度跨端同步）。
 */
public class XiaomeiImeEngine {
    private static final String XIAOMEI_BASE = "https://xiaomei.mbbm.asia";
    private static final int TIMEOUT_MS = 3500;
    private static final int MAX_CAND = 12;

    // 内置高频兜底词库（离线可用，零延迟）
    private static final String[][] LOCAL_BASE = {
        {"nihao", "你好"}, {"ninhao", "您好"}, {"women", "我们"}, {"nimen", "你们"}, {"tamen", "他们"},
        {"shenme", "什么"}, {"zenme", "怎么"}, {"weishenme", "为什么"}, {"xiexie", "谢谢"}, {"bukeqi", "不客气"},
        {"qingwen", "请问"}, {"zaima", "在吗"}, {"haode", "好的"}, {"shide", "是的"}, {"bushi", "不是"},
        {"keyi", "可以"}, {"buxing", "不行"}, {"xianzai", "现在"}, {"jintian", "今天"}, {"mingtian", "明天"},
        {"zuotian", "昨天"}, {"shijian", "时间"}, {"pengyou", "朋友"}, {"xiaoxi", "消息"}, {"liaotian", "聊天"},
        {"fasong", "发送"}, {"shoudao", "收到"}, {"diannao", "电脑"}, {"shouji", "手机"}, {"wangluo", "网络"},
        {"xitong", "系统"}, {"wenjian", "文件"}, {"tupian", "图片"}, {"shipin", "视频"}, {"yinyue", "音乐"},
        {"kaixin", "开心"}, {"gaoxing", "高兴"}, {"xihuan", "喜欢"}, {"wenti", "问题"}, {"daan", "答案"},
        {"xuexi", "学习"}, {"gongzuo", "工作"}, {"shenghuo", "生活"}, {"zhongguo", "中国"}, {"mingbai", "明白"},
        {"zhidao", "知道"}, {"duibuqi", "对不起"}, {"meiguanxi", "没关系"}, {"zaijian", "再见"}, {"bangzhu", "帮助"},
        {"xiaomei", "小莓"}, {"shurufa", "输入法"}, {"neihe", "内核"}, {"anzhuo", "安卓"}, {"yunduan", "云端"},
    };

    public static class Cand {
        public String word;
        public String source; // local / user / cloud / ai
        public Cand(String w, String s) { word = w; source = s; }
    }

    public interface CandCallback {
        void onCands(List<Cand> cands);
    }

    private final Context ctx;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private String pin = "";

    public XiaomeiImeEngine(Context c) { ctx = c.getApplicationContext(); }

    public void setPin(String p) { this.pin = p == null ? "" : p; }

    /** 拉取候选：先本地兜底即时返回，再异步查小莓大脑增强（不阻塞 UI） */
    public void query(final String pinyin, final String context, final CandCallback cb) {
        final String py = (pinyin == null ? "" : pinyin).toLowerCase().replaceAll("[^a-z]", "");
        // 本地即时候选
        final List<Cand> local = localCands(py);
        if (cb != null) cb.onCands(new ArrayList<>(local));

        if (py.length() < 1) return;
        // 异步查小莓大脑
        new Thread(() -> {
            try {
                List<Cand> merged = new ArrayList<>(local);
                Set<String> seen = new HashSet<>();
                for (Cand c : merged) seen.add(c.word);

                JSONObject body = new JSONObject();
                body.put("pinyin", py);
                if (context != null && !context.isEmpty()) body.put("context", context);
                body.put("limit", MAX_CAND);
                if (!pin.isEmpty()) body.put("pin", pin);

                JSONObject resp = postJson(XIAOMEI_BASE + "/api/ime", body);
                if (resp != null && resp.optBoolean("ok", false)) {
                    JSONArray arr = resp.optJSONArray("candidates");
                    if (arr != null) {
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject o = arr.getJSONObject(i);
                            String w = o.optString("word");
                            String src = o.optString("source", "ai");
                            if (!w.isEmpty() && seen.add(w)) merged.add(new Cand(w, src));
                        }
                    }
                    JSONArray cloud = resp.optJSONArray("cloud");
                    if (cloud != null) {
                        for (int i = 0; i < cloud.length(); i++) {
                            JSONObject o = cloud.getJSONObject(i);
                            String w = o.optString("word");
                            if (!w.isEmpty() && seen.add(w)) merged.add(new Cand(w, "cloud"));
                        }
                    }
                }
                final List<Cand> finalMerged = merged;
                ui.post(() -> { if (cb != null) cb.onCands(finalMerged); });
            } catch (Exception e) {
                // 降级：保持本地候选
            }
        }).start();
    }

    /** 提交候选时上报用户词频（跨端同步） */
    public void learn(final String word, final String pinyin) {
        if (word == null || word.isEmpty()) return;
        // 本地缓存
        SharedPreferences sp = ctx.getSharedPreferences("xiaomei_ime_user", Context.MODE_PRIVATE);
        sp.edit().putString(word, pinyin == null ? "" : pinyin.toLowerCase()).apply();
        // 异步上报小莓大脑
        if (pin.isEmpty()) return;
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("word", word);
                if (pinyin != null) body.put("pinyin", pinyin.toLowerCase());
                body.put("pin", pin);
                postJson(XIAOMEI_BASE + "/api/ime/learn", body);
            } catch (Exception ignored) {}
        }).start();
    }

    /** 本地高频兜底候选 */
    private List<Cand> localCands(String py) {
        List<Cand> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        if (!py.isEmpty()) {
            for (String[] e : LOCAL_BASE) {
                if (e[0].equals(py) || e[0].startsWith(py)) {
                    if (seen.add(e[1])) out.add(new Cand(e[1], "local"));
                }
            }
            // 本地用户词频缓存
            SharedPreferences sp = ctx.getSharedPreferences("xiaomei_ime_user", Context.MODE_PRIVATE);
            for (String w : sp.getAll().keySet()) {
                String p = sp.getString(w, "");
                if (p.equals(py) && seen.add(w)) out.add(0, new Cand(w, "user"));
            }
        }
        return out;
    }

    // ---- HTTP POST JSON（零依赖，与 MbbmClient 同范式） ----
    private JSONObject postJson(String urlStr, JSONObject body) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL u = new URL(urlStr);
            conn = (HttpURLConnection) u.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(TIMEOUT_MS);
            conn.setReadTimeout(TIMEOUT_MS);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setDoOutput(true);
            String payload = body.toString();
            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload.getBytes(StandardCharsets.UTF_8));
            }
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) return null;
            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(
                    conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }
            return new JSONObject(sb.toString());
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
