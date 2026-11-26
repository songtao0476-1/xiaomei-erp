package com.mbbm.im.adapter;

import android.content.Intent;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.GridLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.recyclerview.widget.RecyclerView;

import com.mbbm.im.R;
import com.mbbm.im.activity.ImageViewerActivity;
import com.mbbm.im.databinding.ItemMomentBinding;
import com.mbbm.im.model.Moment;
import com.mbbm.im.model.MomentComment;
import com.mbbm.im.net.ApiClient;
import com.mbbm.im.util.AvatarLoader;
import com.mbbm.im.util.MomentImageLoader;
import com.mbbm.im.util.TimeUtil;

import java.util.ArrayList;
import java.util.List;

public class MomentAdapter extends RecyclerView.Adapter<MomentAdapter.VH> {
    public interface MomentAction {
        void onLike(Moment m, int position);

        void onComment(Moment m, int position, String text);

        void onDelete(Moment m, int position);
    }

    private final List<Moment> items = new ArrayList<>();
    private final String token;
    private final String myPin;
    private final MomentAction action;
    private final android.util.SparseBooleanArray expanded = new android.util.SparseBooleanArray();

    public MomentAdapter(String token, String myPin, MomentAction action) {
        this.token = token;
        this.myPin = myPin == null ? "" : myPin;
        this.action = action;
    }

    public void setItems(List<Moment> list) {
        items.clear();
        expanded.clear();
        if (list != null) items.addAll(list);
        notifyDataSetChanged();
    }

    public void appendItems(List<Moment> list) {
        if (list == null) return;
        items.addAll(list);
        notifyDataSetChanged();
    }

    /** 顶部插入新动态（list 为 ASC 时间序，倒序插到最前使最新在最上）。 */
    public void prependItems(List<Moment> list) {
        if (list == null || list.isEmpty()) return;
        for (int i = list.size() - 1; i >= 0; i--) items.add(0, list.get(i));
        notifyItemRangeInserted(0, list.size());
    }

    public void updateAt(Moment m, int position) {
        if (position >= 0 && position < items.size()) {
            items.set(position, m);
            notifyItemChanged(position);
        }
    }

    public void removeAt(int position) {
        if (position >= 0 && position < items.size()) {
            items.remove(position);
            expanded.delete(position);
            notifyItemRemoved(position);
        }
    }

    public Moment get(int position) {
        return items.get(position);
    }

    public int size() {
        return items.size();
    }

    @NonNull
    @Override
    public VH onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
        ItemMomentBinding b = ItemMomentBinding.inflate(LayoutInflater.from(parent.getContext()), parent, false);
        return new VH(b);
    }

    @Override
    public void onBindViewHolder(@NonNull VH h, int pos) {
        final Moment m = items.get(pos);
        final int position = pos;

        AvatarLoader.load(h.b.ivAvatar, token, m.author, m.authorName);
        h.b.tvName.setText(m.authorName == null || m.authorName.isEmpty() ? m.author : m.authorName);
        h.b.tvTime.setText(TimeUtil.format(m.ts));

        if (m.text == null || m.text.isEmpty()) {
            h.b.tvText.setVisibility(View.GONE);
        } else {
            h.b.tvText.setVisibility(View.VISIBLE);
            h.b.tvText.setText(m.text);
        }

        bindImages(h, m);
        bindLike(h, m);
        bindComments(h, m, position);

        h.b.btnLike.setOnClickListener(v -> {
            int p = h.getBindingAdapterPosition();
            if (p >= 0) action.onLike(items.get(p), p);
        });
        h.b.btnComment.setOnClickListener(v -> {
            int p = h.getBindingAdapterPosition();
            if (p < 0) return;
            boolean now = !expanded.get(p, false);
            expanded.put(p, now);
            notifyItemChanged(p);
        });
        h.b.btnSendComment.setOnClickListener(v -> {
            int p = h.getBindingAdapterPosition();
            if (p < 0) return;
            String t = h.b.etComment.getText().toString().trim();
            if (!t.isEmpty()) {
                action.onComment(items.get(p), p, t);
                h.b.etComment.setText("");
            }
        });
        h.b.getRoot().setOnLongClickListener(v -> {
            int p = h.getBindingAdapterPosition();
            if (p >= 0 && m.author != null && m.author.equals(myPin)) {
                action.onDelete(items.get(p), p);
                return true;
            }
            return false;
        });
    }

    private void bindImages(@NonNull VH h, Moment m) {
        GridLayout grid = h.b.gridImages;
        grid.removeAllViews();
        int count = m.images == null ? 0 : m.images.size();
        if (count == 0) {
            grid.setVisibility(View.GONE);
            return;
        }
        grid.setVisibility(View.VISIBLE);
        float density = grid.getResources().getDisplayMetrics().density;
        int cols = count == 1 ? 1 : (count <= 4 ? 2 : 3);
        grid.setColumnCount(cols);
        int cell = count == 1 ? (int) (200 * density) : (int) (110 * density);
        int gap = (int) (4 * density);

        // 预组装全部图片的绝对 URL，供点击进入全屏大图查看（多图左右切换）
        final String[] urls = new String[count];
        for (int i = 0; i < count; i++) {
            urls[i] = imageUrl(m.images.get(i));
        }

        for (int i = 0; i < count; i++) {
            final Moment.Image img = m.images.get(i);
            final int pos = i;
            ImageView iv = new ImageView(grid.getContext());
            iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
            iv.setBackgroundResource(R.drawable.bg_card_rounded);
            GridLayout.LayoutParams lp = new GridLayout.LayoutParams();
            lp.width = cell;
            lp.height = cell;
            lp.setMargins(gap, gap, gap, gap);
            iv.setLayoutParams(lp);
            grid.addView(iv);
            MomentImageLoader.load(iv, token, img.id);
            // 点击缩略图 → 全屏大图（双指缩放/双击放大/保存），多图可左右切换
            iv.setOnClickListener(v -> {
                Intent it = new Intent(grid.getContext(), ImageViewerActivity.class);
                it.putExtra(ImageViewerActivity.EXTRA_URLS, urls);
                it.putExtra(ImageViewerActivity.EXTRA_INDEX, pos);
                grid.getContext().startActivity(it);
            });
        }
    }

    /** 组装图片绝对 URL：优先用后端回传的 url（形如 /api/files/<id>），否则由 id 兜底拼装。 */
    private static String imageUrl(Moment.Image img) {
        if (img == null) return ApiClient.BASE;
        if (img.url != null && img.url.startsWith("http")) return img.url;
        if (img.url != null && img.url.startsWith("/")) return ApiClient.BASE + img.url;
        String id = img.id == null ? "" : img.id;
        return ApiClient.BASE + "/api/files/" + id;
    }

    private void bindLike(@NonNull VH h, Moment m) {
        h.b.tvLikeCount.setText(String.valueOf(m.likeCount));
        int tint = m.likedByMe ? R.color.accent_red : R.color.text_dim;
        h.b.ivLike.setImageResource(R.drawable.ic_like);
        h.b.ivLike.setColorFilter(h.b.ivLike.getResources().getColor(tint, null));
    }

    private void bindComments(@NonNull VH h, Moment m, int position) {
        boolean show = expanded.get(position, false) || (m.comments != null && !m.comments.isEmpty());
        h.b.commentInputRow.setVisibility(expanded.get(position, false) ? View.VISIBLE : View.GONE);
        h.b.commentsContainer.setVisibility(show ? View.VISIBLE : View.GONE);
        if (!show) return;
        LinearLayout c = h.b.commentsContainer;
        c.removeAllViews();
        if (m.comments != null) {
            for (MomentComment cm : m.comments) {
                TextView tv = new TextView(c.getContext());
                tv.setTextColor(c.getResources().getColor(R.color.text_primary, null));
                tv.setTextSize(13);
                String name = (cm.fromName == null || cm.fromName.isEmpty()) ? cm.from : cm.fromName;
                tv.setText(name + "：" + (cm.text == null ? "" : cm.text));
                c.addView(tv);
            }
        }
    }

    @Override
    public int getItemCount() {
        return items.size();
    }

    static class VH extends RecyclerView.ViewHolder {
        final ItemMomentBinding b;

        VH(ItemMomentBinding b) {
            super(b.getRoot());
            this.b = b;
        }
    }
}
