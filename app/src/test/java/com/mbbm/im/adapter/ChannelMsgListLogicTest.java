package com.mbbm.im.adapter;

import com.mbbm.im.adapter.ChannelMsgListLogic.Header;
import com.mbbm.im.model.ChannelMsg;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.Arrays;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * ChannelMsgListLogic（频道消息时间线纯逻辑）单测（v1.34.0）。
 * 覆盖：Date 头文案 / 同日判定 / 幂等去重 / 有序插入（含无时间戳兜底）/
 * 跨天分组扁平化（含无时间戳不生成异常头）/ diff 定位。
 */
public class ChannelMsgListLogicTest {

    private static ChannelMsg cm(String id, String from, long ts) {
        ChannelMsg m = new ChannelMsg();
        m.id = id;
        m.from = from;
        m.ts = ts;
        return m;
    }

    /** 今天 / 昨天 / 更早（n 天前）的某时刻（固定时刻便于断言稳定）。 */
    private static long atDayOffset(int dayOffset, int hour, int min) {
        Calendar c = Calendar.getInstance();
        c.add(Calendar.DAY_OF_MONTH, -dayOffset);
        c.set(Calendar.HOUR_OF_DAY, hour);
        c.set(Calendar.MINUTE, min);
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);
        return c.getTimeInMillis();
    }

    // ---------------- Date 头文案 ----------------

    @Test
    public void dayLabel_today_yesterday_older() {
        long todayTs = atDayOffset(0, 12, 0);
        assertEquals("今天", ChannelMsgListLogic.dayLabel(atDayOffset(0, 8, 30), todayTs));
        assertEquals("昨天", ChannelMsgListLogic.dayLabel(atDayOffset(1, 23, 0), todayTs));
        String older = ChannelMsgListLogic.dayLabel(atDayOffset(5, 0, 0), todayTs);
        assertFalse("今天".equals(older));
        assertFalse("昨天".equals(older));
        assertTrue(older.contains("年"));
    }

    @Test
    public void sameDay_true_within_day_false_cross_day() {
        long todayTs = atDayOffset(0, 10, 0);
        assertTrue(ChannelMsgListLogic.sameDay(todayTs, atDayOffset(0, 23, 59)));
        assertFalse(ChannelMsgListLogic.sameDay(todayTs, atDayOffset(1, 0, 1)));
        assertFalse(ChannelMsgListLogic.sameDay(todayTs, atDayOffset(2, 12, 0)));
    }

    // ---------------- 幂等去重 ----------------

    @Test
    public void containsId_hit_miss_and_null() {
        List<ChannelMsg> list = new ArrayList<>();
        list.add(cm("a", "AAA", 1000L));
        list.add(cm("b", "BBB", 2000L));
        assertTrue(ChannelMsgListLogic.containsId(list, "a"));
        assertTrue(ChannelMsgListLogic.containsId(list, "b"));
        assertFalse(ChannelMsgListLogic.containsId(list, "c"));
        assertFalse(ChannelMsgListLogic.containsId(null, "a"));
        assertFalse(ChannelMsgListLogic.containsId(list, null));
    }

    // ---------------- 有序插入 ----------------

    @Test
    public void insertIndex_empty_head_middle_tail() {
        List<ChannelMsg> list = new ArrayList<>(); // 空
        assertEquals(0, ChannelMsgListLogic.insertIndex(list, cm("n", "N", 5000L)));

        list.add(cm("a", "A", 1000L));
        list.add(cm("c", "C", 3000L));
        // 头部
        assertEquals(0, ChannelMsgListLogic.insertIndex(list, cm("h", "H", 100L)));
        // 中部
        assertEquals(1, ChannelMsgListLogic.insertIndex(list, cm("b", "B", 2000L)));
        // 尾部
        assertEquals(2, ChannelMsgListLogic.insertIndex(list, cm("t", "T", 9000L)));
        // 相同 ts：稳定排在已有相等项之后（index=2，紧随 c 于尾部）
        assertEquals(2, ChannelMsgListLogic.insertIndex(list, cm("eq", "E", 3000L)));
    }

    @Test
    public void insertIndex_noTs_to_end_and_before_noTs_block() {
        List<ChannelMsg> list = new ArrayList<>();
        list.add(cm("a", "A", 1000L));
        list.add(cm("c", "C", 3000L));
        // 无时间戳消息恒落末尾
        assertEquals(2, ChannelMsgListLogic.insertIndex(list, cm("z", "Z", 0L)));

        list.add(cm("z1", "Z", 0L)); // 尾部出现无时间块
        // 有效时间戳消息应插到"最后一个有效 ts 之后、无时间块之前"
        assertEquals(1, ChannelMsgListLogic.insertIndex(list, cm("b", "B", 2000L)));
    }

    @Test
    public void compareTs_sorts_noTs_last() {
        List<ChannelMsg> list = Arrays.asList(
                cm("one", "X", 0L),
                cm("later", "Y", 5000L),
                cm("early", "Z", 1000L),
                cm("noTs", "W", -1L));
        list.sort(ChannelMsgListLogic::compareTs);
        List<String> ids = new ArrayList<>();
        for (ChannelMsg m : list) ids.add(m.id);
        assertEquals(java.util.Arrays.asList("early", "later", "one", "noTs"), ids);
    }

    // ---------------- 跨天分组扁平化 ----------------

    @Test
    public void buildItems_groups_same_day_and_cross_day() {
        long todayTs = atDayOffset(0, 12, 0);
        List<ChannelMsg> in = new ArrayList<>();
        in.add(cm("t1", "A", atDayOffset(0, 9, 0)));
        in.add(cm("t2", "A", atDayOffset(0, 10, 0)));
        in.add(cm("y1", "B", atDayOffset(1, 8, 0)));
        in.add(cm("o1", "C", atDayOffset(5, 9, 0)));
        List<Object> items = ChannelMsgListLogic.buildItems(in, todayTs);

        // 结构：今天header, t1, t2, 昨天header, y1, 更早header, o1
        assertEquals(7, items.size());
        assertTrue(items.get(0) instanceof Header);
        assertEquals("今天", ((Header) items.get(0)).label);
        assertEquals("t1", ((ChannelMsg) items.get(1)).id);
        assertEquals("t2", ((ChannelMsg) items.get(2)).id);
        assertTrue(items.get(3) instanceof Header);
        assertEquals("昨天", ((Header) items.get(3)).label);
        assertEquals("y1", ((ChannelMsg) items.get(4)).id);
        assertTrue(items.get(5) instanceof Header);
        assertTrue(((Header) items.get(5)).label.contains("年"));
        assertEquals("o1", ((ChannelMsg) items.get(6)).id);
    }

    @Test
    public void buildItems_empty_and_noTs_no_spurious_header() {
        assertEquals(0, ChannelMsgListLogic.buildItems(null, 1000L).size());
        assertEquals(0, ChannelMsgListLogic.buildItems(new ArrayList<>(), 1000L).size());

        long todayTs = atDayOffset(0, 12, 0);
        List<ChannelMsg> in = new ArrayList<>();
        in.add(cm("z", "Z", 0L)); // 仅无时间戳消息，不生成异常头
        List<Object> items = ChannelMsgListLogic.buildItems(in, todayTs);
        assertEquals(1, items.size());
        assertTrue(items.get(0) instanceof ChannelMsg);
        assertFalse(items.get(0) instanceof Header);
    }

    @Test
    public void buildItems_noTs_inherits_previous_group() {
        long todayTs = atDayOffset(0, 12, 0);
        List<ChannelMsg> in = new ArrayList<>();
        in.add(cm("t1", "A", atDayOffset(0, 9, 0)));
        in.add(cm("z", "Z", 0L)); // 无时间戳紧跟在今天组后，不新增 header
        List<Object> items = ChannelMsgListLogic.buildItems(in, todayTs);
        // 今天header, t1, z
        assertEquals(3, items.size());
        assertTrue(items.get(0) instanceof Header);
        assertTrue(items.get(2) instanceof ChannelMsg);
    }

    // ---------------- diff 定位 ----------------

    @Test
    public void firstDiffIndex_identical_tailAppend_middleChange() {
        long todayTs = atDayOffset(0, 12, 0);
        List<Object> oldItems = ChannelMsgListLogic.buildItems(
                java.util.Arrays.asList(cm("a", "A", atDayOffset(0, 9, 0))), todayTs);
        // 相同
        List<Object> same = ChannelMsgListLogic.buildItems(
                java.util.Arrays.asList(cm("a", "A", atDayOffset(0, 9, 0))), todayTs);
        assertEquals(2, ChannelMsgListLogic.firstDiffIndex(oldItems, same));

        // 尾部追加：diff == 旧长度
        List<Object> appended = ChannelMsgListLogic.buildItems(
                java.util.Arrays.asList(cm("a", "A", atDayOffset(0, 9, 0)), cm("b", "B", atDayOffset(0, 11, 0))), todayTs);
        assertEquals(oldItems.size(), ChannelMsgListLogic.firstDiffIndex(oldItems, appended));

        // 中部插入（更早的同天消息挤进头部之后）：diff < 旧长度
        List<Object> middle = ChannelMsgListLogic.buildItems(
                java.util.Arrays.asList(cm("b", "B", atDayOffset(0, 8, 0)), cm("a", "A", atDayOffset(0, 9, 0))), todayTs);
        int diff = ChannelMsgListLogic.firstDiffIndex(oldItems, middle);
        assertTrue(diff >= 0);
        assertTrue(diff < oldItems.size());

        // 跨天导致组头变化：新 header 出现在旧列表内部
        List<Object> crossBlock = ChannelMsgListLogic.buildItems(
                java.util.Arrays.asList(cm("b", "B", atDayOffset(0, 8, 0)), cm("a", "A", atDayOffset(0, 9, 0)),
                        cm("y", "C", atDayOffset(1, 8, 0))), todayTs);
        int diff2 = ChannelMsgListLogic.firstDiffIndex(middle, crossBlock);
        assertEquals(middle.size(), diff2); // 语义不变时 diff==旧长度（尾部追加昨天组）
    }

    @Test
    public void diffForInsert_middleInsertionIsPureInsert() {
        long todayTs = atDayOffset(0, 12, 0);
        List<Object> oldItems = ChannelMsgListLogic.buildItems(
                java.util.Arrays.asList(cm("a", "A", atDayOffset(0, 9, 0))), todayTs);
        List<Object> middle = ChannelMsgListLogic.buildItems(
                java.util.Arrays.asList(cm("b", "B", atDayOffset(0, 8, 0)), cm("a", "A", atDayOffset(0, 9, 0))), todayTs);
        ChannelMsgListLogic.ListChange change = ChannelMsgListLogic.diffForInsert(oldItems, middle);
        assertTrue("中部插入必须被识别为纯插入，Adapter 才能发 rangeInserted", change.pureInsert);
        assertEquals(1, change.position);
        assertEquals(1, change.inserted);

        List<Object> appended = ChannelMsgListLogic.buildItems(
                java.util.Arrays.asList(cm("a", "A", atDayOffset(0, 9, 0)), cm("c", "C", atDayOffset(0, 10, 0))), todayTs);
        ChannelMsgListLogic.ListChange tail = ChannelMsgListLogic.diffForInsert(oldItems, appended);
        assertTrue(tail.pureInsert);
        assertEquals(2, tail.position);
    }

    @Test
    public void diffForInsert_nonPureChangeFallsBackToFullRefresh() {
        long todayTs = atDayOffset(0, 12, 0);
        List<Object> oldItems = ChannelMsgListLogic.buildItems(
                java.util.Arrays.asList(cm("a", "A", atDayOffset(1, 9, 0))), todayTs);
        List<Object> replaced = ChannelMsgListLogic.buildItems(
                java.util.Arrays.asList(cm("a", "A updated", atDayOffset(1, 9, 0))), todayTs);
        // id 未变时 sameItem 仍认同一项，此处用不同 id 模拟非纯插入的结构变化
        List<Object> different = ChannelMsgListLogic.buildItems(
                java.util.Arrays.asList(cm("z", "Z", atDayOffset(1, 9, 0))), todayTs);
        ChannelMsgListLogic.ListChange change = ChannelMsgListLogic.diffForInsert(oldItems, different);
        assertFalse("结构替换不是纯插入，必须回退全量刷新", change.pureInsert);
        assertEquals(0, change.inserted);
        assertEquals("非纯场景的文案不应影响判据", 2, replaced.size());
    }
}
