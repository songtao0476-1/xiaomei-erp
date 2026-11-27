package com.mbbm.im.activity;

import com.mbbm.im.util.ThemeColors;

import android.os.Bundle;
import android.text.TextUtils;
import android.view.View;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.mbbm.im.R;
import com.mbbm.im.adapter.ChannelMsgAdapter;
import com.mbbm.im.adapter.ChannelMsgSearchLogic;
import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.crypto.E2EE;
import com.mbbm.im.model.Channel;
import com.mbbm.im.model.ChannelMsg;
import com.mbbm.im.model.User;
import com.mbbm.im.net.ApiClient;
import com.mbbm.im.repository.ChatRepository;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

public class ChannelActivity extends AppCompatActivity implements ChatRepository.ChannelListener {
    private String cid;
    private Channel current;
    private ChatRepository repo;
    private ChannelMsgAdapter adapter;

    private TextView tvName, tvMeta, tvSub, tvAnnounce, tvManage, tvSearch;
    private EditText etInput;
    private TextView tvSend;
    private View inputBar;
    private RecyclerView rv;

    // v1.36.0：频道内关键词搜索定位（对齐 ChatActivity 的本地搜索体验）
    private View searchBar;
    private EditText etSearch;
    private TextView tvSearchCount;
    private boolean searching = false;
    private int searchAnchor = -1;   // 当前命中的 msgs 索引锚点，-1 表示无锚点

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_channel);
        cid = getIntent().getStringExtra("cid");
        String name = getIntent().getStringExtra("name");
        repo = ChatRepository.get(this);

        tvName = findViewById(R.id.tv_name);
        tvMeta = findViewById(R.id.tv_meta);
        tvSub = findViewById(R.id.tv_sub);
        etInput = findViewById(R.id.et_input);
        tvSend = findViewById(R.id.tv_send);
        inputBar = findViewById(R.id.input_bar);
        tvAnnounce = findViewById(R.id.tv_announce);
        tvManage = findViewById(R.id.tv_manage);
        tvSearch = findViewById(R.id.tv_search);
        tvName.setText(name == null ? "频道" : name);

        // v1.36.0：频道内关键词搜索定位
        searchBar = findViewById(R.id.search_bar);
        etSearch = findViewById(R.id.et_search);
        tvSearchCount = findViewById(R.id.tv_search_count);
        tvSearch.setOnClickListener(v -> toggleSearch());
        findViewById(R.id.btn_search_close).setOnClickListener(v -> closeSearch());
        findViewById(R.id.btn_search_prev).setOnClickListener(v -> navigateSearch(false));
        findViewById(R.id.btn_search_next).setOnClickListener(v -> navigateSearch(true));
        etSearch.addTextChangedListener(new android.text.TextWatcher() {
            public void beforeTextChanged(CharSequence s, int a, int b, int c) {
            }

            public void onTextChanged(CharSequence s, int a, int b, int c) {
                applySearch(); // 输入变化：重置锚点，定位到首个命中
            }

            public void afterTextChanged(android.text.Editable s) {
            }
        });

        tvManage.setOnClickListener(v -> {
            if (current != null && current.mine) {
                android.content.Intent it = new android.content.Intent(ChannelActivity.this, ChannelManageActivity.class);
                it.putExtra("cid", cid);
                it.putExtra("name", current.name);
                startActivity(it);
            }
        });

        rv = findViewById(R.id.rv_msgs);
        rv.setLayoutManager(new LinearLayoutManager(this));
        adapter = new ChannelMsgAdapter();
        rv.setAdapter(adapter);

        tvSend.setOnClickListener(v -> doPost());
        tvSub.setOnClickListener(v -> toggleSubscribe());

        repo.setChannelListener(this);
        loadHistory();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (repo != null) repo.setChannelListener(null);
    }

    // ---------------- 频道内关键词搜索定位（v1.36.0） ----------------

    private void toggleSearch() {
        searching = !searching;
        if (searching) {
            searchBar.setVisibility(View.VISIBLE);
            etSearch.requestFocus();
            showKeyboard(etSearch);
            applySearch();
        } else {
            closeSearch();
        }
    }

    private void closeSearch() {
        searching = false;
        searchBar.setVisibility(View.GONE);
        etSearch.setText("");
        tvSearchCount.setText("");
        searchAnchor = -1;
    }

    /** 输入变化：重置锚点并定位首个命中，刷新计数；无命中显示 0 条。 */
    private void applySearch() {
        List<Integer> hits = ChannelMsgSearchLogic.matchIndices(adapter.messages(), etSearch.getText().toString());
        if (hits.isEmpty()) {
            tvSearchCount.setText("0 条");
            searchAnchor = -1;
            return;
        }
        int target = hits.get(0);
        searchAnchor = target;
        tvSearchCount.setText(ChannelMsgSearchLogic.seqOf(hits, target) + "/" + hits.size() + " 条");
        scrollToHit(target);
    }

    /** 上一条 / 下一条：从当前锚点环形导航（越过首尾自动环绕）。 */
    private void navigateSearch(boolean forward) {
        List<Integer> hits = ChannelMsgSearchLogic.matchIndices(adapter.messages(), etSearch.getText().toString());
        if (hits.isEmpty()) {
            tvSearchCount.setText("0 条");
            searchAnchor = -1;
            return;
        }
        int target = ChannelMsgSearchLogic.nextIndex(hits, searchAnchor, forward);
        searchAnchor = target;
        tvSearchCount.setText(ChannelMsgSearchLogic.seqOf(hits, target) + "/" + hits.size() + " 条");
        scrollToHit(target);
    }

    /** 定位到 msgs 中索引位置在扁平列表（含 Date 头偏移）上的 item。 */
    private void scrollToHit(int msgIndex) {
        int pos = adapter.flatPositionOf(msgIndex);
        if (pos < 0) return;
        rv.scrollToPosition(pos);
        rv.postDelayed(() -> rv.smoothScrollToPosition(pos), 60);
    }

    private void showKeyboard(EditText e) {
        android.view.inputmethod.InputMethodManager imm =
                (android.view.inputmethod.InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
        if (imm != null) imm.showSoftInput(e, 0);
    }

    private void loadHistory() {
        final String token = MbbmClient.get().getToken();
        if (token == null || cid == null) return;
        new Thread(() -> {
            try {
                JSONObject r = ApiClient.channelHistory(token, cid);
                JSONObject ch = r.optJSONObject("channel");
                final Channel channel = Channel.fromJson(ch);
                current = channel;
                repo.cacheChannel(channel); // 预派生频道 E2EE 密钥到 convKeys["c:"+id]
                JSONArray msgs = r.optJSONArray("messages");
                final List<ChannelMsg> list = parseMessages(msgs);
                runOnUiThread(() -> {
                    applyChannel(channel);
                    adapter.setData(list);
                });
            } catch (Exception e) {
                final String msg = (e.getMessage() == null) ? "加载失败" : e.getMessage();
                runOnUiThread(() -> Toast.makeText(ChannelActivity.this, "频道加载失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    private List<ChannelMsg> parseMessages(JSONArray arr) {
        List<ChannelMsg> out = new ArrayList<>();
        if (arr == null) return out;
        String me = MbbmClient.get().getPin();
        for (int i = 0; i < arr.length(); i++) {
            try {
                ChannelMsg m = ChannelMsg.fromJson(arr.getJSONObject(i));
                m.mine = me != null && me.equalsIgnoreCase(m.from);
                decryptIfNeeded(m);
                User u = repo.getContact(m.from);
                m.fromName = (u != null) ? u.displayName() : m.from;
                out.add(m);
            } catch (Exception ignored) {}
        }
        return out;
    }

    /** 若频道消息为端到端加密，则用本地频道密钥解密为明文（本地信任域存明文）。 */
    private void decryptIfNeeded(ChannelMsg m) {
        if (!m.enc) return;
        try {
            javax.crypto.SecretKey ck = repo.getChannelKey(cid);
            if (ck != null) m.text = E2EE.aesDecrypt(ck, m.text);
            else m.text = "🔒 无法解密";
        } catch (Exception e) {
            m.text = "🔒 无法解密";
        }
    }

    private void applyChannel(Channel c) {
        tvName.setText((c.enc ? "\uD83D\uDD12 " : "") + c.name);
        String ownerName = c.owner;
        User ou = repo.getContact(c.owner);
        if (ou != null) ownerName = ou.displayName();
        tvMeta.setText(c.memberCount() + " 名成员 · 频道主：" + ownerName);
        // 公告横幅
        if (c.announcement != null && !c.announcement.isEmpty()) {
            tvAnnounce.setVisibility(View.VISIBLE);
            tvAnnounce.setText("\uD83D\uDCE3 公告：" + c.announcement);
        } else {
            tvAnnounce.setVisibility(View.GONE);
        }
        // 管理入口：仅频道主可见
        tvManage.setVisibility(c.mine ? View.VISIBLE : View.GONE);
        // 订阅/退订/频道主 按钮
        if (c.mine) {
            tvSub.setText("频道主");
            tvSub.setTextColor(ThemeColors.dim(this));
            tvSub.setEnabled(false);
            inputBar.setVisibility(View.VISIBLE);
            etInput.setHint("输入广播内容…（仅频道主可发布）");
        } else {
            tvSub.setEnabled(true);
            tvSub.setTextColor(ThemeColors.link(this));
            tvSub.setText(c.joined ? "退订" : "订阅");
            inputBar.setVisibility(View.GONE);
        }
    }

    private void doPost() {
        if (current == null || !current.mine) return;
        String text = etInput.getText().toString().trim();
        if (TextUtils.isEmpty(text)) return;
        final String token = MbbmClient.get().getToken();
        if (token == null) return;
        // 加密频道：用本机频道对称密钥加密后再发；密钥缺失时降级明文（enc=false）
        final boolean sendEnc = current.enc && repo.getChannelKey(cid) != null;
        final String plain = text;
        etInput.setText("");
        new Thread(() -> {
            try {
                final String body = sendEnc ? E2EE.aesEncrypt(repo.getChannelKey(cid), plain) : plain;
                JSONObject r = ApiClient.postChannel(token, cid, body, sendEnc);
                JSONObject pub = r.optJSONObject("message");
                if (pub != null) {
                    final ChannelMsg m = ChannelMsg.fromJson(pub);
                    m.mine = true;
                    decryptIfNeeded(m);
                    String me = MbbmClient.get().getPin();
                    User u = repo.getContact(me);
                    m.fromName = (u != null) ? u.displayName() : me;
                    runOnUiThread(() -> adapter.add(m));
                }
            } catch (Exception e) {
                final String msg = (e.getMessage() == null) ? "发布失败" : e.getMessage();
                runOnUiThread(() -> Toast.makeText(ChannelActivity.this, "发布失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    private void toggleSubscribe() {
        if (current == null || current.mine) return;
        final String token = MbbmClient.get().getToken();
        if (token == null) return;
        final boolean willSub = !current.joined;
        new Thread(() -> {
            try {
                if (willSub) ApiClient.subscribeChannel(token, cid);
                else ApiClient.unsubscribeChannel(token, cid);
                current.joined = willSub;
                runOnUiThread(() -> {
                    tvSub.setText(willSub ? "退订" : "订阅");
                    Toast.makeText(ChannelActivity.this, willSub ? "已订阅" : "已退订", Toast.LENGTH_SHORT).show();
                    loadHistory();
                });
            } catch (Exception e) {
                final String msg = (e.getMessage() == null) ? "操作失败" : e.getMessage();
                runOnUiThread(() -> Toast.makeText(ChannelActivity.this, "操作失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    /** SSE 实时推送：本频道有新广播则追加到时间线。 */
    @Override
    public void onChannelMessage(String channelId, ChannelMsg msg) {
        if (msg == null || cid == null) return;
        if (!cid.equals(channelId)) return;
        String me = MbbmClient.get().getPin();
        msg.mine = me != null && me.equalsIgnoreCase(msg.from);
        decryptIfNeeded(msg);
        User u = repo.getContact(msg.from);
        msg.fromName = (u != null) ? u.displayName() : msg.from;
        runOnUiThread(() -> adapter.add(msg));
    }

    /** SSE 频道元数据变更（owner/announcement/banned）：即时刷新头部与管理入口；若被拉黑则退出。 */
    @Override
    public void onChannelMeta(String channelId, Channel ch) {
        if (ch == null || cid == null || !cid.equals(channelId)) return;
        if (current == null) current = ch;
        String me = MbbmClient.get().getPin();
        if (me != null && ch.isBanned(me)) {
            runOnUiThread(() -> {
                Toast.makeText(ChannelActivity.this, "你已被移出该频道", Toast.LENGTH_LONG).show();
                finish();
            });
            return;
        }
        runOnUiThread(() -> applyChannel(ch));
    }
}
