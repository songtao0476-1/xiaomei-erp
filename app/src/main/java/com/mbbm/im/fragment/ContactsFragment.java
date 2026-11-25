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
import com.mbbm.im.adapter.ContactAdapter;
import com.mbbm.im.model.User;
import com.mbbm.im.repository.ChatRepository;

public class ContactsFragment extends Fragment implements ChatRepository.OnDataChanged {
    private ContactAdapter adapter;
    private ChatRepository repo;

    @Nullable
    @Override
    public View onCreateView(@NonNull LayoutInflater inf, @Nullable ViewGroup p, @Nullable Bundle b) {
        View v = inf.inflate(R.layout.fragment_contacts, p, false);
        repo = ChatRepository.get(requireContext());
        RecyclerView rv = v.findViewById(R.id.rv_contacts);
        rv.setLayoutManager(new LinearLayoutManager(getContext()));
        adapter = new ContactAdapter(this::openChat);
        rv.setAdapter(adapter);
        ImageButton add = v.findViewById(R.id.btn_add_contact);
        add.setOnClickListener(x -> promptAddContact());
        return v;
    }

    @Override
    public void onResume() {
        super.onResume();
        repo.addListener(this);
        refresh();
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
        java.util.List<com.mbbm.im.model.User> list = repo.getContacts();
        adapter.setData(list);
        // v1.29.0：无联系人时显示空态引导（覆盖 bootstrap 未到 / 新用户首次登录场景）
        android.view.View empty = getView() == null ? null : getView().findViewById(R.id.empty_contacts);
        if (empty != null) empty.setVisibility(list.isEmpty() ? android.view.View.VISIBLE : android.view.View.GONE);
    }

    private void openChat(User u) {
        Intent it = new Intent(getActivity(), ChatActivity.class);
        it.putExtra("key", "d:" + u.pin);
        it.putExtra("title", u.displayName());
        it.putExtra("isGroup", false);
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
