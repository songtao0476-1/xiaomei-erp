package com.mbbm.im.adapter;

import com.mbbm.im.model.ChannelMsg;

import java.util.ArrayList;
import java.util.List;

/**
 * ChannelMsgAdapter 频道消息关键词定位的纯决策逻辑（v1.36.0 抽取）：
 * 命中判定 / 命中索引 / 环形上下翻页 / 扁平位置映射 全部与 Android 框架解耦，JVM 可单测。
 * 与 ChannelMsgListLogic 同包、同口径（复用其 buildItems 保证生产与测试同一实现）。
 */
public final class ChannelMsgSearchLogic {

    private ChannelMsgSearchLogic() {
    }

    /** 空白判空：null / 空串 / 全空白 均视为空，避免命中空关键词导致全量误报。 */
    public static boolean isBlank(String s) {
        return s == null || s.trim().isEmpty();
    }

    /** 单条消息是否命中关键词：忽略大小写；空白关键词恒不命中；null 元素 / null 正文安全跳过。 */
    public static boolean matches(ChannelMsg m, String keyword) {
        if (m == null) return false;
        String kw = keyword == null ? "" : keyword.trim();
        if (kw.isEmpty()) return false;
        String hay = m.text;
        if (hay == null) return false;
        return hay.toLowerCase().contains(kw.toLowerCase());
    }

    /**
     * 命中索引：按 msgs 顺序返回命中消息的 index 列表（升序）。
     * 空白关键词 / null / 空列表返回空表；null 元素安全跳过。
     */
    public static List<Integer> matchIndices(List<ChannelMsg> msgs, String keyword) {
        List<Integer> hits = new ArrayList<>();
        if (msgs == null || isBlank(keyword)) return hits;
        for (int i = 0; i < msgs.size(); i++) {
            if (matches(msgs.get(i), keyword)) hits.add(i);
        }
        return hits;
    }

    /**
     * 环形导航：从当前锚点 forward=true 取「下一个」命中，forward=false 取「上一个」命中。
     * from=-1 表示尚无锚点：正向取第一个、反向取最后一个；越过首 / 尾自动环绕。
     * 无命中返回 -1。hits 需为 matchIndices 产出的升序列表。
     */
    public static int nextIndex(List<Integer> hits, int from, boolean forward) {
        if (hits == null || hits.isEmpty()) return -1;
        if (forward) {
            for (int i = 0; i < hits.size(); i++) {
                if (hits.get(i) > from) return hits.get(i);
            }
            return hits.get(0); // 环绕到首
        }
        for (int i = hits.size() - 1; i >= 0; i--) {
            if (hits.get(i) < from) return hits.get(i);
        }
        return hits.get(hits.size() - 1); // 环绕到尾
    }

    /** 当前锚点所处的命中序号（1-based），未命中 / 空表返回 -1。 */
    public static int seqOf(List<Integer> hits, int msgIndex) {
        if (hits == null || msgIndex < 0) return -1;
        for (int i = 0; i < hits.size(); i++) {
            if (hits.get(i) == msgIndex) return i + 1;
        }
        return -1;
    }

    /**
     * 消息在扁平化 items（Date 头 + 消息交替）中的 position（供 RecyclerView 精确定位）。
     * 复用 ChannelMsgListLogic.buildItems 口径（含跨天 Date 头偏移），按引用相等定位；
     * msgIndex 越界 / null 列表返回 -1。
     */
    public static int flatPositionOf(List<ChannelMsg> msgs, long todayTs, int msgIndex) {
        if (msgs == null || msgIndex < 0 || msgIndex >= msgs.size()) return -1;
        ChannelMsg target = msgs.get(msgIndex);
        if (target == null) return -1;
        List<Object> items = ChannelMsgListLogic.buildItems(msgs, todayTs);
        for (int i = 0; i < items.size(); i++) {
            if (items.get(i) == target) return i;
        }
        return -1;
    }
}
