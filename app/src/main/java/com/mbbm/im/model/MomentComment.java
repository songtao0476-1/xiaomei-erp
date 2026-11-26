package com.mbbm.im.model;

import org.json.JSONObject;

/**
 * 朋友圈评论（对齐 worker.js momentToPublic 中 comments[] 元素）。
 * 字段：id, from(评论者PIN), fromName, color, text, ts。
 */
public class MomentComment {
    public String id;
    public String from;
    public String fromName;
    public String color;
    public String text;
    public long ts;

    public static MomentComment fromJson(JSONObject o) {
        MomentComment c = new MomentComment();
        if (o == null) return c;
        c.id = o.optString("id", "");
        c.from = o.optString("from", "");
        c.fromName = o.optString("fromName", "");
        c.color = o.isNull("color") ? null : o.optString("color", null);
        c.text = o.optString("text", "");
        c.ts = o.optLong("ts", 0);
        return c;
    }
}
