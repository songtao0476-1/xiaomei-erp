package com.mbbm.im.ota;

import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.widget.Toast;

import com.mbbm.im.util.Pref;

/**
 * 监听 DownloadManager 下载完成广播，匹配本应用 OTA 下载任务 id，
 * 取出 APK 的 content URI 并拉起系统安装器完成升级。
 */
public class OtaDownloadReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!DownloadManager.ACTION_DOWNLOAD_COMPLETE.equals(intent.getAction())) return;
        long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1);
        long saved = Pref.getLong(context, Pref.K_OTA_DL_ID, -1);
        if (id != saved) return; // 不是本应用的 OTA 下载，忽略

        DownloadManager dm = (DownloadManager) context.getSystemService(Context.DOWNLOAD_SERVICE);
        Uri uri = dm.getUriForDownloadedFile(id);
        if (uri == null) {
            Toast.makeText(context, "更新包下载失败，请重试", Toast.LENGTH_LONG).show();
            return;
        }
        Intent install = new Intent(Intent.ACTION_VIEW);
        install.setDataAndType(uri, "application/vnd.android.package-archive");
        install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            context.startActivity(install);
        } catch (Exception e) {
            // 多见于未授予「安装未知应用」权限：引导用户去设置开启
            Toast.makeText(context,
                    "请在系统设置中允许本应用「安装未知应用」后重试更新", Toast.LENGTH_LONG).show();
        }
    }
}
