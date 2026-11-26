package com.mbbm.im.model;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * v1.22.0 待发送列表：后端 scheduled_messages 的待投递项（GET /api/scheduled）。
 * 纯 JVM 解析（无 Android 依赖），便于单测覆盖。
 */
public class ScheduledMessage {
    public String id = "";
    public String type = "direct";   // "direct" | "group"
    public String to = "";           // 单聊对方 PIN
    public String groupId = "";      // 群聊 group id
    public String text = "";         // 内容预览（后端截断 120 字；E2EE 排期为密文，UI 转成 [加密消息]）
    public boolean enc = false;      // v1.47.0：后端兼容字段；当前 /api/scheduled 未返回，UI 以密文形态兜底
    public boolean isFile = false;
    public long sendAt = 0;          // 计划发送时间（ms 时间戳）
    public String targetName = "";   // 展示用：解析后的对方昵称 / 群名（后台不参与）

    public boolean isGroup() {
        return "group".equals(type);
    }

    public static ScheduledMessage fromJson(JSONObject o) {
        ScheduledMessage m = new ScheduledMessage();
        if (o == null) return m;
        m.id = o.optString("id", "");
        m.type = o.optString("type", "direct");
        m.to = o.optString("to", "");
        m.groupId = o.optString("groupId", "");
        m.text = o.optString("text", "");
        m.enc = o.optBoolean("enc", false);
        m.isFile = o.optBoolean("isFile", false);
        m.sendAt = o.optLong("sendAt", 0);
        return m;
    }

    public static List<ScheduledMessage> fromJsonArray(JSONArray a) {
        List<ScheduledMessage> list = new ArrayList<>();
        if (a == null) return list;
        for (int i = 0; i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i);
            if (o != null) list.add(fromJson(o));
        }
        return list;
    }
}
