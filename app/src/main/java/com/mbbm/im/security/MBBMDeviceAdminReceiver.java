package com.mbbm.im.security;

import android.app.admin.DeviceAdminReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/** MBBM 设备管理员接收器：用于丢失时远程锁定屏幕。 */
public class MBBMDeviceAdminReceiver extends DeviceAdminReceiver {
    private static final String TAG = "MBBM-DeviceAdmin";

    @Override
    public void onEnabled(Context c, Intent i) {
        Log.i(TAG, "device admin enabled");
    }

    @Override
    public void onDisabled(Context c, Intent i) {
        Log.i(TAG, "device admin disabled");
    }
}
