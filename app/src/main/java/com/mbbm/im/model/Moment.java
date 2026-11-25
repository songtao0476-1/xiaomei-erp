package com.mbbm.im.model;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 朋友圈动态（对齐 worker.js momentToPublic 输出）。
 * 本期为明文（enc:false）朋友圈：text 直接可用，images 为 [{id,url}]，url 形如 /api/files/<id>。
 */
public class Moment {
    public String id;
    public String author;
    public String authorName;
    public String authorAvatar; // url 或 null（无头像）
    public String text;
    public List<Image> images = new ArrayList<>();
    public long ts;
    public List<MomentComment> comments = new ArrayList<>();
    public List<String> likes = new ArrayList<>();
    public int likeCount;
    public boolean likedByMe;
    public boolean enc;

    public static final class Image {
        public String id;
        public String url;

        public static Image fromJson(JSONObject o) {
            Image i = new Image();
            i.id = o == null ? "" : o.optString("id", "");
            i.url = o == null ? "" : o.optString("url", "");
            return i;
        }
    }

    public static Moment fromJson(JSONObject o) {
        Moment m = new Moment();
        if (o == null) return m;
        m.id = o.optString("id", "");
        m.author = o.optString("author", "");
        m.authorName = o.optString("authorName", "");
        m.authorAvatar = o.isNull("authorAvatar") ? null : o.optString("authorAvatar", null);
        m.text = o.optString("text", "");
        m.ts = o.optLong("ts", 0);
        m.likeCount = o.optInt("likeCount", 0);
        m.likedByMe = o.optBoolean("likedByMe", false);
        m.enc = o.optBoolean("enc", false);
        JSONArray imgs = o.optJSONArray("images");
        if (imgs != null) {
            for (int i = 0; i < imgs.length(); i++) {
                JSONObject io = imgs.optJSONObject(i);
                if (io != null) m.images.add(Image.fromJson(io));
            }
        }
        JSONArray cmts = o.optJSONArray("comments");
        if (cmts != null) {
            for (int i = 0; i < cmts.length(); i++) {
                JSONObject co = cmts.optJSONObject(i);
                if (co != null) m.comments.add(MomentComment.fromJson(co));
            }
        }
        JSONArray lks = o.optJSONArray("likes");
        if (lks != null) {
            for (int i = 0; i < lks.length(); i++) {
                String p = lks.optString(i);
                if (p != null && !p.isEmpty()) m.likes.add(p);
            }
        }
        return m;
    }

    public static List<Moment> fromJsonArray(JSONArray arr) {
        List<Moment> out = new ArrayList<>();
        if (arr == null) return out;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o != null) out.add(fromJson(o));
        }
        return out;
    }
}
