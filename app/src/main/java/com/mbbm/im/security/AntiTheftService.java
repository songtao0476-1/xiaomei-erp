package com.mbbm.im.security;

import android.app.ActivityManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.app.admin.DevicePolicyManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.ImageFormat;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.location.Location;
import android.location.LocationManager;
import android.media.AudioManager;
import android.media.Image;
import android.media.ImageReader;
import android.media.ToneGenerator;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.util.Base64;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import com.mbbm.im.R;

import org.json.JSONObject;

import java.nio.ByteBuffer;
import java.util.Arrays;

/** 丢失防护前台服务：接收 device_command 后执行锁定/擦除/定位/前摄拍照/警报，并回传结果。 */
public class AntiTheftService extends Service {
    private static final int NOTIF_ID = 9090;
    private static final String CHANNEL = "antitheft";
    private HandlerThread bg;
    private Handler bgHandler;
    private ImageReader reader;

    @Override
    public void onCreate() {
        super.onCreate();
        bg = new HandlerThread("antitheft-bg");
        bg.start();
        bgHandler = new Handler(bg.getLooper());
        createChannel();
        Notification n = new NotificationCompat.Builder(this, CHANNEL)
                .setContentTitle("MBBM 丢失防护")
                .setContentText("正在保护您的设备")
                .setSmallIcon(R.drawable.ic_notify)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();
        startForeground(NOTIF_ID, n);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) { stopSelf(); return START_NOT_STICKY; }
        final String cmd = intent.getStringExtra("cmd");
        final String params = intent.getStringExtra("params");
        if (cmd == null || cmd.isEmpty()) { stopSelf(); return START_NOT_STICKY; }
        bgHandler.post(() -> execute(cmd, params));
        return START_NOT_STICKY;
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public void onDestroy() {
        if (reader != null) { reader.close(); reader = null; }
        if (bg != null) bg.quitSafely();
        super.onDestroy();
    }

    private void createChannel() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel c = new NotificationChannel(CHANNEL, "丢失防护", NotificationManager.IMPORTANCE_LOW);
            nm.createNotificationChannel(c);
        }
    }

    private void execute(String cmd, String params) {
        try {
            switch (cmd) {
                case "lock": doLock(); break;
                case "wipe": doWipe(); return; // 擦除会自杀，不再 stopSelf
                case "locate": doLocate(); break;
                case "photo": doPhoto(); return; // 异步完成后自行 stopSelf
                case "alarm": doAlarm(); break;
                default: break;
            }
        } catch (Exception e) {
            AntiTheftManager.report(this, cmd, AntiTheftManager.err(e.getMessage()));
        }
        stopSelf();
    }

    private void doLock() {
        DevicePolicyManager dpm = AntiTheftManager.dpm(this);
        if (dpm.isAdminActive(AntiTheftManager.admin(this))) {
            dpm.lockNow();
            AntiTheftManager.report(this, "lock", new JSONObject());
        } else {
            AntiTheftManager.report(this, "lock", AntiTheftManager.err("设备管理员未激活，无法锁定"));
        }
    }

    private void doWipe() {
        // 清除本应用全部数据（含 E2EE 私钥、聊天记录），使离线也无法解密历史。
        ActivityManager am = (ActivityManager) getSystemService(ACTIVITY_SERVICE);
        am.clearApplicationUserData();
    }

    private void doLocate() {
        JSONObject d = new JSONObject();
        try {
            if (ContextCompat.checkSelfPermission(this, android.Manifest.permission.ACCESS_FINE_LOCATION)
                    == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
                Location loc = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER);
                if (loc == null) loc = lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
                if (loc != null) {
                    d.put("lat", loc.getLatitude());
                    d.put("lng", loc.getLongitude());
                    d.put("acc", loc.getAccuracy());
                } else {
                    d.put("error", "no last known location");
                }
            } else {
                d.put("error", "location permission denied");
            }
        } catch (Exception e) {
            try { d.put("error", e.getMessage()); } catch (Exception ignored) {}
        }
        AntiTheftManager.report(this, "locate", d);
    }

    private void doPhoto() {
        try {
            CameraManager cm = (CameraManager) getSystemService(CAMERA_SERVICE);
            String front = null;
            for (String id : cm.getCameraIdList()) {
                Integer facing = cm.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING);
                if (facing != null && facing == CameraCharacteristics.LENS_FACING_FRONT) { front = id; break; }
            }
            if (front == null) {
                AntiTheftManager.report(this, "photo", AntiTheftManager.err("无前置摄像头"));
                stopSelf();
                return;
            }
            final String camId = front;
            reader = ImageReader.newInstance(640, 480, ImageFormat.JPEG, 1);
            reader.setOnImageAvailableListener(r -> {
                try (Image image = r.acquireLatestImage()) {
                    ByteBuffer buf = image.getPlanes()[0].getBuffer();
                    byte[] bytes = new byte[buf.remaining()];
                    buf.get(bytes);
                    JSONObject d = new JSONObject();
                    d.put("image", Base64.encodeToString(bytes, Base64.NO_WRAP));
                    AntiTheftManager.report(this, "photo", d);
                } catch (Exception e) {
                    AntiTheftManager.report(this, "photo", AntiTheftManager.err(e.getMessage()));
                } finally {
                    stopSelf();
                }
            }, bgHandler);
            cm.openCamera(camId, new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice cam) {
                    try {
                        android.view.Surface surf = reader.getSurface();
                        CaptureRequest.Builder b = cam.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);
                        b.addTarget(surf);
                        cam.createCaptureSession(Arrays.asList(surf), new CameraCaptureSession.StateCallback() {
                            @Override public void onConfigured(CameraCaptureSession s) {
                                try { s.capture(b.build(), new CameraCaptureSession.CaptureCallback() {}, bgHandler); }
                                catch (Exception e) { AntiTheftManager.report(AntiTheftService.this, "photo", AntiTheftManager.err(e.getMessage())); stopSelf(); }
                            }
                            @Override public void onConfigureFailed(CameraCaptureSession s) {
                                AntiTheftManager.report(AntiTheftService.this, "photo", AntiTheftManager.err("相机配置失败")); stopSelf();
                            }
                        }, bgHandler);
                    } catch (Exception e) {
                        AntiTheftManager.report(AntiTheftService.this, "photo", AntiTheftManager.err(e.getMessage())); stopSelf();
                    }
                }
                @Override public void onDisconnected(CameraDevice cam) { cam.close(); }
                @Override public void onError(CameraDevice cam, int error) { cam.close(); AntiTheftManager.report(AntiTheftService.this, "photo", AntiTheftManager.err("相机打开错误")); stopSelf(); }
            }, bgHandler);
        } catch (Exception e) {
            AntiTheftManager.report(this, "photo", AntiTheftManager.err(e.getMessage()));
            stopSelf();
        }
    }

    private void doAlarm() {
        try {
            AudioManager am = (AudioManager) getSystemService(AUDIO_SERVICE);
            int max = am.getStreamMaxVolume(AudioManager.STREAM_ALARM);
            am.setStreamVolume(AudioManager.STREAM_ALARM, max, 0);
            ToneGenerator tg = new ToneGenerator(AudioManager.STREAM_ALARM, 100);
            for (int i = 0; i < 12; i++) {
                tg.startTone(ToneGenerator.TONE_CDMA_ALERT_CALL_GUARD, 600);
                Thread.sleep(700);
            }
            tg.release();
            AntiTheftManager.report(this, "alarm", new JSONObject());
        } catch (Exception e) {
            AntiTheftManager.report(this, "alarm", AntiTheftManager.err(e.getMessage()));
        }
    }
}
