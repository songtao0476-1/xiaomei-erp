package com.mbbm.im.adapter;

import com.mbbm.im.model.ChannelMsg;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Calendar;
import java.util.Collections;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * ChannelMsgSearchLogic（频道消息关键词定位纯逻辑）单测（v1.36.0）。
 * 覆盖：空白判空 / 命中判定（忽略大小写）/ 命中索引 / 环形上下翻页 /
 * 命中序号 / 扁平位置映射（含跨天 Date 头偏移与无时间戳不生成头）。
 */
public class ChannelMsgSearchLogicTest {

    private static ChannelMsg cm(String id, String text, long ts) {
        ChannelMsg m = new ChannelMsg();
        m.id = id;
        m.text = text;
        m.ts = ts;
        return m;
    }

    /** 今天 / null 时间戳（无时间戳消息不生成 Date 头）。 */
    private static long atDayOffset(int dayOffset, int hour, int min) {
        Calendar c = Calendar.getInstance();
        c.add(Calendar.DAY_OF_MONTH, -dayOffset);
        c.set(Calendar.HOUR_OF_DAY, hour);
        c.set(Calendar.MINUTE, min);
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);
        return c.getTimeInMillis();
    }

    // ---------------- 空白判空 ----------------

    @Test
    public void isBlank_nullEmptyWhitespace() {
        assertTrue(ChannelMsgSearchLogic.isBlank(null));
        assertTrue(ChannelMsgSearchLogic.isBlank(""));
        assertTrue(ChannelMsgSearchLogic.isBlank("   "));
        assertFalse(ChannelMsgSearchLogic.isBlank("abc"));
        assertFalse(ChannelMsgSearchLogic.isBlank(" a "));
    }

    // ---------------- 命中判定 ----------------

    @Test
    public void matches_ignoreCase_and_chinese() {
        ChannelMsg m = cm("1", "Hello MBBM World", 1000);
        assertTrue(ChannelMsgSearchLogic.matches(m, "mbbm"));
        assertTrue(ChannelMsgSearchLogic.matches(m, "HELLO"));
        ChannelMsg zh = cm("2", "今晚八点频道大促", 2000);
        assertTrue(ChannelMsgSearchLogic.matches(zh, "大促"));
        assertFalse(ChannelMsgSearchLogic.matches(zh, "优惠"));
    }

    @Test
    public void matches_blankKeyword_neverHits() {
        ChannelMsg m = cm("1", "任意内容", 1000);
        assertFalse(ChannelMsgSearchLogic.matches(m, null));
        assertFalse(ChannelMsgSearchLogic.matches(m, ""));
        assertFalse(ChannelMsgSearchLogic.matches(m, "   "));
    }

    @Test
    public void matches_nullMsg_or_nullText_safe() {
        assertFalse(ChannelMsgSearchLogic.matches(null, "kw"));
        ChannelMsg m = cm("1", null, 1000);
        assertFalse(ChannelMsgSearchLogic.matches(m, "kw"));
    }

    @Test
    public void matches_trimsKeyword() {
        ChannelMsg m = cm("1", "abc", 1000);
        assertTrue(ChannelMsgSearchLogic.matches(m, "  ABC  "));
    }

    // ---------------- 命中索引 ----------------

    @Test
    public void matchIndices_ordered_hits() {
        List<ChannelMsg> msgs = Arrays.asList(
                cm("1", "没有", 1000),
                cm("2", "包含关键字A", 2000),
                cm("3", "也没有", 3000),
                cm("4", "关键字B", 4000));
        List<Integer> hits = ChannelMsgSearchLogic.matchIndices(msgs, "关键字");
        assertEquals(Arrays.asList(1, 3), hits);
    }

    @Test
    public void matchIndices_noHit_blank_null_safe() {
        assertEquals(Collections.emptyList(),
                ChannelMsgSearchLogic.matchIndices(Collections.singletonList(cm("1", "x", 1)), "不存在"));
        assertEquals(Collections.emptyList(),
                ChannelMsgSearchLogic.matchIndices(Collections.singletonList(cm("1", "x", 1)), "  "));
        assertEquals(Collections.emptyList(), ChannelMsgSearchLogic.matchIndices(null, "kw"));
        assertEquals(Collections.emptyList(), ChannelMsgSearchLogic.matchIndices(Collections.emptyList(), "kw"));
    }

    @Test
    public void matchIndices_skipsNullElement() {
        List<ChannelMsg> msgs = new ArrayList<>();
        msgs.add(cm("1", "关键字", 1000));
        msgs.add(null);
        msgs.add(cm("2", "关键字", 2000));
        assertEquals(Arrays.asList(0, 2), ChannelMsgSearchLogic.matchIndices(msgs, "关键字"));
    }

    // ---------------- 环形上下翻页 ----------------

    @Test
    public void nextIndex_forward_and_wrap() {
        List<Integer> hits = Arrays.asList(2, 5, 9);
        assertEquals(2, ChannelMsgSearchLogic.nextIndex(hits, -1, true));   // 无锚点正向取第一个
        assertEquals(5, ChannelMsgSearchLogic.nextIndex(hits, 2, true));    // 跳过自身
        assertEquals(9, ChannelMsgSearchLogic.nextIndex(hits, 5, true));
        assertEquals(2, ChannelMsgSearchLogic.nextIndex(hits, 9, true));    // 末尾环绕到首
        assertEquals(9, ChannelMsgSearchLogic.nextIndex(hits, 6, true));    // 非命中锚点向下一个
    }

    @Test
    public void nextIndex_backward_and_wrap() {
        List<Integer> hits = Arrays.asList(2, 5, 9);
        assertEquals(9, ChannelMsgSearchLogic.nextIndex(hits, -1, false));  // 无锚点反向取最后一个
        assertEquals(5, ChannelMsgSearchLogic.nextIndex(hits, 9, false));
        assertEquals(2, ChannelMsgSearchLogic.nextIndex(hits, 5, false));
        assertEquals(9, ChannelMsgSearchLogic.nextIndex(hits, 2, false));   // 首部环绕到尾
        assertEquals(2, ChannelMsgSearchLogic.nextIndex(hits, 3, false));   // 非命中锚点向上一个
    }

    @Test
    public void nextIndex_emptyHits_returnsMinusOne() {
        assertEquals(-1, ChannelMsgSearchLogic.nextIndex(null, 0, true));
        assertEquals(-1, ChannelMsgSearchLogic.nextIndex(Collections.emptyList(), 0, true));
        assertEquals(-1, ChannelMsgSearchLogic.nextIndex(Collections.emptyList(), 0, false));
    }

    // ---------------- 命中序号 ----------------

    @Test
    public void seqOf_oneBased_and_missing() {
        List<Integer> hits = Arrays.asList(2, 5, 9);
        assertEquals(1, ChannelMsgSearchLogic.seqOf(hits, 2));
        assertEquals(2, ChannelMsgSearchLogic.seqOf(hits, 5));
        assertEquals(3, ChannelMsgSearchLogic.seqOf(hits, 9));
        assertEquals(-1, ChannelMsgSearchLogic.seqOf(hits, 3));
        assertEquals(-1, ChannelMsgSearchLogic.seqOf(hits, -1));
        assertEquals(-1, ChannelMsgSearchLogic.seqOf(null, 2));
    }

    // ---------------- 扁平位置映射 ----------------

    @Test
    public void flatPositionOf_sameDay_noHeaderOffset() {
        long t = atDayOffset(0, 10, 0);
        List<ChannelMsg> msgs = Arrays.asList(
                cm("1", "a", t),
                cm("2", "b", t + 1000),
                cm("3", "c", t + 2000));
        // 单天内仅首条前有一个 Date 头
        assertEquals(1, ChannelMsgSearchLogic.flatPositionOf(msgs, t, 0));
        assertEquals(2, ChannelMsgSearchLogic.flatPositionOf(msgs, t, 1));
        assertEquals(3, ChannelMsgSearchLogic.flatPositionOf(msgs, t, 2));
    }

    @Test
    public void flatPositionOf_crossDay_offsetsWithHeaders() {
        long today = atDayOffset(0, 10, 0);
        long yst = atDayOffset(1, 10, 0);
        List<ChannelMsg> msgs = Arrays.asList(
                cm("1", "昨天消息", yst),
                cm("2", "今天早", today),
                cm("3", "今天晚", today + 1000));
        long base = atDayOffset(0, 12, 0);
        // 昨天组(头1+消息1) + 今天组(头1+消息2) => items: [H_y, m1, H_t, m2, m3]
        assertEquals(1, ChannelMsgSearchLogic.flatPositionOf(msgs, base, 0));
        assertEquals(3, ChannelMsgSearchLogic.flatPositionOf(msgs, base, 1));
        assertEquals(4, ChannelMsgSearchLogic.flatPositionOf(msgs, base, 2));
    }

    @Test
    public void flatPositionOf_noTimestamp_inheritsPreviousHeader() {
        long t = atDayOffset(0, 10, 0);
        // 无时间戳消息不新增 header，仅沿用在前的分组 => items: [H, m1, m2]
        List<ChannelMsg> msgs = Arrays.asList(
                cm("1", "a", t),
                cm("2", "b", 0));
        assertEquals(2, ChannelMsgSearchLogic.flatPositionOf(msgs, t, 1));
    }

    @Test
    public void flatPositionOf_outOfRange_returnsMinusOne() {
        long t = atDayOffset(0, 10, 0);
        List<ChannelMsg> msgs = Collections.singletonList(cm("1", "a", t));
        assertEquals(-1, ChannelMsgSearchLogic.flatPositionOf(msgs, t, -1));
        assertEquals(-1, ChannelMsgSearchLogic.flatPositionOf(msgs, t, 1));
        assertEquals(-1, ChannelMsgSearchLogic.flatPositionOf(null, t, 0));
    }
}
