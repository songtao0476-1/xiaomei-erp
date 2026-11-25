package com.mbbm.im.core;

import com.mbbm.im.model.Message;
import java.util.List;

/**
 * 引用回复纯逻辑：把「作者 + 原消息」拼成可渲染的引用片段，并约束长度；
 * 提供引用溯源定位。抽成无 Android 依赖的 core 类，便于单元测试
 * （ChatActivity 无法直接 JUnit）。
 */
public final class QuoteHelper {
    /** 引用片段最大长度（截断后追加省略号）。 */
    public static final int MAX_SNIPPET = 120;

    private QuoteHelper() {
    }

    /**
     * 生成引用片段文本，格式：「作者：原消息」。
     * 后端 reply_snippet 列长度上限 200，此处截断到 120 留足作者前缀空间。
     */
    public static String snippet(String author, String text) {
        if (text == null) text = "";
        String t = text.length() <= MAX_SNIPPET ? text : text.substring(0, MAX_SNIPPET) + "…";
        return (author == null ? "" : author) + "：" + t;
    }

    /** 安全截断（供 replyTo 等短 id 字段使用，上限 24 与后端一致）。 */
    public static String clipId(String id) {
        if (id == null) return "";
        return id.length() <= 24 ? id : id.substring(0, 24);
    }

    /**
     * 引用溯源：在会话列表中查找被引用消息的位置。
     * 用 clipId(item.id) 与 replyTo 匹配——applyQuote 时 replyTo 已被 clipId 截断，
     * 后端消息 id 由 randHex(12) 生成（≤24 位不触发截断），两侧一致可稳定匹配。
     *
     * @return 命中位置下标；未命中（原消息不在当前会话）返回 -1
     */
    public static int findReplyIndex(List<Message> list, String replyTo) {
        if (list == null || replyTo == null || replyTo.isEmpty()) return -1;
        for (int i = 0; i < list.size(); i++) {
            if (clipId(list.get(i).id).equals(replyTo)) return i;
        }
        return -1;
    }
}
