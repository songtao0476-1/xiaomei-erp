package com.mbbm.im.activity;

import com.mbbm.im.util.ThemeColors;

import android.graphics.Color;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;

import com.mbbm.im.R;
import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.model.Channel;
import com.mbbm.im.model.User;
import com.mbbm.im.net.ApiClient;
import com.mbbm.im.repository.ChatRepository;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** 频道管理（仅频道主）：设置公告、拉黑/解除拉黑成员、转让频道主。
 *  后端全部就绪：/api/channel/{id}/announce|ban|unban|transfer。 */
public class ChannelManageActivity extends AppCompatActivity {
    private String cid;
    private Channel current;
    private ChatRepository repo;
    private LinearLayout memberBox;
    private EditText etAnnounce;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        cid = getIntent().getStringExtra("cid");
        String name = getIntent().getStringExtra("name");
        repo = ChatRepository.get(this);

        ScrollView root = new ScrollView(this);
        root.setBackgroundColor(ThemeColors.bar(this));
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(16, 16, 16, 16);
        root.addView(body);
        setContentView(root);

        TextView tvTitle = new TextView(this);
        tvTitle.setText((name == null ? "频道" : name) + " · 频道管理");
        tvTitle.setTextColor(ThemeColors.text(this));
        tvTitle.setTextSize(18);
        tvTitle.setPadding(0, 0, 0, 12);
        body.addView(tvTitle);

        // ---- 公告 ----
        TextView tvAnn = sectionTitle("频道公告（≤500 字）");
        body.addView(tvAnn);
        etAnnounce = new EditText(this);
        etAnnounce.setHint("输入公告内容…");
        etAnnounce.setTextColor(ThemeColors.text(this));
        etAnnounce.setHintTextColor(ThemeColors.dim(this));
        etAnnounce.setBackgroundColor(ThemeColors.surfaceAlt(this));
        etAnnounce.setPadding(12, 12, 12, 12);
        body.addView(etAnnounce);

        Button btnSaveAnn = new Button(this);
        btnSaveAnn.setText("保存公告");
        btnSaveAnn.setBackgroundColor(ThemeColors.danger(this));
        btnSaveAnn.setTextColor(ThemeColors.onPrimary(this));
        btnSaveAnn.setOnClickListener(v -> saveAnnouncement());
        body.addView(btnSaveAnn);

        // ---- 成员管理 ----
        body.addView(sectionTitle("成员管理"));
        memberBox = new LinearLayout(this);
        memberBox.setOrientation(LinearLayout.VERTICAL);
        body.addView(memberBox);

        loadMeta();
    }

    private TextView sectionTitle(String t) {
        TextView v = new TextView(this);
        v.setText(t);
        v.setTextColor(ThemeColors.dim(this));
        v.setTextSize(14);
        v.setPadding(0, 18, 0, 8);
        return v;
    }

    private void loadMeta() {
        current = repo.getCachedChannel(cid);
        if (current != null) {
            render();
            return;
        }
        final String token = MbbmClient.get().getToken();
        if (token == null || cid == null) { finish(); return; }
        new Thread(() -> {
            try {
                JSONObject r = ApiClient.getChannelInfo(token, cid);
                final Channel ch = Channel.fromJson(r);
                repo.cacheChannel(ch);
                current = ch;
                runOnUiThread(this::render);
            } catch (Exception e) {
                final String msg = (e.getMessage() == null) ? "加载失败" : e.getMessage();
                runOnUiThread(() -> Toast.makeText(this, "频道信息加载失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    private void render() {
        if (current == null) return;
        if (!current.mine) {
            TextView t = new TextView(this);
            t.setText("仅频道主可管理该频道");
            t.setTextColor(ThemeColors.dim(this));
            t.setPadding(0, 12, 0, 0);
            memberBox.removeAllViews();
            memberBox.addView(t);
            etAnnounce.setEnabled(false);
            return;
        }
        etAnnounce.setText(current.announcement == null ? "" : current.announcement);
        memberBox.removeAllViews();
        for (String pin : new ArrayList<>(current.members)) {
            memberBox.addView(buildMemberRow(pin));
        }
    }

    private View buildMemberRow(final String pin) {
        boolean isOwner = pin.equalsIgnoreCase(current.owner);
        boolean banned = current.isBanned(pin);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(0, 10, 0, 10);

        TextView tv = new TextView(this);
        User u = repo.getContact(pin);
        String label = (u != null ? u.displayName() : pin) + (isOwner ? "（频道主）" : "");
        tv.setText(label);
        tv.setTextColor(isOwner ? 0xFFFFB300 : 0xFFE8EAED);
        tv.setTextSize(15);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
        tv.setLayoutParams(lp);
        row.addView(tv);

        if (!isOwner) {
            Button btnBan = new Button(this);
            btnBan.setText(banned ? "解除拉黑" : "拉黑");
            btnBan.setTextColor(ThemeColors.onPrimary(this));
            btnBan.setBackgroundColor(banned ? 0xFF4FA3FF : 0xFFE53935);
            btnBan.setOnClickListener(v -> { if (banned) unbanMember(pin); else banMember(pin); });
            row.addView(btnBan);

            Button btnTransfer = new Button(this);
            btnTransfer.setText("转让");
            btnTransfer.setTextColor(ThemeColors.onPrimary(this));
            btnTransfer.setBackgroundColor(0xFF7E8A99);
            btnTransfer.setOnClickListener(v -> transferOwner(pin));
            LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            tp.setMargins(8, 0, 0, 0);
            btnTransfer.setLayoutParams(tp);
            row.addView(btnTransfer);
        }
        return row;
    }

    private void saveAnnouncement() {
        if (current == null || !current.mine) return;
        String text = etAnnounce.getText().toString().trim();
        final String token = MbbmClient.get().getToken();
        if (token == null) return;
        new Thread(() -> {
            try {
                ApiClient.setChannelAnnouncement(token, cid, text);
                current.announcement = text;
                repo.cacheChannel(current);
                runOnUiThread(() -> Toast.makeText(this, "公告已更新", Toast.LENGTH_SHORT).show());
            } catch (Exception e) {
                final String msg = (e.getMessage() == null) ? "保存失败" : e.getMessage();
                runOnUiThread(() -> Toast.makeText(this, "保存失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    private void banMember(final String pin) {
        final String token = MbbmClient.get().getToken();
        if (token == null) return;
        new Thread(() -> {
            try {
                ApiClient.banChannelMember(token, cid, pin);
                if (current != null) {
                    current.members.remove(pin);
                    if (!current.banned.contains(pin)) current.banned.add(pin);
                    repo.cacheChannel(current);
                }
                runOnUiThread(() -> { Toast.makeText(this, "已拉黑 " + pin, Toast.LENGTH_SHORT).show(); render(); });
            } catch (Exception e) {
                final String msg = (e.getMessage() == null) ? "操作失败" : e.getMessage();
                runOnUiThread(() -> Toast.makeText(this, "拉黑失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    private void unbanMember(final String pin) {
        final String token = MbbmClient.get().getToken();
        if (token == null) return;
        new Thread(() -> {
            try {
                ApiClient.unbanChannelMember(token, cid, pin);
                if (current != null) current.banned.remove(pin);
                runOnUiThread(() -> { Toast.makeText(this, "已解除拉黑 " + pin, Toast.LENGTH_SHORT).show(); render(); });
            } catch (Exception e) {
                final String msg = (e.getMessage() == null) ? "操作失败" : e.getMessage();
                runOnUiThread(() -> Toast.makeText(this, "操作失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    private void transferOwner(final String pin) {
        final String token = MbbmClient.get().getToken();
        if (token == null) return;
        new Thread(() -> {
            try {
                ApiClient.transferChannelOwner(token, cid, pin);
                runOnUiThread(() -> {
                    Toast.makeText(this, "已转让频道主给 " + pin, Toast.LENGTH_SHORT).show();
                    finish(); // 转让后我不再是频道主，关闭管理页（SSE owner 事件会同步 ChannelActivity）
                });
            } catch (Exception e) {
                final String msg = (e.getMessage() == null) ? "操作失败" : e.getMessage();
                runOnUiThread(() -> Toast.makeText(this, "转让失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }
}
