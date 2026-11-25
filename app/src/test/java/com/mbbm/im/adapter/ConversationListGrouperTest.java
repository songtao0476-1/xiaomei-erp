package com.mbbm.im.adapter;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import com.mbbm.im.model.Conversation;

import org.junit.Test;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Arrays;
import java.util.List;

/** v1.33.0：会话列表跨天分组（ConversationListGrouper）边界单测。 */
public class ConversationListGrouperTest {

    private static long at(int y, int m, int d, int h) {
        return LocalDate.of(y, m, d).atStartOfDay(ZoneId.systemDefault())
                .plusHours(h).toInstant().toEpochMilli();
    }

    private static Conversation conv(String key, long lastTs, boolean pinned) {
        Conversation c = new Conversation();
        c.key = key;
        c.lastTs = lastTs;
        c.pinned = pinned;
        c.lastText = "msg-" + key;
        return c;
    }

    private static int convCount(List<ConversationListGrouper.Item> items) {
        int n = 0;
        for (ConversationListGrouper.Item it : items) if (it.type == ConversationListGrouper.Type.CONV) n++;
        return n;
    }

    private static List<String> headerLabels(List<ConversationListGrouper.Item> items) {
        java.util.ArrayList<String> labels = new java.util.ArrayList<>();
        for (ConversationListGrouper.Item it : items) {
            if (it.type == ConversationListGrouper.Type.HEADER) labels.add(it.label);
        }
        return labels;
    }

    private static List<String> keys(List<ConversationListGrouper.Item> items) {
        java.util.ArrayList<String> ks = new java.util.ArrayList<>();
        for (ConversationListGrouper.Item it : items) {
            if (it.type == ConversationListGrouper.Type.CONV) ks.add(it.conv.key);
        }
        return ks;
    }

    @Test
    public void 空列表返回空() {
        assertTrue(ConversationListGrouper.group(null, at(2026, 9, 7, 12)).isEmpty());
        assertTrue(ConversationListGrouper.group(new java.util.ArrayList<Conversation>(), at(2026, 9, 7, 12)).isEmpty());
    }

    @Test
    public void 今天昨天七天更早分组顺序正确() {
        long now = at(2026, 9, 7, 12);
        List<Conversation> in = Arrays.asList(
                conv("older", at(2026, 8, 30, 8), false),
                conv("today", at(2026, 9, 7, 10), false),
                conv("yesterday", at(2026, 9, 6, 22), false),
                conv("week", at(2026, 9, 2, 8), false));
        List<ConversationListGrouper.Item> out = ConversationListGrouper.group(in, now);
        assertEquals(Arrays.asList("今天", "昨天", "7 天内", "更早"), headerLabels(out));
        assertEquals(Arrays.asList("today", "yesterday", "week", "older"), keys(out));
    }

    @Test
    public void 置顶组永远在第一位即使旧时间() {
        long now = at(2026, 9, 7, 12);
        List<Conversation> in = Arrays.asList(
                conv("today", at(2026, 9, 7, 10), false),
                conv("pinnedOld", at(2026, 7, 1, 10), true),
                conv("pinnedNew", at(2026, 9, 7, 9), true));
        List<ConversationListGrouper.Item> out = ConversationListGrouper.group(in, now);
        assertEquals("置顶", out.get(0).label);
        // 置顶组内按最后消息时间倒序
        assertEquals(Arrays.asList("pinnedNew", "pinnedOld", "today"),
                keys(out).subList(0, 3));
    }

    @Test
    public void 组内按最后消息时间倒序() {
        long now = at(2026, 9, 7, 12);
        List<Conversation> in = Arrays.asList(
                conv("t1", at(2026, 9, 7, 8), false),
                conv("t3", at(2026, 9, 7, 11), false),
                conv("t2", at(2026, 9, 7, 9), false));
        assertEquals(Arrays.asList("t3", "t2", "t1"), keys(ConversationListGrouper.group(in, now)));
    }

    @Test
    public void 无时间戳且未置顶落入更早() {
        long now = at(2026, 9, 7, 12);
        List<Conversation> in = Arrays.asList(
                conv("noTs", 0, false),
                conv("today", at(2026, 9, 7, 10), false));
        List<ConversationListGrouper.Item> out = ConversationListGrouper.group(in, now);
        assertEquals(Arrays.asList("今天", "更早"), headerLabels(out));
        assertEquals("noTs", out.get(out.size() - 1).conv.key);
    }

    @Test
    public void 七天边界两天到六天归七天() {
        long now = at(2026, 9, 7, 12);
        List<Conversation> in = Arrays.asList(
                conv("d1", at(2026, 9, 6, 8), false),  // 昨天
                conv("d6", at(2026, 9, 1, 8), false),  // 6 天前 → 7 天内
                conv("d7", at(2026, 8, 31, 8), false)); // 7 天前 → 更早
        List<ConversationListGrouper.Item> out = ConversationListGrouper.group(in, now);
        assertEquals(Arrays.asList("昨天", "7 天内", "更早"), headerLabels(out));
        assertEquals("d7", out.get(out.size() - 1).conv.key);
    }

    @Test
    public void 昨天跨年() {
        long now = at(2026, 1, 1, 12);
        List<Conversation> in = Arrays.asList(
                conv("y12_31", at(2025, 12, 31, 20), false),
                conv("today", at(2026, 1, 1, 10), false));
        List<ConversationListGrouper.Item> out = ConversationListGrouper.group(in, now);
        assertEquals(Arrays.asList("今天", "昨天"), headerLabels(out));
        assertEquals("y12_31", keys(out).get(1));
    }

    @Test
    public void 跨年七天与更早() {
        long now = at(2026, 1, 2, 12);
        List<Conversation> in = Arrays.asList(
                conv("week12_27", at(2025, 12, 27, 20), false),  // 6 天前 → 7 天内
                conv("old12_25", at(2025, 12, 25, 20), false));  // 8 天前 → 更早
        List<ConversationListGrouper.Item> out = ConversationListGrouper.group(in, now);
        assertEquals(Arrays.asList("7 天内", "更早"), headerLabels(out));
        assertEquals(Arrays.asList("week12_27", "old12_25"), keys(out));
    }

    @Test
    public void 全部同组时只有一个header() {
        long now = at(2026, 9, 7, 12);
        List<Conversation> in = Arrays.asList(
                conv("a", at(2026, 9, 7, 8), false),
                conv("b", at(2026, 9, 7, 9), false));
        List<ConversationListGrouper.Item> out = ConversationListGrouper.group(in, now);
        assertEquals(Arrays.asList("今天"), headerLabels(out));
        assertEquals(2, convCount(out));
    }

    @Test
    public void 纯置顶组仅一个置顶header() {
        long now = at(2026, 9, 7, 12);
        List<Conversation> in = Arrays.asList(
                conv("p1", at(2026, 7, 1, 8), true),
                conv("p2", 0, true));
        List<ConversationListGrouper.Item> out = ConversationListGrouper.group(in, now);
        assertEquals(Arrays.asList("置顶"), headerLabels(out));
        assertEquals(3, out.size()); // header + 2 conv
    }

    @Test
    public void 未来时间戳宽放归今天() {
        long now = at(2026, 9, 7, 12);
        List<Conversation> in = Arrays.asList(
                conv("future", at(2026, 9, 8, 10), false));
        assertEquals(Arrays.asList("今天"), headerLabels(ConversationListGrouper.group(in, now)));
    }

    @Test
    public void headerLabel文案() {
        assertEquals("置顶", ConversationListGrouper.labelOf(ConversationListGrouper.Group.PINNED));
        assertEquals("今天", ConversationListGrouper.labelOf(ConversationListGrouper.Group.TODAY));
        assertEquals("昨天", ConversationListGrouper.labelOf(ConversationListGrouper.Group.YESTERDAY));
        assertEquals("7 天内", ConversationListGrouper.labelOf(ConversationListGrouper.Group.WEEK));
        assertEquals("更早", ConversationListGrouper.labelOf(ConversationListGrouper.Group.OLDER));
    }
}
