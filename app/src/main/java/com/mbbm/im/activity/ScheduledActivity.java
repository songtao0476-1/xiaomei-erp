package com.mbbm.im.activity;

import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.ListView;
import android.widget.TextView;
import android.widget.Toast;

import com.mbbm.im.R;
import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.model.ScheduledMessage;
import com.mbbm.im.model.User;
import com.mbbm.im.net.ApiClient;
import com.mbbm.im.repository.ChatRepository;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/** v1.22.0 待发送列表：查看/取消已排程的定时消息（微信无此管理界面）。 */
public class ScheduledActivity extends Activity {
    private ChatRepository repo;
    private String token;
    private ListView lv;
    private TextView tvEmpty;
    private ScheduledAdapter adapter;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_scheduled);
        repo = ChatRepository.get(this);
        token = MbbmClient.get().getToken();
        lv = findViewById(R.id.lv_scheduled);
        tvEmpty = findViewById(R.id.tv_empty);
        load();
    }

    private void load() {
        new Thread(() -> {
            try {
                final List<ScheduledMessage> list = ApiClient.listScheduled(token);
                runOnUiThread(() -> {
                    adapter = new ScheduledAdapter(list);
                    lv.setAdapter(adapter);
                    boolean empty = list.isEmpty();
                    tvEmpty.setVisibility(empty ? View.VISIBLE : View.GONE);
                    lv.setVisibility(empty ? View.GONE : View.VISIBLE);
                });
            } catch (final Exception e) {
                final String msg = (e.getMessage() == null) ? "加载失败" : e.getMessage();
                runOnUiThread(() -> Toast.makeText(ScheduledActivity.this, "加载失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    private void cancel(final ScheduledMessage m) {
        new Thread(() -> {
            try {
                final boolean ok = ApiClient.cancelScheduled(token, m.id);
                runOnUiThread(() -> {
                    if (ok) {
                        if (adapter != null) adapter.remove(m);
                        Toast.makeText(ScheduledActivity.this, "已取消", Toast.LENGTH_SHORT).show();
                        if (adapter != null && adapter.isEmpty()) {
                            tvEmpty.setVisibility(View.VISIBLE);
                            lv.setVisibility(View.GONE);
                        }
                    } else {
                        Toast.makeText(ScheduledActivity.this, "取消失败", Toast.LENGTH_SHORT).show();
                    }
                });
            } catch (final Exception e) {
                final String msg = (e.getMessage() == null) ? "取消失败" : e.getMessage();
                runOnUiThread(() -> Toast.makeText(ScheduledActivity.this, "取消失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    private static String fmt(long ts) {
        if (ts <= 0) return "";
        try {
            return new SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.getDefault()).format(new Date(ts));
        } catch (Exception e) {
            return String.valueOf(ts);
        }
    }

    private class ScheduledAdapter extends ArrayAdapter<ScheduledMessage> {
        ScheduledAdapter(List<ScheduledMessage> data) {
            super(ScheduledActivity.this, R.layout.item_scheduled, new ArrayList<>(data));
        }

        @Override
        public View getView(int pos, View v, ViewGroup parent) {
            if (v == null) v = getLayoutInflater().inflate(R.layout.item_scheduled, parent, false);
            final ScheduledMessage m = getItem(pos);
            User u = repo.getContact(m.isGroup() ? m.groupId : m.to);
            String name = (u != null && u.displayName() != null && !u.displayName().isEmpty())
                    ? u.displayName() : (m.isGroup() ? ("群:" + m.groupId) : m.to);
            ((TextView) v.findViewById(R.id.tv_target)).setText(m.isGroup() ? ("群 · " + name) : name);
            ((TextView) v.findViewById(R.id.tv_text)).setText(m.isFile ? "[文件]"
                    : com.mbbm.im.util.ScheduleE2EELogic.displayText(m.text));
            ((TextView) v.findViewById(R.id.tv_time)).setText("发送于 " + fmt(m.sendAt));
            v.findViewById(R.id.btn_cancel).setOnClickListener(x -> cancel(m));
            return v;
        }
    }
}
