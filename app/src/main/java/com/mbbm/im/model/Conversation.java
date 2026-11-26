package com.mbbm.im.model;

/** 会话（单聊 d:<pin> / 群聊 g:<gid>）。 */
public class Conversation {
    public String key;        // d:<pin> 或 g:<gid>
    public String peerPin;    // 单聊对方 PIN
    public String groupId;    // 群 ID
    public String title;      // 显示名
    public String color;      // 头像底色
    public boolean isGroup;
    public String lastText = "";
    public long lastTs = 0;
    public int unread = 0;
    public boolean online;
    public String draft = "";       // 输入框草稿（离开会话时暂存）
    public boolean pinned;          // 是否置顶
    public boolean muted;           // 是否免打扰
    public String status = "";      // 对方在线状态（available/away/busy），单聊有效
    public String personalMsg = ""; // 对方个性签名，单聊有效

    public Conversation() {}
}
