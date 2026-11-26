package com.mbbm.im.adapter;

import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.recyclerview.widget.RecyclerView;

import com.mbbm.im.R;
import com.mbbm.im.adapter.ChannelMsgListLogic.Header;
import com.mbbm.im.model.ChannelMsg;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * v1.34.0：频道消息时间线升级。
 *
 * 升级点（相对旧版）：
 * 1. add() 不再永远尾部追加，改为按 ts 有序插入（乱序/补拉也能落位正确），并保持幂等去重；
 * 2. setData() 历史加载统一去重 + 按 ts 升序（无时间戳消息恒排最后）；
 * 3. 新增跨天分组 Date 头（今天 / 昨天 / yyyy年M月d日），长时间线可定位；
 * 4. 全部判定逻辑收敛到 ChannelMsgListLogic（纯 Java），生产与单测同一实现。
 */
public class ChannelMsgAdapter extends RecyclerView.Adapter<RecyclerView.ViewHolder> {

    private static final int VT_DATE = 0;
    private static final int VT_MSG = 1;

    /** 有序、去重的消息源（无 android.* 依赖的纯数据结构）。 */
    private final List<ChannelMsg> msgs = new ArrayList<>();
    /** 扁平化 items：Date 头（ChannelMsgListLogic.Header）与消息（ChannelMsg）交替。 */
    private final List<Object> items = new ArrayList<>();

    /** 全量重建（历史加载）：去重 + 按 ts 升序 + 跨天分组。 */
    public void setData(List<ChannelMsg> in) {
        msgs.clear();
        if (in != null) {
            List<ChannelMsg> tmp = new ArrayList<>();
            for (ChannelMsg m : in) {
                if (m == null || m.id == null) continue;
                if (!ChannelMsgListLogic.containsId(tmp, m.id)) tmp.add(m);
            }
            tmp.sort(ChannelMsgListLogic::compareTs);
            msgs.addAll(tmp);
        }
        rebuildItems();
        notifyDataSetChanged();
    }

    /**
     * 增量插入（实时推送 / 补拉）：幂等去重后按 ts 有序插入并重建分组。
     * diff 定位后推送最小通知：纯尾部新增走 notifyItemInserted，中部变更走 range 更新。
     */
    public void add(ChannelMsg m) {
        if (m == null || m.id == null) return;
        if (ChannelMsgListLogic.containsId(msgs, m.id)) return;
        List<Object> oldItems = new ArrayList<>(items);
        int idx = ChannelMsgListLogic.insertIndex(msgs, m);
        msgs.add(idx, m);
        rebuildItems();
        ChannelMsgListLogic.ListChange change = ChannelMsgListLogic.diffForInsert(oldItems, items);
        if (change.pureInsert) {
            // v1.45.0：尾部与中部插入都必须发 rangeInserted，否则 RV itemCount 与 Adapter 不一致，
            // 乱序/补拉插入中部的消息不会立即显示。
            notifyItemRangeInserted(change.position, change.inserted);
        } else {
            // 跨天分组文案变化等非纯插入场景：安全回退全量刷新
            notifyDataSetChanged();
        }
    }

    private void rebuildItems() {
        items.clear();
        items.addAll(ChannelMsgListLogic.buildItems(msgs, System.currentTimeMillis()));
    }

    /** v1.36.0：有序、去重的消息源只读快照（关键词搜索定位用，不污染展示 items）。 */
    public List<ChannelMsg> messages() {
        return new ArrayList<>(msgs);
    }

    /** v1.36.0：把 msgs 索引映射到扁平 items position（含跨天 Date 头偏移），越界返回 -1。 */
    public int flatPositionOf(int msgIndex) {
        return ChannelMsgSearchLogic.flatPositionOf(msgs, System.currentTimeMillis(), msgIndex);
    }

    @Override
    public int getItemCount() {
        return items.size();
    }

    @Override
    public int getItemViewType(int position) {
        return (items.get(position) instanceof Header) ? VT_DATE : VT_MSG;
    }

    @NonNull
    @Override
    public RecyclerView.ViewHolder onCreateViewHolder(@NonNull ViewGroup p, int type) {
        if (type == VT_DATE) {
            View v = LayoutInflater.from(p.getContext()).inflate(R.layout.item_channel_date, p, false);
            return new DateVH(v);
        }
        View v = LayoutInflater.from(p.getContext()).inflate(R.layout.item_channel_msg, p, false);
        return new VH(v);
    }

    @Override
    public void onBindViewHolder(@NonNull RecyclerView.ViewHolder holder, int i) {
        Object item = items.get(i);
        if (item instanceof Header) {
            ((DateVH) holder).date.setText(((Header) item).label);
            return;
        }
        VH vh = (VH) holder;
        ChannelMsg m = (ChannelMsg) item;
        vh.from.setText((m.enc ? "\uD83D\uDD12 " : "") + (m.fromName == null || m.fromName.isEmpty() ? m.from : m.fromName));
        vh.time.setText(fmtTime(m.ts));
        vh.text.setText(m.text == null ? "" : m.text);
    }

    private static String fmtTime(long ts) {
        if (ts <= 0) return "";
        return new SimpleDateFormat("MM-dd HH:mm", Locale.CHINA).format(new Date(ts));
    }

    static class VH extends RecyclerView.ViewHolder {
        TextView from, time, text;

        VH(View v) {
            super(v);
            from = v.findViewById(R.id.tv_from);
            time = v.findViewById(R.id.tv_time);
            text = v.findViewById(R.id.tv_text);
        }
    }

    static class DateVH extends RecyclerView.ViewHolder {
        TextView date;

        DateVH(View v) {
            super(v);
            date = v.findViewById(R.id.tv_date);
        }
    }
}
