package com.mbbm.im.util;

import android.content.Context;
import android.media.MediaPlayer;
import android.os.Handler;
import android.os.Looper;

import java.io.IOException;

/** 单例语音播放器：同一时刻只播一条；通过 ProgressListener 回报进度（0~1000）。 */
public class VoicePlayer {
    private static MediaPlayer mp;
    private static String currentId;
    private static final Handler h = new Handler(Looper.getMainLooper());
    private static ProgressListener listener;
    private static Runnable ticker;

    public interface ProgressListener {
        void onProgress(String id, int fraction, boolean playing);
    }

    public static void setListener(ProgressListener l) {
        listener = l;
    }

    public static String current() {
        return currentId;
    }

    public static void toggle(Context ctx, String id, String localPath, String url) {
        if (currentId != null && currentId.equals(id) && mp != null && mp.isPlaying()) {
            pause();
            return;
        }
        release();
        currentId = id;
        mp = new MediaPlayer();
        try {
            if (localPath != null && !localPath.isEmpty()) mp.setDataSource(localPath);
            else mp.setDataSource(url);
            mp.setOnCompletionListener(mp1 -> {
                if (listener != null) listener.onProgress(id, 1000, false);
                release();
            });
            mp.setOnPreparedListener(mp1 -> {
                mp1.start();
                if (listener != null) listener.onProgress(id, 0, true);
                startTicker(id);
            });
            mp.setOnErrorListener((mp1, what, extra) -> {
                release();
                return true;
            });
            mp.prepareAsync();
        } catch (IOException e) {
            release();
        }
    }

    private static void startTicker(String id) {
        ticker = new Runnable() {
            @Override
            public void run() {
                if (mp == null || currentId == null) return;
                try {
                    if (mp.isPlaying()) {
                        int frac = (int) (1000L * mp.getCurrentPosition() / Math.max(1, mp.getDuration()));
                        if (listener != null) listener.onProgress(id, frac, true);
                        h.postDelayed(this, 200);
                    }
                } catch (Exception ignored) {
                }
            }
        };
        h.postDelayed(ticker, 200);
    }

    public static void pause() {
        if (mp != null && mp.isPlaying()) {
            int frac = (int) (1000L * mp.getCurrentPosition() / Math.max(1, mp.getDuration()));
            mp.pause();
            if (listener != null && currentId != null) listener.onProgress(currentId, frac, false);
        }
    }

    public static void release() {
        if (ticker != null) h.removeCallbacks(ticker);
        ticker = null;
        if (mp != null) {
            try {
                mp.stop();
                mp.release();
            } catch (Exception ignored) {
            }
            mp = null;
        }
        currentId = null;
    }
}
