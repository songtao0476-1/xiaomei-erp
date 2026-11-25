package com.mbbm.im.ai;

import java.util.ArrayList;
import java.util.List;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * v1.38.0 智能回复候选归一化（客户端防御性清洗，纯逻辑便于单测）。
 * 后端 /api/ai/autoreply 已按行输出候选，此处再做一层客户端侧清洗：
 * 去序号前缀、去空白、去重复、超长截断，保证弹窗候选干净、可一键发送。
 */
public final class AutoReplySuggester {

    public static final int MAX_SUGGESTIONS = 3;
    public static final int MAX_LEN = 18;

    private AutoReplySuggester() {
    }

    /** 将原始候选行清洗为至多 3 条不重复的有效候选。 */
    public static List<String> normalize(List<String> raw) {
        List<String> out = new ArrayList<>();
        if (raw == null) return out;
        Set<String> seen = new LinkedHashSet<>();
        for (String s : raw) {
            String t = clean(s);
            if (t.isEmpty()) continue;
            if (!seen.add(t)) continue;
            out.add(t);
            if (out.size() >= MAX_SUGGESTIONS) break;
        }
        return out;
    }

    /** 单条清洗：去序号前缀 / 去空白 / 截断超长。 */
    static String clean(String s) {
        if (s == null) return "";
        String t = s.trim();
        // 去掉常见序号前缀：1. 1、 1) 1） [1] ① ② ...
        t = t.replaceFirst("^(?:\\d{1,2}[.、)）\\]])", "").trim();
        t = t.replaceFirst("^\\[\\d{1,2}\\]", "").trim();
        t = t.replaceFirst("^[①②③④⑤⑥⑦⑧⑨]", "").trim();
        if (t.length() > MAX_LEN) t = t.substring(0, MAX_LEN);
        return t;
    }
}
