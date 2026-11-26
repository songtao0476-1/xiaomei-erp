package com.mbbm.im.adapter;

import com.mbbm.im.model.Message;

import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * MessageAdapter 增量插入的纯决策逻辑（v1.31.0 抽取）：
 * 与 Android 框架解耦，方便 JVM 单测覆盖 add() 快路径的跨天/同天/分组/去重/过滤/未读线判定。
 * 生产代码与本类保持同一实现，确保单测即生产行为。
 */
public final class MessageListLogic {

    private static final long GROUP_WINDOW_MS = 3 * 60 * 1000L; // 同发送者合并时间窗

    private MessageListLogic() {
    }

    /** 天然天界 key（年-月-日）。 */
    static String dayKey(long ts) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(ts);
        return c.get(Calendar.YEAR) + "-" + c.get(Calendar.MONTH) + "-" + c.get(Calendar.DAY_OF_MONTH);
    }

    /** DATE 头文案：今天 / 昨天 / yyyy年M月d日（todayTs 可注入以便测试稳定）。 */
    static String dayLabel(long ts, long todayTs) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(todayTs);
        String today = dayKey(todayTs);
        String d = dayKey(ts);
        if (d.equals(today)) return "今天";
        c.add(Calendar.DAY_OF_MONTH, -1);
        if (dayKey(c.getTimeInMillis()).equals(d)) return "昨天";
        return new SimpleDateFormat("yyyy年M月d日", Locale.CHINA).format(new Date(ts));
    }

    static String dayLabel(long ts) {
        return dayLabel(ts, System.currentTimeMillis());
    }

    /** 发送方归组 key：本人固定 "ME"，其余用 from（null 兜底 "?"）。 */
    static String senderKey(Message m) {
        return m.mine ? "ME" : (m.from == null ? "?" : m.from);
    }

    /** 去重判定：同 id 已存在则不再重复添加（防止 SSE 重投 / 重连补拉产生重复气泡）。 */
    static boolean containsId(List<Message> full, String id) {
        if (full == null || id == null) return false;
        for (Message e : full) {
            if (e.id != null && e.id.equals(id)) return true;
        }
        return false;
    }

    /**
     * add() 快路径判定：允许在尾部做增量插入的条件。
     * 会话非空 + 新消息单调不早于尾部 + 非过滤态 + 无待定位的旧未读线。
     */
    static boolean shouldBottomAppend(List<Message> full, Message m, String keyword, String unreadDividerId) {
        if (full == null || full.isEmpty()) return false;
        if (m == null || m.id == null) return false;
        if (unreadDividerId != null) return false;
        if (keyword != null && !keyword.isEmpty()) return false;
        Message tail = full.get(full.size() - 1);
        return tail != null && m.ts >= tail.ts;
    }

    /** 两条消息是否同属一个自然日。 */
    static boolean sameDay(long a, long b) {
        return dayKey(a).equals(dayKey(b));
    }

    /** 是否可合并进同一条气泡组（同天 + 同发送者 + 时间窗内）。 */
    static boolean isGrouped(Message tail, Message m) {
        if (tail == null || m == null) return false;
        return sameDay(tail.ts, m.ts)
                && senderKey(tail).equals(senderKey(m))
                && (m.ts - tail.ts) < GROUP_WINDOW_MS;
    }
}
