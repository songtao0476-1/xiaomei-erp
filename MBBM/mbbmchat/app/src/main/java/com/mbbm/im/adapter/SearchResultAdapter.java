package com.mbbm.im.adapter;

import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.recyclerview.widget.RecyclerView;

import com.mbbm.im.R;
import com.mbbm.im.model.SearchResult;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/** 全局搜索结果列表适配器：展示「所属会话名 + 消息摘要 + 时间」。 */
public class SearchResultAdapter extends RecyclerView.Adapter<SearchResultAdapter.VH> {

    public interface OnItemClick {
        void onClick(SearchResult r);
    }

    private final List<SearchResult> data = new ArrayList<>();
    private OnItemClick listener;

    public void setOnItemClick(OnItemClick l) {
        this.listener = l;
    }

    public void setData(List<SearchResult> list) {
        data.clear();
        if (list != null) data.addAll(list);
        notifyDataSetChanged();
    }

    @NonNull
    @Override
    public VH onCreateViewHolder(@NonNull ViewGroup p, int vt) {
        View v = LayoutInflater.from(p.getContext()).inflate(R.layout.item_search_result, p, false);
        return new VH(v);
    }

    @Override
    public void onBindViewHolder(@NonNull VH h, int i) {
        SearchResult r = data.get(i);
        h.tvConv.setText(r.title != null ? r.title : "");
        h.tvConv.setCompoundDrawablesWithIntrinsicBounds(
                r.isGroup ? R.drawable.ic_contacts : R.drawable.ic_person, 0, 0, 0);
        String text = r.text != null ? r.text : "";
        if (r.enc) text = "🔒 " + text;
        h.tvText.setText(text);
        h.tvTime.setText(fmtTime(r.ts));
        h.itemView.setOnClickListener(v -> {
            if (listener != null) listener.onClick(r);
        });
    }

    @Override
    public int getItemCount() {
        return data.size();
    }

    private static String fmtTime(long ts) {
        if (ts <= 0) return "";
        return new SimpleDateFormat("MM-dd HH:mm", Locale.CHINA).format(new Date(ts));
    }

    static class VH extends RecyclerView.ViewHolder {
        final TextView tvConv;
        final TextView tvText;
        final TextView tvTime;

        VH(View v) {
            super(v);
            tvConv = v.findViewById(R.id.tv_search_conv);
            tvText = v.findViewById(R.id.tv_search_text);
            tvTime = v.findViewById(R.id.tv_search_time);
        }
    }
}
