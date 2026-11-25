package com.mbbm.im.adapter;

import com.mbbm.im.model.Conversation;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;

/**
 * v1.33.0：会话列表跨天分组纯逻辑（无 android.* 依赖，可 JVM 单测）。
 *
 * 分组顺序固定为：置顶 → 今天 → 昨天 → 7 天内 → 更早；
 * 组内按最后消息时间倒序；置顶项（含小莓 AI）永远位于最前一组。
 * 输入：会话列表 + 当前时间戳；输出：带分组标记的扁平化数据（header + conversation）。
 */
public class ConversationListGrouper {

    public enum Group { PINNED, TODAY, YESTERDAY, WEEK, OLDER }

    public enum Type { HEADER, CONV }

    /** 扁平化条目：HEADER 携带分组标签，CONV 携带原始会话。 */
    public static class Item {
        public final Type type;
        public final String label;
        public final Conversation conv;

        Item(Type type, String label, Conversation conv) {
            this.type = type;
            this.label = label;
            this.conv = conv;
        }
    }

    /** 分组 header 文案。 */
    public static String labelOf(Group g) {
        switch (g) {
            case PINNED: return "置顶";
            case TODAY: return "今天";
            case YESTERDAY: return "昨天";
            case WEEK: return "7 天内";
            default: return "更早";
        }
    }

    /**
     * 组装带分组标记的扁平化列表。
     *
     * @param input     原始会话列表（可为 null / 乱序 / 含置顶）
     * @param nowMillis 当前时间戳（注入以支持边界单测）
     */
    public static List<Item> group(List<Conversation> input, long nowMillis) {
        LocalDate today = Instant.ofEpochMilli(nowMillis).atZone(ZoneId.systemDefault()).toLocalDate();
        List<Conversation> list = input != null ? new ArrayList<>(input) : new ArrayList<>();
        // 主排序：分组顺序；组内：最后消息时间倒序（无时间戳排组尾）
        list.sort((a, b) -> {
            int oa = orderOf(groupOf(a, today));
            int ob = orderOf(groupOf(b, today));
            if (oa != ob) return Integer.compare(oa, ob);
            return Long.compare(b.lastTs, a.lastTs);
        });

        List<Item> out = new ArrayList<>(list.size() * 2);
        Group cur = null;
        for (Conversation c : list) {
            Group g = groupOf(c, today);
            if (g != cur) {
                cur = g;
                out.add(new Item(Type.HEADER, labelOf(g), null));
            }
            out.add(new Item(Type.CONV, null, c));
        }
        return out;
    }

    /** 计算会话所属分组：置顶优先，无时间戳落「更早」。 */
    static Group groupOf(Conversation c, LocalDate today) {
        if (c.pinned) return Group.PINNED;
        if (c.lastTs <= 0) return Group.OLDER;
        LocalDate d = Instant.ofEpochMilli(c.lastTs).atZone(ZoneId.systemDefault()).toLocalDate();
        long days = ChronoUnit.DAYS.between(d, today);
        if (days <= 0) return Group.TODAY;      // 今天（含未来异常时间戳，宽放归今天）
        if (days == 1) return Group.YESTERDAY;
        if (days <= 6) return Group.WEEK;       // 2~6 天前
        return Group.OLDER;                     // 7 天及以上
    }

    private static int orderOf(Group g) {
        switch (g) {
            case PINNED: return 0;
            case TODAY: return 1;
            case YESTERDAY: return 2;
            case WEEK: return 3;
            default: return 4;
        }
    }
}
