package com.mbbm.im.adapter;

import com.mbbm.im.model.Message;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * MessageListLogic（MessageAdapter add() 快路径决策纯逻辑）单测（v1.31.0）。
 * 覆盖：去重 / 快路径判定（空列表/乱序/过滤态/未读线）/ 同天 / 跨天 / 分组 / date 头文案。
 */
public class MessageListLogicTest {

    private static Message msg(String id, String from, long ts, boolean mine) {
        Message m = new Message();
        m.id = id;
        m.from = from;
        m.ts = ts;
        m.mine = mine;
        return m;
    }

    /** 今天的某个时刻与往前 n 天的同一时刻（用于跨天/昨天/近天构造）。 */
    private static long atDayOffset(int dayOffset, int hour, int min) {
        Calendar c = Calendar.getInstance();
        c.add(Calendar.DAY_OF_MONTH, -dayOffset);
        c.set(Calendar.HOUR_OF_DAY, hour);
        c.set(Calendar.MINUTE, min);
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);
        return c.getTimeInMillis();
    }

    // ---------------- 去重 ----------------

    @Test
    public void containsId_hit_miss_and_null() {
        List<Message> list = new ArrayList<>();
        list.add(msg("a", "AAA", 1000L, false));
        list.add(msg("b", "BBB", 2000L, true));
        assertTrue(MessageListLogic.containsId(list, "a"));
        assertTrue(MessageListLogic.containsId(list, "b"));
        assertFalse(MessageListLogic.containsId(list, "c"));
        assertFalse(MessageListLogic.containsId(null, "a"));
        assertFalse(MessageListLogic.containsId(list, null));
    }

    // ---------------- 快路径判定 ----------------

    @Test
    public void bottomAppend_true_when_monotonic_append() {
        List<Message> list = new ArrayList<>();
        list.add(msg("old", "AAA", 1000L, false));
        Message m = msg("new", "AAA", 2000L, false);
        assertTrue(MessageListLogic.shouldBottomAppend(list, m, "", null));
    }

    @Test
    public void bottomAppend_false_when_empty_list() {
        assertFalse(MessageListLogic.shouldBottomAppend(new ArrayList<Message>(), msg("n", "AAA", 1L, false), "", null));
    }

    @Test
    public void bottomAppend_false_out_of_order_insert() {
        List<Message> list = new ArrayList<>();
        list.add(msg("old", "AAA", 2000L, false));
        Message m = msg("new", "AAA", 1000L, false); // 早于尾部 → 乱序 → 慢路径
        assertFalse(MessageListLogic.shouldBottomAppend(list, m, "", null));
    }

    @Test
    public void bottomAppend_false_when_filtering() {
        List<Message> list = new ArrayList<>();
        list.add(msg("old", "AAA", 1000L, false));
        assertFalse(MessageListLogic.shouldBottomAppend(list, msg("new", "AAA", 2000L, false), "关键词", null));
    }

    @Test
    public void bottomAppend_false_when_unread_pending() {
        List<Message> list = new ArrayList<>();
        list.add(msg("old", "AAA", 1000L, false));
        assertFalse(MessageListLogic.shouldBottomAppend(list, msg("new", "AAA", 2000L, false), "", "unread-9"));
    }

    @Test
    public void bottomAppend_false_null_msg_or_null_id() {
        List<Message> list = new ArrayList<>();
        list.add(msg("old", "AAA", 1000L, false));
        assertFalse(MessageListLogic.shouldBottomAppend(list, null, "", null));
        assertFalse(MessageListLogic.shouldBottomAppend(list, msg(null, "AAA", 2000L, false), "", null));
    }

    // ---------------- 同天 / 跨天 ----------------

    @Test
    public void sameDay_true_within_same_day() {
        assertTrue(MessageListLogic.sameDay(atDayOffset(0, 9, 0), atDayOffset(0, 21, 30)));
    }

    @Test
    public void sameDay_false_across_midnight() {
        long late = atDayOffset(1, 23, 59); // 昨天 23:59
        long early = atDayOffset(0, 0, 1);  // 今天 00:01
        assertFalse(MessageListLogic.sameDay(late, early));
    }

    // ---------------- 分组判定 ----------------

    @Test
    public void grouped_true_same_sender_same_day_within_window() {
        Message tail = msg("t", "AAA", 1_000_000_000_000L, false);
        Message m = msg("m", "AAA", tail.ts + 60_000L, false); // 60s 间隔
        assertTrue(MessageListLogic.isGrouped(tail, m));
    }

    @Test
    public void grouped_false_different_sender() {
        Message tail = msg("t", "AAA", 1_000_000_000_000L, false);
        Message m = msg("m", "BBB", tail.ts + 60_000L, false);
        assertFalse(MessageListLogic.isGrouped(tail, m));
    }

    @Test
    public void grouped_false_across_days_even_same_sender() {
        // 昨天 23:59 与 今天 00:01，同一发送者：跨天不合并
        long late = atDayOffset(1, 23, 59);
        long early = atDayOffset(0, 0, 1);
        Message tail = msg("t", "AAA", late, false);
        Message m = msg("m", "AAA", early, false);
        assertFalse(MessageListLogic.isGrouped(tail, m));
    }

    @Test
    public void grouped_false_exceeds_3min_window() {
        Message tail = msg("t", "AAA", 1_000_000_000_000L, false);
        Message m = msg("m", "AAA", tail.ts + 3 * 60 * 1000L, false); // 恰 180s：>= 窗口 → 不合并
        assertFalse(MessageListLogic.isGrouped(tail, m));
    }

    @Test
    public void grouped_true_mine_and_same_sender_key() {
        Message tail = msg("t", "ME", 1_000_000_000_000L, true);
        Message m = msg("m", "ME", tail.ts + 30_000L, true);
        assertTrue(MessageListLogic.isGrouped(tail, m));
    }

    // ---------------- date 头文案 ----------------

    @Test
    public void dayLabel_today_yesterday_and_older() {
        long todayTs = atDayOffset(0, 12, 0);
        assertEquals("今天", MessageListLogic.dayLabel(atDayOffset(0, 8, 30), todayTs));
        assertEquals("昨天", MessageListLogic.dayLabel(atDayOffset(1, 8, 30), todayTs));
        // 更早（如 5 天前）：返回 yyyy年M月d日 全日期
        java.text.SimpleDateFormat sdf = new java.text.SimpleDateFormat("yyyy年M月d日", java.util.Locale.CHINA);
        long old = atDayOffset(5, 10, 0);
        assertEquals(sdf.format(new java.util.Date(old)), MessageListLogic.dayLabel(old, todayTs));
    }

    @Test
    public void dayKey_stable_within_same_day() {
        long a = atDayOffset(0, 7, 0);
        long b = atDayOffset(0, 19, 45);
        assertEquals(MessageListLogic.dayKey(a), MessageListLogic.dayKey(b));
    }
}
