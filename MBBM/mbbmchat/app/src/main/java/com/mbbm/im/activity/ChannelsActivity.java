package com.mbbm.im.activity;

import android.app.AlertDialog;
import android.content.Intent;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.LayoutInflater;
import android.view.View;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.google.android.material.floatingactionbutton.FloatingActionButton;
import com.mbbm.im.R;
import com.mbbm.im.adapter.ChannelAdapter;
import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.crypto.E2EE;
import com.mbbm.im.model.Channel;
import com.mbbm.im.net.ApiClient;
import com.mbbm.im.repository.ChatRepository;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

public class ChannelsActivity extends AppCompatActivity implements ChannelAdapter.OnChannelClick {
    private RecyclerView rvMine, rvDiscover;
    private TextView tvEmpty;
    private ChannelAdapter adMine, adDiscover;
    private final List<Channel> mineList = new ArrayList<>();
    private final List<Channel> discList = new ArrayList<>();

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_channels);
        rvMine = findViewById(R.id.rv_mine);
        rvDiscover = findViewById(R.id.rv_discover);
        tvEmpty = findViewById(R.id.tv_empty);

        adMine = new ChannelAdapter(ChannelAdapter.MODE_MINE, mineList, this);
        adDiscover = new ChannelAdapter(ChannelAdapter.MODE_DISCOVER, discList, this);
        rvMine.setLayoutManager(new LinearLayoutManager(this));
        rvDiscover.setLayoutManager(new LinearLayoutManager(this));
        rvMine.setAdapter(adMine);
        rvDiscover.setAdapter(adDiscover);

        FloatingActionButton fab = findViewById(R.id.fab_create);
        fab.setOnClickListener(v -> showCreateDialog());

        loadChannels();
    }

    @Override
    protected void onResume() {
        super.onResume();
        loadChannels();
    }

    private void loadChannels() {
        final String token = MbbmClient.get().getToken();
        if (token == null) return;
        new Thread(() -> {
            try {
                JSONObject mine = ApiClient.listChannels(token);
                JSONObject disc = ApiClient.discoverChannels(token);
                final List<Channel> owned = parseList(mine.optJSONArray("owned"));
                final List<Channel> subbed = parseList(mine.optJSONArray("subscribed"));
                final List<Channel> discCh = parseList(disc.optJSONArray("channels"));
                runOnUiThread(() -> {
                    mineList.clear();
                    mineList.addAll(owned);
                    mineList.addAll(subbed);
                    discList.clear();
                    discList.addAll(discCh);
                    adMine.setData(mineList);
                    adDiscover.setData(discList);
                    tvEmpty.setVisibility((mineList.isEmpty() && discList.isEmpty()) ? View.VISIBLE : View.GONE);
                });
            } catch (Exception e) {
                final String msg = (e.getMessage() == null) ? "加载失败" : e.getMessage();
                runOnUiThread(() -> Toast.makeText(ChannelsActivity.this, "频道加载失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    private static List<Channel> parseList(JSONArray arr) {
        List<Channel> out = new ArrayList<>();
        if (arr == null) return out;
        for (int i = 0; i < arr.length(); i++) {
            try { out.add(Channel.fromJson(arr.getJSONObject(i))); } catch (Exception ignored) {}
        }
        return out;
    }

    @Override
    public void onClick(Channel c, boolean isDiscover) {
        if (isDiscover) {
            toggleSubscribe(c);
        } else {
            Intent it = new Intent(this, ChannelActivity.class);
            it.putExtra("cid", c.id);
            it.putExtra("name", c.name);
            startActivity(it);
        }
    }

    private void toggleSubscribe(Channel c) {
        final String token = MbbmClient.get().getToken();
        if (token == null) return;
        final boolean willSub = !c.joined;
        new Thread(() -> {
            try {
                if (willSub) ApiClient.subscribeChannel(token, c.id);
                else ApiClient.unsubscribeChannel(token, c.id);
                runOnUiThread(() -> {
                    Toast.makeText(ChannelsActivity.this, willSub ? "已订阅" : "已退订", Toast.LENGTH_SHORT).show();
                    loadChannels();
                });
            } catch (Exception e) {
                final String msg = (e.getMessage() == null) ? "操作失败" : e.getMessage();
                runOnUiThread(() -> Toast.makeText(ChannelsActivity.this, "操作失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    private void showCreateDialog() {
        LayoutInflater inf = LayoutInflater.from(this);
        View v = inf.inflate(R.layout.dialog_create_channel, null);
        EditText etName = v.findViewById(R.id.et_name);
        EditText etDesc = v.findViewById(R.id.et_desc);
        CheckBox cbEnc = v.findViewById(R.id.cb_enc);
        new AlertDialog.Builder(this)
                .setTitle("创建频道")
                .setView(v)
                .setPositiveButton("创建", (d, w) -> doCreate(etName.getText().toString().trim(), etDesc.getText().toString().trim(), cbEnc.isChecked()))
                .setNegativeButton("取消", null)
                .show();
    }

    private void doCreate(String name, String desc, boolean enc) {
        if (TextUtils.isEmpty(name)) {
            Toast.makeText(this, "频道名不能为空", Toast.LENGTH_SHORT).show();
            return;
        }
        final String token = MbbmClient.get().getToken();
        if (token == null) return;
        new Thread(() -> {
            try {
                org.json.JSONObject ekeys = null;
                if (enc) {
                    // 加密频道：主端生成对称密钥，用自身公钥封装信封（ECDH(主私钥,主公钥) → wk → AES-GCM）
                    String myPin = MbbmClient.get().getPin();
                    byte[] raw = com.mbbm.im.crypto.E2EE.genRandomKey();
                    String selfPub = com.mbbm.im.crypto.E2EE.getPublicKeyB64(myPin);
                    String selfEnv = com.mbbm.im.crypto.E2EE.wrapKey(myPin, selfPub, raw);
                    ekeys = new org.json.JSONObject();
                    ekeys.put(myPin.toUpperCase(), selfEnv);
                }
                JSONObject r = ApiClient.createChannel(token, name, desc, enc, ekeys);
                JSONObject ch = r.optJSONObject("channel");
                if (ch != null) ChatRepository.get(this).cacheChannel(Channel.fromJson(ch));
                runOnUiThread(() -> {
                    Toast.makeText(ChannelsActivity.this, "频道已创建", Toast.LENGTH_SHORT).show();
                    loadChannels();
                });
            } catch (Exception e) {
                final String msg = (e.getMessage() == null) ? "创建失败" : e.getMessage();
                runOnUiThread(() -> Toast.makeText(ChannelsActivity.this, "创建失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }
}
