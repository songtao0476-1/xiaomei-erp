package com.mbbm.im.activity;

import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.ImageButton;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.mbbm.im.R;
import com.mbbm.im.adapter.SearchResultAdapter;
import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.model.Message;
import com.mbbm.im.model.SearchResult;
import com.mbbm.im.model.User;
import com.mbbm.im.repository.ChatRepository;

import java.util.ArrayList;
import java.util.List;

/** 全局消息搜索（v1.15.0）：复用后端 /api/search，实时防抖检索跨会话明文消息。 */
public class SearchActivity extends AppCompatActivity {

    private ChatRepository repo;
    private SearchResultAdapter adapter;
    private EditText etSearch;
    private ProgressBar pb;
    private TextView tvState;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Runnable debounce;

    @Override
    protected void onCreate(@Nullable Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_search);
        repo = ChatRepository.get(this);

        etSearch = findViewById(R.id.et_search);
        pb = findViewById(R.id.pb_search);
        tvState = findViewById(R.id.tv_search);
        RecyclerView rv = findViewById(R.id.rv_search);
        rv.setLayoutManager(new LinearLayoutManager(this));
        adapter = new SearchResultAdapter();
        adapter.setOnItemClick(this::openResult);
        rv.setAdapter(adapter);

        ImageButton back = findViewById(R.id.btn_back);
        back.setOnClickListener(v -> finish());

        etSearch.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int a, int c, int d) {}
            @Override public void onTextChanged(CharSequence s, int a, int b, int c) { scheduleSearch(s.toString()); }
            @Override public void afterTextChanged(Editable s) {}
        });
        etSearch.setOnEditorActionListener((v, actionId, ev) -> {
            if (actionId == EditorInfo.IME_ACTION_SEARCH) {
                runSearch(etSearch.getText().toString().trim());
                return true;
            }
            return false;
        });
        etSearch.requestFocus();
    }

    private void scheduleSearch(String raw) {
        if (debounce != null) handler.removeCallbacks(debounce);
        String q = raw.trim();
        if (q.isEmpty()) {
            pb.setVisibility(View.GONE);
            adapter.setData(null);
            showState("", false);
            return;
        }
        pb.setVisibility(View.VISIBLE);
        showState("", false);
        debounce = () -> runSearch(q);
        handler.postDelayed(debounce, 300);
    }

    private void runSearch(String q) {
        if (q.isEmpty()) return;
        repo.searchGlobal(q, new MbbmClient.Callback<List<Message>>() {
            @Override
            public void onResult(List<Message> list) {
                pb.setVisibility(View.GONE);
                List<SearchResult> out = new ArrayList<>();
                String myPin = MbbmClient.get().getPin();
                if (list != null) {
                    for (Message m : list) out.add(SearchResult.from(m, myPin, convName(m)));
                }
                adapter.setData(out);
                if (out.isEmpty()) showState(getString(R.string.search_no_result), true);
            }

            @Override
            public void onError(Exception e) {
                pb.setVisibility(View.GONE);
                String msg = e != null && e.getMessage() != null ? e.getMessage() : "未知错误";
                showState(getString(R.string.search_error, msg), true);
            }
        });
    }

    /** 解析消息所属会话的展示名（群名 / 对方昵称）。 */
    private String convName(Message m) {
        if (m.groupId != null && !m.groupId.isEmpty()) {
            MbbmClient.GroupInfo g = repo.getGroup(m.groupId);
            return g != null ? g.name : m.groupId;
        }
        String other = m.mine ? m.to : m.from;
        User u = repo.getContact(other);
        if (u != null && u.name != null && !u.name.isEmpty()) return u.name;
        return other != null ? other : m.from;
    }

    private void openResult(SearchResult r) {
        Intent it = new Intent(this, ChatActivity.class);
        it.putExtra("key", r.convKey);
        it.putExtra("title", r.title);
        it.putExtra("isGroup", r.isGroup);
        it.putExtra("jumpToId", r.id);
        startActivity(it);
        finish();
    }

    private void showState(String text, boolean show) {
        if (show && !text.isEmpty()) {
            tvState.setText(text);
            tvState.setVisibility(View.VISIBLE);
        } else {
            tvState.setVisibility(View.GONE);
        }
    }
}
