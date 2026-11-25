package com.mbbm.im.security;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.app.admin.DevicePolicyManager;

import com.mbbm.im.MBBMImApp;
import com.mbbm.im.api.MbbmClient;

import org.json.JSONObject;

/** 丢失防护（反盗）命令分发：解析 SSE 下发的 device_command，转交前台服务执行。 */
public class AntiTheftManager {

    /** SSE 收到 device_command 时调用。 */
    public static void handle(Context ctx, JSONObject data) {
        String cmd = data == null ? "" : data.optString("cmd", "");
        if (cmd.isEmpty()) return;
        Intent s = new Intent(ctx, AntiTheftService.class);
        s.putExtra("cmd", cmd);
        JSONObject p = data.optJSONObject("params");
        s.putExtra("params", p == null ? "{}" : p.toString());
        ctx.startForegroundService(s);
    }

    /** 执行结果回传失主控制台。 */
    static void report(Context ctx, String type, JSONObject data) {
        MbbmClient c = MBBMImApp.client(ctx);
        if (c.getToken() == null || c.getToken().isEmpty()) return;
        new Thread(() -> {
            try {
                c.reportAntiTheft(type, data);
            } catch (Exception ignored) {
            }
        }).start();
    }

    static DevicePolicyManager dpm(Context ctx) {
        return (DevicePolicyManager) ctx.getSystemService(Context.DEVICE_POLICY_SERVICE);
    }

    static ComponentName admin(Context ctx) {
        return new ComponentName(ctx, MBBMDeviceAdminReceiver.class);
    }

    static JSONObject err(String msg) {
        JSONObject o = new JSONObject();
        try { o.put("error", msg); } catch (Exception ignored) {}
        return o;
    }
}
