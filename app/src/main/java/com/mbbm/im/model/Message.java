package com.mbbm.im.model;

/** 一条聊天消息（与集群 /api/send /history 返回结构对齐）。 */
public class Message {
    public String id;
    public String from;     // 发送方 PIN
    public String to;       // 接收方 PIN（单聊）
    public String groupId;  // 群 ID（群聊）
    public String text;
    public long ts;
    public boolean mine;    // 是否本人发出
    public boolean read;
    public boolean enc;     // 是否端到端加密消息（true 时 text 为密文，需本地私钥解密）

    // ---- 发送状态（仅我方消息有意义）----
    public static final int STATUS_SENDING = 0;   // 发送中
    public static final int STATUS_DELIVERED = 1; // 已送达（对方已接收）
    public static final int STATUS_READ = 2;      // 已读（对方已读）
    public static final int STATUS_FAILED = 3;    // v1.46.0：发送失败（保留本地消息，可原键重发）
    public int status = STATUS_SENDING;

    // ---- 消息类型 ----
    public String kind = "text";  // text | file
    public String fileUrl = "";   // 文件相对/绝对 URL（kind=file）
    public String fileName = "";
    public String mime = "";
    public long fileSize = 0;
    // v1.39.0：E2EE 文件——true 表示 fileUrl 内容是会话密钥密文（Web 格式 [IV|CT]），fileName 为 aesEncrypt 密文
    public boolean encFile = false;

    public boolean recalled = false; // 是否已撤回（本地标记）

    // ---- 阅后即焚 ----
    public long ttl = 0;          // 焚时（毫秒）；0=不焚
    public long burnAt = 0;       // 到期时间戳（毫秒）；>0 表示需焚
    public boolean burned = false; // 是否已焚毁（本地标记）

    // ---- 引用回复（纯客户端元数据，跨端不同步）----
    public String replyToId = "";     // 被引用消息 id
    public String replyToSender = ""; // 被引用消息发送者显示名
    public String replyToText = "";   // 被引用消息摘要

    // ---- 表情回应（JSON：emoji -> 计数；由后端聚合 [{emoji,pins}] 转换而来）----
    public String reactions = "";

    // ---- 群@提及（后端 atList：被@的 PIN 列表）----
    public java.util.List<String> atList = new java.util.ArrayList<>();

    // ---- 已读详情（后端 read：已读成员 PIN 列表；群聊用于「谁已读」）----
    public java.util.List<String> readBy = new java.util.ArrayList<>();

    // ---- 语音消息 ----
    public int voiceDur = 0;          // 时长（秒）
    public String localPath = "";     // 录制产生的本地文件（优先于 fileUrl 播放，离线可用）

    // ---- 转发来源（v1.14.0：后端 forwarded / forwardFrom，明文消息透传）----
    public boolean forwarded = false; // 本条是否为转发消息
    public String forwardFrom = "";   // 转发来源说明（如对方昵称/PIN）

    // ---- 编辑标记（v1.14.0：后端 edited=true，可查 /api/message/<id>/edits 看历史）----
    public boolean edited = false;

    // ---- 群发送者显示名（v1.14.0：后端 senderName；群聊气泡顶部展示）----
    public String senderName = "";

    public Message() {}

    public String convKey(String myPin) {
        if (groupId != null && !groupId.isEmpty()) return "g:" + groupId;
        // 单聊：以对方 PIN 作为会话键
        String other = mine ? to : from;
        return "d:" + other;
    }
}
