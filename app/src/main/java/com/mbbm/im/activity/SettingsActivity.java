package com.mbbm.im.activity;

import android.app.admin.DevicePolicyManager;
import android.app.AlertDialog;
import android.content.ClipboardManager;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageButton;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;
import androidx.appcompat.app.AppCompatDelegate;
import androidx.core.content.ContextCompat;

import com.google.android.material.button.MaterialButton;
import com.mbbm.im.BuildConfig;
import com.mbbm.im.R;
import com.mbbm.im.ota.OtaUpdater;
import com.mbbm.im.util.Pref;
import com.mbbm.im.util.ThemeLogic;

public class SettingsActivity extends AppCompatActivity {
    private EditText etServer;
    private com.mbbm.im.repository.ChatRepository repo;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_settings);
        etServer = findViewById(R.id.et_server);
        etServer.setText(Pref.get(this, Pref.K_SERVER, "https://chat.mbbm.asia"));

        // 服务器设置默认隐藏：连点标题 7 次解锁（开发者选项式），解锁态持久化
        ViewGroup serverBlock = findViewById(R.id.server_block);
        TextView tvTitle = findViewById(R.id.tv_title);
        if (Pref.get(this, Pref.K_DEV_UNLOCKED, "false").equals("true")) {
            serverBlock.setVisibility(View.VISIBLE);
        }
        final int[] taps = {0};
        tvTitle.setOnClickListener(v -> {
            taps[0]++;
            if (taps[0] >= 7) {
                serverBlock.setVisibility(View.VISIBLE);
                Pref.set(this, Pref.K_DEV_UNLOCKED, "true");
                Toast.makeText(this, "已解锁服务器设置", Toast.LENGTH_SHORT).show();
                taps[0] = 0;
            }
        });

        ImageButton back = findViewById(R.id.btn_back);
        back.setOnClickListener(v -> finish());

        ViewGroup root = (ViewGroup) ((ViewGroup) findViewById(android.R.id.content)).getChildAt(0);

        // ---- 外观主题（v1.50.0：默认深色，手动切浅色；与 Web 端口径一致） ----
        TextView tvTheme = new TextView(this);
        tvTheme.setTextSize(14);
        tvTheme.setPadding(0, 12, 0, 4);
        tvTheme.setTextColor(ContextCompat.getColor(this, R.color.text_primary));
        tvTheme.setText("外观：" + ThemeLogic.label(Pref.get(this, Pref.K_THEME, ThemeLogic.DARK)) + "（点击切换）");
        tvTheme.setOnClickListener(v -> {
            String next = ThemeLogic.next(Pref.get(this, Pref.K_THEME, ThemeLogic.DARK));
            Pref.set(this, Pref.K_THEME, next);
            AppCompatDelegate.setDefaultNightMode(ThemeLogic.nightMode(next));
            tvTheme.setText("外观：" + ThemeLogic.label(next) + "（点击切换）");
            Toast.makeText(this, "已切换为" + ThemeLogic.label(next) + "主题", Toast.LENGTH_SHORT).show();
            recreate();
        });
        root.addView(tvTheme);

        // ---- 聊天背景切换（0 纯黑 / 1 霓虹渐变 / 2 深空蓝） ----
        repo = com.mbbm.im.repository.ChatRepository.get(this);
        final String[] bgNames = {"纯黑", "霓虹渐变", "深空蓝"};
        TextView tvBg = new TextView(this);
        tvBg.setTextSize(14);
        tvBg.setPadding(0, 12, 0, 4);
        int curBg = Integer.parseInt(Pref.get(this, Pref.K_CHAT_BG, "0"));
        tvBg.setText("聊天背景：" + bgNames[curBg % 3] + "（点击切换）");
        tvBg.setTextColor(ContextCompat.getColor(this, R.color.text_primary));
        tvBg.setOnClickListener(v -> {
            int next = (Integer.parseInt(Pref.get(this, Pref.K_CHAT_BG, "0")) + 1) % 3;
            Pref.set(this, Pref.K_CHAT_BG, String.valueOf(next));
            tvBg.setText("聊天背景：" + bgNames[next] + "（点击切换）");
            Toast.makeText(this, "聊天背景已切换为" + bgNames[next], Toast.LENGTH_SHORT).show();
        });
        root.addView(tvBg);
        Switch swAnti = new Switch(this);
        swAnti.setText("丢失防护（远程锁定/擦除/定位/拍照/警报）");
        swAnti.setChecked(Pref.get(this, Pref.K_ANTITHEFT, "false").equals("true"));
        swAnti.setOnCheckedChangeListener((v, on) -> {
            Pref.set(this, Pref.K_ANTITHEFT, on ? "true" : "false");
            Toast.makeText(this, on ? "已开启：请在下方激活设备管理员并授权定位/相机"
                    : "已关闭丢失防护", Toast.LENGTH_SHORT).show();
        });
        Button btnAdmin = new Button(this);
        btnAdmin.setText("激活设备管理员（丢失防护必需）");
        btnAdmin.setOnClickListener(v -> activateAdmin());
        root.addView(swAnti);
        root.addView(btnAdmin);

        // ---- 版本号 + OTA 检查更新（对接 MBBM 应用商店） ----
        TextView tvMIS = new TextView(this);
        tvMIS.setText("MIS 对接：云端（重启后生效）");
        tvMIS.setTextSize(14);
        tvMIS.setPadding(0, 16, 0, 4);
        tvMIS.setTextColor(ContextCompat.getColor(this, R.color.text_primary));
        final String misCloudNow = Pref.get(this, Pref.K_MIS_CLOUD, "1");
        final String misModeText = misCloudNow.equals("0") ? "局域网 (UDP)" : "云端";
        tvMIS.setText("MIS 对接：" + misModeText + "（点击切换）");
        tvMIS.setOnClickListener(v -> {
            final String[] modes = {"云端", "局域网 (UDP)"};
            int checked = Pref.get(this, Pref.K_MIS_CLOUD, "1").equals("0") ? 1 : 0;
            new AlertDialog.Builder(this)
                    .setTitle("MIS 对接模式（黑莓 BIS 还原）")
                    .setSingleChoiceItems(modes, checked, (d, w) -> {
                        String val = (w == 1) ? "0" : "1";
                        Pref.set(this, Pref.K_MIS_CLOUD, val);
                        tvMIS.setText("MIS 对接：" + modes[w] + "（点击切换）");
                        Toast.makeText(SettingsActivity.this,
                                "MIS 对接已切换为 " + modes[w] + "，重启 App 后生效", Toast.LENGTH_SHORT).show();
                        d.dismiss();
                    })
                    .setNegativeButton("取消", null)
                    .show();
        });
        root.addView(tvMIS);

        TextView tvVer = new TextView(this);
        tvVer.setText("当前版本：v" + BuildConfig.VERSION_NAME);
        tvVer.setTextSize(14);
        tvVer.setPadding(0, 16, 0, 4);
        tvVer.setTextColor(ContextCompat.getColor(this, R.color.text_primary));
        root.addView(tvVer);

        Button btnUpdate = new Button(this);
        btnUpdate.setText("检查更新（MBBM 应用商店）");
        btnUpdate.setOnClickListener(v -> checkOta());
        root.addView(btnUpdate);

        // ---- 聊天备份导出（数据自主：全量 JSON 落本机） ----
        Button btnBackup = new Button(this);
        btnBackup.setText("聊天备份导出（数据自主）");
        btnBackup.setOnClickListener(v -> showBackupDialog());
        root.addView(btnBackup);

        // ---- 账号与安全：我的邀请码 + 修改密码（后端 /api/invite + /api/set-password 已就绪） ----
        TextView tvSec = new TextView(this);
        tvSec.setText("账号与安全");
        tvSec.setTextSize(16);
        tvSec.setPadding(0, 22, 0, 6);
        tvSec.setTextColor(ContextCompat.getColor(this, R.color.danger));
        root.addView(tvSec);

        Button btnInvite = new Button(this);
        btnInvite.setText("我的邀请码（邀请好友加入 MBBM）");
        btnInvite.setOnClickListener(v -> showInviteDialog());
        root.addView(btnInvite);

        Button btnPwd = new Button(this);
        btnPwd.setText("修改密码");
        btnPwd.setOnClickListener(v -> showSetPasswordDialog());
        root.addView(btnPwd);

        MaterialButton save = findViewById(R.id.btn_save);
        save.setOnClickListener(v -> {
            String s = etServer.getText().toString().trim();
            if (s.isEmpty()) {
                Toast.makeText(this, "地址不能为空", Toast.LENGTH_SHORT).show();
                return;
            }
            Pref.set(this, Pref.K_SERVER, s);
            com.mbbm.im.MBBMImApp.client(this).setBaseUrl(s);
            Toast.makeText(this, "已保存，重启 App 后生效", Toast.LENGTH_SHORT).show();
            finish();
        });
    }

    private void activateAdmin() {
        ComponentName cn = new ComponentName(this, com.mbbm.im.security.MBBMDeviceAdminReceiver.class);
        Intent i = new Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN);
        i.putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, cn);
        i.putExtra(DevicePolicyManager.EXTRA_ADD_EXPLANATION, "用于设备丢失时远程锁定屏幕与擦除本地数据");
        startActivity(i);
    }

    /** OTA：检查 MBBM 应用商店是否有更新。 */
    private void checkOta() {
        Toast.makeText(this, "正在检查更新…", Toast.LENGTH_SHORT).show();
        new Thread(() -> {
            OtaUpdater.UpdateInfo info = OtaUpdater.checkSync(this);
            runOnUiThread(() -> {
                if (info == null) {
                    Toast.makeText(this, "已是最新版本 v" + BuildConfig.VERSION_NAME, Toast.LENGTH_SHORT).show();
                } else {
                    new AlertDialog.Builder(this)
                            .setTitle("发现新版本 " + info.ver)
                            .setMessage("大小：" + OtaUpdater.formatSize(info.size)
                                    + "\n来自 MBBM 应用商店，是否立即下载更新？")
                            .setPositiveButton("更新", (d, w) -> {
                                OtaUpdater.startDownload(this, info);
                                Toast.makeText(this, "已开始下载，完成后将自动提示安装", Toast.LENGTH_LONG).show();
                            })
                            .setNegativeButton("稍后", null)
                            .show();
                }
            });
        }).start();
    }

    // ---- 聊天备份导出（数据自主：全量 JSON 落本机 Download/MBBM） ----
    private void showBackupDialog() {
        final EditText et = new EditText(this);
        et.setHint("备份密钥（服务端 BACKUP_KEY）");
        new AlertDialog.Builder(this)
                .setTitle("聊天备份导出")
                .setMessage("导出全量聊天为 JSON 到本机 Download/MBBM 目录（需服务端备份密钥）。")
                .setView(et)
                .setPositiveButton("导出", (d, w) -> doBackup(et.getText().toString().trim()))
                .setNegativeButton("取消", null)
                .show();
    }

    private void doBackup(String key) {
        Toast.makeText(this, "正在导出…", Toast.LENGTH_SHORT).show();
        repo.exportBackup(key, new com.mbbm.im.api.MbbmClient.Callback<String>() {
            @Override
            public void onResult(String json) {
                try {
                    java.io.File dir = new java.io.File(getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS), "MBBM");
                    dir.mkdirs();
                    String ts = new java.text.SimpleDateFormat("yyyyMMdd_HHmmss", java.util.Locale.getDefault()).format(new java.util.Date());
                    java.io.File f = new java.io.File(dir, "backup_" + ts + ".json");
                    try (java.io.FileOutputStream fos = new java.io.FileOutputStream(f)) {
                        fos.write(json.getBytes("UTF-8"));
                    }
                    final String path = f.getAbsolutePath();
                    runOnUiThread(() -> Toast.makeText(SettingsActivity.this, "已导出：" + path, Toast.LENGTH_LONG).show());
                } catch (Exception e) {
                    final String msg = e.getMessage();
                    runOnUiThread(() -> Toast.makeText(SettingsActivity.this, "保存失败：" + msg, Toast.LENGTH_LONG).show());
                }
            }

            @Override
            public void onError(Exception e) {
                final String msg = e.getMessage();
                runOnUiThread(() -> Toast.makeText(SettingsActivity.this, "导出失败：" + msg, Toast.LENGTH_LONG).show());
            }
        });
    }

    // ---- 我的邀请码：展示 / 复制 / 重新生成（后端 /api/invite 已就绪，零改动） ----
    private void showInviteDialog() {
        final String token = com.mbbm.im.api.MbbmClient.get().getToken();
        android.view.View v = getLayoutInflater().inflate(R.layout.dialog_invite, null);
        final TextView tvCode = v.findViewById(R.id.tv_code);
        final AlertDialog d = new AlertDialog.Builder(this).setTitle("我的邀请码").setView(v).create();
        tvCode.setText("加载中…");

        v.findViewById(R.id.btn_copy).setOnClickListener(x -> {
            String code = tvCode.getText().toString();
            if (code == null || code.isEmpty() || code.equals("加载中…") || code.equals("生成中…") || code.equals("获取失败")) {
                Toast.makeText(this, "暂无可用邀请码", Toast.LENGTH_SHORT).show();
                return;
            }
            ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText("MBBM 邀请码", code));
                Toast.makeText(this, "已复制邀请码", Toast.LENGTH_SHORT).show();
            }
        });

        v.findViewById(R.id.btn_regen).setOnClickListener(x -> {
            tvCode.setText("生成中…");
            new Thread(() -> {
                try {
                    final String code = com.mbbm.im.net.ApiClient.regenerateInvite(token);
                    runOnUiThread(() -> tvCode.setText(code));
                } catch (Exception e) {
                    final String msg = e.getMessage();
                    runOnUiThread(() -> Toast.makeText(this, "生成失败：" + msg, Toast.LENGTH_SHORT).show());
                }
            }).start();
        });

        d.show();
        new Thread(() -> {
            try {
                final String code = com.mbbm.im.net.ApiClient.getInviteCode(token);
                runOnUiThread(() -> tvCode.setText(code));
            } catch (Exception e) {
                final String msg = e.getMessage();
                runOnUiThread(() -> {
                    tvCode.setText("获取失败");
                    Toast.makeText(this, "获取失败：" + msg, Toast.LENGTH_SHORT).show();
                });
            }
        }).start();
    }

    // ---- 修改密码：POST /api/set-password（仅需新密码；后端吊销其他 token） ----
    private void showSetPasswordDialog() {
        final EditText etNew = new EditText(this);
        etNew.setHint("新密码（至少 4 位）");
        etNew.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
        final EditText etConfirm = new EditText(this);
        etConfirm.setHint("确认新密码");
        etConfirm.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
        android.widget.LinearLayout box = new android.widget.LinearLayout(this);
        box.setOrientation(android.widget.LinearLayout.VERTICAL);
        box.setPadding(40, 20, 40, 0);
        box.addView(etNew);
        box.addView(etConfirm);
        new AlertDialog.Builder(this)
                .setTitle("修改密码")
                .setView(box)
                .setPositiveButton("确定", (dialog, which) -> {
                    String np = etNew.getText().toString();
                    String cp = etConfirm.getText().toString();
                    if (np.length() < 4) {
                        Toast.makeText(this, "密码至少 4 位", Toast.LENGTH_SHORT).show();
                        return;
                    }
                    if (!np.equals(cp)) {
                        Toast.makeText(this, "两次输入不一致", Toast.LENGTH_SHORT).show();
                        return;
                    }
                    doSetPassword(np);
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void doSetPassword(String newPwd) {
        final String token = com.mbbm.im.api.MbbmClient.get().getToken();
        Toast.makeText(this, "正在修改…", Toast.LENGTH_SHORT).show();
        new Thread(() -> {
            try {
                final boolean ok = com.mbbm.im.net.ApiClient.setPassword(token, newPwd);
                runOnUiThread(() -> Toast.makeText(this,
                        ok ? "密码已修改（其他设备已登出）" : "修改失败", Toast.LENGTH_LONG).show());
            } catch (Exception e) {
                final String msg = e.getMessage();
                runOnUiThread(() -> Toast.makeText(this, "修改失败：" + msg, Toast.LENGTH_LONG).show());
            }
        }).start();
    }
}
