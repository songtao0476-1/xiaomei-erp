package com.mbbm.im.adapter;

import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageView;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.recyclerview.widget.RecyclerView;

import com.mbbm.im.R;
import com.mbbm.im.model.User;
import com.mbbm.im.util.AvatarHelper;

import java.util.ArrayList;
import java.util.List;

public class ContactAdapter extends RecyclerView.Adapter<ContactAdapter.VH> {
    private List<User> data = new ArrayList<>();
    private final OnClick click;

    public interface OnClick {
        void onOpen(User u);
    }

    public ContactAdapter(OnClick click) {
        this.click = click;
    }

    public void setData(List<User> l) {
        data = l != null ? l : new ArrayList<>();
        notifyDataSetChanged();
    }

    @NonNull
    @Override
    public VH onCreateViewHolder(@NonNull ViewGroup p, int vt) {
        View v = LayoutInflater.from(p.getContext()).inflate(R.layout.item_contact, p, false);
        return new VH(v);
    }

    @Override
    public void onBindViewHolder(@NonNull VH h, int i) {
        User u = data.get(i);
        h.name.setText(u.displayName());
        h.pin.setText(u.pin);
        h.dot.setVisibility(u.online ? View.VISIBLE : View.GONE);
        h.avatar.setImageDrawable(AvatarHelper.avatar(h.itemView.getContext(), u.displayName(), u.color));
        h.itemView.setOnClickListener(v -> click.onOpen(u));
    }

    @Override
    public int getItemCount() {
        return data.size();
    }

    static class VH extends RecyclerView.ViewHolder {
        ImageView avatar;
        View dot;
        TextView name, pin;

        VH(View v) {
            super(v);
            avatar = v.findViewById(R.id.img_avatar);
            dot = v.findViewById(R.id.dot_online);
            name = v.findViewById(R.id.tv_name);
            pin = v.findViewById(R.id.tv_pin);
        }
    }
}
