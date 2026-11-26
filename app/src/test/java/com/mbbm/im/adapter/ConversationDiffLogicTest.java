package com.mbbm.im.adapter;

import com.mbbm.im.model.Conversation;

import org.junit.Test;

import static org.junit.Assert.*;

/**
 * v1.45.0 会话列表 DiffUtil 判据：只重绑真正变化的会话行。
 */
public class ConversationDiffLogicTest {

    @Test
    public void D1_itemIdentityUsesHeaderLabelAndConversationKey() {
        ConversationListGrouper.Item h1 = new ConversationListGrouper.Item(
                ConversationListGrouper.Type.HEADER, "今天", null);
        ConversationListGrouper.Item h2 = new ConversationListGrouper.Item(
                ConversationListGrouper.Type.HEADER, "今天", null);
        ConversationListGrouper.Item h3 = new ConversationListGrouper.Item(
                ConversationListGrouper.Type.HEADER, "昨天", null);
        assertTrue("同名 header 是同一项", ConversationDiffLogic.sameItem(h1, h2));
        assertFalse("不同分组 header 不是同一项", ConversationDiffLogic.sameItem(h1, h3));

        assertTrue("同 key 会话是同一项", ConversationDiffLogic.sameItem(conv("d:A", "A"), conv("d:A", "A")));
        assertFalse("不同 key 会话不能当作同一项", ConversationDiffLogic.sameItem(conv("d:A", "A"), conv("d:B", "B")));
        assertFalse("空 key 不能合并，避免误判", ConversationDiffLogic.sameItem(conv("", "A"), conv("", "A")));
    }

    @Test
    public void D2_renderedFieldChangesMustBeDetected() {
        ConversationListGrouper.Item base = conv("d:A", "A", 0, "");
        assertTrue("未变化的会话不应重绑", ConversationDiffLogic.sameContent(base, conv("d:A", "A", 0, "")));
        assertFalse("未读数变化必须重绑角标", ConversationDiffLogic.sameContent(base, conv("d:A", "A", 3, "")));
        assertFalse("草稿变化必须重绑摘要", ConversationDiffLogic.sameContent(base, conv("d:A", "A", 0, "草稿")));
        assertFalse("标题变化必须重绑名称", ConversationDiffLogic.sameContent(base, conv("d:A", "A新标题", 0, "")));

        Conversation pinChanged = new Conversation();
        pinChanged.key = "d:A";
        pinChanged.peerPin = "B";
        pinChanged.title = "A";
        pinChanged.lastText = "last";
        pinChanged.lastTs = 1000L;
        assertFalse("对方 PIN 变化必须重绑头像",
                ConversationDiffLogic.sameContent(base,
                        new ConversationListGrouper.Item(ConversationListGrouper.Type.CONV, null, pinChanged)));
    }

    private static ConversationListGrouper.Item conv(String key, String title) {
        return conv(key, title, 0, "");
    }

    private static ConversationListGrouper.Item conv(String key, String title, int unread, String draft) {
        Conversation c = new Conversation();
        c.key = key;
        c.peerPin = key.startsWith("d:") ? key.substring(2) : "";
        c.title = title;
        c.unread = unread;
        c.draft = draft;
        c.lastText = "last";
        c.lastTs = 1000L;
        return new ConversationListGrouper.Item(ConversationListGrouper.Type.CONV, null, c);
    }
}
