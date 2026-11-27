package com.mbbm.im.activity;

import com.mbbm.im.util.ThemeColors;

import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.os.Bundle;
import android.widget.ProgressBar;
import android.widget.Toast;

import java.net.Inet4Address;
import java.net.InetAddress;

import androidx.appcompat.app.AppCompatActivity;

import com.google.android.material.button.MaterialButton;
import com.google.android.material.textfield.TextInputEditText;
import com.mbbm.im.MBBMImApp;
import com.mbbm.im.R;
import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.repository.ChatRepository;
import com.mbbm.im.util.Pref;

public class LoginActivity extends AppCompatActivity {
    private TextInputEditText etPin, etPw;
    private android.widget.TextView tvError;
    private MaterialButton btn;
    private ProgressBar progress;
    private boolean isLoggingIn = false;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_login);
        etPin = findViewById(R.id.et_pin);
        etPw = findViewById(R.id.et_password);
        tvError = findViewById(R.id.tv_error);
        btn = findViewById(R.id.btn_login);
        progress = findViewById(R.id.login_progress);
        android.widget.TextView tvServer = findViewById(R.id.tv_server);
        tvServer.setOnClickListener(v -> showServerDialog());

        // 服务器地址内置默认（http://www.mbbm.asia），登录界面不暴露；
        // 如需更改请在「设置」中调整（MbbmClient 默认即该地址，MBBMImApp 启动时按设置恢复）。
        MbbmClient client = MBBMImApp.client(this);

        btn.setOnClickListener(v -> doLogin());
    }

    private void doLogin() {
        if (isLoggingIn) return;
        if (!isNetworkAvailable()) {
            tvError.setText("当前无网络连接，请检查网络后重试");
            return;
        }
        String pin = etPin.getText().toString().trim().toUpperCase();
        String pw = etPw.getText().toString();
        if (pin.isEmpty() || pw.isEmpty()) {
            tvError.setText("请输入 PIN 与密码");
            return;
        }
        tvError.setText("");
        setLoading(true);

        ChatRepository repo = ChatRepository.get(this);
        repo.login(pin, pw, new MbbmClient.Callback<com.mbbm.im.model.User>() {
            @Override
            public void onResult(com.mbbm.im.model.User me) {
                // v1.29.0 登录提速：登录成功即进入主界面，不再串行等待 bootstrap 的第二次网络往返。
                // 实时连接由 MainActivity 首帧统一 warmupSession 后台建立，数据就绪后自动刷新本地列表。
                repo.startRealtime(); // 先挂起 SSE，收消息不丢
                startActivity(new Intent(LoginActivity.this, MainActivity.class));
                finish();
            }

            @Override
            public void onError(Exception e) {
                setLoading(false);
                if (e instanceof MbbmClient.DeviceLimitException) {
                    MbbmClient.DeviceLimitException dle = (MbbmClient.DeviceLimitException) e;
                    StringBuilder sb = new StringBuilder();
                    sb.append("该 PIN 已绑定满 ").append(dle.max).append(" 台设备，无法再登录新设备。\n\n已绑设备：\n");
                    int i = 1;
                    for (MbbmClient.DeviceInfo d : dle.devices) {
                        sb.append(i++).append(". ").append(d.name).append("\n");
                    }
                    sb.append("\n请在其它已登录设备（手机/平板）的「我的设备」中解绑一台后重试。");
                    new android.app.AlertDialog.Builder(LoginActivity.this)
                            .setTitle("设备已达上限")
                            .setMessage(sb.toString())
                            .setPositiveButton("知道了", null)
                            .show();
                    tvError.setText("设备已达 " + dle.max + " 台上限，请先解绑一台再登录");
                    return;
                }
                String msg = (e != null && e.getMessage() != null) ? e.getMessage() : "";
                String low = msg.toLowerCase();
                String shown;
                if (msg.contains("401") || msg.contains("PIN 或密码错误")) {
                    shown = "PIN 或密码错误，请核对后重试";
                } else if (low.contains("timeout") || low.contains("timed out") || low.contains("sockettimeout")) {
                    shown = "连接服务器超时，请检查网络或点击「服务器设置」切换地址";
                } else if (low.contains("connect") || low.contains("resolve") || low.contains("host")
                        || low.contains("unreachable") || msg.contains("404")) {
                    shown = "无法连接服务器，请检查网络或服务器地址";
                } else if (msg.isEmpty()) {
                    shown = "登录失败，请稍后重试";
                } else {
                    shown = "登录失败：" + msg;
                }
                tvError.setText(shown);
            }
        });
    }

    private void setLoading(boolean loading) {
        isLoggingIn = loading;
        btn.setEnabled(!loading);
        btn.setText(loading ? "登录中…" : getString(R.string.login_signin));
        progress.setVisibility(loading ? android.view.View.VISIBLE : android.view.View.GONE);
    }

    private boolean isNetworkAvailable() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return false;
        NetworkInfo ni = cm.getActiveNetworkInfo();
        return ni != null && ni.isConnected();
    }

    /** 低调的服务器地址设置入口：默认不显示输入框（满足首长「登录界面只输 PIN+密码」），
     *  仅在网络异常时点此手动填写可达地址，并可用「测试连接」自检通路。 */
    private void showServerDialog() {
        android.widget.LinearLayout layout = new android.widget.LinearLayout(this);
        layout.setOrientation(android.widget.LinearLayout.VERTICAL);
        layout.setPadding(56, 36, 56, 12);
        final android.widget.EditText et = new android.widget.EditText(this);
        String cur = MBBMImApp.client(this).getBaseUrl();
        et.setText(cur == null ? "https://chat.mbbm.asia" : cur);
        et.setSelection(et.getText().length());
        et.setHint("服务器地址");
        layout.addView(et);
        final android.widget.TextView tvResult = new android.widget.TextView(this);
        tvResult.setTextSize(12);
        tvResult.setTextColor(ThemeColors.dim(this));
        tvResult.setPadding(0, 14, 0, 6);
        layout.addView(tvResult);
        final android.widget.Button btnTest = new android.widget.Button(this);
        btnTest.setText("测试连接");
        layout.addView(btnTest);

        android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(this);
        b.setTitle("服务器地址");
        b.setView(layout);
        b.setPositiveButton("保存", (d, w) -> {
            String s = et.getText().toString().trim();
            if (!s.isEmpty()) {
                Pref.set(this, Pref.K_SERVER, s);
                MBBMImApp.client(this).setBaseUrl(s);
                android.widget.TextView err = findViewById(R.id.tv_error);
                if (err != null) err.setText("服务器已设为 " + s + "，请重试登录");
            }
        });
        b.setNeutralButton("恢复默认", (d, w) -> {
            String def = "https://chat.mbbm.asia";
            Pref.set(this, Pref.K_SERVER, def);
            MBBMImApp.client(this).setBaseUrl(def);
            android.widget.TextView err = findViewById(R.id.tv_error);
            if (err != null) err.setText("已恢复默认服务器 " + def + "，请重试登录");
        });
        b.setNegativeButton("取消", null);
        b.show();

        btnTest.setOnClickListener(v -> {
            final String url = et.getText().toString().trim();
            if (url.isEmpty()) return;
            btnTest.setEnabled(false);
            tvResult.setText("正在测试 " + url + " …");
            testConnection(url, (line) -> runOnUiThread(() -> {
                tvResult.setText(line);
                btnTest.setEnabled(true);
            }));
        });
    }

    /** 连接诊断：解析 DNS（区分 IPv4/IPv6），再实测 /api/login 通路，结果回调主线程。 */
    private void testConnection(String url, ProbeCb cb) {
        new Thread(() -> {
            try {
                java.net.URL u = new java.net.URL(url);
                String host = u.getHost();
                InetAddress[] addrs = InetAddress.getAllByName(host);
                StringBuilder sb = new StringBuilder();
                sb.append("DNS 解析 ").append(host).append(":\n");
                int v4 = 0, v6 = 0;
                for (InetAddress a : addrs) {
                    if (a instanceof Inet4Address) { v4++; sb.append("  IPv4 ").append(a.getHostAddress()).append("\n"); }
                    else { v6++; sb.append("  IPv6 ").append(a.getHostAddress()).append("\n"); }
                }
                if (v6 > 0 && v4 == 0) {
                    sb.append("⚠ 仅解析到 IPv6：若手机运营商 IPv6 通路不通会无法连接，建议用 VPN 或切换网络。\n");
                }
                com.mbbm.im.api.MbbmClient c = com.mbbm.im.api.MbbmClient.get();
                String saved = c.getBaseUrl();
                c.setBaseUrl(url);
                long t0 = System.currentTimeMillis();
                try {
                    int code = c.probe();
                    long ms = System.currentTimeMillis() - t0;
                    if (code == 200 || code == 401) {
                        sb.append("✅ 服务器可达（").append(ms).append("ms，HTTP ").append(code).append("），通路正常");
                    }
                } catch (Exception e2) {
                    long ms = System.currentTimeMillis() - t0;
                    String em = e2.getMessage();
                    sb.append("❌ 探测失败（").append(ms).append("ms）：").append(em == null ? e2.getClass().getSimpleName() : em).append("\n");
                    sb.append("   多为手机网络/DNS 问题，可尝试：切换 WiFi↔蜂窝、改用 VPN、或私人 DNS 设 1.1.1.1");
                } finally {
                    c.setBaseUrl(saved);
                }
                cb.onResult(sb.toString());
            } catch (Exception e) {
                cb.onResult("❌ DNS 解析失败：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage())
                        + "\n多为手机 DNS/网络问题，可尝试：切换 WiFi↔蜂窝、改用 VPN、或私人 DNS 设 1.1.1.1");
            }
        }).start();
    }

    private interface ProbeCb { void onResult(String s); }
}
