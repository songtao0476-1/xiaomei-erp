package com.mbbm.im.util;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Shader;
import android.widget.ImageView;

import com.mbbm.im.net.ApiClient;

import java.util.HashSet;
import java.util.Set;

/**
 * 远程头像加载器（零依赖）：优先显示本地生成的兜底色块，再异步拉取服务端头像并裁成圆形。
 * - 内存缓存 LruCache（按像素计，约 8MB）避免列表滚动重复联网；
 * - noAvatar 集合记忆「无头像」的 pin，抑制对同一用户反复发 404 请求；
 * - 上传新头像后调用 invalidate(pin) 失效缓存并触发重拉。
 */
public final class AvatarLoader {
    private static final int CACHE_BYTES = 8 * 1024 * 1024;
    private static final android.util.LruCache<String, Bitmap> cache =
            new android.util.LruCache<String, Bitmap>(CACHE_BYTES) {
                @Override
                protected int sizeOf(String key, Bitmap value) {
                    return value.getByteCount();
                }
            };
    private static final Set<String> noAvatar = new HashSet<>();

    private AvatarLoader() {
    }

    public static void load(ImageView iv, String token, String pin, String fallbackName) {
        if (pin == null || pin.isEmpty()) {
            iv.setImageDrawable(AvatarHelper.avatar(iv.getContext(), fallbackName, pin));
            return;
        }
        // 先立即画兜底色块（无闪烁感），远程到位后替换
        iv.setImageDrawable(AvatarHelper.avatar(iv.getContext(), fallbackName, pin));
        Bitmap cached = cache.get(pin);
        if (cached != null) {
            iv.setImageBitmap(cached);
            return;
        }
        if (noAvatar.contains(pin)) return; // 已知无头像，保持兜底，不再联网
        new Thread(() -> {
            try {
                byte[] bytes = ApiClient.getAvatar(token, pin);
                if (bytes == null || bytes.length == 0) {
                    noAvatar.add(pin);
                    return;
                }
                Bitmap bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                if (bmp == null) {
                    noAvatar.add(pin);
                    return;
                }
                final Bitmap round = toCircle(bmp);
                if (round != bmp) bmp.recycle();
                cache.put(pin, round);
                iv.post(() -> iv.setImageBitmap(round));
            } catch (ApiClient.ApiException e) {
                if (e.code == 404) noAvatar.add(pin); // 该用户确实没设头像
            } catch (Exception ignored) {
                // 网络抖动：保持兜底色块，下次绑定再尝试
            }
        }).start();
    }

    /** 上传/更换头像后失效缓存，下次 load 重新拉取最新图。 */
    public static void invalidate(String pin) {
        if (pin == null) return;
        noAvatar.remove(pin);
        noAvatar.remove(pin.toUpperCase());
        cache.remove(pin);
    }

    /** centerCrop 成正方形后裁为圆形（透明背景）。 */
    private static Bitmap toCircle(Bitmap src) {
        int size = Math.min(src.getWidth(), src.getHeight());
        int x = (src.getWidth() - size) / 2;
        int y = (src.getHeight() - size) / 2;
        Bitmap square = Bitmap.createBitmap(src, x, y, size, size);
        Bitmap out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(out);
        Paint p = new Paint();
        p.setAntiAlias(true);
        p.setShader(new BitmapShader(square, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP));
        c.drawCircle(size / 2f, size / 2f, size / 2f, p);
        if (square != src) square.recycle();
        return out;
    }
}
