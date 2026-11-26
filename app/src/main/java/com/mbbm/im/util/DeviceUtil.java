package com.mbbm.im.util;

import android.content.Context;
import android.os.Build;

import java.util.UUID;

/** 设备标识：为「设备-PIN 自动绑定」提供稳定且可识别的本机身份。
 *  设备 ID 在首次启动时生成并持久化（重装 App / 换机即视为新设备）；
 *  友好名、机型、系统版本为运行时信息，登录时一并上报服务端用于「我的设备」展示。 */
public class DeviceUtil {
    /** 取得本机稳定设备 ID（首次启动生成并持久化）。 */
    public static String getDeviceId(Context c) {
        String id = Pref.get(c, Pref.K_DEVICE_ID, "");
        if (id.isEmpty()) {
            id = UUID.randomUUID().toString().replace("-", "").toUpperCase();
            Pref.set(c, Pref.K_DEVICE_ID, id);
        }
        return id;
    }

    /** 重置设备 ID（模拟「新设备」用于测试上限，正常流程不应调用）。 */
    public static void resetDeviceId(Context c) {
        Pref.set(c, Pref.K_DEVICE_ID, UUID.randomUUID().toString().replace("-", "").toUpperCase());
    }

    /** 本机友好名（如「MBBM·Pixel 5」），首次生成后持久化。 */
    public static String getDeviceName(Context c) {
        String name = Pref.get(c, Pref.K_DEVICE_NAME, "");
        if (name.isEmpty()) {
            name = "MBBM·" + getDeviceModel();
            Pref.set(c, Pref.K_DEVICE_NAME, name);
        }
        return name;
    }

    public static String getDeviceModel() {
        String m = Build.MODEL;
        return (m == null || m.isEmpty()) ? "Android" : m;
    }

    public static String getDeviceOs() {
        return "Android " + Build.VERSION.RELEASE;
    }
}
