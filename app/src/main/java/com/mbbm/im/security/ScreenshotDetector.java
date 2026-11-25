package com.mbbm.im.security;

import android.app.Activity;
import android.content.ContentResolver;
import android.database.ContentObserver;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;

/**
 * 截屏检测器（双通道）。
 *
 * <ul>
 *   <li><b>Android 14+（API 34）</b>：官方 {@code Activity.registerScreenCaptureCallback}，
 *       精准、无需读存储权限（仅需 manifest 声明 DETECT_SCREEN_CAPTURE）。</li>
 *   <li><b>Android 13-（兜底）</b>：ContentObserver 监听 MediaStore 图片新增，
 *       文件名/路径含 screenshot 即判定截屏。</li>
 * </ul>
 *
 * <p>用法：Activity.onCreate 中 {@link #start()}，onDestroy 中 {@link #stop()}。</p>
 */
public class ScreenshotDetector {

    public interface Callback {
        /** 检测到截屏（已在主线程回调）。 */
        void onScreenshot();
    }

    private final Activity activity;
    private final Callback callback;
    private final Handler main = new Handler(Looper.getMainLooper());

    /** API 34 官方回调对象（低版本为 null）。 */
    private Object captureCallback;
    private ContentObserver observer;
    /** 去抖：同一次截屏可能触发多次通知。 */
    private long lastFire = 0L;
    private static final long DEBOUNCE_MS = 2500L;

    public ScreenshotDetector(Activity activity, Callback callback) {
        this.activity = activity;
        this.callback = callback;
    }

    public void start() {
        if (Build.VERSION.SDK_INT >= 34) {
            startApi34();
        }
        // 所有 API 均启动 ContentObserver 兜底：API34 的 registerScreenCaptureCallback
        // 不会捕获系统自带的截屏（仅 MediaProjection 第三方捕获），所以靠 MediaStore
        // 文件创建兜底更可靠。2500ms 去抖防同一截屏双触发。
        startObserver();
    }

    public void stop() {
        if (Build.VERSION.SDK_INT >= 34 && captureCallback != null) {
            try {
                activity.unregisterScreenCaptureCallback((Activity.ScreenCaptureCallback) captureCallback);
            } catch (Throwable ignored) {
            }
            captureCallback = null;
        }
        if (observer != null) {
            try {
                activity.getContentResolver().unregisterContentObserver(observer);
            } catch (Throwable ignored) {
            }
            observer = null;
        }
    }

    private void startApi34() {
        try {
            Activity.ScreenCaptureCallback cb = this::fire;
            captureCallback = cb;
            activity.registerScreenCaptureCallback(activity.getMainExecutor(), cb);
        } catch (Throwable t) {
            // 极端机型不支持时退化到 Observer
            startObserver();
        }
    }

    private void startObserver() {
        try {
            ContentResolver cr = activity.getContentResolver();
            observer = new ContentObserver(main) {
                @Override
                public void onChange(boolean selfChange, Uri uri) {
                    super.onChange(selfChange, uri);
                    if (uri != null && looksLikeScreenshot(uri)) fire();
                }
            };
            cr.registerContentObserver(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true, observer);
        } catch (Throwable ignored) {
        }
    }

    private boolean looksLikeScreenshot(Uri uri) {
        Cursor c = null;
        try {
            String[] cols = {MediaStore.Images.Media.DISPLAY_NAME, MediaStore.Images.Media.DATA};
            c = activity.getContentResolver().query(uri, cols, null, null, null);
            if (c != null && c.moveToFirst()) {
                String name = c.getString(0);
                String path = c.getColumnCount() > 1 ? c.getString(1) : null;
                String joined = ((name == null ? "" : name) + " " + (path == null ? "" : path)).toLowerCase();
                return joined.contains("screenshot") || joined.contains("screen_shot")
                        || joined.contains("截屏") || joined.contains("截图");
            }
        } catch (Throwable ignored) {
        } finally {
            if (c != null) {
                try {
                    c.close();
                } catch (Throwable ignored) {
                }
            }
        }
        return false;
    }

    /** 触发回调（带去抖，主线程）。 */
    private void fire() {
        long now = System.currentTimeMillis();
        if (now - lastFire < DEBOUNCE_MS) return;
        lastFire = now;
        main.post(() -> {
            if (callback != null) callback.onScreenshot();
        });
    }
}
