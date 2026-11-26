package com.mbbm.im.model;

/** 全局搜索结果（由后端 /api/search 返回的 Message 派生，附加「所属会话」展示信息）。
 *  后端契约：GET /api/search?q=KEYWORD，Authorization: Bearer <token>，
 *  响应 { messages: [ { id, from, to, groupId, text, ts, type, enc, ... } ], note }。
 *  仅检索未启用 E2EE 的明文消息（E2EE 密文服务端不可解密）。 */
public class SearchResult {
    public String id;            // 消息 id
    public String convKey;       // 会话键：群 "g:"+groupId，单聊 "d:"+对方PIN
    public String title;         // 所属会话显示名（群名 / 对方昵称）
    public boolean isGroup;      // 是否群聊
    public String text;          // 消息正文摘要（文件类显示 [文件] 文件名）
    public String kind;          // text | file（与 Message.kind 对齐）
    public boolean enc;          // 是否端到端加密消息
    public long ts;              // 时间戳（毫秒）

    public SearchResult() {}

    /** 由后端 Message 构造展示模型。myPin 用于推导会话键与对方身份。 */
    public static SearchResult from(Message m, String myPin, String convName) {
        SearchResult r = new SearchResult();
        if (m == null) return r;
        r.id = m.id;
        r.isGroup = m.groupId != null && !m.groupId.isEmpty();
        r.convKey = m.convKey(myPin);
        r.title = convName != null && !convName.isEmpty() ? convName : r.convKey;
        r.kind = m.kind;
        r.enc = m.enc;
        r.ts = m.ts;
        if ("file".equals(m.kind)) {
            r.text = "[文件] " + (m.fileName != null && !m.fileName.isEmpty() ? m.fileName : "附件");
        } else {
            r.text = m.text != null ? m.text : "";
        }
        return r;
    }
}
