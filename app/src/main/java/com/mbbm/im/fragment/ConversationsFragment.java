package com.mbbm.im.fragment;

import android.content.Intent;
import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageButton;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.fragment.app.Fragment;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.mbbm.im.R;
import com.mbbm.im.activity.ChatActivity;
import com.mbbm.im.activity.SearchActivity;
import com.mbbm.im.activity.XiaomeiWebActivity;
import com.mbbm.im.adapter.ConversationAdapter;
import com.mbbm.im.adapter.ConversationListGrouper;
import com.mbbm.im.model.Conversation;
import com.mbbm.im.repository.ChatRepository;

public class ConversationsFragment extends Fragment implements ChatRepository.OnDataChanged {
    private ConversationAdapter adapter;
    private ChatRepository repo;

    @Nullable
    @Override
    public View onCreateView(@NonNull LayoutInflater inf, @Nullable ViewGroup p, @Nullable Bundle b) {
        View v = inf.inflate(R.layout.fragment_conversations, p, false);
        repo = ChatRepository.get(requireContext());
        RecyclerView rv = v.findViewById(R.id.rv_conversations);
        rv.setLayoutManager(new LinearLayoutManager(getContext()));
        adapter = new ConversationAdapter(this::openChat);
        adapter.setLongClickListener(this::onLongConv);
        rv.setAdapter(adapter);
        ImageButton add = v.findViewById(R.id.btn_add);
        add.setOnClickListener(x -> promptAddContact());
        ImageButton search = v.findViewById(R.id.btn_search);
        search.setOnClickListener(x -> startActivity(new Intent(getActivity(), SearchActivity.class)));
        return v;
    }

    @Override
    public void onResume() {
        super.onResume();
        repo.addListener(this);
        refresh();
        repo.syncConvSettings(); // 异步拉云端置顶/免打扰，完成后 notifyListeners → refresh 渲染
    }

    @Override
    public void onPause() {
        super.onPause();
        repo.removeListener(this);
    }

    @Override
    public void onChanged() {
        if (isResumed()) refresh();
    }

    private void refresh() {
        java.util.ArrayList<com.mbbm.im.model.Conversation> list = new java.util.ArrayList<>(repo.getConversations());
        list.add(0, makeXiaomei());
        // v1.33.0：跨天分组（置顶→今天→昨天→7天内→更早，组内按最后消息时间倒序），Grouper 产出带 header 的扁平数据
        adapter.setItems(ConversationListGrouper.group(list, System.currentTimeMillis()));
        // v1.29.0：仅当没有任何真实会话(去掉置顶的小莓 AI 项后)时显示空态引导
        boolean hasReal = false;
        for (com.mbbm.im.model.Conversation c : list) {
            if (c.key != null && !c.key.startsWith("ai:xiaomei")) { hasReal = true; break; }
        }
        android.view.View empty = getView() == null ? null : getView().findViewById(R.id.empty_conversations);
        if (empty != null) empty.setVisibility(hasReal ? android.view.View.GONE : android.view.View.VISIBLE);
    }

    private com.mbbm.im.model.Conversation makeXiaomei() {
        com.mbbm.im.model.Conversation c = new com.mbbm.im.model.Conversation();
        c.key = "ai:xiaomei";
        c.title = "\ud83c\udf53 \u5c0f\u8393 AI";
        c.pinned = true;
        c.color = "#E53935";   // 小莓红(MBBM accent red)
        c.lastText = "\u968f\u65f6\u4e3a\u4f60\u89e3\u7b54";
        c.online = true;
        return c;
    }

    private void onLongConv(Conversation c, View anchor) {
        if (c.key != null && c.key.startsWith("ai:xiaomei")) {
            Toast.makeText(getContext(), "小莓 AI 暂不支持会话设置", Toast.LENGTH_SHORT).show();
            return;
        }
        java.util.ArrayList<String> items = new java.util.ArrayList<>();
        items.add(c.pinned ? "取消置顶" : "置顶会话");
        items.add(c.muted ? "取消免打扰" : "消息免打扰");
        if (c.unread > 0) items.add("标记为已读");
        items.add("删除会话");
        String[] arr = items.toArray(new String[0]);
        new androidx.appcompat.app.AlertDialog.Builder(requireContext())
                .setTitle(c.title)
                .setItems(arr, (d, w) -> {
                    String choice = arr[w];
                    if ("置顶会话".equals(choice) || "取消置顶".equals(choice)) {
                        final boolean np = !c.pinned;
                        repo.setConvSettings(c.key, np, c.muted, new com.mbbm.im.api.MbbmClient.Callback<Boolean>() {
                            @Override public void onResult(Boolean ok) { refresh(); }
                            @Override public void onError(Exception e) { refresh(); }
                        });
                    } else if ("消息免打扰".equals(choice) || "取消免打扰".equals(choice)) {
                        final boolean nm = !c.muted;
                        repo.setConvSettings(c.key, c.pinned, nm, new com.mbbm.im.api.MbbmClient.Callback<Boolean>() {
                            @Override public void onResult(Boolean ok) { refresh(); }
                            @Override public void onError(Exception e) { refresh(); }
                        });
                    } else if ("标记为已读".equals(choice)) {
                        repo.markRead(c.key);
                        refresh();
                    } else {
                        new androidx.appcompat.app.AlertDialog.Builder(requireContext())
                                .setTitle("删除会话")
                                .setMessage("将删除与「" + c.title + "」的全部本地消息，确定？")
                                .setPositiveButton("删除", (d2, w2) -> {
                                    repo.deleteConversation(c.key);
                                    refresh();
                                })
                                .setNegativeButton("取消", null)
                                .show();
                    }
                })
                .show();
    }

    private void openChat(Conversation c) {
        if (c != null && c.key != null && c.key.startsWith("ai:xiaomei")) {
            startActivity(new Intent(getActivity(), XiaomeiWebActivity.class));
            return;
        }
        Intent it = new Intent(getActivity(), ChatActivity.class);
        it.putExtra("key", c.key);
        it.putExtra("title", c.title);
        it.putExtra("isGroup", c.isGroup);
        startActivity(it);
    }

    private void promptAddContact() {
        android.widget.EditText et = new android.widget.EditText(getContext());
        et.setHint("对方 PIN 或邀请码");
        et.setTextColor(0xFFE8E8E8);
        new androidx.appcompat.app.AlertDialog.Builder(requireContext())
                .setTitle(R.string.add_contact)
                .setView(et)
                .setPositiveButton("添加", (d, w) -> {
                    String input = et.getText().toString().trim().toUpperCase();
                    if (input.isEmpty()) return;
                    repo.addContactSmart(input, new com.mbbm.im.api.MbbmClient.Callback<Void>() {
                        @Override
                        public void onResult(Void unused) {
                            Toast.makeText(getContext(), "已添加好友", Toast.LENGTH_SHORT).show();
                        }

                        @Override
                        public void onError(Exception e) {
                            Toast.makeText(getContext(), "添加失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                        }
                    });
                })
                .setNegativeButton("取消", null)
                .show();
    }
}
