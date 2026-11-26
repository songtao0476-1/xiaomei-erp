package com.mbbm.im.activity;

import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.mbbm.im.R;
import com.mbbm.im.adapter.MomentAdapter;
import com.mbbm.im.databinding.ActivityMomentsBinding;
import com.mbbm.im.model.Moment;
import com.mbbm.im.model.MomentComment;
import com.mbbm.im.net.ApiClient;
import com.mbbm.im.util.SessionPrefs;

import java.util.List;

public class MomentsActivity extends AppCompatActivity implements MomentAdapter.MomentAction {
    private ActivityMomentsBinding binding;
    private SessionPrefs sp;
    private String token;
    private String pin;
    private MomentAdapter adapter;
    private boolean loading;
    private boolean canLoadMore = true;
    private long earliestTs = Long.MAX_VALUE;
    private long latestTs = 0;               // 已加载列表的最大 ts，用于增量轮询
    private boolean polling = false;
    private final android.os.Handler pollHandler = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable pollTask = this::doPoll;
    private static final long POLL_INTERVAL = 20000; // 20s 增量轮询
    private final androidx.activity.result.ActivityResultLauncher<Intent> composeLauncher =
            registerForActivityResult(new androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult(),
                    r -> {
                        if (r.getResultCode() == RESULT_OK) loadInitial();
                    });

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        binding = ActivityMomentsBinding.inflate(getLayoutInflater());
        setContentView(binding.getRoot());

        try {
            sp = SessionPrefs.create(this);
        } catch (Exception ignored) {
            sp = null; // 加密存储不可用：回退到 MbbmClient 内存 token
        }
        token = sp != null ? sp.getToken() : null;
        pin = sp != null ? sp.getPin() : null;
        // 回退：旧登录走 MbbmClient 内存 token（明文 Pref 持久化），SessionPrefs 为空时取之
        if (token == null) {
            com.mbbm.im.api.MbbmClient c = com.mbbm.im.api.MbbmClient.get();
            token = c.getToken();
            pin = c.getPin();
        }

        adapter = new MomentAdapter(token, pin, this);
        binding.list.setLayoutManager(new LinearLayoutManager(this));
        binding.list.setAdapter(adapter);
        binding.list.addOnScrollListener(new RecyclerView.OnScrollListener() {
            @Override
            public void onScrolled(@NonNull RecyclerView rv, int dx, int dy) {
                if (dy <= 0) return;
                LinearLayoutManager lm = (LinearLayoutManager) rv.getLayoutManager();
                if (lm == null) return;
                int last = lm.findLastVisibleItemPosition();
                if (!loading && canLoadMore && last >= adapter.size() - 3) loadMore();
            }
        });

        binding.swipe.setOnRefreshListener(this::loadInitial);
        binding.fab.setOnClickListener(v -> {
            Intent it = new Intent(this, ComposeMomentActivity.class);
            composeLauncher.launch(it);
        });

        loadInitial();
    }

    @Override
    protected void onResume() {
        super.onResume();
        startPolling();
    }

    @Override
    protected void onPause() {
        super.onPause();
        stopPolling();
    }

    private void startPolling() {
        if (polling) return;
        polling = true;
        pollHandler.postDelayed(pollTask, POLL_INTERVAL);
    }

    private void stopPolling() {
        polling = false;
        pollHandler.removeCallbacks(pollTask);
    }

    /** 增量轮询：拉取 latestTs 之后的新动态，顶部插入并提示。 */
    private void doPoll() {
        if (!polling) return;
        if (token == null || latestTs <= 0) {
            pollHandler.postDelayed(pollTask, POLL_INTERVAL);
            return;
        }
        final long since = latestTs;
        new Thread(() -> {
            try {
                List<Moment> fresh = ApiClient.pollMoments(token, since);
                runOnUiThread(() -> {
                    if (!polling) return;
                    if (fresh != null && !fresh.isEmpty()) {
                        long max = since;
                        for (Moment mm : fresh) if (mm.ts > max) max = mm.ts;
                        latestTs = max;
                        // 用户在顶部时直接插入；否则仅提示，避免打断阅读
                        LinearLayoutManager lm = (LinearLayoutManager) binding.list.getLayoutManager();
                        boolean atTop = lm == null || lm.findFirstVisibleItemPosition() <= 1;
                        if (atTop) {
                            adapter.prependItems(fresh);
                            if (lm != null) lm.scrollToPositionWithOffset(0, 0);
                        }
                        Toast.makeText(this, "有 " + fresh.size() + " 条新动态", Toast.LENGTH_SHORT).show();
                    }
                });
            } catch (Exception ignored) {
                // 轮询失败：保持静默，下轮再试
            } finally {
                pollHandler.postDelayed(pollTask, POLL_INTERVAL);
            }
        }).start();
    }

    private void loadInitial() {
        if (loading) return;
        loading = true;
        binding.swipe.setRefreshing(true);
        new Thread(() -> {
            try {
                long before = System.currentTimeMillis();
                List<Moment> list = ApiClient.getMoments(token, before, 20);
                runOnUiThread(() -> {
                    adapter.setItems(list);
                    canLoadMore = list.size() >= 20;
                    earliestTs = list.isEmpty() ? Long.MAX_VALUE : list.get(list.size() - 1).ts;
                    latestTs = list.isEmpty() ? 0 : list.get(0).ts;
                    if (list.isEmpty()) Toast.makeText(this, R.string.moment_empty, Toast.LENGTH_SHORT).show();
                });
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(this, R.string.moment_load_failed, Toast.LENGTH_SHORT).show());
            } finally {
                runOnUiThread(() -> {
                    binding.swipe.setRefreshing(false);
                    loading = false;
                });
            }
        }).start();
    }

    private void loadMore() {
        if (loading || !canLoadMore) return;
        loading = true;
        new Thread(() -> {
            try {
                List<Moment> more = ApiClient.getMoments(token, earliestTs, 20);
                runOnUiThread(() -> {
                    if (more.isEmpty()) {
                        canLoadMore = false;
                    } else {
                        adapter.appendItems(more);
                        canLoadMore = more.size() >= 20;
                        earliestTs = more.get(more.size() - 1).ts;
                    }
                });
            } catch (Exception ignored) {
                // 加载更多失败：保持现状，用户可下拉重试
            } finally {
                runOnUiThread(() -> loading = false);
            }
        }).start();
    }

    @Override
    public void onLike(Moment m, int position) {
        new Thread(() -> {
            try {
                boolean liked = ApiClient.likeMoment(token, m.id);
                m.likedByMe = liked;
                m.likeCount += liked ? 1 : -1;
                if (m.likeCount < 0) m.likeCount = 0;
                runOnUiThread(() -> adapter.updateAt(m, position));
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(this, R.string.moment_load_failed, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    @Override
    public void onComment(Moment m, int position, String text) {
        new Thread(() -> {
            try {
                MomentComment c = ApiClient.commentMoment(token, m.id, text);
                m.comments.add(c);
                runOnUiThread(() -> adapter.updateAt(m, position));
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(this, R.string.moment_load_failed, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    @Override
    public void onDelete(Moment m, int position) {
        new AlertDialog.Builder(this)
                .setTitle(R.string.delete_moment)
                .setMessage(R.string.confirm_delete_moment)
                .setPositiveButton(android.R.string.ok, (d, w) -> doDelete(m, position))
                .setNegativeButton(android.R.string.cancel, null)
                .show();
    }

    private void doDelete(Moment m, int position) {
        new Thread(() -> {
            try {
                ApiClient.deleteMoment(token, m.id);
                runOnUiThread(() -> {
                    adapter.removeAt(position);
                    Toast.makeText(this, R.string.deleted, Toast.LENGTH_SHORT).show();
                });
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(this, R.string.moment_load_failed, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }
}
