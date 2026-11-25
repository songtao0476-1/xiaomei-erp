package com.mbbm.im.model;

import org.json.JSONObject;

/** 频道内的一条广播消息（来自频道主）。 */
public class ChannelMsg {
    public String id = "";
    public String channelId = "";
    public String from = "";       // 发布者 PIN（频道主）
    public String fromName = "";   // 展示名（本地按 PIN 解析）
    public String text = "";
    public long ts = 0;
    public boolean enc = false;    // 是否加密广播
    public boolean mine = false;   // 是否本人（频道主）发布

    public static ChannelMsg fromJson(JSONObject o) {
        ChannelMsg m = new ChannelMsg();
        if (o == null) return m;
        m.id = o.optString("id", "");
        m.channelId = o.optString("channelId", "");
        m.from = o.optString("from", "");
        m.text = o.optString("text", "");
        m.ts = o.optLong("ts", 0);
        m.enc = o.optBoolean("enc", false);
        return m;
    }
}
