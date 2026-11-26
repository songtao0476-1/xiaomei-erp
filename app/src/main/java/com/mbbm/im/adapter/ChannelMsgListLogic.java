package com.mbbm.im.adapter;

import com.mbbm.im.model.ChannelMsg;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * ChannelMsgAdapter 频道消息时间线的纯决策逻辑（v1.34.0 抽取）：
 * 与 Android 框架解耦，方便 JVM 单测覆盖有序插入 / 幂等去重 / 跨天分组 / diff 定位。
 * 与 MessageListLogic 保持同一天界口径（Calendar 自然日差），生产与测试同一实现。
 */
public final class ChannelMsgListLogic {

    private ChannelMsgListLogic() {
    }

    /** Date 分组头条目：仅承载展示文案，供 adapter 判断 viewType（纯 Java，可单测）。 */
    public static final class Header {
        public final String label;

        Header(String label) {
            this.label = label;
        }
    }

    /** 天然天界 key（年-月-日），与 MessageListLogic.dayKey 同口径。 */
    static String dayKey(long ts) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(ts);
        return c.get(Calendar.YEAR) + "-" + c.get(Calendar.MONTH) + "-" + c.get(Calendar.DAY_OF_MONTH);
    }

    /** Date 头文案：今天 / 昨天 / yyyy年M月d日（todayTs 注入以便测试稳定）。 */
    public static String dayLabel(long ts, long todayTs) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(todayTs);
        String today = dayKey(todayTs);
        String d = dayKey(ts);
        if (d.equals(today)) return "今天";
        c.add(Calendar.DAY_OF_MONTH, -1);
        if (dayKey(c.getTimeInMillis()).equals(d)) return "昨天";
        return new SimpleDateFormat("yyyy年M月d日", Locale.CHINA).format(new Date(ts));
    }

    /** 两条时间戳是否同属一个自然日。 */
    static boolean sameDay(long a, long b) {
        return dayKey(a).equals(dayKey(b));
    }

    /** 幂等去重判定：同 id 已存在则不再添加（防 SSE 重投 / 补拉重复）。 */
    public static boolean containsId(List<ChannelMsg> list, String id) {
        if (list == null || id == null) return false;
        for (ChannelMsg m : list) {
            if (m != null && m.id != null && m.id.equals(id)) return true;
        }
        return false;
    }

    /**
     * 有序插入位置：按 ts 升序找新消息应插入的 index（保持列表有序）。
     * 规则：无有效时间戳（ts<=0）的消息视为"最新"，恒落到列表末尾；
     * 有有效时间戳时插入到严格晚于它的元素之前（同 ts 稳定排在已有序元素之后）。
     */
    public static int insertIndex(List<ChannelMsg> sorted, ChannelMsg m) {
        if (sorted == null || sorted.isEmpty()) return 0;
        if (m == null || m.ts <= 0) return sorted.size();
        for (int i = 0; i < sorted.size(); i++) {
            ChannelMsg e = sorted.get(i);
            long et = (e == null) ? Long.MAX_VALUE : e.ts;
            if (et <= 0) return i;          // 越过尾部"无时间"块，插在其前
            if (m.ts < et) return i;
        }
        return sorted.size();
    }

    /**
     * 按 ts 升序的比较器（稳定）：无有效时间戳（ts<=0）恒排最后、相互之间保序。
     */
    public static int compareTs(ChannelMsg a, ChannelMsg b) {
        long at = (a == null) ? 0 : a.ts;
        long bt = (b == null) ? 0 : b.ts;
        boolean az = at <= 0, bz = bt <= 0;
        if (az && bz) return 0;
        if (az) return 1;
        if (bz) return -1;
        return Long.compare(at, bt);
    }

    /**
     * 扁平化 items：按 ts 升序的消息列表 -> header + msg 逐条扁平（channel 时间线分组）。
     * 相邻同日消息只在组首生成一个 header；无有效时间戳（ts<=0）的消息不新增 header，
     * 仅沿用在前的分组（避免出现 1970 年等异常头），最前才出现时则无 header。
     */
    public static List<Object> buildItems(List<ChannelMsg> msgs, long todayTs) {
        List<Object> out = new ArrayList<>();
        if (msgs == null) return out;
        String cur = null;
        for (ChannelMsg m : msgs) {
            if (m == null) continue;
            if (m.ts <= 0) {
                out.add(m);
                continue;
            }
            String dk = dayKey(m.ts);
            if (!dk.equals(cur)) {
                cur = dk;
                out.add(new Header(dayLabel(m.ts, todayTs)));
            }
            out.add(m);
        }
        return out;
    }

    /**
     * 查找两个扁平化 items 首个发生变化的 index（相等返回公共长度）。
     * header 按文案比较，消息按 id 比较（id 为空视为恒不等，触发重建更稳妥）。
     */
    public static int firstDiffIndex(List<Object> oldItems, List<Object> newItems) {
        int n = Math.max(oldItems == null ? 0 : oldItems.size(),
                newItems == null ? 0 : newItems.size());
        for (int i = 0; i < n; i++) {
            Object a = (oldItems != null && i < oldItems.size()) ? oldItems.get(i) : null;
            Object b = (newItems != null && i < newItems.size()) ? newItems.get(i) : null;
            if (!sameItem(a, b)) return i;
        }
        return n;
    }

    /** 扁平列表变化：纯插入时可以用 notifyItemRangeInserted，否则必须全量刷新。 */
    public static final class ListChange {
        public final int position;
        public final int inserted;
        public final boolean pureInsert;

        private ListChange(int position, int inserted, boolean pureInsert) {
            this.position = position;
            this.inserted = inserted;
            this.pureInsert = pureInsert;
        }
    }

    /**
     * 判断两个扁平列表是否为「纯插入」及插入位置/数量。
     * 旧实现在中部插入时误发 notifyItemRangeChanged，Adapter 已是 N+1 而 RV 仍认为 N，
     * 新消息不会立刻显示；纯插入必须发 rangeInserted 才能让 RV 计数同步。
     * 跨天分组文案变化等非纯插入场景返回 pureInsert=false，由 Adapter 安全回退全量刷新。
     */
    public static ListChange diffForInsert(List<Object> oldItems, List<Object> newItems) {
        int prefix = firstDiffIndex(oldItems, newItems);
        int oi = (oldItems == null ? 0 : oldItems.size()) - 1;
        int ni = (newItems == null ? 0 : newItems.size()) - 1;
        while (oi >= prefix && ni >= prefix
                && sameItem(oldItems.get(oi), newItems.get(ni))) {
            oi--;
            ni--;
        }
        int inserted = ni - prefix + 1;
        int removed = oi - prefix + 1;
        boolean pure = removed == 0 && inserted > 0;
        return new ListChange(prefix, pure ? inserted : 0, pure);
    }

    private static boolean sameItem(Object a, Object b) {
        if (a == b) return true;
        if (a == null || b == null) return false;
        if (a instanceof Header && b instanceof Header) {
            return ((Header) a).label.equals(((Header) b).label);
        }
        if (a instanceof ChannelMsg && b instanceof ChannelMsg) {
            String ia = ((ChannelMsg) a).id;
            return ia != null && ia.equals(((ChannelMsg) b).id);
        }
        return a.equals(b);
    }
}
