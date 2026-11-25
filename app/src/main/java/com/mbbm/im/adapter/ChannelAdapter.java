package com.mbbm.im.adapter;

import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.recyclerview.widget.RecyclerView;

import com.mbbm.im.R;
import com.mbbm.im.model.Channel;

import java.util.List;

public class ChannelAdapter extends RecyclerView.Adapter<ChannelAdapter.VH> {
    public static final int MODE_MINE = 0;
    public static final int MODE_DISCOVER = 1;

    public interface OnChannelClick {
        void onClick(Channel c, boolean isDiscover);
    }

    private final int mode;
    private List<Channel> list;
    private final OnChannelClick cb;

    public ChannelAdapter(int mode, List<Channel> list, OnChannelClick cb) {
        this.mode = mode;
        this.list = list;
        this.cb = cb;
    }

    public void setData(List<Channel> l) {
        this.list = l;
        notifyDataSetChanged();
    }

    @Override
    public int getItemCount() {
        return list == null ? 0 : list.size();
    }

    @NonNull
    @Override
    public VH onCreateViewHolder(@NonNull ViewGroup p, int t) {
        View v = LayoutInflater.from(p.getContext()).inflate(R.layout.item_channel, p, false);
        return new VH(v);
    }

    @Override
    public void onBindViewHolder(@NonNull VH vh, int i) {
        Channel c = list.get(i);
        vh.name.setText((c.enc ? "\uD83D\uDD12 " : "") + c.name);
        vh.desc.setText(c.desc == null ? "" : c.desc);
        String meta = (c.mine ? "我创建 · " : "") + c.memberCount() + " 名成员";
        vh.meta.setText(meta);
        if (mode == MODE_DISCOVER) {
            boolean joined = c.joined;
            vh.action.setText(joined ? "已订阅" : "订阅");
            vh.action.setTextColor(joined ? 0xFF7E8A99 : 0xFF4FA3FF);
        } else {
            vh.action.setText("进入");
            vh.action.setTextColor(0xFF4FA3FF);
        }
        final boolean disc = mode == MODE_DISCOVER;
        vh.itemView.setOnClickListener(v -> cb.onClick(c, disc));
    }

    static class VH extends RecyclerView.ViewHolder {
        TextView name, desc, meta, action;

        VH(View v) {
            super(v);
            name = v.findViewById(R.id.tv_name);
            desc = v.findViewById(R.id.tv_desc);
            meta = v.findViewById(R.id.tv_meta);
            action = v.findViewById(R.id.tv_action);
        }
    }
}
