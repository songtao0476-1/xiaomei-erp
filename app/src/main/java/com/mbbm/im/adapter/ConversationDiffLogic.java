package com.mbbm.im.adapter;

import com.mbbm.im.model.Conversation;

/**
 * v1.45.0 会话列表 DiffUtil 判据（纯 Java，可 JVM 单测）。
 *
 * ConversationAdapter 过去每次突发消息（100ms 合并后）都 notifyDataSetChanged，
 * 未读/时间/头像反复重绑。这里把「同一项」与「同一内容」判定抽出来，
 * 让 Adapter 用 DiffUtil 只刷新真正变化的会话行。
 */
public final class ConversationDiffLogic {

    private ConversationDiffLogic() {
    }

    /** 同一列表项：header 按文案，会话按稳定 key。 */
    public static boolean sameItem(ConversationListGrouper.Item a, ConversationListGrouper.Item b) {
        if (a == b) return true;
        if (a == null || b == null) return false;
        if (a.type != b.type) return false;
        if (a.type == ConversationListGrouper.Type.HEADER) return eq(a.label, b.label);
        return a.conv != null && b.conv != null && a.conv.key != null && !a.conv.key.isEmpty()
                && a.conv.key.equals(b.conv.key);
    }

    /** 内容是否一致：只比较 bindConv 真正读取的字段。 */
    public static boolean sameContent(ConversationListGrouper.Item a, ConversationListGrouper.Item b) {
        if (!sameItem(a, b)) return false;
        if (a.type == ConversationListGrouper.Type.HEADER) return eq(a.label, b.label);
        Conversation x = a.conv, y = b.conv;
        return eq(x.title, y.title)
                && eq(x.lastText, y.lastText)
                && eq(x.draft, y.draft)
                && eq(x.peerPin, y.peerPin)
                && eq(x.color, y.color)
                && x.lastTs == y.lastTs
                && x.unread == y.unread
                && x.pinned == y.pinned
                && x.muted == y.muted
                && x.online == y.online;
    }

    private static boolean eq(String a, String b) {
        return a == null ? b == null : a.equals(b);
    }
}
