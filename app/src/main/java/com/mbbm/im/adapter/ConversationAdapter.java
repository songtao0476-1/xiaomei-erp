package com.mbbm.im.adapter;

import com.mbbm.im.util.ThemeColors;

import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageView;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.recyclerview.widget.DiffUtil;
import androidx.recyclerview.widget.RecyclerView;

import com.mbbm.im.R;
import com.mbbm.im.model.Conversation;
import com.mbbm.im.util.AvatarLoader;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * v1.33.0：支持 header / 会话两种 view type。数据源为 {@link ConversationListGrouper#group} 产出的
 * 扁平化条目（分组 header + 会话 item），会话 item 渲染逻辑与历届保持一致。
 */
public class ConversationAdapter extends RecyclerView.Adapter<RecyclerView.ViewHolder> {
    private static final int TYPE_HEADER = 0;
    private static final int TYPE_CONV = 1;

    private List<ConversationListGrouper.Item> items = new ArrayList<>();
    private final OnClick click;
    private OnLongClick longClick;

    public interface OnClick {
        void onOpen(Conversation c);
    }

    public interface OnLongClick {
        void onLong(Conversation c, View anchor);
    }

    public ConversationAdapter(OnClick click) {
        this.click = click;
    }

    public void setLongClickListener(OnLongClick l) {
        this.longClick = l;
    }

    /** v1.45.0：突发消息每 100ms 合并刷新时只更新真正变化的会话行，不再整表重绑。 */
    public void setItems(List<ConversationListGrouper.Item> l) {
        final List<ConversationListGrouper.Item> next = l != null ? l : new ArrayList<>();
        DiffUtil.DiffResult result = DiffUtil.calculateDiff(new DiffUtil.Callback() {
            @Override public int getOldListSize() { return items.size(); }
            @Override public int getNewListSize() { return next.size(); }

            @Override
            public boolean areItemsTheSame(int oldPos, int newPos) {
                return ConversationDiffLogic.sameItem(items.get(oldPos), next.get(newPos));
            }

            @Override
            public boolean areContentsTheSame(int oldPos, int newPos) {
                return ConversationDiffLogic.sameContent(items.get(oldPos), next.get(newPos));
            }
        });
        items = next;
        result.dispatchUpdatesTo(this);
    }

    @Override
    public int getItemViewType(int position) {
        return items.get(position).type == ConversationListGrouper.Type.HEADER ? TYPE_HEADER : TYPE_CONV;
    }

    @NonNull
    @Override
    public RecyclerView.ViewHolder onCreateViewHolder(@NonNull ViewGroup p, int vt) {
        if (vt == TYPE_HEADER) {
            View v = LayoutInflater.from(p.getContext()).inflate(R.layout.item_conversation_header, p, false);
            return new HeaderVH(v);
        }
        View v = LayoutInflater.from(p.getContext()).inflate(R.layout.item_conversation, p, false);
        return new VH(v);
    }

    @Override
    public void onBindViewHolder(@NonNull RecyclerView.ViewHolder h, int i) {
        ConversationListGrouper.Item item = items.get(i);
        if (h instanceof HeaderVH) {
            ((HeaderVH) h).label.setText(item.label);
            return;
        }
        bindConv((VH) h, item.conv);
    }

    private void bindConv(VH h, Conversation c) {
        h.name.setText((c.pinned ? "📌 " : "") + (c.muted ? "🔕 " : "") + c.title);
        if (c.draft != null && !c.draft.isEmpty()) {
            h.last.setText("[草稿] " + c.draft);
            h.last.setTextColor(ThemeColors.text(h.itemView.getContext()));
        } else {
            h.last.setText(c.lastText != null && !c.lastText.isEmpty() ? c.lastText : "暂无消息");
            h.last.setTextColor(ThemeColors.dim(h.itemView.getContext()));
        }
        if (c.lastTs > 0) {
            h.time.setText(relTime(c.lastTs));
            h.time.setVisibility(View.VISIBLE);
        } else {
            h.time.setText("");
            h.time.setVisibility(View.GONE);
        }
        h.dot.setVisibility(c.online ? View.VISIBLE : View.GONE);
        // v1.14.0：AvatarLoader 异步拉取远程头像（LruCache），无头像时回退本地色块
        AvatarLoader.load(h.avatar, com.mbbm.im.api.MbbmClient.get().getToken(), c.peerPin, c.title);
        if (c.unread > 0) {
            h.unread.setVisibility(View.VISIBLE);
            h.unread.setText(String.valueOf(c.unread));
        } else {
            h.unread.setVisibility(View.GONE);
        }
        h.itemView.setOnClickListener(v -> click.onOpen(c));
        h.itemView.setOnLongClickListener(v -> {
            if (longClick != null) longClick.onLong(c, h.itemView);
            return true;
        });
    }

    @Override
    public int getItemCount() {
        return items.size();
    }

    private static String relTime(long ts) {
        long now = System.currentTimeMillis();
        long diff = now - ts;
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(ts);
        int curY = Calendar.getInstance().get(Calendar.YEAR);
        if (diff < 60_000) return "刚刚";
        if (diff < 3600_000) return (diff / 60_000) + "分钟前";
        if (isSameDay(ts, now)) return new SimpleDateFormat("HH:mm", Locale.CHINA).format(new Date(ts));
        if (isYesterday(ts)) return "昨天";
        if (c.get(Calendar.YEAR) == curY) return (c.get(Calendar.MONTH) + 1) + "月" + c.get(Calendar.DAY_OF_MONTH) + "日";
        return c.get(Calendar.YEAR) + "年" + (c.get(Calendar.MONTH) + 1) + "月" + c.get(Calendar.DAY_OF_MONTH) + "日";
    }

    private static boolean isSameDay(long a, long b) {
        Calendar ca = Calendar.getInstance(); ca.setTimeInMillis(a);
        Calendar cb = Calendar.getInstance(); cb.setTimeInMillis(b);
        return ca.get(Calendar.YEAR) == cb.get(Calendar.YEAR) && ca.get(Calendar.DAY_OF_YEAR) == cb.get(Calendar.DAY_OF_YEAR);
    }

    private static boolean isYesterday(long ts) {
        Calendar y = Calendar.getInstance(); y.add(Calendar.DAY_OF_MONTH, -1);
        return isSameDay(ts, y.getTimeInMillis());
    }

    /** v1.33.0：分组 header（时间分隔条），仅渲染 label。 */
    static class HeaderVH extends RecyclerView.ViewHolder {
        TextView label;

        HeaderVH(View v) {
            super(v);
            label = v.findViewById(R.id.tv_header);
        }
    }

    static class VH extends RecyclerView.ViewHolder {
        ImageView avatar;
        View dot;
        TextView name, last, time, unread;

        VH(View v) {
            super(v);
            avatar = v.findViewById(R.id.img_avatar);
            dot = v.findViewById(R.id.dot_online);
            name = v.findViewById(R.id.tv_name);
            last = v.findViewById(R.id.tv_last);
            time = v.findViewById(R.id.tv_time);
            unread = v.findViewById(R.id.tv_unread);
        }
    }
}
