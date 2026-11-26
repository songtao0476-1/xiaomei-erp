package com.mbbm.im.call;

import com.mbbm.im.R;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import org.webrtc.EglBase;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.ScreenCapturerAndroid;
import org.webrtc.SurfaceTextureHelper;
import org.webrtc.VideoSource;
import org.webrtc.VideoTrack;

/**
 * 屏幕共享前台服务（Android 14+ 要求 MediaProjection 采集必须运行在 mediaProjection 类型的前台服务内）。
 * 仅负责采集屏幕帧并产出 VideoTrack，轨道的 PeerConnection 挂载与信令仍由 CallActivity 完成（与 Web 协议一致）。
 */
public class ScreenShareService extends Service {
    private static final String TAG = "MBBM-ScreenSvc";
    private static final String CHANNEL = "screen_share";
    private static final int NOTIF_ID = 2001;

    static PeerConnectionFactory factory;   // 由 CallActivity 注入（同一 PeerConnectionFactory）
    static Listener listener;               // 由 CallActivity 注入

    public interface Listener {
        void onTrack(VideoTrack t);

        void onStopped();
    }

    private MediaProjection mediaProjection;
    private ScreenCapturerAndroid capturer;
    private VideoSource videoSource;
    private VideoTrack track;
    private EglBase eglBase;
    private SurfaceTextureHelper helper;

    @Override
    public void onCreate() {
        super.onCreate();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "屏幕共享",
                    NotificationManager.IMPORTANCE_LOW);
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || factory == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            startForeground(NOTIF_ID, buildNotif());

            Intent data = intent.getParcelableExtra("mp_data");
            int code = intent.getIntExtra("mp_code", 0);
            if (data == null) {
                stopSelf();
                return START_NOT_STICKY;
            }

            MediaProjectionManager mpm =
                    (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
            mediaProjection = mpm.getMediaProjection(code, data);
            MediaProjection.Callback mpCb = new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    Log.w(TAG, "mediaProjection stopped by user");
                    if (listener != null) listener.onStopped();
                    stopSelf();
                }
            };
            mediaProjection.registerCallback(mpCb, null);

            eglBase = EglBase.create();
            helper = SurfaceTextureHelper.create("SFCap", eglBase.getEglBaseContext());
            videoSource = factory.createVideoSource(true);
            capturer = new ScreenCapturerAndroid(data, mpCb);
            capturer.initialize(helper, this, videoSource.getCapturerObserver());
            capturer.startCapture(1280, 720, 30);

            track = factory.createVideoTrack("screenv0", videoSource);
            track.setEnabled(true);
            if (listener != null) listener.onTrack(track);
        } catch (Exception e) {
            Log.w(TAG, "screen start " + e.getMessage());
            if (listener != null) listener.onStopped();
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        try {
            if (capturer != null) capturer.stopCapture();
        } catch (Exception ignored) {
        }
        try {
            if (capturer != null) capturer.dispose();
        } catch (Exception ignored) {
        }
        try {
            if (mediaProjection != null) mediaProjection.stop();
        } catch (Exception ignored) {
        }
        try {
            if (helper != null) helper.dispose();
        } catch (Exception ignored) {
        }
        try {
            if (eglBase != null) eglBase.release();
        } catch (Exception ignored) {
        }
        listener = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private Notification buildNotif() {
        Notification.Builder b = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
                ? new Notification.Builder(this, CHANNEL)
                : new Notification.Builder(this);
        b.setContentTitle("MBBM 屏幕共享")
                .setContentText("正在共享您的屏幕")
                .setSmallIcon(R.mipmap.ic_launcher)
                .setOngoing(true);
        return b.build();
    }
}
