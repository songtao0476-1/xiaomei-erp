package com.mbbm.im.activity;

import android.content.Intent;
import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.widget.Button;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;

import com.mbbm.im.R;
import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.repository.ChatRepository;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * 「我的设备」管理页：列出当前 PIN 已绑定的全部设备，标记本机，支持远程解绑。
 * 数据优先走服务端 /api/devices，失败回退本地缓存（ChatRepository.getCachedDevices）。
 */
public class DevicesActivity extends AppCompatActivity {
    private LinearLayout listContainer;
    private TextView tvEmpty;
    private MbbmClient client;
    private ChatRepository repo;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_devices);
        client = com.mbbm.im.MBBMImApp.client(this);
        repo = ChatRepository.get(this);

        ImageButton back = findViewById(R.id.btn_back);
        back.setOnClickListener(v -> finish());
        Button refresh = findViewById(R.id.btn_refresh);
        refresh.setOnClickListener(v -> load());

        listContainer = findViewById(R.id.devices_container);
        tvEmpty = findViewById(R.id.tv_empty);
        load();
    }

    private void load() {
        client.runInBg(() -> {
            List<MbbmClient.DeviceInfo> list;
            try {
                list = client.listDevices();
                if (list == null || list.isEmpty()) list = repo.getCachedDevices();
            } catch (Exception e) {
                list = repo.getCachedDevices();
            }
            final List<MbbmClient.DeviceInfo> finalList = list;
            client.runOnUi(() -> render(finalList));
        });
    }

    private void render(List<MbbmClient.DeviceInfo> list) {
        listContainer.removeAllViews();
        if (list == null || list.isEmpty()) {
            tvEmpty.setVisibility(View.VISIBLE);
            return;
        }
        tvEmpty.setVisibility(View.GONE);
        for (MbbmClient.DeviceInfo d : list) {
            listContainer.addView(buildRow(d));
        }
    }

    private View buildRow(MbbmClient.DeviceInfo d) {
        View row = LayoutInflater.from(this).inflate(R.layout.item_device, null);
        TextView name = row.findViewById(R.id.tv_dev_name);
        TextView sub = row.findViewById(R.id.tv_dev_sub);
        TextView badge = row.findViewById(R.id.tv_dev_badge);
        Button unbind = row.findViewById(R.id.btn_unbind);
        name.setText(d.name);
        String model = (d.model == null || d.model.isEmpty()) ? "" : d.model;
        String last = d.lastSeen > 0 ? " · 最近 " + formatTime(d.lastSeen) : "";
        sub.setText((model.isEmpty() ? "" : model + " · ") + "ID " + shortId(d.id) + last);
        if (d.current) {
            badge.setVisibility(View.VISIBLE);
            unbind.setVisibility(View.GONE);
        } else {
            badge.setVisibility(View.GONE);
            unbind.setVisibility(View.VISIBLE);
            unbind.setOnClickListener(v -> doUnbind(d.id, d.name));
        }
        return row;
    }

    private void doUnbind(String id, String name) {
        new android.app.AlertDialog.Builder(this)
                .setTitle("解绑设备")
                .setMessage("确定解绑「" + name + "」？解绑后该设备将退出登录。")
                .setPositiveButton("解绑", (dlg, w) -> {
                    client.runInBg(() -> {
                        try {
                            client.unbindDevice(id);
                            client.runOnUi(() -> {
                                Toast.makeText(this, "已解绑 " + name, Toast.LENGTH_SHORT).show();
                                load();
                            });
                        } catch (Exception e) {
                            client.runOnUi(() -> Toast.makeText(this,
                                    "解绑失败：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()),
                                    Toast.LENGTH_SHORT).show());
                        }
                    });
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private static String shortId(String id) {
        if (id == null) return "";
        if (id.length() <= 8) return id;
        return id.substring(0, 4) + "…" + id.substring(id.length() - 4);
    }

    private static String formatTime(long ts) {
        long diff = System.currentTimeMillis() - ts;
        if (diff < 60000) return "刚刚";
        if (diff < 3600000) return (diff / 60000) + " 分钟前";
        if (diff < 86400000) return (diff / 3600000) + " 小时前";
        return new SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(new Date(ts));
    }
}
