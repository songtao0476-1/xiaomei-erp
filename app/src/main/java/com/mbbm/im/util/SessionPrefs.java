package com.mbbm.im.util;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.security.crypto.EncryptedSharedPreferences;
import androidx.security.crypto.MasterKey;

import java.io.IOException;
import java.security.GeneralSecurityException;

public final class SessionPrefs {
    private static final String FILE = "mbbm_secure_session";
    private static final String K_TOKEN = "k_token";
    private static final String K_PIN = "k_pin";
    private static final String K_NAME = "k_name";
    private static final String K_DEV = "k_dev";
    private static final String K_LAST_LOGIN = "k_last_login";
    private static final String K_DAYS_LEFT = "k_days_left";
    private static final String K_AUTO_TRANSLATE = "k_auto_translate";

    private final SharedPreferences sp;

    private SessionPrefs(SharedPreferences sp) {
        this.sp = sp;
    }

    public static SessionPrefs create(Context ctx) {
        try {
            MasterKey mk = new MasterKey.Builder(ctx).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build();
            SharedPreferences s = EncryptedSharedPreferences.create(ctx, FILE, mk,
                    EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                    EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM);
            return new SessionPrefs(s);
        } catch (GeneralSecurityException | IOException e) {
            throw new RuntimeException("无法初始化加密存储（自动登录将不可用）", e);
        }
    }

    public void save(String token, String pin, String name, String deviceId) {
        sp.edit().putString(K_TOKEN, token).putString(K_PIN, pin)
                .putString(K_NAME, name).putString(K_DEV, deviceId).apply();
    }

    public String getToken() {
        return sp.getString(K_TOKEN, null);
    }

    public String getPin() {
        return sp.getString(K_PIN, null);
    }

    public String getName() {
        return sp.getString(K_NAME, null);
    }

    public String getDeviceId() {
        return sp.getString(K_DEV, null);
    }

    public boolean hasSession() {
        return getToken() != null;
    }

    // 账号安全：最后活跃时间戳(ms) + 距自动注销剩余天数（展示用，非敏感）
    public void saveMeta(long lastLogin, int daysLeft) {
        sp.edit().putLong(K_LAST_LOGIN, lastLogin).putInt(K_DAYS_LEFT, daysLeft).apply();
    }

    public long getLastLogin() {
        return sp.getLong(K_LAST_LOGIN, 0);
    }

    public int getDaysLeft() {
        return sp.getInt(K_DAYS_LEFT, -1);
    }

    // 自动翻译收到的外文（默认开；E2EE 下仅本地端侧译文，不替换原文、不存储）
    public void setAutoTranslate(boolean on) {
        sp.edit().putBoolean(K_AUTO_TRANSLATE, on).apply();
    }

    public boolean getAutoTranslate() {
        return sp.getBoolean(K_AUTO_TRANSLATE, true);
    }

    public void clear() {
        sp.edit().clear().apply();
    }
}
